"""Ten sculpted Devs forms: three clockwork instruments and seven Core Rook sculptures.

Each form is a solid model sampled to 640 grains. Its frame stays anchored, one working part moves, and light runs
along the rest. scripts/particles/src/sculpted.rs draws the same grains from the same seeds with the same motion, so
change the two together.

register() is devs_pack's one line: it adds the forms and answers eval_targets for them. A record starts with the
grain's place on screen at rest (x, y, z in px), which the grain order uses. Run this file for its own check:

    scripts/capped /usr/bin/python desktop/icons_sculpted.py
"""

from __future__ import annotations

import base64
import math
import struct
import zlib

GRAINS = 640
TAU = 2.0 * math.pi
EYE = 340.0   # The eye's distance, px.
REACH = 52.0  # One unit of depth, px.
KEY = (-0.46, 0.58, 0.672)  # The key light, from the upper left and in front.
sin, cos, exp, floor, sqrt = math.sin, math.cos, math.exp, math.floor, math.sqrt


def _sat(x):
    return 0.0 if x < 0.0 else 1.0 if x > 1.0 else x


def _mix(a, b, t):
    return a + (b - a) * t


def _smooth(x, a, b):
    x = _sat((x - a) / (b - a))
    return x * x * (3.0 - 2.0 * x)


def _ramp(x, a, b):
    x = _sat((x - a) / (b - a))
    return x * x * x * (10.0 + x * (6.0 * x - 15.0))


def _fract(x):
    return x - floor(x)


def _bell(x, width):
    x /= width
    return exp(-x * x)


def _lap(a, b):
    """The shortest signed distance between two places on a lap of length 1."""
    d = _fract(a - b)
    return d - 1.0 if d > 0.5 else d


def _crest(at, head, width):
    """A round highlight on a lap."""
    return _bell(_lap(at, head), width)


def _comet(at, head, tail):
    """A highlight on a lap with a crisp front and a long tail."""
    behind = _lap(head, at)
    return exp(-behind / tail) if behind >= 0.0 else _bell(behind, 0.02)


def _wake(gap, front, tail):
    """Light on a line that fades behind its front. gap is how far the front is past the place."""
    return exp(-gap / tail) if gap >= 0.0 else _bell(gap, front)


def _noise(i):
    i = ((i ^ (i >> 16)) * 0x7FEB352D) & 0xFFFFFFFF
    i = ((i ^ (i >> 15)) * 0x846CA68B) & 0xFFFFFFFF
    return (i ^ (i >> 16)) / 4294967296.0


def _turner(axis, angle, pivot=(0.0, 0.0, 0.0)):
    """A right-handed turn about a unit axis through pivot: functions for a place and for a normal."""
    (ax, ay, az), (cx, cy, cz), s, c = axis, pivot, sin(angle), cos(angle)
    k = 1.0 - c
    xx, xy, xz = c + ax * ax * k, ax * ay * k - az * s, ax * az * k + ay * s
    yx, yy, yz = ay * ax * k + az * s, c + ay * ay * k, ay * az * k - ax * s
    zx, zy, zz = az * ax * k - ay * s, az * ay * k + ax * s, c + az * az * k

    def normal(p):
        x, y, z = p
        return xx * x + xy * y + xz * z, yx * x + yy * y + yz * z, zx * x + zy * y + zz * z

    def place(p):
        x, y, z = p[0] - cx, p[1] - cy, p[2] - cz
        return (xx * x + xy * y + xz * z + cx, yx * x + yy * y + yz * z + cy, zx * x + zy * y + zz * z + cz)
    return place, normal


def _shift(p, way, by):
    return p[0] + way[0] * by, p[1] + way[1] * by, p[2] + way[2] * by


def _dist(p, q):
    return math.dist(p, q)


# ---------------------------------------------------------------------------
# Motion. Each form's frame(t) returns a function that takes a grain's (part, body, k, aux, place, normal, h1, h2) and
# answers (gain, place, normal, seen). A place of None means the grain holds still and only its light changes. k counts
# the grains of one body, h1 and h2 are the grain's own fixed chances, and seen fades a grain that travels.
# ---------------------------------------------------------------------------

WAIST, SAND_TOP, SAND_PEAK, SAND_FLOOR, STREAM = 0.0, 0.4017, -0.3846, -0.7991, 0.0278
FALLING = 74       # Grains that fall. The rest of the sand stands in the piles.
SAND_LAP = 2.9     # Seconds for one grain's fall, with its unseen way back.
SAND_NORMAL = (-0.3, 0.45, 0.84)


def _timer(t):
    """Sand falls through the neck without a break. The plates, pillars and glass never move."""
    arrive = max(0.0, 1.0 - t)
    sweep, late = 1.2 * _fract(0.19 * t) - 0.1, 1.2 * _fract(0.19 * t + 0.4) - 0.1

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.66 + 0.60 * _crest(aux, 0.10 * t, 0.08), None, None, 1.0
        if part == 1:
            return 0.64 + 0.45 * _bell(aux - late, 0.09), None, None, 1.0
        if part == 2:
            return 0.46 + 0.75 * _bell(aux - sweep, 0.08) * _smooth(-p[0], -0.1, 0.35), None, None, 1.0
        if body == 1:
            shiver = 0.006 * sin(3.0 * t + 9.0 * h1)
            return 0.90, (p[0] + shiver, p[1] - 0.5 * abs(shiver), p[2]), n, 1.0
        # The grains share the fall evenly, so the stream has no gap. Each waits unseen at the top before it falls.
        life = max(0.0, (_fract((k + 0.5) / FALLING + t / SAND_LAP) - 0.10) / 0.90)
        spread = sqrt(h2)
        if life < 0.34:
            q = (life / 0.34) ** 1.9
            r = _mix(0.34 * spread, STREAM * spread, _smooth(q, 0.0, 0.85))
            y = _mix(SAND_TOP - 0.03 - 0.075 * (1.0 - spread), WAIST, q)
            glow = _mix(0.95, 1.60, _smooth(life, 0.24, 0.34))
        elif life < 0.66:
            q = (life - 0.34) / 0.32
            r, y, glow = STREAM * spread, _mix(WAIST, SAND_PEAK, q * (0.55 + 0.45 * q)), 1.60
        else:
            q = _smooth(life, 0.66, 1.0)
            r = _mix(STREAM * spread, 0.40 * spread, q)
            y = _mix(SAND_PEAK, SAND_FLOOR + 0.05, q * spread) + 0.04 * sin(0.5 * TAU * q)
            glow = _mix(1.60, 0.85, q)
        seen = _smooth(life, 0.0, 0.15) * (1.0 - _smooth(life, 0.86, 1.0))
        return (glow, (r * cos(TAU * h1), y, r * sin(TAU * h1)), SAND_NORMAL, seen + (1.0 - seen) * arrive)
    return draw


LENS_CENTER, LENS_AXIS = (-0.2978, 0.3663, 0.0238), (-0.6242, -0.3119, 0.7163)
RETICLE = 0.2672 / 0.4382


def _search(t):
    """Focus waves open across the crystal, a glint rounds the reticle, and light slides round the still barrel."""
    waves = [(1.25 * u, k * _smooth(u, 0.0, 0.16) * (1.0 - _smooth(u, 0.80, 1.0)))
             for u, k in ((_fract(0.48 * t), 1.0), (_fract(0.48 * t + 0.5), 0.75))]
    grip = 1.3 * _fract(0.26 * t) - 0.15

    def draw(part, body, k, aux, p, n, h1, h2):
        x, y, z = p[0] - LENS_CENTER[0], p[1] - LENS_CENTER[1], p[2] - LENS_CENTER[2]
        if part == 1:
            around = math.atan2(x, y)
            # The caustic is not quite round, as light through a hand-held lens never is.
            q = aux * (1.0 + 0.07 * sin(2.0 * around + 0.9 * t))
            wave = sum(level * _bell(q - at, 0.10) for at, level in waves)
            reticle = _bell(aux - RETICLE, 0.06) * (0.35 + 0.75 * _crest(around / TAU, 0.17 * t, 0.10))
            return 0.50 + 1.35 * wave + reticle + 0.30 * _bell(q, 0.16), _shift(p, LENS_AXIS, 0.035 * wave), n, 1.0
        if part == 0:
            at = aux + 0.06 * (x * LENS_AXIS[0] + y * LENS_AXIS[1] + z * LENS_AXIS[2])
            return 0.60 + 0.95 * _crest(at, 0.13 * t, 0.06) + 0.55 * _crest(at, 0.5 - 0.10 * t, 0.085), None, None, 1.0
        return 0.64 + 0.80 * _bell(aux - grip, 0.10) + 0.10 * h1, None, None, 1.0
    return draw


WHEEL, PALLET = (0.0, -0.422391, -0.012295), (0.0, 0.389084, -0.012295)
WHEEL_INNER, WHEEL_OUTER = 0.121, 0.573772  # The wheel's own reach from its arbor.
BEATS = 1.25     # Beats a second.
IMPULSE = 0.42   # The share of a beat in which the wheel and the fork move.
FRONT = (0.0, 0.0, 1.0)


def _beat(phase):
    """Whole beats, moving only during the impulse of each one, with a small recoil after it."""
    f = _fract(phase)
    after = max(0.0, f - IMPULSE)
    return floor(phase) + _ramp(f, 0.0, IMPULSE) - 0.05 * sin(20.0 * after) * exp(-9.0 * after)


def _wheel_angle(phase):
    return -TAU / 20.0 * _beat(phase)  # Ten teeth, and one beat lets half a tooth past.


def _fork_angle(phase):
    side = 1.0 if floor(phase) % 2 == 0 else -1.0
    return 0.115 * side * (1.0 - 2.0 * (_beat(phase) - floor(phase)))


def _escapement(t):
    """The wheel steps half a tooth on each beat, and the fork rocks over with it."""
    ticks = BEATS * t
    glint = _bell(_fract(ticks) - 0.5 * IMPULSE, 0.18)
    hub, hub_n = _turner(FRONT, _wheel_angle(ticks), WHEEL)
    arbor, arbor_n = _turner(FRONT, _fork_angle(ticks), PALLET)

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.62 + 0.70 * _crest(aux, 0.09 * t, 0.06) + 0.42 * _crest(aux, 0.4 - 0.07 * t, 0.08), None, None, 1.0
        if part == 1:
            # The rim takes up each step a little after the hub.
            lane = (math.hypot(p[0] - WHEEL[0], p[1] - WHEEL[1]) - WHEEL_INNER) / (WHEEL_OUTER - WHEEL_INNER)
            place, normal = _turner(FRONT, _wheel_angle(ticks - 0.03 * lane), WHEEL)
            q = place(p)
            near = _bell(_dist(q, PALLET) - 0.42, 0.20) * _smooth(q[1], -0.2, 0.05)
            return 0.76 + 0.90 * near * glint, q, normal(n), 1.0
        if part == 2:
            place, normal = _turner(FRONT, _fork_angle(ticks - 0.02 * aux), PALLET)
            return 0.88 + 0.55 * glint * (1.0 - aux), place(p), normal(n), 1.0
        if body == 1:
            return 1.0 + 0.70 * glint, arbor(p), arbor_n(n), 1.0
        return 1.05 + 0.80 * glint, hub(p), hub_n(n), 1.0
    return draw


TESS_CENTER, TESS_AXIS = (0.0, 0.0, -0.102564), (0.0, 1.0, 0.0)
# The inner cube's corner at the inner end of each strut.
STRUT_INNER = ((0.472454, 0.389744, 0.181315), (0.283879, 0.389744, -0.575018), (0.472454, -0.389744, 0.181315),
               (0.283879, -0.389744, -0.575018), (-0.283879, 0.389744, 0.36989), (-0.472454, 0.389744, -0.386443),
               (-0.283879, -0.389744, 0.36989), (-0.472454, -0.389744, -0.386443))


def _tesseract(t):
    """The inner cube turns inside the outer one, and light runs out along the struts that join them."""
    # It swings one smooth way for six seconds and back, so the struts never wind up.
    place, normal = _turner(TESS_AXIS, -0.87 * cos(TAU * t / 12.0), TESS_CENTER)
    moved = [tuple(a - b for a, b in zip(place(c), c)) for c in STRUT_INNER]
    pulse = _fract(0.38 * t)
    arrive, leave = 0.35 * _bell(pulse - 0.86, 0.09), 0.50 * _bell(pulse - 0.04, 0.08)

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.70 + 0.65 * _crest(aux, 0.21 * t, 0.08) + arrive, None, None, 1.0
        if part == 1:
            return 0.95 + 0.75 * _crest(aux, 0.36 * t, 0.10) + leave, place(p), normal(n), 1.0
        # The inner end follows its corner and the outer end stays put, so a strut is always straight.
        gain = 0.78 + 1.45 * _bell(aux - (1.3 * pulse - 0.15), 0.12)
        return gain, _shift(p, moved[body], 1.0 - aux), n, 1.0
    return draw


LEDGER, RISE = (-0.0770, -0.0938, 0.1624), (0.0, 0.8746, 0.4848)
CRYSTALS = ((-0.5496, 0.4009, 0.1510), (-0.3222, 0.5363, 0.3473), (-0.0657, 0.6651, 0.5554),
            (0.1956, 0.4659, 0.5843), (0.4278, 0.2383, 0.5820))


def _memory(t):
    """Five memories turn and float over the open ledger, and light spreads across the page beneath them."""
    turns = []
    for c, centre in enumerate(CRYSTALS):
        phase = 1.25 * c
        turns.append((*_turner(RISE, (1.0 if c % 2 == 0 else -1.0) * 0.85 * t + phase, centre),
                      0.034 * sin(1.3 * t - phase), 1.05 + 0.55 * max(0.0, sin(1.5 * t - phase))))
    beat = _fract(t / 2.4)
    ring = 0.95 * _smooth(beat, 0.0, 0.12) * (1.0 - 0.5 * beat) * (1.0 - _smooth(beat, 0.82, 1.0))

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.64 + 0.80 * _crest(aux, 0.13 * t, 0.06) + 0.50 * _crest(aux, 0.5 + 0.13 * t, 0.06), None, None, 1.0
        if part == 1:
            return 0.70 + ring * _bell(_dist(p, LEDGER) - 0.95 * beat, 0.10), None, None, 1.0
        place, normal, lift, gain = turns[body]
        return gain, _shift(place(p), RISE, lift), normal(n), 1.0
    return draw


def _bash(t):
    """The cursor pulses to a steady beat, and the prompt scans toward its point."""
    f = _fract(t / 1.06)
    cursor = 0.36 + 1.30 * _smooth(f, 0.0, 0.10) * (1.0 - _smooth(f, 0.52, 0.66))

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.62 + 0.80 * (_comet(aux, 0.17 * t, 0.07) + _comet(aux, 0.17 * t + 0.5, 0.07)), None, None, 1.0
        if part == 1:
            to_point = 1.0 - abs(2.0 * aux - 1.0)
            return 0.92 + 0.95 * _wake(1.5 * f - to_point - 0.1, 0.08, 0.20), None, None, 1.0
        return cursor, None, None, 1.0
    return draw


FORGE_RISE, KEYSTONE, SLOT = (0.0, 0.8480, 0.5299), (0.0671, 0.5455, 0.5019), (0.0671, -0.1259, 0.0824)
KEYSTONE_DROP, FORGE_LAP = 0.5096, 4.0


def _build(t):
    """The keystone turns half way, comes down and seats, and the forge lights from the slot outward."""
    f = _fract(t / FORGE_LAP)
    # It ends each half turn above the slot, because it fits only at whole half turns.
    turn = 0.5 * TAU * (floor(t / FORGE_LAP) + _ramp(f, 0.0, 0.30))
    down = _ramp(f, 0.26, 0.50) - _ramp(f, 0.72, 0.96)
    flash = _smooth(f, 0.45, 0.50) * exp(-6.0 * max(0.0, f - 0.49))
    place, normal = _turner(FORGE_RISE, turn, KEYSTONE)

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 2:
            return 1.12 + 0.70 * flash, _shift(place(p), FORGE_RISE, -KEYSTONE_DROP * down), normal(n), 1.0
        spread = flash * _bell(_dist(p, SLOT) - 2.4 * (f - 0.49), 0.32)
        return 0.68 + 0.45 * _crest(aux, 0.30 * t, 0.10) + 1.25 * spread + 0.20 * flash, None, None, 1.0
    return draw


PANE_NORMAL = (-0.4384, -0.4220, 0.7936)


def _windows(t):
    """Focus moves from pane to pane. The focused pane steps forward a little and light runs round its rim."""
    # Front, middle, rear, then front again.
    focus = [1.0 - _smooth(abs(3.0 * _lap(t / 4.2, (2 - pane) / 3.0)), 0.34, 0.66) for pane in range(3)]

    def draw(part, body, k, aux, p, n, h1, h2):
        own = focus[part]
        rim = _comet(aux, 0.55 * t, 0.11) + _comet(aux, 0.55 * t + 0.5, 0.11)
        return 0.58 + own * (0.40 + 1.10 * rim), _shift(p, PANE_NORMAL, 0.036 * own), n, 1.0
    return draw


DISH_AXES = ((0.2435, 0.1417, 0.9595), (-0.6958, 0.3372, 0.6342))
EMITTERS = ((-0.4448, 0.5180, -0.0896), (0.3543, 0.0818, 0.6364))


def _remote(t):
    """Packets cross the arch both ways, each dish flares as one lands, and its jewel spins."""
    out, back = 1.3 * _fract(t / 1.5) - 0.15, 1.3 * _fract(t / 1.5 + 0.5) - 0.15
    land = [0.85 * _bell(back - 1.02, 0.13), 0.85 * _bell(out - 1.02, 0.13)]  # Out lands on the right dish.
    jewels = [_turner(DISH_AXES[c], (1.0, -1.0)[c] * 1.5 * t, EMITTERS[c]) for c in range(2)]

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.66 + land[body] * aux + 0.30 * _crest(aux, 0.4 * t, 0.10), None, None, 1.0
        if part == 1:
            return 0.60 + 1.50 * (_wake(out - aux, 0.035, 0.09) + _wake(back - (1.0 - aux), 0.035, 0.09)), None, None, 1.0
        place, normal = jewels[body]
        return 1.20 + 0.90 * land[body], place(p), normal(n), 1.0
    return draw


FLAP_HINGE, FLAP_AXIS = (-0.0084, 0.4813, 0.2037), (0.8988, -0.2192, 0.3796)


def _message(t):
    """The flap lifts and settles, the seal rides on it, and light runs round the envelope."""
    lift = 0.5 - 0.5 * cos(1.7 * t)
    place, normal = _turner(FLAP_AXIS, -0.1746 * lift, FLAP_HINGE)  # A negative turn opens the flap.
    down = 1.5 * _fract(t / 3.7) - 0.25

    def draw(part, body, k, aux, p, n, h1, h2):
        if part == 0:
            return 0.68 + 0.90 * _comet(aux, 0.20 * t, 0.10), None, None, 1.0
        if part == 1:
            return 0.82 + 0.75 * _bell(aux - down, 0.14), place(p), normal(n), 1.0
        return 1.15 + 0.50 * lift + 0.60 * _crest(aux, 0.30 * t, 0.09), place(p), normal(n), 1.0
    return draw


FRAMES = {"timer_cw": _timer, "search_cw": _search, "escapement": _escapement, "tesseract": _tesseract,
          "memory_v2": _memory, "bash_v2": _bash, "build_v2": _build, "windows_v2": _windows, "remote_v2": _remote,
          "message_v2": _message}
NAMES = tuple(FRAMES)

# Generated seeds, the same tables as sculpted_meshes.rs. Do not edit by hand.
_MESHES = {
    "timer_cw": (((0.980067, 0.000000, 0.198669), (0.035568, 0.983844, -0.175461), (-0.195460, 0.179030, 0.964232)),
        (0.000613, 0.067678), 47.403573, (-36.761859, 40.698854),
        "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"
        "gwfb+uM3vsRai8WqL1oN37Ais2lMru2BqKcnl+43FrwfGOzvcZh95tq+zGFS6m3NF1fje27bD7dmFwnXvZYk5d9F9vTart+6/HLS/2i2FzKp"
        "UvY3zXdL519OSqNK9bthVUbdyCN37aPTL1F3fZqR2W9Z9srdL8Kuq9046Qd9ffb2qHlcaKwTKit6qwSf3SrMkndMe1mF9mPPGncxm1b3xaBx"
        "bIB/4oOwsEh82xaev/p1i9SJXpW4PWpTFd9wfaRodH1SBDGHU9M2JiUmJqQmbzmYsmVJ8srY5OS0nRkHNqckJx+NTduQsGVDSmpWWiqsTF25"
        "c8vW5M37DqRGpiWmLktJ3ZoCsHfxitW7AKIhbi/sClxxaXPksLSDsyFo0b6t0fOTT8HJhVsSo+LGJ8C23dnbYg6FwvVTsati1x9clJ6zdfbc"
        "HeFzdu+7tH5b3Ma42NPr12zZFrV/5dz4hNORG3ZPGXzk2K6lqXuSj2efX7J52fq1y06lbT+0IiI+bdbOjDVwYPVuWL5vW/zmxelL8/6Kj12y"
        "JSkiql5z7pKul9z75eNrrbfsGs0+E0/t6z//fdmRsg8/Tnr63ovMepwJpT4zr5ZObNx7Jiw6j2GIJiEzEkpXyXUjThX43lPtGUY7emmkFzPs"
        "q5PUqcpHMu+r07m388+65B3/WPoz5FuPPdtrm65Tg092aB7DqbQ5O7zI6u8hN0YUsLNhFMWjGAQ/2ym1UyKdjsza/9glG2z614rOTve1fRJD"
        "hgqnkPeiky9l4at3Ej2fXztxYrpEueico9xnzb+fsn+T9f87vPtfY/e/QmpKJ/+S/aMA/yr/xu1/q2ZK6jAk9v6QklKQ+mxIap8g2nXDmJv8"
        "Xq9S8vuXoeFPNQWp0/yMrv5vbrimdul1lfHm6dOU4DvufyS2o93ezPrle/n77OIfZX7tTv2Ew0qvWfHlDn5vyqvImltPqL1LLk8dYjua/cby"
        "1swZYxqaanq4T7NsuNs/sL/2xscvvNQnn/qmjn3m1MR900M43d3x0Rt5Y2Ufl5+2jKmcQu6zwo/SiU+DOP16Kv78pJR/dSWGX/UKUN8p9Oov"
        "TQ0wB3ADuEncKyEFwQFFAUEpjwJSs96XB2RNLwmamUT6X74z63Yo1z8gaWPSvfKAO1nT/YMDZyUF3Am4nHR15qxyU1JSSFaY//TkOf9oyb/0"
        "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"
        "Fg=="),
    "search_cw": (((0.980067, 0.000000, 0.198669), (0.035568, 0.983844, -0.175461), (-0.195460, 0.179030, 0.964232)),
        (-0.089535, 0.005306), 44.151087, (-15.001322, 30.902725),
        "eNrt1XdQVMu6KPDunjxr8jAz5IygIoIIKEEUEQNKUkGCCGJCREVBERQzRkRFxchWMSsibsCIOW0V3BgQkZwzM4TJM+vBOee+qvf+fbfee/fW"
        "+VWtXt/q6rW6uvurb6XVYOBT/6uu681ieVm9VHO2y0JxpkZVt63/pcYY+LW8qL2vSu6z6YsFJ9tPDB2sbVFdbV/TyMKt8Sk1cmlkk2rQpcao"
        "1h9U1G3q0W9TtvQPWNX9rW5RurQtanTVbBGnS152lHdXKPOki2vCtG/wdHU0MK/drV3U6yT3rfk9sKKZLG/GZ4Hnir3i6w1VTU2KtI4t9dFg"
        "Xu8tybfBMNy4Z1fvCU1gbbIiQ36q6W1jaJ2++k1dsbqyHQ7e7/dqc5ON0cwZOlELG8KV37uyJCma3L6fDbYtV1sltV8765TdKnNZaT2tfmJH"
        "mOqx+kStqyayJVHTVGvaadkzp3a0tF1c0FgxsLy2sI02lCc/pUkTuypP9k6pf6hIbVpZO7pb3rKqOa0+vk+jXq52HKiS+fWvbYhT7mnplle1"
        "5TR69cZpZvffGtBvXtFBb9KqRJq0nmSZb6dGVSfFWi92/al80ne18Z4kplnW+L6Nq5k/pB7q6uO25DddV29vYnVkdWU0xrfeVIdqtmtw2QfF"
        "UOtxqMB0xHL1C+rXgTXiTGJau69UrXGlNLdsGCzUfO0tJrBpNWgaA+sw7XVRpqCezrE9jqT7tFFdgeofSkviBopV/2+xieIBzUU9hRogd23b"
        "KwkkLumP6VrSuwnmacoRk/mlZTXZT0OXZ6glKBe/L/UjN8kioEvXIJ6geUn91LGlqxJMRZ/g6t6/B7p6RtE/tui1v+/v63OTGmLyNjcVYSB7"
        "KBac11yR8wZ9tDY9gf26XakUMu0h/gbZaGtgGTm13bj1p7Kgw6TnUXds1/WeCPIf+I/BJ20FGhvtGvQdnyHPbrKFsqELKJESybAjWRI7aZHE"
        "EoUQHKLdoOxri5V8xMuhi+Sk0rvrlTy5G5duVNI7fvevEzco+FJFx5mB4I64vmvyuT3GstHKEkWT5KfCode2N2QwZMiw634HpwPvuijJ7sS6"
        "H3c49O3oeCe/J1b3kgZw6T2Z6aBoYFTPGLlQajY0VW4msekVSNMHi7pRxxqlsyKhU1e5oMtJye4f6D3dqZUdlHhL2vvuDBR1y8QTpHf6zLv2"
        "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"
        "T4f6mJcaj7L6by9dAuoP/Q+1kyBJ"),
    "escapement": (((0.898794, -0.438371, 0.000000), (0.269888, 0.553353, 0.788011), (-0.345441, -0.708259, 0.615661)),
        (0.059641, 0.179043), 50.588460, (-49.032369, 48.631896),
        "eNrteXlcU1e39lo7MxmYFJkHEWdBxLniQB2qVRFBIHFArFatxWoFW+tsW30rVq2t1loVpBrQouLUOuJYq1bFCRWQMQwGCBASMuec7xzQqr3t"
        "993v/ef+7u/eZyUna6/9rGets3M47CRb/XtUFFd18/2ClhVcDpI31ndSPFtWuLPkxnOnwOWGquKCgEEFnMITno/8acvKKlHpziLz07mBawPW"
        "VQQWLa37o1O/5pyC33zWlmpKPy64VAwBe20S0+igZv0glTOCf0hxQtnJwOkBaSUDhVvUI+rD3BZ79y3nqAJNj10/9C8odSsN8ZhT0795hWyo"
        "aoO6a8BY36tuSeU9q34sed8a62ZryFJv8GssuV46N2Chc7W+zkFeVlTSrH5Svrmkwndu6T73mJoK35iavOe+5dnu0/yz3X3LL7l/Xz6hIqZm"
        "uXuF7+XKy5WOPt4+bPy8d2iHTar0ssMeF72aatZVx9TMrXhcet+vwtfIqCRW/epBl0W5s2oVvqu9HMtVbiers913e7HKa33nlFb7fqO67Hej"
        "Yov75LIRFbc9Dj03u6k9B3Toqn5YznIu+G7w8S13KRug8nbPZhQfinoZUpybG2ZKjug68Z5ZZqPI7Ty/Ub2sQeucZh1ocnF8LLqhM0GpXms7"
        "waE1MkmQS4Q1TFAj66ENNkU5GJvm635xuCd5aFjDOyPo1DTedMzqy1FLc5wX0Q1Csfl24yq40CLmT3VM5Pxq9HMKarhqX9m0y/GmLkXb0SwQ"
        "FtfraouaKp07iCIky2119hr9Pf6Q9k9bxpsXyy5qDzo+dJ3tRJp6a105t1xPm32F50wT6p8JZbxz4tsO3xqkjtGcMkEf0xW7nyTQKQ5v6n6g"
        "D3F+Fk002w0SyWx9YcM+4U3BM/EiqpLzkz5W34iPJRX8FG2q7I6pq20ReeQwqdHMX2+hnZbofrMVGlZAP55Sd12go3I1jg19jCPIWJvesFd8"
        "nD9Ht6O5XDJeyK/vYevertAxoDa1aXzTJNuT9gO5z0Q9zFnaJP5KAa0vdbrd9LO0ppGSeQgqHfq4aVvKar0MMY13HEUCsAW7ftlc0zCikSf+"
        "wHENd6RzFTnVMsh4Sr+o6a7LFLvB0mB65GiVjeMN0uid4kV9TBZbkGOA6ZBLRJOb/mN6qGlrU4Ztu+Wcw6JGT5mqbpigo95O9+PcbOenOSAZ"
        "po8XOeA1zes2xOV1K9T80vC88VrTHu0fzbWSK1KJY75je2e9c71pqXkxP4/fWVCs+b5xuDZM9qYtkDk55Tr/YGbtbd3n+ncNq4zR5rWWO9o3"
        "ja2hMnUyrzOztQ+YjVYied1o2EC+4XEFT4VDuLH8txyqHNIli6SjGm41bTT2Nv9h8aY+pO9qrzUv0I3Su7Y8b4mznbXxJSJpV1mMLI3pNIXf"
        "S7hI1E+cKDnKYW2xudBSb11j92r20d023TYFGVYYz5gl1i22NIqi35dMkHrKkmE1sXMC+F8JfhS5wXsYyuliZW0B8eLN5vcVsFZnZ63Ftogu"
        "FhWLHpn2WK5Zt9rBwV38UAytWKff3zKanMIA3UD6AjeASmgqg8+57ahyOAFnoB73UM1WKXcLtKOGYj22o3TUBGoQXiTtqIVUTyKjJtH1uJ6q"
        "xmPgS6czfAt1C3OpdpS3bT/nY4pgGeyFvhRNt6PY7G+pQOpHxnvKSUc5diTDbYORU3Xa/WhFpPvXnUtsX4ged3zYvLNxtIOQuQv87JQQ9LkL"
        "t76Z87Xh64o97fp37uydVrtLOhmg8eLzXyoONB/33ylx6ETx71Z0bJ9YOct8q353bVLn00Eu4uZOJR7rO9e27+w8x228Y4x9Jmr8BNWrPC9X"
        "t3Ne2zzQCf0/9DwpOCFMNcdqAt2sPlk+ixqSa69wzkipDhJpiquY2uvvXDvRe6b7YYfF3C2Ga+Dg7ejn6zfWobd1e41U+4CurZarLz+vrWZt"
        "QvVK9Up12zFTPbY2XVVbvbaytlpRp6oMqLNVsvEuVR61tZVDanLqn1ReUBuqaqvv1VdXlaprq2cwCrNUV6rG1IyuadOLUOXWzK2pVq1UD1ex"
        "uc6VE9Xra95RDa2SV31U2anqTO3KKlJtqn6nLqg243lBFctJUlsYblWtoe5fdSsZ1QOcqUWqinlWfXNxXfvCOm62NUYzsqpYe60i3+pYaTAF"
        "13rYlutSS0+o1tCNcE/Ts9JDKyrmlR40zqzZZe9qfM8427pV/X3DrBpv6xl6uXZ1ucmSqVplDdW8rRpacQWfU5/RfQyzOXeqexUPLmkora0a"
        "VaqsMzW/35Soqi/8l9mleVDjbr2X+YPqrLpnJNjGVxuKjjcWWFMrj5b72cfX59Vfq/zKvFr9Xinfcsoy2n6a5lU9wRxVnHVsy46Kcv04ayPH"
        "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"),
    "tesseract": (((0.882948, 0.000000, 0.469472), (0.248782, 0.848048, -0.467891), (-0.398134, 0.529919, 0.748782)),
        (0.042024, 0.078421), 31.123308, (-44.333729, 50.721218),
        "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"),
    "memory_v2": (((1.000000, 0.000000, 0.000000), (0.000000, 1.000000, 0.000000), (0.000000, 0.000000, 1.000000)),
        (0.000000, 0.000000), 52.000000, (-20.924800, 35.495200),
        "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"
        "3jdsTEbPmMz/Ars5cAg="),
    "bash_v2": (((1.000000, 0.000000, 0.000000), (0.000000, 1.000000, 0.000000), (0.000000, 0.000000, 1.000000)),
        (0.000000, 0.000000), 52.000000, (-25.204400, 35.978800),
        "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"
        "TLFW6Ce/IImXdTT39o/y2eQ8GGAWFCg2WUy4w1rHFCZ4WvncV8CZL5rgyZU7zMVBsZx+7KUhTf1Hs1s6QpzfqLb5vLethWJtErB9F3AOG2J9"
        "DlQuE25xHRfxK7dpBxub+jfTJXp6lU2puBcy0tNdk4pFjhPmxZZ+TPTKtnWxyx2FjnznVNdL13b3JE9TeoE1wuZnP2cf5/jS6XD+5Frgjva8"
        "9iymx0EAtrYaLPmW4ZZWlkpzrvmDiIhOCb7mz/NpzevPlXAasZ9QBrIPr0E2HQQD6DUeiecr9yrXLSfX2dFx3s6yx9m+sfak18NMPEdyqVLW"
        "WXYuR81t4iPnJwvaCZPEO8XF4paSWZJbEqE03XLSwrH2tC7AAvKCYrF3sG9zrNxQnx78GQK2MFI0WLxIEiQKEgYJgvgiHxFvJSebnc3KprJJ"
        "OqZDojXZOsp63yPytHdnuo45DY5ljmt2Ym9um2LdZ8kRbRKXSI5J1OK+4i/oQfQK4WNhC1GWqLV4rTAaeBjifg732JmC4Y5MdHpypfNk40U5"
        "tgp2FCmTdpQc4ZZTG32y+cNE8bwlECDtzEmhZroi4AFP5mnmincW0zL3dBba5mGi/YJ0kX23Z55DLnYz540s3UmdTddaP0N/VG/VtzCkGw4Z"
        "tLrG+gn6a3q2oZNhnuGFwd/4wOxjSbJsttyxKK09rKut161SW2fbcls3m8g6wlzf9NLQ1jTbdMPENXcxrzM/MH/GWCTKssQUZ6xvMVtuWbvb"
        "1lie6gS6YON1w2RzC5PQ2E6v0ClMPxjk+pGm9ebTjnj7OX2GvcQaZhtl+t3exf6z7a0t2npUR9vbGOfbrlpGm6Y43LbV9vG2eo4S42mJVhws"
        "Piz6IPQVdhGk8/N82vpM5m3h3uM42WvYV1h6qh6VSBZiEPaETPqg56U7zb3Tdd/J1R3XjdP7G64bZhnrmr41N7O8t6y1draZbDvt/Rxs51Hn"
        "GJef+6q7Af2UXgIxqMYcEk/NxVR4Sp/0RHrk7iWuCc5CxyV7K3uwjbZMtQww3zEVGOsZeYYs/QjdPk4aN5pH+Vz3acS38s8Ilgp7iRTiQnG+"
        "JEP6RLpFNs63sdwoP6dYqEz0U6lmqbr6CwLuB2wN3GueY+lu9WN2f4I9wFHsOOFc6Epyn3Iv8fSl64AJzuMKMoi6RH3PGsxuwllFn/Ho3Svd"
        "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"
        "a+ihiuupr2n4dRDd8/MDM991mv9fyvxkUg=="),
    "build_v2": (((1.000000, 0.000000, 0.000000), (0.000000, 1.000000, 0.000000), (0.000000, 0.000000, 1.000000)),
        (0.000000, 0.000000), 52.000000, (-21.897200, 45.858800),
        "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"),
    "windows_v2": (((1.000000, 0.000000, 0.000000), (0.000000, 1.000000, 0.000000), (0.000000, 0.000000, 1.000000)),
        (0.000000, 0.000000), 52.000000, (-28.844400, 33.430800),
        "eNrtl3dUVNf2x/c+0/swM8zQi2DBFrGLiF0RREXsIlZsRERU7MYudowtSuw9GivWaIzGRILGbmKld5gZpveZ30Vf8gwx5vd+/7zfW+t99r13"
        "rb3uvTPfffY5e59bqtgvT3JvK9NIvnFLE3cV2QU/8vtyWZxHrC+ZQxmB9NfkKI4DsE2wZzuWOUtdw/E6CaSvZHRmHmTJOfO5ubxuArtgjOiJ"
        "uJ0kU+qSXXH3VWR48M11bQjkYCeaiTaV8YYZy+ZxFnM1vESBn/BzkbtbuqSb9IKskdwuV8keSm6Js4Tb+enc+ex4Zj96FxIEQ7w/bgusyyxr"
        "zD9Y99gOen3n+cbjhHWn9ZjZ37zQ+k+L8Mz3rO+9R55FxXtMsdGRZ0tlbZUECCpghWAp7Vf3E7I8lh7nMXTiLPEh4Wx5I3sRK9a5m1Ykv6JY"
        "w5uGhbxWzE3Ss6IrimTmKUU3coxf4XOfXSip8LmiaOJZ4fPOVHyhfaG10jzJ9MzQTX9G66dZp7Yo06qLK2MrbpQ1K91VzC5i5P6dvXK9b3fz"
        "RxVOKGKWCEr3lV0sj6zsX6WpNivXqffXtNZG6V7riw1ppvVmf2sb24iSBUVbCrPy3XPD8uLyn+X7Fi60/9lm5X/MhuRaciPzGzuG26/ZAgrf"
        "t035B/N7587L/TLXI7d9yY4iQ8E2q92sMlY7dHaGPdLmV+gq7Oo8a19akJF/OH9jwa7qaFV7HSnPNydW7FUtqhisu2e4ogkoiy1dXVTfGKZq"
        "W/FS41MjUO40TLakm5kllSVdqhJK51elm6I10/VbTYNKrtXsLO6SH15yu7yqtMYyt+pbK1Otqjigi7LeU6rKzbq04oySPdUnrOPLL1XwqsZU"
        "H1KaVTE1+zUGbZh+o6HQ2Na8wPLAGmSf47jmFMMEvEIctFjGEaaVFcHZwt1W8r+357zB3PUcDrs/6x4jip5BE5C18NAV41zhQPtG621LN/MN"
        "I8O4TJ+t66m9VWNRr1LRlGHVlyodFfPLR5drKk5UdqpmKXeq4tQlNXO0XXW39RsM/qZyU5LFab1jG+4Ich52TQckK2gx9HzGcWZHtoG9mhvO"
        "BfYTxnbacGzqUtvPW9PMfYx8/UPNQfVEZUiVv+B/a9ll1lJu6bESz3Jemb2kffnHbUjFcGGSYBGfVWooLSobxr/JfyDophMZMoy9qlZXMMun"
        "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"
        "JjqyV7cuncLatQn9pGnjBsEnjx05MGncqPh4uwsZHK5QIlPs2LppQ/qqpZ8tnDM7JXnKxJ2Z+4OCgpJS5y1ZvXFbQvykSTu/OH54n9Vi9fQN"
        "rLdvn4fnnp07d8ZdbrJTGNdtMTPkl8Q1IxtFRLcOmyn291qQuTkuVt2+mrG5alLi9LVLsKeke2aobs/M5iuORkr27D905PiJU2fOX7h89fqN"
        "W7fv/HTv/qMnvzx/9SZ/SlJyyoyZaXPnL1q8ZNnK1enrN2zavHVbQFD9ho2aNP+kZeu27cPCO1MR946K7jdg4KChw0bGj961e8+Bg0ePnzxz"
        "9sLFq9eo38v+6ecHj5/9+up1fkFJ/qtfHt27c+v65fOnKPWZ7lI3kYDHZtIJ2Cwmg06jrq4snzxlypQxEybt3L5188Z1a1YtX0IlZfbM2hTl"
        "f5G5JyAgoG9kz1FjxscOGqbw9IuNG9K378Sxoyb07NlrWI/u8QOG2Hd4pKmDmMPuhK5n6dK88prJNmUusa4a0q1l47AonlVYDemT9sa2zX1q"
        "Ezf8OSuiXVJQZWoLi+J58rXIfumLRvsmNfz62Mq57UZt3rZwR0TDiP8BUiagdg=="),
    "remote_v2": (((1.000000, 0.000000, 0.000000), (0.000000, 1.000000, 0.000000), (0.000000, 0.000000, 1.000000)),
        (0.000000, 0.000000), 52.000000, (-41.308800, 45.000800),
        "eNrt2HdQFMujL/Du3mVzzokNCigGVBQPihFF1AWzgoKCATCBCioGED3HnDEgyjFjTpjzMYFwzLpGPCbysonMZu4M+qv3XtX7496qV7/36tX9"
        "bNVWz0zvzLd7emZ69qqxv6FIP7rqc8WM8vi64fV+DdJGd+P2Jn1tp5rxluMmvYFdsaZySNUdvb9hTElgibKEU9L8o6NVbNtuS7OH2WPta+17"
        "7caSiNK2ZTfLKkuXl7JK+5Qkl6dVHKg6qb9c/c74zfTPj6iSiaUfSyeX9ay6UplX4VdxvPxImbqsqGlJ80trhs3P7lV7s3Z8naFO0XCxIbTx"
        "eWVZFdcQYAwzGfWv9Vf02fo0fYw+3CAxvTUfrDFVWfUyo7dpROO9enddUm1idWmVuGpLRW1tVG2Hml2Whor0yvVVdL3dcrEmoVZZ967uhinf"
        "9Nr01VRtCih7VuYo31Ex2VxkqbW0MfvWeNR8t9yx1JoWNoyo/Ka/2MBq4Fbn66dVHKgfbRxSW1xNqAyqfd00seGHZWBzj9pF+vSq9YbC2ghj"
        "eN2nxoEVTtM3w7OKcUZ/65WmyjqPEnrTK0P3kqa6Hw2vFRVyJBfL/KUjJBLGNiaJncap587iL2FuZh1m3+e85T4Q9xSfEcWJioVmj48ezz2u"
        "eRzyCOV15q8WzBIuoPxNfkHyIekk5RKaVCEt9Ugi2Uiryd6Mrswx7GhOPHc9f6dgDY1M5zJ2MoRMKSuHZRa/E98V54pXUEfSHrNL2G62jNOT"
        "M5Yzj7OJwxXIBN6CboJ+guGCCMEMwQHhNeEbYZNQLuovmiHaIDovesg+zyIx6+jJ9C20ztShlCf8K7z93GnsMJZAWCEcLfIV7xbHMc3MBaw0"
        "tgdnLns1Zy/vIv8uJ53bl3eXnybgi06KisXzJMlYzW/iLEm4dBNvPr+bUCRay7XzLogKxRMklZQKaiqPL7rCeMi5wjzP6SAbyDQKRlH5ghTm"
        "R+57dgdhNO0w+7goh/UbPY/J4Tzld+NYqUz2TN4bbj11C32e4oPkuGyQZAl5lXg6r4AfyLKSI9lIAZjZ9NvSTfJjTIrkvKCKOZzh4dxtD681"
        "19aYp5gn1tyzdLPcswTRd9OKGLHM69Y/mlbYpY0b6oc1VDWK66JdYkdhjdBKqs+0aVg3mN/os+l3SErKCtoHaot1sl3eku9MhhcJV4kHSZ4e"
        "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"
        "A1hvtG378uVLsTg+Pv7WrVsNDXo9g/HlCzZmDvg/PjntQO9I/L5QgRmOwcadG+/7o0ePpmMEguvX2Vml7Idq8N/+PeD/R9D/Of99Cv9N/vuK"
        "+99q+b/vP92glv+H/JfPxr/rOP8O/7nI/9WWEf7Htoqv7988KS9+9/T8lXsF2FTo9OUbdx/zf7p/O+907q/yjj2Hck/x/yfTIkcM7t11b9au"
        "Hfg7596s3Ttzjhw7i5c1mNYqMWOG9OpksDTbc7DpdcfAkDGPb16tOPb28O1n/OwHJ76bn/wJLp19nvkpK+/At30f7p3d9+DYyTfM8d9tj1tn"
        "ZcyfYQ21TY6fWY8f2r8nEy88/uvymR/llobtWzdv5P8vWmz1RiazXbegkJETpyeuSV8QF6Ht123DysWzJ48a1NP3/MlDOXv37NrRWvfpu+Iy"
        "PR5Wg6c+nXf1wWO80Lrt+Nmb9/PyCt8Wn7v85n324Sc3+Ee/7yvIrjjw1+4ssDd/y+nmF7mVN3KxPw0BcBxyj7jwYc8RpvAkABqfBy0tc2d6"
        "daAAKY/G/fLO3BQ/fv7woEGjOi+MV8YGRLXY3db7j5rMCfM3pe89ffXRnY/f9a+oXB4tpNuOi5qjq38/0mNnNPAa9azozrnDOQM2l1UsPeNO"
        "2/F6481FitW+1/qiTrKhIP9wXNnF+ntPP9tXfVy8WXc6aXlmz3XmGxeeTkhsMO2dlPF810nrnKjB+iJ1+ImcwtqWQ+1nfFmS9deG9dP6Ll90"
        "7EFZbC7h+EvG+ZXzt719fnGW37eiVSmZuv6Tt/Tae/nAzuT9HwJH/75g3Oqpa1KbHmVuf9iYkSEIXZ6R0fhw65LB3IyMlZiMjPr7W0OPRYZv"
        "js8+ZvmQu7Hx88mtm499rKsvPrF1w5G3ZqzahiPvLRmYLqFj58VM/Q9tP9DL"),
    "message_v2": (((1.000000, 0.000000, 0.000000), (0.000000, 1.000000, 0.000000), (0.000000, 0.000000, 1.000000)),
        (0.000000, 0.000000), 52.000000, (-28.355600, 28.662400),
        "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"
        "7Nbly44B7du2ad3Ky8OttLjgXf7rP188e/r40YN7d29ev5Z1+dL5c2dP//rLifQjh/bvi509Z+6CRfFLlyesWrN+w8akzT9s3Z6Suqu6tk6p"
        "1uoMFhsgjcXh8oVSmcLNw8vH9wu/dh0COnXpFhjUs3doeORX/QYMHDJs+MjRY8dNmBgzxUEhFQv4bBaD+qnHYjTo1Mr6uurKsrKy8vLyiorK"
        "yqrqmtq6Rs3Onbt2U4vmtLS9e/c2fXdUUtwosVOp/zw6zo2Lm51fULxk2UpXl917BVkrHOzfPWFoOAsNfz4+l7T95vrTSar0u0DPEnfW+4Ud"
        "7y9dv6J7itfPeocFI7mLkteN+/OXhmVDpUk5mYsZ1tqsf/c5ixw8/Lv2ioz+ZvLMBcu+27brp2MXsm8/zCuuarTpGwpfP8u5lZWRvn/nltVL"
        "5s2YNLZ/eHCX9r4KAdOkrn338vG9a5d+PpS2Y/PKRXFTx4/8KjSwo5+XlEuaHiYL/NzFCXGTxmR8FbI8pFvivIj2o88deL11c5tpQzZ0CIzt"
        "OcLT0/P44SWTQgZHpbV51+OWq2/rsNZXOk1zTuh+Y+IGnzXL504fP7xfOLKkLr7+PUJWLZgxamCfG3dzX1c0mOxhfYeOmT5vxZprl08e3btj"
        "07qQoIDWrjIW2gx1pfnP79+8fuX0sf0pSevXbdl14tzV0KD23go21Vhd8OL+jTDK2iZN3Qy78QHcsMeN8HxzvOrCw9HLH3bbra2aT1+UvNa/"
        "m6fqSeKPJzdHTjt+x/RfoCLAvw=="),
}
# End of the generated seeds.


# ---------------------------------------------------------------------------
# Light and the registry
# ---------------------------------------------------------------------------

def _lit(mesh, p, n, rim):
    """A grain's place on screen in px, y down, its depth from -1 to 1, and its light before any gain."""
    (right, up, toward), (cx, cy), scale, (far, near), _ = mesh
    x, y, z = p
    depth = (toward[0] * x + toward[1] * y + toward[2] * z) * scale
    k = EYE / (EYE - depth) * scale
    sx = (right[0] * x + right[1] * y + right[2] * z - cx) * k
    sy = -(up[0] * x + up[1] * y + up[2] * z + cy) * k
    x, y, z = n
    nx = right[0] * x + right[1] * y + right[2] * z
    ny = up[0] * x + up[1] * y + up[2] * z
    nz = toward[0] * x + toward[1] * y + toward[2] * z
    key = max(0.0, nx * KEY[0] + ny * KEY[1] + nz * KEY[2])
    face = (0.16 + 0.38 * key + rim * rim * (0.34 + 0.42 * key)) * (0.35 + 0.65 * _smooth(nz, -0.45, 0.25))
    back = max(0.0, 1.0 - abs(nz)) ** 2 * max(0.0, 0.78 * nx - 0.62 * ny)  # A rim light from the lower right.
    front = _smooth(depth, far, near)
    light = face * _mix(0.45, 1.0, front) + 0.16 * back * _mix(0.35, 1.0, front)
    depth /= REACH
    return sx, sy, -1.0 if depth < -1.0 else 1.0 if depth > 1.0 else depth, light


def _glow(power):
    """Light in the Devs range: shadows keep a warm 0.30, and highlights ease toward 1.38 and never clip."""
    return 0.30 + 1.08 * (1.0 - exp(-1.45 * power))


def _build_points(name):
    mesh = _MESHES[name]
    data = zlib.decompress(base64.b64decode(mesh[4]))
    n = GRAINS
    px, py, pz, slot = (struct.unpack_from(f"<{n}h", data, 2 * n * c) for c in range(4))
    nx, ny, nz = (struct.unpack_from(f"<{n}b", data, n * (8 + c)) for c in range(3))
    part, body, crease, aux = (data[n * (11 + c):n * (12 + c)] for c in range(4))
    points, counts = [None] * n, {}
    for i in range(n):
        size = sqrt(nx[i] ** 2 + ny[i] ** 2 + nz[i] ** 2) or 1.0
        p = (px[i] / 10000.0, py[i] / 10000.0, pz[i] / 10000.0)
        q = (nx[i] / size, ny[i] / size, nz[i] / size)
        rim = crease[i] / 255.0
        k = counts[part[i], body[i]] = counts.get((part[i], body[i]), -1) + 1
        sx, sy, sz, light = _lit(mesh, p, q, rim)
        points[slot[i]] = (sx, sy, sz * REACH, light, rim,
                           (part[i], body[i], k, aux[i] / 255.0, p, q, _noise(k + 11), _noise(k + 17)))
    return points


def build(name, grains, rng):
    """devs_pack's builder contract. The seeds are fixed, so rng has no part in them."""
    if grains != GRAINS:
        raise ValueError(f"{name} has {GRAINS} grains, not {grains}")
    return _build_points(name)


def eval_targets(name, points, scene, now):
    """Each grain's x, y, brightness and depth now, for a form in NAMES, else None."""
    frame = FRAMES.get(name)
    if frame is None:
        return None
    age = now - scene.form_at
    draw, mesh = frame(age if math.isfinite(age) and age > 0.0 else 0.0), _MESHES[name]
    tx, ty, tb, tz = [], [], [], []
    for x, y, z, light, rim, grain in points:
        gain, p, n, seen = draw(*grain)
        if p is None:
            z /= REACH
        else:
            x, y, z, light = _lit(mesh, p, n, rim)
        tx.append(x)
        ty.append(y)
        tb.append(_glow(light * gain) * seen)
        tz.append(z)
    return tx, ty, tb, tz


BUILDERS = {name: (lambda grains, rng, n=name: build(n, grains, rng)) for name in NAMES}


def register():
    """devs_pack's one line: add the forms, and answer eval_targets for them."""
    import devs_pack as dp
    dp.BUILDERS.update(BUILDERS)
    before = dp.eval_targets

    def with_sculpted(name, points, scene, now):
        return eval_targets(name, points, scene, now) if name in FRAMES else before(name, points, scene, now)
    dp.eval_targets = with_sculpted


# icons_git4's limits, for the overlay's springs: a lit grain may part from its shape by at most 4 px, its glow may
# step by at most 0.2 in a 60th of a second, and it may move at most 14 px between frames.
PART, MAX_DB, MAX_STEP = 4.0, 0.2, 14.0


def _check(name, seconds=16.0, fps=60):
    import types
    points, scene = build(name, GRAINS, None), types.SimpleNamespace(form_at=0.0)
    assert len(points) == GRAINS and None not in points, name
    prev, prev_v, part, step_b, step, reach, low, high = None, None, 0.0, 0.0, 0.0, 0.0, 9.0, 0.0
    for f in range(int(seconds * fps)):
        tx, ty, tb, tz = eval_targets(name, points, scene, f / fps)
        assert len(tx) == len(ty) == len(tb) == len(tz) == GRAINS, (name, f)
        assert all(map(math.isfinite, tx + ty + tb + tz)) and max(map(abs, tz)) <= 1.0, (name, f)
        reach, high = max(reach, max(map(math.hypot, tx, ty))), max(high, max(tb))
        low = min(low, min(b for b in tb if b > 0.0))
        vel = None
        if prev and f / fps > 1.1:  # Past the arrival, when the falling sand is still lit on its way back.
            vel = [((x - a) * fps, (y - b) * fps) for x, y, a, b in zip(tx, ty, prev[0], prev[1])]
            for i, (b, b0) in enumerate(zip(tb, prev[2])):
                if max(b, b0) > 0.05:
                    step_b, step = max(step_b, abs(b - b0)), max(step, math.hypot(*vel[i]) / fps)
                    if prev_v:
                        speed_up = math.hypot(vel[i][0] - prev_v[i][0], vel[i][1] - prev_v[i][1]) * fps
                        part = max(part, 0.037 * math.hypot(*vel[i]) + 0.0016 * speed_up)
        prev, prev_v = (tx, ty, tb), vel
    print(f"{name:11s} reach {reach:5.1f} px  brightness {low:4.2f} .. {high:4.2f}  parting {part:4.2f} px"
          f"  glow step {step_b:4.3f}  step {step:4.1f} px")
    return reach < 64.0 and high <= 1.4 and part <= PART and step_b <= MAX_DB and step <= MAX_STEP


if __name__ == "__main__":
    import desk
    desk.refuse_real_state()
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor() as pool:
        trouble = [name for name, good in zip(NAMES, pool.map(_check, NAMES)) if not good]
    assert not trouble, f"outside the box, too bright, torn by the springs or popping: {trouble}"
    print("ok")
