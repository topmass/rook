"""Models and renders the phone app's 3D icons. Every object is built here from simple shapes; there is no .blend file.

    blender -b -P scripts/phone-icons/render.py -- OUT_DIR [--only mailbox,work-lit] [--frames 0,12] [--size 320]

Each icon plays once in FRAMES frames at 60 per second. Its first and last poses are the resting pose, so the app can
show frame 0 and play the sheet at any time. A name that ends in -lit renders the same moves with the accent held in
gold, for the chosen section. scripts/phone-icons/pack.py turns the frames into the sheets in phone/assets/icons.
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


# Materials: smoked glass, anodized metal and titanium, with one accent in each icon that can turn gold.
TITANIUM, GOLD = "E6E2DA", "FFCB6B"


def rgb(hexa):
    c = [int(hexa[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c] + [1.0]


def shader(mat):
    return mat.node_tree.nodes["Principled BSDF"].inputs


def material(name, color, rough, metal=0.0, coat=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = shader(m)
    p["Base Color"].default_value = rgb(color)
    p["Roughness"].default_value = rough
    p["Metallic"].default_value = metal
    p["Coat Weight"].default_value = coat
    p["Coat Roughness"].default_value = 0.08
    return m


def fade(tree, target, low, high, bottom, top):
    """Colors target by height, from low at the bottom to high at the top."""
    where, split = tree.nodes.new("ShaderNodeTexCoord"), tree.nodes.new("ShaderNodeSeparateXYZ")
    fit, ramp = tree.nodes.new("ShaderNodeMapRange"), tree.nodes.new("ShaderNodeValToRGB")
    fit.inputs["From Min"].default_value, fit.inputs["From Max"].default_value = bottom, top
    ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = rgb(low), rgb(high)
    tree.links.new(where.outputs["Object" if tree.nodes.get("Principled BSDF") else "Generated"], split.inputs[0])
    tree.links.new(split.outputs["Z"], fit.inputs[0])
    tree.links.new(fit.outputs[0], ramp.inputs[0])
    tree.links.new(ramp.outputs[0], target)


def palette():
    m = dict(
        glass=material("glass", "1B1E26", 0.30, coat=0.6),
        shell=material("shell", "50545F", 0.26, metal=0.9, coat=0.5),
        edge=material("edge", TITANIUM, 0.26, metal=0.82),
        accent=material("accent", TITANIUM, 0.24, metal=0.8),
        gold=material("gold", GOLD, 0.26, metal=0.75),
    )
    fade(m["glass"].node_tree, shader(m["glass"])["Base Color"], "0E1015", "474D5C", -0.9, 0.9)
    return m


def warm(accent, k):
    """Takes the accent from titanium at 0 to lit gold at 1."""
    p, cold, hot = shader(accent), rgb(TITANIUM), rgb(GOLD)
    p["Base Color"].default_value = [a + (b - a) * k for a, b in zip(cold, hot)]
    p["Emission Color"].default_value = hot
    p["Emission Strength"].default_value = 0.22 * k


# Shapes.
def add(obj, parent=None, at=(0, 0, 0), turned=(0, 0, 0)):
    bpy.context.scene.collection.objects.link(obj)
    obj.location = at
    obj.rotation_euler = [math.radians(a) for a in turned]
    obj.parent = parent
    return obj


def group(parent=None, at=(0, 0, 0), turned=(0, 0, 0)):
    return add(bpy.data.objects.new("group", None), parent, at, turned)


def solid(bm, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), bevel=0.0, segments=6):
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


def ball(radius, mat, parent, at=(0, 0, 0), stretch=0.0):
    """A ball, or a capsule when stretch pulls its halves apart along z."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=72, v_segments=48, radius=radius)
    for v in bm.verts:
        v.co.z += stretch if v.co.z > 0.001 else -stretch
    return solid(bm, mat, parent, at)


def disc(radius, depth, mat, parent, at=(0, 0, 0)):
    """A round plate that faces the camera."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=96, radius1=radius, radius2=radius, depth=depth)
    return solid(bm, mat, parent, at, (90, 0, 0), 0.02)


def plate(outline, depth, mat, parent, at=(0, 0, 0), turned=(0, 0, 0), bevel=0.03):
    """An outline in x and z, given depth along y."""
    bm = bmesh.new()
    face = bm.faces.new([bm.verts.new((x, -depth / 2, z)) for x, z in outline])
    grown = bmesh.ops.extrude_face_region(bm, geom=[face])["geom"]
    bmesh.ops.translate(bm, verts=[g for g in grown if isinstance(g, bmesh.types.BMVert)], vec=(0, depth, 0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return solid(bm, mat, parent, at, turned, bevel)


def tube(points, radius, mat, parent, at=(0, 0, 0), closed=False):
    curve = bpy.data.curves.new("tube", "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = "3D", radius, 12, True
    path = curve.splines.new("POLY")
    path.points.add(len(points) - 1)
    for p, xyz in zip(path.points, points):
        p.co = (*xyz, 1)
    path.use_cyclic_u, path.use_smooth = closed, True
    curve.materials.append(mat)
    return add(bpy.data.objects.new("tube", curve), parent, at)


def arc(cx, cz, r, a, b, n=28):
    angles = [math.radians(a + (b - a) * i / n) for i in range(n + 1)]
    return [(cx + r * math.cos(v), cz + r * math.sin(v)) for v in angles]


def slab(wide, tall, r):
    """The outline of a rounded rectangle around the origin."""
    x, z = wide / 2 - r, tall / 2 - r
    return arc(x, z, r, 0, 90, 12) + arc(-x, z, r, 90, 180, 12) + arc(-x, -z, r, 180, 270, 12) + arc(x, -z, r, 270, 360, 12)


# One line weight draws every edge, so the icons read as one set at 28 pixels.
LINE = 0.056


def line(points, mat, parent, at=(0, 0, 0), closed=False, radius=LINE):
    """A line in x and z with round ends."""
    stroke = tube([(x, 0, z) for x, z in points], radius, mat, parent, at, closed)
    if not closed:
        for x, z in (points[0], points[-1]):
            ball(radius, mat, stroke, (x, 0, z))
    return stroke


def circle(r, mat, parent, at=(0, 0, 0), radius=LINE):
    return line(arc(0, 0, r, 0, 360, 96)[:-1], mat, parent, at, True, radius)


def panel(outline, depth, m, parent, at=(0, 0, 0)):
    """A sheet of smoked glass in a titanium edge."""
    pane = group(parent, at)
    plate(outline, depth, m["glass"], pane)
    line(outline, m["edge"], pane, (0, -depth / 2, 0), True)
    return pane


def turn(obj, x=None, y=None, z=None):
    for axis, a in enumerate((x, y, z)):
        if a is not None:
            obj.rotation_euler[axis] = math.radians(a)


# The icons. Each is a few thin parts that face the camera. Each builds under root and returns pose(t) and its scale.
def photo(root, m):
    body = group(root, (0, 0, -0.06))
    panel(slab(2.0, 1.40, 0.36), 0.20, m, body)
    button = line([(-0.62, 0), (-0.32, 0)], m["edge"], body, (0, -0.06, 0.88))
    lens = group(body, (0, -0.16, 0))
    disc(0.42, 0.14, m["glass"], lens)
    circle(0.42, m["edge"], lens, (0, -0.07, 0))
    iris = disc(0.15, 0.06, m["accent"], lens, (0, -0.10, 0))

    def pose(t):
        press = ease(span(t, 0.02, 0.16)) * (1 - out(span(t, 0.24, 0.36)))
        button.location.z = 0.88 - 0.12 * press
        lens.location.y = -0.16 + 0.06 * press - 0.26 * ring(t, 0.2, 1.0, 3.2)
        s = 1 - 0.75 * ease(span(t, 0.04, 0.2)) * (1 - spring(t, 0.24, 1.5, 4.4))
        iris.scale = (s, s, 1)
        turn(body, x=-10 * ring(t, 0.2, 1.5, 4.0), z=-8 * press + 14 * ring(t, 0.2, 1.5, 4.0))
    return pose, 0.95


def type_(root, m):
    cap = group(root)
    panel(slab(1.74, 1.74, 0.46), 0.24, m, cap)
    letter = group(cap, (0, -0.19, 0))
    line([(-0.36, 0.36), (0.36, 0.36)], m["accent"], letter)
    line([(0, 0.36), (0, -0.40)], m["accent"], letter)

    def pose(t):
        down = ease(span(t, 0.0, 0.17)) * (1 - out(span(t, 0.22, 0.34)))
        up = ring(t, 0.26, 1.75, 4.2)
        cap.scale = [1 - 0.10 * down + 0.07 * up] * 3
        letter.location.y = -0.19 + 0.05 * down - 0.22 * up
        turn(cap, x=16 * down - 20 * up, z=8 * ring(t, 0.26, 1.5, 4.5))
    return pose, 0.98


def themes(root, m):
    fan = group(root, (0, 0, -0.88))
    cards = []
    for i, angle in enumerate((-40, 0, 40)):
        card = group(fan, (0, 0.18 - i * 0.18, 0))
        panel(slab(0.76, 1.86, 0.24), 0.08, m, card, (0, 0, 0.74))
        cards.append((card, angle))
    line([(-0.13, 1.28), (0.13, 1.28)], m["accent"], cards[2][0], (0, -0.10, 0), radius=0.085)

    def pose(t):
        for i, (card, angle) in enumerate(cards):
            shut = ease(span(t, 0.0, 0.24)) * (1 - spring(t, 0.26 + i * 0.035, 1.35, 4.6))
            turn(card, y=angle * (1 - shut))
        turn(fan, z=12 * ring(t, 0.28, 1.25, 4.5))
    return pose, 0.88


def command(root, m):
    dial = group(root)
    disc(1.0, 0.16, m["glass"], dial)
    circle(1.0, m["edge"], dial, (0, -0.08, 0))
    circle(0.52, m["shell"], dial, (0, -0.09, 0), 0.036)
    hand = group(dial, (0, -0.14, 0))
    line([(0, 0), (0, 0.72)], m["accent"], hand)
    ball(0.13, m["accent"], hand)

    def pose(t):
        wind = -26 * ease(span(t, 0.0, 0.16)) * (1 - ease(span(t, 0.16, 0.3)))
        turn(hand, y=42 + wind + 360 * out(span(t, 0.14, 0.72)) + 9 * ring(t, 0.5, 1.5, 4.0))
        turn(dial, x=-9 * ring(t, 0.16, 1.5, 3.8), z=16 * ring(t, 0.16, 1.5, 3.8))
    return pose, 0.92


def flights(root, m):
    tilt = group(root, turned=(16, -24, 0))
    world = ball(0.66, m["shell"], tilt)
    halo = group(tilt)
    orbit = [(1.16 * math.cos(a * math.pi / 72), 1.16 * math.sin(a * math.pi / 72), 0) for a in range(144)]
    tube(orbit, LINE, m["edge"], halo, closed=True)
    moon = ball(0.17, m["accent"], halo)

    def pose(t):
        wind = -16 * ease(span(t, 0, 0.14)) * (1 - ease(span(t, 0.14, 0.3)))
        a = math.radians(-52 + wind + 360 * out(span(t, 0.12, 0.96)))
        moon.location = (1.16 * math.cos(a), 1.16 * math.sin(a), 0)
        turn(halo, x=16 * ring(t, 0.14, 1.5, 3.6), y=-12 * ring(t, 0.14, 1.75, 3.6))
        dip = ease(span(t, 0, 0.14)) * (1 - ease(span(t, 0.14, 0.26)))
        world.scale = [1 - 0.07 * dip + 0.07 * ring(t, 0.18, 1.5, 4.4)] * 3
    return pose, 0.92


def mailbox(root, m):
    body = group(root, (0, 0, -0.06))
    panel(slab(2.04, 1.46, 0.30), 0.14, m, body)
    flap = group(body, (0, -0.15, 0.66))
    line([(-0.88, -0.06), (0, -0.74), (0.88, -0.06)], m["edge"], flap)
    seal = ball(0.155, m["accent"], flap, (0, -0.03, -0.74))

    def pose(t):
        lift = ease(span(t, 0.06, 0.30)) * (1 - ease(span(t, 0.40, 0.62)))
        turn(flap, x=-128 * lift - 9 * abs(ring(t, 0.62, 1.0, 4.0)))
        seal.scale = [1 + 0.35 * ring(t, 0.62, 1.5, 4.0)] * 3
        dip = ease(span(t, 0, 0.12)) * (1 - ease(span(t, 0.12, 0.3)))
        body.location.z = -0.06 - 0.10 * dip + 0.08 * ring(t, 0.2, 1.5, 4.0)
        turn(body, x=8 * ring(t, 0.6, 1.25, 4.0), z=10 * ring(t, 0.16, 1.5, 4.0))
    return pose, 0.92


def prs(root, m):
    rig = group(root)
    x, top, low, r = 0.62, 0.78, -0.78, 0.25
    bend = [(x, top - r)] + arc(x - 0.5, 0.0, 0.5, 0, -90, 20) + [(-x, -0.5)]
    line([(-x, low + r), (-x, top - r)], m["edge"], rig)
    line(bend, m["edge"], rig)
    circle(r, m["edge"], rig, (-x, 0, top))
    tip = circle(r, m["edge"], rig, (x, 0, top))
    trunk = group(rig, (-x, 0, low))
    circle(r, m["edge"], trunk)
    core = ball(0.13, m["accent"], trunk)
    runner = ball(0.15, m["accent"], rig)
    path = [Vector((px, -0.06, pz)) for px, pz in [(x, top)] + bend + [(-x, low)]]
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
        runner.scale = [max(0.001, ease(span(t, 0.0, 0.12)) * (1 - ease(span(t, 0.44, 0.52))))] * 3
        s = 1 + 0.18 * ring(t, 0.08, 1.5, 4.0)
        tip.scale = (s, 1, s)
        trunk.scale = [1 + 0.42 * ring(t, 0.44, 1.75, 4.0)] * 3
        core.scale = [1 - 0.5 * ease(span(t, 0.06, 0.2)) * (1 - ease(span(t, 0.42, 0.5)))] * 3
        sent = ease(span(t, 0, 0.12)) * (1 - ease(span(t, 0.12, 0.3)))
        turn(rig, z=-10 * sent + 16 * ring(t, 0.44, 1.25, 4.2))
    return pose, 0.86


def work(root, m):
    base = group(root, (0, 0, -0.18))
    panel(slab(2.04, 1.36, 0.32), 0.20, m, base)
    handle = [(-0.40, 0)] + arc(-0.22, 0.14, 0.18, 180, 90, 10) + arc(0.22, 0.14, 0.18, 90, 0, 10) + [(0.40, 0)]
    grip = line(handle, m["edge"], base, (0, -0.02, 0.70))
    line([(-0.98, 0.06), (0.98, 0.06)], m["shell"], base, (0, -0.10, 0), radius=0.036)
    clasp = line([(0, -0.12), (0, 0.12)], m["accent"], base, (0, -0.15, 0.06), radius=0.10)

    def pose(t):
        sink = ease(span(t, 0, 0.14)) * (1 - ease(span(t, 0.14, 0.28)))
        base.location.z = -0.18 - 0.09 * sink + 0.16 * ring(t, 0.18, 1.25, 4.2)
        grip.location.z = 0.70 - 0.12 * sink + 0.12 * ring(t, 0.2, 1.75, 3.8)
        turn(clasp, y=90 * ease(span(t, 0.06, 0.22)) * (1 - spring(t, 0.40, 1.5, 4.4)))
        turn(base, x=-9 * ring(t, 0.18, 1.5, 4.0), z=12 * ring(t, 0.18, 1.5, 4.0))
    return pose, 0.92


def talk(root, m):
    rig = group(root, (0, 0, 0.02))
    head = ball(0.36, m["gold"], rig, stretch=0.32)
    line([(-0.68, 0.26)] + arc(0, 0.02, 0.68, 180, 360, 40) + [(0.68, 0.26)], m["gold"], rig, radius=0.075)
    line([(0, -0.68), (0, -1.02)], m["gold"], rig, radius=0.075)
    line([(-0.34, -1.02), (0.34, -1.02)], m["gold"], rig, radius=0.075)

    def pose(t):
        dip = ease(span(t, 0, 0.15)) * (1 - ease(span(t, 0.15, 0.3)))
        head.location.z = 0.36 - 0.10 * dip + 0.16 * ring(t, 0.18, 1.75, 4.2)
        turn(rig, y=-7 * dip + 10 * ring(t, 0.18, 1.5, 3.8), z=-14 * dip + 24 * ring(t, 0.18, 1.5, 3.8))
    return pose, 0.92


ICONS = dict(photo=photo, type=type_, themes=themes, command=command, flights=flights, mailbox=mailbox, prs=prs,
             work=work, talk=talk)
LIT = ("flights-lit", "mailbox-lit", "prs-lit", "work-lit")


def lamp(name, at, size, power, color):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.size, data.color = power, size, color
    obj = add(bpy.data.objects.new(name, data), at=at)
    obj.rotation_euler = (-Vector(at)).to_track_quat("-Z", "Y").to_euler()


def studio(size):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples, scene.cycles.use_denoising = 32, True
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
    room = world.node_tree.nodes["Background"].inputs
    fade(world.node_tree, room[0], "4A4D57", "F4F5F8", -0.35, 0.75)
    room[1].default_value = 1.0
    # A soft key from the upper left, a dim fill, and two rims behind that light the edges.
    lamp("key", (-3.4, -4.6, 5.2), 2.4, 420, (1.0, 0.97, 0.92))
    lamp("fill", (5.0, -3.6, 1.2), 4.0, 90, (0.86, 0.91, 1.0))
    lamp("rim", (2.6, 4.6, 3.8), 2.4, 620, (1.0, 0.95, 0.88))
    lamp("rim2", (-4.0, 3.6, 1.6), 2.0, 300, (0.84, 0.90, 1.0))
    lens = bpy.data.cameras.new("lens")
    lens.type, lens.ortho_scale = "ORTHO", 3.0
    at = Vector((0, -9, 9 * math.tan(math.radians(12))))
    eye = add(bpy.data.objects.new("eye", lens), at=at)
    eye.rotation_euler = (-at).to_track_quat("-Z", "Y").to_euler()
    scene.camera = eye
    return scene


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--only", default=",".join([*ICONS, *LIT]))
    parser.add_argument("--frames", default="")
    parser.add_argument("--size", type=int, default=320)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    frames = [int(f) for f in args.frames.split(",")] if args.frames else range(FRAMES)
    for name in args.only.split(","):
        scene = studio(args.size)
        root, m = group(), palette()
        pose, scale = ICONS[name.removesuffix("-lit")](root, m)
        root.scale = [scale] * 3
        turn(root, z=-20)
        for f in frames:
            t = f / (FRAMES - 1)
            pose(t)
            # A lit icon holds its gold. Any other turns gold only while it moves.
            warm(m["accent"], 1 if name in LIT else ease(span(t, 0.06, 0.24)) * (1 - ease(span(t, 0.55, 0.95))))
            scene.render.filepath = str((args.out / name / f"{f:03d}.png").resolve())
            bpy.ops.render.render(write_still=True)


main()
