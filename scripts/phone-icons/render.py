"""Models and renders the phone app's 3D icons. Every object is built here from simple shapes; there is no .blend file.

    blender -b -P scripts/phone-icons/render.py -- OUT_DIR [--only mailbox,command] [--frames 0,12] [--size 320]

Each icon plays once in FRAMES frames at 60 per second. Its first and last poses are the resting pose, so the app can
show frame 0 and play the sheet at any time. scripts/phone-icons/pack.py turns the frames into the sheets in
phone/assets/icons.
"""
import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

FRAMES = 48


# Motion. A pose is a function of t from 0 to 1. Anticipation goes against the move, then the move overshoots and settles.
def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def out(x):
    return 1 - (1 - min(1.0, max(0.0, x))) ** 3


def span(t, a, b):
    return min(1.0, max(0.0, (t - a) / (b - a)))


def ring(t, start, swings=2.0, decay=5.0):
    """A damped swing that begins at start with full speed and is still by t = 1."""
    if t <= start:
        return 0.0
    x = (t - start) / (1 - start)
    return math.sin(x * swings * 2 * math.pi) * math.exp(-decay * x) * (1 - x)


def spring(t, start, swings=1.5, decay=5.5):
    """0 before start, then 1 with overshoot, and exactly 1 at the end."""
    if t <= start:
        return 0.0
    x = (t - start) / (1 - start)
    return 1 - math.cos(x * swings * 2 * math.pi) * math.exp(-decay * x) * (1 - x)


def squash(t, dip=0.16, amount=0.10):
    """The body sinks before it moves, then stretches and settles. Returns the height scale."""
    sink = ease(span(t, 0, dip)) * (1 - ease(span(t, dip, dip + 0.12)))
    return 1 - amount * sink + amount * 1.1 * ring(t, dip + 0.05, 1.5, 4.5)


# Materials.
def rgb(hexa):
    c = [int(hexa[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c] + [1.0]


def shader(mat):
    return mat.node_tree.nodes["Principled BSDF"].inputs


def material(name, color, rough=0.38, metal=0.0, coat=0.35, glow=0.0, soft=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = shader(m)
    p["Base Color"].default_value = rgb(color)
    p["Roughness"].default_value = rough
    p["Metallic"].default_value = metal
    p["Coat Weight"].default_value = coat
    p["Coat Roughness"].default_value = 0.16
    p["Subsurface Weight"].default_value = soft
    p["Subsurface Radius"].default_value = (0.12, 0.08, 0.05)
    p["Emission Color"].default_value = rgb(color)
    p["Emission Strength"].default_value = glow
    return m


def palette():
    return dict(
        ivory=material("ivory", "F3E9D6", 0.42, soft=0.15),
        gold=material("gold", "F7BC4A", 0.26, metal=0.5, coat=0.6),
        amber=material("amber", "F0B44C", 0.38, soft=0.1),
        clay=material("clay", "D9684A", 0.44, soft=0.1),
        clay_light=material("clay_light", "EB8A68", 0.42, soft=0.1),
        sky=material("sky", "5E9FD6", 0.36),
        sky_light=material("sky_light", "8DC2EA", 0.36),
        sage=material("sage", "5DBE8D", 0.38),
        slate=material("slate", "4B5A78", 0.4),
        ink=material("ink", "23242C", 0.26, coat=0.8),
        glass=material("glass", "10182A", 0.06, coat=1.0),
        lamp=material("lamp", "FFD58A", 0.3, glow=1.6),
        paper=material("paper", "FFF9EC", 0.6, coat=0.0),
        steel=material("steel", "3A3036", 0.30, metal=0.35, coat=0.7),
    )


# Shapes.
def add(obj, parent=None, at=(0, 0, 0), turned=(0, 0, 0)):
    bpy.context.scene.collection.objects.link(obj)
    obj.location = at
    obj.rotation_euler = [math.radians(a) for a in turned]
    obj.parent = parent
    return obj


def group(parent=None, at=(0, 0, 0), turned=(0, 0, 0)):
    return add(bpy.data.objects.new("group", None), parent, at, turned)


def solid(bm, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), bevel=0.0, segments=8):
    mesh = bpy.data.meshes.new("solid")
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = add(bpy.data.objects.new("solid", mesh), parent, at, turned)
    if bevel:
        b = obj.modifiers.new("bevel", "BEVEL")
        b.width, b.segments, b.limit_method, b.angle_limit = bevel, segments, "ANGLE", math.radians(40)
        obj.modifiers.new("normals", "WEIGHTED_NORMAL")
    return obj


def box(size, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), bevel=0.12, taper=1.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        k = taper if v.co.z > 0 else 1
        v.co = Vector((v.co.x * size[0] * k, v.co.y * size[1] * k, v.co.z * size[2]))
    return solid(bm, mat, parent, at, turned, bevel)


def drum(radius, depth, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), bevel=0.05, top=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=96, radius1=radius, radius2=radius if top is None else top, depth=depth)
    return solid(bm, mat, parent, at, turned, bevel, 6)


def ball(radius, mat, parent, at=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=72, v_segments=48, radius=radius)
    return solid(bm, mat, parent, at)


def plate(outline, depth, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), bevel=0.05):
    """An outline in x and z, given depth along y."""
    bm = bmesh.new()
    face = bm.faces.new([bm.verts.new((x, -depth / 2, z)) for x, z in outline])
    grown = bmesh.ops.extrude_face_region(bm, geom=[face])["geom"]
    bmesh.ops.translate(bm, verts=[g for g in grown if isinstance(g, bmesh.types.BMVert)], vec=(0, depth, 0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return solid(bm, mat, parent, at, turned, bevel, 6)


def tube(points, radius, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), closed=False):
    curve = bpy.data.curves.new("tube", "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = "3D", radius, 12, True
    line = curve.splines.new("POLY")
    line.points.add(len(points) - 1)
    for p, xyz in zip(line.points, points):
        p.co = (*xyz, 1)
    line.use_cyclic_u, line.use_smooth = closed, True
    curve.materials.append(mat)
    return add(bpy.data.objects.new("tube", curve), parent, at, turned)


def arc(cx, cz, r, a, b, n=28):
    angles = [math.radians(a + (b - a) * i / n) for i in range(n + 1)]
    return [(cx + r * math.cos(v), cz + r * math.sin(v)) for v in angles]


def slab(wide, tall, r):
    """The outline of a rounded rectangle around the origin."""
    x, z = wide / 2 - r, tall / 2 - r
    return arc(x, z, r, 0, 90, 8) + arc(-x, z, r, 90, 180, 8) + arc(-x, -z, r, 180, 270, 8) + arc(x, -z, r, 270, 360, 8)


def turn(obj, x=None, y=None, z=None):
    for axis, a in enumerate((x, y, z)):
        if a is not None:
            obj.rotation_euler[axis] = math.radians(a)


# The icons. Each builds under root and returns pose(t) and how it stands. The camera looks along +y from above.
def photo(root, m):
    body = group(root, (0, 0, -0.62))
    case = group(body, (0, 0, 0.62))
    box((1.86, 0.74, 1.26), m["ivory"], case, bevel=0.24)
    box((1.89, 0.77, 0.56), m["clay"], case, (0, 0, -0.10), bevel=0.05)
    box((0.62, 0.5, 0.3), m["ivory"], case, (-0.02, 0.02, 0.66), bevel=0.11)
    box((0.34, 0.1, 0.2), m["lamp"], case, (0.62, -0.36, 0.42), bevel=0.06)
    button = drum(0.16, 0.18, m["gold"], case, (-0.62, 0, 0.68), bevel=0.05)
    lens = group(case, (0, -0.36, -0.06))
    drum(0.52, 0.24, m["gold"], lens, (0, -0.06, 0), (90, 0, 0), 0.07)
    drum(0.42, 0.26, m["ink"], lens, (0, -0.10, 0), (90, 0, 0), 0.05)
    ball(0.34, m["glass"], lens, (0, -0.14, 0)).scale = (1, 0.42, 1)
    ball(0.07, m["paper"], lens, (-0.13, -0.27, 0.13)).scale = (1, 0.4, 1)
    glow = shader(m["lamp"])["Emission Strength"]

    def pose(t):
        press = ease(span(t, 0.02, 0.16)) * (1 - out(span(t, 0.24, 0.36)))
        s = squash(t, 0.18, 0.09)
        button.location.z = 0.68 - 0.13 * press
        body.scale = (1 + 0.5 * (1 - s), 1, s)
        lens.location.y = -0.36 + 0.10 * press - 0.20 * ring(t, 0.2, 1.0, 3.2)
        glow.default_value = 0.5 + 9 * ease(span(t, 0.18, 0.24)) * (1 - ease(span(t, 0.28, 0.5)))
        turn(body, x=-9 * ring(t, 0.2, 1.5, 4.0), y=-5 * press + 6 * ring(t, 0.2, 1.5, 4.0))
    return pose, dict(turned=(0, 0, -20), scale=0.98)


def type_(root, m):
    rig = group(root, (0, 0, -0.1), (34, 0, 0))
    box((1.86, 1.86, 0.42), m["slate"], rig, (0, 0, -0.44), bevel=0.2)
    cap = group(rig)
    box((1.56, 1.56, 0.86), m["ivory"], cap, (0, 0, 0.18), bevel=0.26, taper=0.82)
    box((0.86, 0.25, 0.1), m["clay"], cap, (0, 0.28, 0.61), bevel=0.045)
    box((0.25, 0.60, 0.1), m["clay"], cap, (0, -0.12, 0.61), bevel=0.045)

    def pose(t):
        down = ease(span(t, 0.0, 0.17)) * (1 - out(span(t, 0.22, 0.34)))
        up = ring(t, 0.26, 1.75, 4.2)
        wide = 1 + 0.05 * down - 0.03 * up
        cap.location.z = 0.05 - 0.34 * down + 0.36 * up
        cap.scale = (wide, wide, 1 - 0.1 * down + 0.06 * up)
        turn(cap, x=7 * ring(t, 0.26, 1.5, 4.5), y=-6 * ring(t, 0.26, 1.5, 4.5))
        rig.location.z = -0.1 - 0.05 * down
    return pose, dict(turned=(0, 0, -18), scale=0.94)


def themes(root, m):
    fan = group(root, (0.0, 0, -0.84))
    cards = []
    for i, (name, angle) in enumerate((("sky", -54), ("sage", -18), ("amber", 18), ("clay", 54))):
        card = group(fan, (0, 0.17 - i * 0.115, 0))
        plate(slab(0.68, 1.78, 0.17), 0.11, m[name], card, (0, 0, 0.74), bevel=0.035)
        plate(slab(0.42, 0.28, 0.08), 0.03, m["paper"], card, (0, -0.06, 1.34), bevel=0.01)
        cards.append((card, angle))
    drum(0.15, 0.62, m["ivory"], fan, (0, -0.03, 0.02), (90, 0, 0), 0.04)

    def pose(t):
        for i, (card, angle) in enumerate(cards):
            shut = ease(span(t, 0.0, 0.24)) * (1 - spring(t, 0.26 + i * 0.035, 1.35, 4.6))
            turn(card, y=angle * (1 - shut) + 4 * shut)
        turn(fan, z=10 * ring(t, 0.28, 1.25, 4.5), y=-6 * ease(span(t, 0, 0.2)) * (1 - ease(span(t, 0.26, 0.42))))
        fan.scale = (1, 1, squash(t, 0.22, 0.05))
    return pose, dict(turned=(0, 0, -16), scale=0.93)


def command(root, m):
    base = group(root, (0, 0, -1.12))
    drum(0.62, 0.18, m["slate"], base, (0, 0, 0.09), bevel=0.07)
    drum(0.42, 1.0, m["ivory"], base, (0, 0, 0.62), bevel=0.04, top=0.29)
    drum(0.375, 0.24, m["clay"], base, (0, 0, 0.62), bevel=0.03, top=0.345)
    cab = group(base, (0, 0, 1.10))
    drum(0.36, 0.26, m["ivory"], cab, (0, 0, 0.10), bevel=0.05, top=0.70)
    drum(0.63, 0.40, m["lamp"], cab, (0, 0, 0.41), bevel=0.03, top=0.74)
    for i in range(8):
        a = i * 45 + 22
        at = (0.69 * math.cos(math.radians(a)), 0.69 * math.sin(math.radians(a)), 0.41)
        box((0.075, 0.075, 0.42), m["slate"], cab, at, (0, 0, a), 0.02)
    drum(0.84, 0.17, m["ivory"], cab, (0, 0, 0.68), bevel=0.07, top=0.76)
    drum(0.07, 0.34, m["slate"], cab, (0, 0, 0.90), bevel=0.02)
    dish = group(cab, (0, 0, 1.08))
    box((0.98, 0.13, 0.26), m["gold"], dish, bevel=0.06)
    glow = shader(m["lamp"])["Emission Strength"]

    def pose(t):
        s = squash(t, 0.15, 0.10)
        base.scale = (1 + 0.5 * (1 - s), 1 + 0.5 * (1 - s), s)
        wind = -16 * ease(span(t, 0.0, 0.14)) * (1 - span(t, 0.14, 0.3))
        turn(dish, z=24 + wind + 360 * out(span(t, 0.14, 0.92)))
        cab.location.z = 1.10 + 0.10 * ring(t, 0.18, 1.75, 4.2)
        turn(cab, y=4 * ring(t, 0.2, 1.5, 4.2))
        glow.default_value = 0.75 + 2.2 * ease(span(t, 0.14, 0.3)) * (1 - ease(span(t, 0.4, 0.95)))
    return pose, dict(turned=(0, 0, 0), scale=0.85)


def flights(root, m):
    tilt = group(root, turned=(0, -20, 0))
    world = group(tilt)
    globe = material("globe", "E08A4E", 0.46, soft=0.12)
    ball(0.80, globe, world)
    # Bands of color by height, bent a little by noise so they read as weather.
    nodes, link = globe.node_tree.nodes, globe.node_tree.links.new
    where, split = nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeSeparateXYZ")
    noise, bend = nodes.new("ShaderNodeTexNoise"), nodes.new("ShaderNodeMath")
    fit, ramp = nodes.new("ShaderNodeMapRange"), nodes.new("ShaderNodeValToRGB")
    noise.inputs["Scale"].default_value = 1.6
    bend.operation = "MULTIPLY_ADD"
    bend.inputs[1].default_value = 0.34
    fit.inputs["From Min"].default_value, fit.inputs["From Max"].default_value = -0.65, 0.95
    link(where.outputs["Object"], split.inputs[0])
    link(where.outputs["Object"], noise.inputs["Vector"])
    link(noise.outputs[0], bend.inputs[0])
    link(split.outputs["Z"], bend.inputs[2])
    link(bend.outputs[0], fit.inputs[0])
    link(fit.outputs[0], ramp.inputs[0])
    link(ramp.outputs[0], shader(globe)["Base Color"])
    ramp.color_ramp.interpolation = "EASE"
    stops = ((0.0, "B9522F"), (0.24, "D9703F"), (0.34, "F4BE7C"), (0.44, "E08A4E"), (0.55, "F7D29A"),
             (0.65, "DE7B45"), (0.78, "F2B877"), (0.90, "D9703F"))
    while len(ramp.color_ramp.elements) < len(stops):
        ramp.color_ramp.elements.new(0.5)
    for e, (at, color) in zip(ramp.color_ramp.elements, stops):
        e.position, e.color = at, rgb(color)
    halo = group(tilt)
    for r, wide, mat in ((1.17, 0.13, m["ivory"]), (1.40, 0.055, m["gold"])):
        circle = [(r * math.cos(a * math.pi / 72), r * math.sin(a * math.pi / 72), 0) for a in range(144)]
        tube(circle, wide, mat, halo, closed=True).scale = (1, 1, 0.34)
    orbit = group(tilt, turned=(0, 62, 0))
    moon = ball(0.17, m["sky_light"], orbit)

    def pose(t):
        wind = -14 * ease(span(t, 0, 0.14)) * (1 - ease(span(t, 0.14, 0.3)))
        round_ = 360 * out(span(t, 0.12, 0.96))
        turn(world, z=wind + round_)
        turn(halo, x=15 * ring(t, 0.14, 1.5, 3.6), y=-12 * ring(t, 0.14, 1.75, 3.6))
        a = math.radians(-62 + 0.8 * wind + round_)
        moon.location = (1.14 * math.cos(a), 1.14 * math.sin(a), 0)
        s = 1 - 0.07 * ease(span(t, 0, 0.14)) * (1 - ease(span(t, 0.14, 0.26))) + 0.07 * ring(t, 0.18, 1.5, 4.4)
        world.scale = (s, s, s)
    return pose, dict(turned=(4, 0, 0), scale=0.84)


def mailbox(root, m):
    base = group(root, (0, 0, -1.06))
    box((0.30, 0.30, 0.66), m["ivory"], base, (0, 0.05, 0.26), bevel=0.06)
    body = group(base, (0, 0, 0.52))
    shape = [(-0.56, 0), (0.56, 0)] + arc(0, 0.62, 0.56, 0, 180)
    plate(shape, 1.56, m["sky"], body, (0, 0.06, 0), bevel=0.05)
    plate([(x * 0.84, 0.05 + z * 0.9) for x, z in shape], 0.04, m["ink"], body, (0, -0.735, 0), bevel=0.0)
    door = group(body, (0, -0.74, 0.02))
    plate(shape, 0.12, m["sky_light"], door, (0, -0.06, -0.02), bevel=0.05)
    ball(0.085, m["gold"], door, (0, -0.16, 0.86))
    letter = box((0.78, 0.5, 0.06), m["paper"], body, (0, -0.42, 0.52), bevel=0.02)
    flag = group(body, (0.60, -0.22, 0.50))
    drum(0.10, 0.10, m["gold"], flag, (0.02, 0, 0), (0, 90, 0), 0.03)
    box((0.09, 0.13, 0.86), m["clay"], flag, (0.03, 0, 0.38), bevel=0.035)
    box((0.09, 0.48, 0.34), m["clay"], flag, (0.03, 0.18, 0.70), bevel=0.04)

    def pose(t):
        s = squash(t, 0.16, 0.08)
        base.scale = (1 + 0.6 * (1 - s), 1 + 0.6 * (1 - s), s)
        turn(flag, x=-80 * ease(span(t, 0.0, 0.2)) * (1 - spring(t, 0.24, 1.6, 4.6)))
        ajar = ease(span(t, 0.10, 0.26)) * (1 - ease(span(t, 0.46, 0.66)))
        turn(door, x=76 * ajar + 5 * abs(ring(t, 0.66, 1.0, 4)))
        letter.location.y = -0.30 - 0.50 * ease(span(t, 0.16, 0.34)) * (1 - ease(span(t, 0.40, 0.58)))
        turn(body, y=5 * ring(t, 0.2, 1.5, 4.0), x=-4 * ring(t, 0.2, 1.5, 4.0))
    return pose, dict(turned=(0, 0, -38), scale=0.92)


def prs(root, m):
    rig = group(root)
    x, top, low = 0.60, 0.86, -0.84
    bend = [(x, 0, 0.42), (x, 0, 0.12)] + [(px, 0, pz) for px, pz in arc(0.12, 0.12, 0.48, 0, -90)] + [(-x, 0, -0.36)]
    tube([(-x, 0, low), (-x, 0, top)], 0.15, m["sage"], rig)
    tube(bend, 0.15, m["sage"], rig)
    ball(0.31, m["ivory"], rig, (-x, 0, top))
    trunk = ball(0.34, m["gold"], rig, (-x, 0, low))
    tip = ball(0.31, m["ivory"], rig, (x, 0, 0.5))
    runner = ball(0.23, m["ivory"], rig)
    path = [Vector(p) for p in [(x, 0, 0.5)] + bend + [(-x, 0, low)]]
    lengths = [0.0]
    for a, b in zip(path, path[1:]):
        lengths.append(lengths[-1] + (b - a).length)

    def along(k):
        want = k * lengths[-1]
        for i in range(1, len(path)):
            if want <= lengths[i]:
                return path[i - 1].lerp(path[i], (want - lengths[i - 1]) / (lengths[i] - lengths[i - 1]))
        return path[-1]

    def pose(t):
        runner.location = along(ease(span(t, 0.12, 0.46)))
        sent = ease(span(t, 0.0, 0.12))
        grow = 1 - 0.34 * ease(span(t, 0.12, 0.24)) * (1 - spring(t, 0.3, 1.4, 4.6))
        s = grow + 0.12 * sent * (1 - ease(span(t, 0.12, 0.2)))
        tip.scale = (s, s, s)
        hit = 1 + 0.60 * ring(t, 0.42, 1.75, 4.0)
        trunk.scale = (hit, hit, hit)
        rig.location.z = -0.10 * ring(t, 0.42, 1.5, 4.0)
        turn(rig, z=-10 * sent * (1 - ease(span(t, 0.12, 0.3))) + 16 * ring(t, 0.42, 1.25, 4.2),
             y=-6 * ring(t, 0.42, 1.5, 4.2))
    return pose, dict(turned=(0, 0, -26), scale=0.86)


def work(root, m):
    base = group(root, (0, 0, -0.80))
    box((1.96, 1.06, 0.86), m["clay"], base, (0, 0, 0.43), bevel=0.13)
    box((1.70, 0.80, 0.05), m["ink"], base, (0, 0, 0.86), bevel=0.0)
    lid = group(base, (0, 0.50, 0.88))
    box((2.02, 1.12, 0.34), m["clay_light"], lid, (0, -0.50, 0.16), bevel=0.12)
    box((0.40, 0.12, 0.44), m["gold"], lid, (0, -1.07, 0.02), bevel=0.05)
    grip = group(lid, (0, -0.50, 0.30))
    handle = [(-0.50, 0)] + arc(-0.30, 0.18, 0.20, 180, 90, 10) + arc(0.30, 0.18, 0.20, 90, 0, 10) + [(0.50, 0)]
    tube([(px, 0, pz) for px, pz in handle], 0.10, m["ivory"], grip)
    spanner = box((0.20, 0.10, 0.95), m["gold"], base, (-0.42, 0.05, 0.36), (0, -14, 0), bevel=0.04)
    pencil = group(base, (0.40, 0.05, 0.26), (0, 12, 0))
    drum(0.11, 0.80, m["sky"], pencil, bevel=0.02)
    drum(0.11, 0.24, m["ivory"], pencil, (0, 0, 0.52), bevel=0.0, top=0.012)

    def pose(t):
        s = squash(t, 0.16, 0.12)
        base.scale = (1 + 0.5 * (1 - s), 1 + 0.5 * (1 - s), s)
        ajar = out(span(t, 0.15, 0.32)) * (1 - ease(span(t, 0.46, 0.64)))
        turn(lid, x=-58 * ajar - 7 * abs(ring(t, 0.64, 1.0, 4.0)))
        spanner.location.z = 0.36 + 0.80 * ease(span(t, 0.18, 0.36)) * (1 - ease(span(t, 0.40, 0.56)))
        pencil.location.z = 0.26 + 0.86 * ease(span(t, 0.21, 0.39)) * (1 - ease(span(t, 0.41, 0.57)))
        turn(grip, x=10 * ring(t, 0.62, 1.5, 4.0))
        turn(base, y=4 * ring(t, 0.18, 1.5, 4.0))
    return pose, dict(turned=(0, 0, -28), scale=0.88)


def talk(root, m):
    rig = group(root, (0, 0, -1.05))
    drum(0.46, 0.16, m["steel"], rig, (0, 0, 0.08), bevel=0.07)
    drum(0.10, 0.42, m["steel"], rig, (0, 0, 0.32), bevel=0.02)
    cup = [(-0.66, 1.36)] + arc(0, 1.16, 0.66, 180, 360, 40) + [(0.66, 1.36)]
    tube([(px, 0, pz) for px, pz in cup], 0.10, m["steel"], rig)
    head = group(rig, (0, 0, 1.30))
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=72, v_segments=48, radius=0.42)
    for v in bm.verts:
        v.co.z += 0.36 if v.co.z > 0.001 else -0.30
    solid(bm, m["ink"], head)
    drum(0.435, 0.12, m["ivory"], head, (0, 0, 0.06), bevel=0.03)

    def pose(t):
        s = squash(t, 0.15, 0.11)
        rig.scale = (1 + 0.6 * (1 - s), 1 + 0.6 * (1 - s), s)
        turn(rig, y=-9 * ease(span(t, 0, 0.15)) * (1 - ease(span(t, 0.15, 0.3))) + 13 * ring(t, 0.18, 1.5, 3.8))
        head.location.z = 1.30 + 0.14 * ring(t, 0.18, 1.75, 4.2)
    return pose, dict(turned=(0, 0, -24), scale=0.92)


ICONS = dict(photo=photo, type=type_, themes=themes, command=command, flights=flights, mailbox=mailbox, prs=prs,
             work=work, talk=talk)


def lamp(name, at, size, power, color):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.size, data.color = power, size, color
    obj = add(bpy.data.objects.new(name, data), at=at)
    obj.rotation_euler = (-Vector(at)).to_track_quat("-Z", "Y").to_euler()


def studio(size):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples, scene.cycles.use_denoising = 64, True
    bpy.ops.preferences.addon_enable(module="cycles")
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "METAL"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
        except TypeError:
            continue
        if any(d.type == kind for d in prefs.devices):
            for d in prefs.devices:
                d.use = d.type == kind
            scene.cycles.device = "GPU"
            break
    print("Rendering on", scene.cycles.device)
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.film_transparent = True
    scene.render.use_persistent_data = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    world = scene.world = bpy.data.worlds.new("room")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.62, 0.66, 0.78, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.42
    # A big warm key from the upper left, a cool fill, and two rims behind that keep the outline off a dark bar.
    lamp("key", (-3.4, -4.6, 5.2), 3.2, 520, (1.0, 0.93, 0.82))
    lamp("fill", (5.0, -3.6, 1.2), 4.0, 130, (0.80, 0.88, 1.0))
    lamp("rim", (2.6, 4.6, 3.8), 2.4, 620, (1.0, 0.90, 0.74))
    lamp("rim2", (-4.0, 3.6, 1.6), 2.0, 260, (0.74, 0.84, 1.0))
    lens = bpy.data.cameras.new("lens")
    lens.type, lens.ortho_scale = "ORTHO", 3.0
    at = Vector((0, -9, 9 * math.tan(math.radians(20))))
    eye = add(bpy.data.objects.new("eye", lens), at=at)
    eye.rotation_euler = (-at).to_track_quat("-Z", "Y").to_euler()
    scene.camera = eye
    return scene


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--only", default=",".join(ICONS))
    parser.add_argument("--frames", default="")
    parser.add_argument("--size", type=int, default=320)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    frames = [int(f) for f in args.frames.split(",")] if args.frames else range(FRAMES)
    for name in args.only.split(","):
        scene = studio(args.size)
        root = group()
        pose, look = ICONS[name](root, palette())
        root.scale = [look["scale"]] * 3
        turn(root, *look["turned"])
        for f in frames:
            pose(f / (FRAMES - 1))
            scene.render.filepath = str((args.out / name / f"{f:03d}.png").resolve())
            bpy.ops.render.render(write_still=True)


main()
