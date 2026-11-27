# The liquid glass of the title screen, rendered in Blender (27.11, Lelouch chose this after the live shader glass
# fell short of his sheet). The streams follow the sheet (mirrored like the scene, the same points as
# src/renderer/components/Title/liquid.ts), built of metaballs so they merge and swell like a real liquid, of real
# glass in Cycles, lit by a dark studio with a few softbox strips (the chrome-white streaks). Rendered with a
# transparent film and transparent glass, so it lies over the live scene (the Earth and the hole keep moving under it).
# The motion loops without a seam: every movement is a whole number of turns over LOOP frames.
#
#   blender.exe --background --python liquid_render.py -- --out D:/S3X_Branding/_renders/title-liquid [--still 0] [--frames 240]
import math
import sys
import os
import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
def arg(name, default):
    return argv[argv.index(name) + 1] if name in argv else default

OUT = arg("--out", "D:/S3X_Branding/_renders/title-liquid")
STILL = arg("--still", None)
LOOP = int(arg("--frames", "240"))
SAMPLES = int(arg("--samples", "96"))
W, H = int(arg("--w", "1920")), int(arg("--h", "1080"))

# x, y in percent of the screen (y down), r in percent of its height; mirrored from the sheet (x = 100 - x there)
STREAMS = [
    [[70, -2, 1.3], [74, 4, 1.8], [79, 7, 2.4], [82, 11, 2.8], [81, 16, 2.3], [82, 22, 1.7], [84, 30, 1.6], [87, 37, 1.5], [90, 43, 1.3], [92, 48, 0.9]],
    [[84, -2, 1.1], [82, 4, 1.5], [80, 9, 2.0]],
    [[79, 16, 0.9], [77, 24, 0.8], [77, 31, 0.7], [79, 38, 0.6], [81, 43, 0.4]],
    [[102, 23, 1.6], [98, 25, 1.5], [96, 27, 1.3], [95, 30, 1.1], [95, 34, 0.8], [95.3, 36.5, 1.1]],
    [[101, 27, 0.8], [98.5, 32, 0.6], [98, 38, 0.4]],
    [[23, 14, 1.0], [18, 12, 1.5], [13, 13, 2.1], [9, 14, 1.8], [5, 16, 1.6], [-2, 18, 1.4]],
    [[29, -2, 0.6], [24, 5, 0.6], [20, 9, 0.7]],
    [[8, -2, 1.0], [9, 8, 1.2], [10, 16, 1.4], [11, 24, 1.3], [12, 30, 1.1], [14, 36, 1.0], [16, 43, 0.9], [18.5, 49, 0.8], [20.5, 54, 2.0], [21.2, 56.5, 3.0]],
    [[-2, 44, 1.4], [3, 50, 1.8], [5, 56, 2.0], [7, 62, 1.8], [9, 68, 1.6], [10, 74, 1.6], [9, 80, 1.8], [7, 86, 2.0], [5, 92, 2.2], [3, 102, 2.4]],
    [[-1, 48, 1.2], [2, 40, 1.0], [-1, 34, 0.8]],
]
BUBBLES = [[8, 78, 4.2], [73, 16, 1.4], [76, 27, 1.1], [32, 6, 1.4], [25, 23, 1.0], [5, 32, 1.3], [7.5, 35.5, 0.6], [18, 78, 1.0]]
THICK = 1.8

# the screen in the scene: 10 units high, ortho camera
SH = 10.0
SW = SH * W / H
def to_world(x, y):
    return ((x / 100 - 0.5) * SW, (0.5 - y / 100) * SH)

def catmull(pts, sub):
    out = []
    for i in range(len(pts) - 1):
        p0, p1, p2, p3 = pts[max(0, i - 1)], pts[i], pts[i + 1], pts[min(len(pts) - 1, i + 2)]
        for k in range(sub):
            t = k / sub
            t2, t3 = t * t, t * t * t
            out.append([0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3) for j in range(3)])
    out.append(list(pts[-1]))
    return out

# ---------------------------------------------------------------- scene
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
for kind in ("OPTIX", "CUDA"):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        break
    except Exception:
        continue
scene.cycles.device = "GPU"
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 16
scene.cycles.transmission_bounces = 16
scene.cycles.glossy_bounces = 8
scene.cycles.transparent_max_bounces = 16
scene.cycles.caustics_reflective = True
scene.cycles.caustics_refractive = True
scene.render.film_transparent = True
scene.cycles.film_transparent_glass = True
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = "Standard"
scene.view_settings.look = "None"
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.frame_start, scene.frame_end = 0, LOOP - 1

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = SW
cam = bpy.data.objects.new("cam", cam_data)
cam.location = (0, 0, 20)
scene.collection.objects.link(cam)
scene.camera = cam

# the world: a dark studio (what the glass mirrors where no light is)
world = bpy.data.worlds.new("studio")
scene.world = world
world.use_nodes = True
# a vertical gradient: dark below, silver-grey above, so the glass has something to mirror everywhere
wn = world.node_tree.nodes
bg = wn["Background"]
tc = wn.new("ShaderNodeTexCoord")
sep = wn.new("ShaderNodeSeparateXYZ")
ramp = wn.new("ShaderNodeValToRGB")
ramp.color_ramp.elements[0].position = 0.35
ramp.color_ramp.elements[0].color = (0.01, 0.011, 0.016, 1)
ramp.color_ramp.elements[1].position = 0.75
ramp.color_ramp.elements[1].color = (0.55, 0.58, 0.66, 1)
mapr = wn.new("ShaderNodeMapRange")
mapr.inputs["From Min"].default_value = -1.0
mapr.inputs["From Max"].default_value = 1.0
world.node_tree.links.new(tc.outputs["Normal"], sep.inputs[0])
world.node_tree.links.new(sep.outputs["Y"], mapr.inputs["Value"])
world.node_tree.links.new(mapr.outputs["Result"], ramp.inputs["Fac"])
world.node_tree.links.new(ramp.outputs["Color"], bg.inputs[0])
bg.inputs[1].default_value = 1.0

def softbox(name, loc, rot, size, power, color=(1, 1, 1)):
    l = bpy.data.lights.new(name, "AREA")
    l.shape = "RECTANGLE"
    l.size, l.size_y = size
    l.energy = power
    l.color = color
    o = bpy.data.objects.new(name, l)
    o.location = loc
    o.rotation_euler = rot
    scene.collection.objects.link(o)
    # seen in reflections only, never lighting the empty background (the film is transparent anyway)
    return o

# a wide softbox above, tall strips at the sides, a low thin strip; a breath of violet (the hole) and gold (the Earth)
softbox("top", (0, 9, 10), (math.radians(-40), 0, 0), (22, 4), 9000)
softbox("left", (-14, 0, 8), (0, math.radians(-60), 0), (1.2, 16), 5000)
softbox("right", (14, 1, 8), (0, math.radians(60), 0), (0.8, 14), 4000)
softbox("low", (0, -9, 7), (math.radians(55), 0, 0), (20, 0.6), 1500)
softbox("void", (-12, 6, 4), (0, math.radians(-70), 0), (4, 8), 300, (0.62, 0.42, 0.95))
softbox("earth", (12, -7, 4), (0, math.radians(70), 0), (4, 6), 200, (1.0, 0.78, 0.5))

# the glass
glass = bpy.data.materials.new("liquid-glass")
glass.use_nodes = True
nt = glass.node_tree
p = nt.nodes["Principled BSDF"]
p.inputs["Base Color"].default_value = (0.95, 0.97, 1.0, 1)
p.inputs["Roughness"].default_value = 0.0
p.inputs["IOR"].default_value = 1.45
p.inputs["Transmission Weight"].default_value = 1.0
try:
    p.inputs["Coat Weight"].default_value = 0.6
    p.inputs["Coat Roughness"].default_value = 0.02
except KeyError:
    pass

# the streams: one metaball object, many elements, so neighbours flow into one another
mb_data = bpy.data.metaballs.new("liquid")
mb_data.resolution = 0.06
mb_data.render_resolution = 0.018
mb_data.threshold = 0.6
mb = bpy.data.objects.new("liquid", mb_data)
mb.data.materials.append(glass)
scene.collection.objects.link(mb)

SPACING = 0.28  # element spacing as a share of the local radius
CURVES = []
for si, pts in enumerate(STREAMS):
    c = catmull(pts, 12)
    elems = []
    acc = 0.0
    for i in range(len(c)):
        if i == 0:
            elems.append(i)
            continue
        x0, y0 = to_world(c[i - 1][0], c[i - 1][1])
        x1, y1 = to_world(c[i][0], c[i][1])
        acc += math.hypot(x1 - x0, y1 - y0)
        r = c[i][2] / 100 * SH * THICK
        if acc >= SPACING * r:
            elems.append(i)
            acc = 0.0
    if elems[-1] != len(c) - 1:
        elems.append(len(c) - 1)
    CURVES.append((c, elems, [mb_data.elements.new() for _ in elems]))

BUB = []
for b in BUBBLES:
    e = mb_data.elements.new()
    BUB.append((b, e))

TAU = 2 * math.pi

def place(frame):
    ph = TAU * frame / LOOP
    for si, (c, elems, els) in enumerate(CURVES):
        n = len(elems)
        for k, (ci, el) in enumerate(zip(elems, els)):
            x, y, r = c[ci]
            s = k / max(1, n - 1)
            sway = 0.25 + 0.75 * s
            # whole turns over the loop: 1 and 2 cycles, phases spread by position and stream
            dx = sway * (0.55 * math.sin(ph + k * 0.25 + si * 1.9) + 0.3 * math.sin(2 * ph + k * 0.1 + si))
            dy = sway * 0.45 * math.cos(ph + k * 0.2 + si * 2.7)
            wx, wy = to_world(x + dx, y + dy)
            wz = 0.25 * math.sin(k * 0.22 + ph + si * 1.3) + 0.12 * math.sin(k * 0.5 - 2 * ph + si)
            # the pour: swellings running down each stream, three per loop
            swell = 1 + 0.18 * math.sin(k * 0.45 - 3 * ph + si * 1.3) + 0.07 * math.sin(k * 1.1 - 5 * ph)
            el.co = (wx, wy, wz)
            # a metaball's surface sits inside its radius: the element is bigger than the tube it makes
            el.radius = r / 100 * SH * THICK * swell * 1.45
            el.stiffness = 1.6
    for i, (b, e) in enumerate(BUB):
        x, y, r = b
        wx, wy = to_world(x + 0.5 * math.sin(ph + i * 2.1), y + 0.6 * math.cos(ph + i * 1.7))
        e.co = (wx, wy, 0.2 * math.sin(ph + i))
        e.radius = r / 100 * SH * 1.55 * (1 + 0.04 * math.sin(2 * ph + i))
        e.stiffness = 2.0

os.makedirs(OUT, exist_ok=True)
frames = [int(STILL)] if STILL is not None else list(range(LOOP))
for f in frames:
    path = os.path.join(OUT, f"liquid_{f:04d}.png")
    if STILL is None and os.path.exists(path):
        continue  # resume an interrupted render
    scene.frame_set(f)
    place(f)
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print(f"frame {f} -> {path}", flush=True)
