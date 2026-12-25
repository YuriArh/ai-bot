"""Builds the Echo mascot from scratch and renders it. Task: docs/brand/echo-mascot-blender.md.

blender -b --factory-startup -P design/mascot/echo.py -- <all|blend|stills|frames|web|avatar|sheet|check>
"""

import json
import math
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

OUT = Path(__file__).resolve().parent
BUILD = OUT / ".build"
RENDER, WEB = OUT / "render", OUT / "web"
SIZES = (512, 384)
SPRITE_COLS, SPRITE_ROWS = 4, 4
# The page bobs a resting pose with CSS, so the character hovers and its shadow stays in the bottom 15 %.
FLOOR_Z, SHADOW_TOP = -0.55, 0.85
# Past this depth the floor would show behind the character and leave a grey rim on its fur.
FLOOR_BACK = 0.62
ENCODERS = {
    "avif": ["avifenc", "-q", "60", "--qalpha", "80", "-s", "4"],
    "webp": ["cwebp", "-quiet", "-q", "78", "-alpha_q", "85", "-m", "6"],
}
BUDGET_KB = {"still": (30, 20), "sprite": (250, 150), "total": (1536, 1024)}
FPS = 24
FRAME_PX, STILL_PX = 512, 1024
FRAME_SAMPLES, STILL_SAMPLES = 128, 256
# 16 frames keep the furry sprites inside the page budget at full quality; the motion is drawn on a 24-beat timeline.
TRANSITION_FRAMES, BEATS = 16, 24
SHEET_BACKGROUNDS = ("#FFFFFF", "#FFE1EE", "#1F1320")

CENTER = Vector((0.0, 0.0, 1.0))
FUR_MAIN = "#FF6FAE"
INK = "#1F1320"
# Hair scattering washes colours out and cools them, so the strands are dyed deeper than the brand pink.
BODY_DYE = ("#F4508A", "#FF6494", "#FF92B4")
SHADE_DYE = ("#C01F5C", "#D62F6E", "#EC4E88")
BLUSH_DYE = ("#A81C52", "#C02A62", "#D03A74")
SHADE_DIRECTION = (0.68, 0.0, -0.73)
TAIL_DYE = ("#A81E4E", "#C82A62", "#E04A80")

EYE_X, EYE_Z, EYE_RADIUS = 0.21, 0.12, 1.11
BLUSH_X, BLUSH_Z = 0.44, -0.15
BLUSH_SIZE = (0.14, 0.08)
TAIL_START, TAIL_TIP = 0.6, 1.67


@dataclass(frozen=True)
class Pose:
    roll: float = 0.0
    pitch: float = 0.0
    sx: float = 1.0
    sz: float = 1.0
    lift: float = 0.0
    tail: float = 234.0
    mirror: float = 0.0
    eyes: str = "open"
    eye_scale: float = 1.0
    eye_height: float = 1.0
    eye_shift: float = 0.0
    lupa: float = 0.0
    badge: float = 0.0
    lock: float = 0.0
    blink: float = 0.0


POSES = {
    "hello": Pose(pitch=6, tail=232),
    "search": Pose(roll=10, sz=1.04, eyes="side", eye_shift=0.04, lupa=1),
    "found": Pose(lift=0.15, eye_scale=1.08, tail=231),
    "remember": Pose(sx=1.06, sz=0.94, eyes="happy", badge=1, tail=230),
    "secure": Pose(eye_height=0.85, lock=1, tail=231),
    "invite": Pose(roll=12, pitch=8, tail=320, mirror=1, eyes="happy", lift=0.04),
}
ORDER = list(POSES)
TRANSITIONS = list(zip(ORDER, ORDER[1:]))
ACCESSORIES = ("lupa", "badge", "lock")


def linear(hex_color, alpha=1.0):
    def channel(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (*(channel(int(hex_color[i : i + 2], 16) / 255) for i in (1, 3, 5)), alpha)


def smoothstep(edge0, edge1, x):
    t = min(1.0, max(0.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return a + (b - a) * t


# ---------------------------------------------------------------- materials


def principled(name, hex_color, roughness=0.5, alpha=1.0):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    bsdf = material.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = linear(hex_color)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Alpha"].default_value = alpha
    return material


def emission(name, hex_color):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    node = nodes.new("ShaderNodeEmission")
    node.inputs["Color"].default_value = linear(hex_color)
    material.node_tree.links.new(node.outputs[0], nodes["Material Output"].inputs["Surface"])
    return material


def dye_ramp(nodes, dye):
    ramp = nodes.new("ShaderNodeValToRGB")
    root, main, tip = dye
    stops = ramp.color_ramp.elements
    stops[0].position, stops[0].color = 0.0, linear(root)
    stops[1].position, stops[1].color = 1.0, linear(tip)
    stops.new(0.55).color = linear(main)
    return ramp


def mix_color(nodes, links, factor, base, over):
    blend = nodes.new("ShaderNodeMix")
    blend.data_type = "RGBA"
    colors = [socket for socket in blend.inputs if socket.type == "RGBA"]
    links.new(factor, blend.inputs["Factor"])
    links.new(base, colors[0])
    links.new(over, colors[1])
    return next(out for out in blend.outputs if out.type == "RGBA")


def smooth_range(nodes, links, value, start, end):
    ramp = nodes.new("ShaderNodeMapRange")
    ramp.interpolation_type = "SMOOTHSTEP"
    ramp.inputs["From Min"].default_value, ramp.inputs["From Max"].default_value = start, end
    links.new(value, ramp.inputs["Value"])
    return ramp.outputs["Result"]


def blush_mask(nodes, links, position, sign):
    """1 in the middle of a cheek, 0 outside its ellipse."""
    offset = nodes.new("ShaderNodeVectorMath")
    offset.operation = "SUBTRACT"
    offset.inputs[1].default_value = (sign * BLUSH_X, 0, BLUSH_Z)
    scaled = nodes.new("ShaderNodeVectorMath")
    scaled.operation = "MULTIPLY"
    scaled.inputs[1].default_value = (1 / BLUSH_SIZE[0], 0, 1 / BLUSH_SIZE[1])
    distance = nodes.new("ShaderNodeVectorMath")
    distance.operation = "LENGTH"
    links.new(position, offset.inputs[0])
    links.new(offset.outputs["Vector"], scaled.inputs[0])
    links.new(scaled.outputs["Vector"], distance.inputs[0])
    return smooth_range(nodes, links, distance.outputs["Value"], 1.15, 0.75)


def fur_material(name, lit, shaded, blush=None):
    """Strands run from root to tip colour, and the whole coat deepens towards the lower right, as in the sketch."""
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.remove(nodes["Principled BSDF"])
    info = nodes.new("ShaderNodeHairInfo")
    place = nodes.new("ShaderNodeTexCoord")
    towards_shade = nodes.new("ShaderNodeVectorMath")
    towards_shade.operation = "DOT_PRODUCT"
    towards_shade.inputs[1].default_value = SHADE_DIRECTION
    hair = nodes.new("ShaderNodeBsdfHairPrincipled")
    hair.model = "CHIANG"
    hair.parametrization = "COLOR"
    hair.inputs["Roughness"].default_value = 0.4
    hair.inputs["Radial Roughness"].default_value = 0.6
    hair.inputs["Coat"].default_value = 0.0

    def strand(dye):
        ramp = dye_ramp(nodes, dye)
        links.new(info.outputs["Intercept"], ramp.inputs["Fac"])
        return ramp.outputs["Color"]

    position = place.outputs["Object"]
    links.new(position, towards_shade.inputs[0])
    depth = smooth_range(nodes, links, towards_shade.outputs["Value"], -0.35, 0.95)
    color = mix_color(nodes, links, depth, strand(lit), strand(shaded))
    for sign in (-1, 1) if blush else ():
        color = mix_color(nodes, links, blush_mask(nodes, links, position, sign), color, strand(blush))
    links.new(color, hair.inputs["Color"])
    links.new(hair.outputs[0], nodes["Material Output"].inputs["Surface"])
    return material


# ---------------------------------------------------------------- meshes


def link(obj, parent=None):
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    return obj


def empty(name, parent=None):
    return link(bpy.data.objects.new(name, None), parent)


def mesh_object(name, bm, material, parent=None):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    mesh.materials.append(material)
    return link(bpy.data.objects.new(name, mesh), parent)


def sphere(name, radii, material, parent=None, segments=48):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=segments // 2, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector(radii), verts=bm.verts)
    return mesh_object(name, bm, material, parent)


def tube(name, points, radius, material, parent=None, taper=None):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 6
    curve.use_fill_caps = True
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for i, (point, target) in enumerate(zip(points, spline.points)):
        target.co = (*point, 1.0)
        target.radius = taper[i] if taper else 1.0
    curve.materials.append(material)
    obj = link(bpy.data.objects.new(name, curve), parent)
    if not taper:
        for end in (points[0], points[-1]):
            sphere(f"{name}.cap", (radius,) * 3, material, obj, 16).location = end
    return obj


def rounded_slab(name, width, height, depth, corner, material, parent=None):
    outline = []
    for cx, cz, start in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for step in range(9):
            angle = math.radians(start + step * 90 / 8)
            outline.append(
                (cx * (width / 2 - corner) + corner * math.cos(angle), cz * (height / 2 - corner) + corner * math.sin(angle))
            )
    bm = bmesh.new()
    face = bm.faces.new([bm.verts.new((x, -depth / 2, z)) for x, z in outline])
    extruded = bmesh.ops.extrude_face_region(bm, geom=[face])
    bmesh.ops.translate(bm, vec=(0, depth, 0), verts=[v for v in extruded["geom"] if isinstance(v, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    obj = mesh_object(name, bm, material, parent)
    for polygon in obj.data.polygons:
        polygon.use_smooth = False
    bevel = obj.modifiers.new("bevel", "BEVEL")
    bevel.width, bevel.segments = depth * 0.3, 3
    return obj


# ---------------------------------------------------------------- body, tail, fur


def face_point(x, z, radius):
    return Vector((x, -math.sqrt(radius**2 - x**2 - z**2), z))


def fur_weight(co):
    direction = co.normalized()
    zones = [(sign * EYE_X, EYE_Z, 0.082, 0.108) for sign in (-1, 1)]
    weight = 1.0
    for x, z, rx, rz in zones:
        if direction.y > 0:
            break
        distance = math.hypot((direction.x - x) / rx, (direction.z - z) / rz)
        weight = min(weight, smoothstep(0.85, 1.5, distance))
    return weight


def make_body(skin, parent):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=128, v_segments=64, radius=1.0)
    body = mesh_object("body", bm, skin, parent)
    body.location = CENTER
    density = body.vertex_groups.new(name="no_fur")
    length = body.vertex_groups.new(name="short_fur")
    for vertex in body.data.vertices:
        weight = fur_weight(vertex.co)
        density.add([vertex.index], weight, "REPLACE")
        length.add([vertex.index], mix(0.75, 1.0, weight), "REPLACE")
    return body


def tail_profile(t):
    """Spine point and half-width of the speech-bubble wedge: one edge runs straight to the tip, the other cuts back."""
    straight, cut_back = -0.13 * (1 - t), 0.44 * (1 - t) ** 1.1
    reach = mix(TAIL_START, TAIL_TIP, t)
    return Vector((reach, 0.0, (straight + cut_back) / 2)), max(0.012, (cut_back - straight) / 2)


def make_tail(skin, parent):
    rings, around = 48, 32
    bm = bmesh.new()
    loops = []
    for i in range(rings + 1):
        center, width = tail_profile(i / rings)
        angles = (2 * math.pi * j / around for j in range(around))
        loops.append([bm.verts.new(center + Vector((0, 0.7 * width * math.cos(a), width * math.sin(a)))) for a in angles])
    for lower, upper in zip(loops, loops[1:]):
        for j in range(around):
            bm.faces.new((lower[j], lower[(j + 1) % around], upper[(j + 1) % around], upper[j]))
    bm.faces.new(loops[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    tail = mesh_object("tail", bm, skin, parent)
    tail.location = CENTER + Vector((0, -0.12, 0))
    length = tail.vertex_groups.new(name="short_tip")
    tail.shape_key_add(name="rest")
    mirrored = tail.shape_key_add(name="mirror")
    for vertex, point in zip(tail.data.vertices, mirrored.data):
        t = min(1.0, max(0.0, (vertex.co.x - TAIL_START) / (TAIL_TIP - TAIL_START)))
        length.add([vertex.index], mix(1.0, 0.35, t), "REPLACE")
        point.co.z -= 2 * tail_profile(t)[0].z
    return tail


def comb_towards_tip(hair):
    """Fur standing straight out would round the point of the wedge into a ball."""
    hair.use_advanced_hair = True
    hair.normal_factor = 0.036
    hair.object_align_factor = (0.006, 0.0, 0.0)
    hair.clump_factor = 0.6
    hair.roughness_2 = 0.06


def add_fur(obj, material, count, length, seed):
    obj.data.materials.append(material)
    obj.modifiers.new("fur", "PARTICLE_SYSTEM")
    system = obj.particle_systems[-1]
    system.seed = seed
    hair = system.settings
    hair.type = "HAIR"
    hair.count = count
    hair.hair_length = length
    hair.emit_from = "FACE"
    hair.use_even_distribution = True
    hair.material = len(obj.data.materials)
    hair.child_type = "INTERPOLATED"
    hair.rendered_child_count = 60
    hair.child_percent = 8
    hair.render_step = 4
    hair.clump_factor = 0.25
    hair.roughness_1 = 0.015
    hair.roughness_endpoint = 0.03
    hair.roughness_2 = 0.04
    hair.root_radius = 1.0
    hair.tip_radius = 0.17
    hair.radius_scale = 0.006
    hair.use_close_tip = True
    return system


# ---------------------------------------------------------------- face


def make_eye(sign, materials, parent):
    holder = empty(f"eye{sign}", parent)
    oval = sphere("oval", (0.086, 0.05, 0.116), materials["eye"], holder)
    sphere("glint", (0.028,) * 3, materials["glint"], oval).location = (0.022, -0.036, 0.038)
    arc = [(0.1 * math.cos(a), 0.0, 0.085 * math.sin(a) - 0.035) for a in (math.radians(20 + i * 10) for i in range(15))]
    happy = tube("happy", arc, 0.027, materials["eye"], holder)
    happy.location.y = -0.03
    lid = tube("closed", [(-0.08, -0.03, 0.0), (0.0, -0.035, -0.018), (0.08, -0.03, 0.0)], 0.022, materials["eye"], holder)
    return holder, oval, happy, lid


def facing(point):
    return point.normalized().to_track_quat("-Y", "Z").to_euler()


# ---------------------------------------------------------------- accessories


def make_lupa(materials, parent):
    holder = empty("lupa", parent)
    ring = [(0.22 * math.cos(a), 0.0, 0.22 * math.sin(a)) for a in (math.radians(i * 6) for i in range(61))]
    tube("ring", ring, 0.028, materials["ink"], holder)
    sphere("glass", (0.21, 0.012, 0.21), materials["glass"], holder)
    direction = Vector((0.7, 0.0, -0.714))
    tube("handle", [tuple(direction * 0.23), tuple(direction * 0.47)], 0.043, materials["ink"], holder)
    return holder


def make_quote_mark(x, material, parent):
    sphere("dot", (0.047, 0.02, 0.047), material, parent).location = (x, -0.045, 0.02)
    path = [(x + 0.036, -0.045, 0.012), (x + 0.024, -0.045, -0.048), (x - 0.018, -0.045, -0.09)]
    tube("comma", path, 0.018, material, parent, taper=(1.0, 0.85, 0.3))


def make_badge(materials, parent):
    holder = empty("badge", parent)
    rounded_slab("outline", 0.55, 0.41, 0.05, 0.135, materials["ink"], holder).location.y = 0.012
    rounded_slab("card", 0.5, 0.36, 0.06, 0.11, materials["white"], holder)
    for x in (-0.085, 0.07):
        make_quote_mark(x, materials["ink"], holder)
    return holder


def make_lock(materials, parent):
    holder = empty("lock", parent)
    rounded_slab("case", 0.34, 0.27, 0.14, 0.07, materials["ink"], holder)
    arc = [(0.095 * math.cos(a), 0.0, 0.17 + 0.105 * math.sin(a)) for a in (math.radians(i * 10) for i in range(19))]
    tube("shackle", [(0.095, 0, 0.1), *arc, (-0.095, 0, 0.1)], 0.031, materials["white"], holder)
    sphere("keyhole", (0.036, 0.012, 0.036), materials["white"], holder).location = (0, -0.072, 0.02)
    tube("slot", [(0, -0.072, 0.02), (0, -0.072, -0.05)], 0.014, materials["white"], holder)
    return holder


ACCESSORY_PLACES = {
    "lupa": ((0.93, -1.08, 0.63), 10),
    "badge": ((1.0, -0.9, 0.92), 16),
    "lock": ((0.04, -1.24, 0.4), 0),
}


# ---------------------------------------------------------------- scene


def area_light(name, location, watts, size, hex_color):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.size, data.color = watts, size, linear(hex_color)[:3]
    light = link(bpy.data.objects.new(name, data))
    light.location = location
    light.rotation_euler = (CENTER - Vector(location)).to_track_quat("-Z", "Y").to_euler()
    return light


def make_stage():
    scene = bpy.context.scene
    camera = link(bpy.data.objects.new("camera", bpy.data.cameras.new("camera")))
    camera.data.lens = 50
    scene.camera = camera
    aim_camera(Vector((0.04, 0.0, 1.14)), 6.05)
    area_light("key", (-1.2, -2.0, 5.4), 200, 3.0, "#FFF4F8")
    fill = area_light("fill", (-1.3, -5.2, 2.9), 360, 2.5, "#FFDCE8")
    rim = area_light("rim", (1.2, 2.8, 3.4), 65, 2.0, "#FFC4D8")
    world = bpy.data.worlds.new("world")
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = linear("#FFC9DC")
    background.inputs["Strength"].default_value = 0.6
    scene.world = world
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=6.0)
    for vertex in bm.verts:
        vertex.co.y = min(vertex.co.y, FLOOR_BACK)
    floor = mesh_object("floor", bm, principled("floor", "#FFFFFF"))
    floor.location.z = FLOOR_Z
    floor.is_shadow_catcher = True
    keep_off_the_floor((fill, rim))


def keep_off_the_floor(lights):
    """Only the key light throws a floor shadow; the other two would stretch grey across the frame."""
    receivers = bpy.data.collections.new("character")
    for obj in bpy.context.scene.collection.objects:
        if obj.type not in {"LIGHT", "CAMERA"} and obj.name != "floor":
            receivers.objects.link(obj)
    for light in lights:
        light.light_linking.receiver_collection = receivers


def aim_camera(target, distance):
    camera = bpy.context.scene.camera
    azimuth = math.radians(4)
    camera.location = target + Vector((distance * math.sin(azimuth), -distance * math.cos(azimuth), 0.2))
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def setup_render():
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    preferences = bpy.context.preferences.addons["cycles"].preferences
    preferences.compute_device_type = "METAL"
    preferences.get_devices()
    for device in preferences.devices:
        device.use = True
    scene.cycles.device = "GPU"
    scene.cycles.seed = 7
    scene.cycles.use_animated_seed = False
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles_curves.shape = "RIBBONS"
    scene.render.film_transparent = True
    scene.render.use_persistent_data = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.view_settings.gamma = 1
    scene.render.fps = FPS


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    setup_render()
    materials = {
        "fur": fur_material("fur", BODY_DYE, SHADE_DYE, BLUSH_DYE),
        "tail_fur": fur_material("tail_fur", TAIL_DYE, TAIL_DYE),
        "skin": principled("skin", "#F25F98", 0.9),
        "eye": principled("eye", INK, 0.15),
        "ink": principled("ink", INK, 0.35),
        "white": principled("white", "#FFFFFF", 0.45),
        "glass": principled("glass", "#FFFFFF", 0.05, alpha=0.4),
        "glint": emission("glint", "#FFFFFF"),
    }
    materials["eye"].node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0.2
    root = empty("root")
    lattice = link(bpy.data.objects.new("squash", bpy.data.lattices.new("squash")), root)
    lattice.scale = (5, 5, 5)
    lattice.location = CENTER
    for axis in "uvw":
        setattr(lattice.data, f"points_{axis}", 2)
        setattr(lattice.data, f"interpolation_type_{axis}", "KEY_LINEAR")
    emitters = (make_body(materials["skin"], root), make_tail(materials["skin"], root))
    for emitter in emitters:
        emitter.modifiers.new("squash", "LATTICE").object = lattice
    body, tail = emitters
    fur = add_fur(body, materials["fur"], 4000, 0.16, seed=11)
    fur.settings.length_random = 0.45
    fur.settings.clump_factor = 0.45
    fur.settings.roughness_2 = 0.09
    fur.vertex_group_density = "no_fur"
    fur.vertex_group_length = "short_fur"
    tail_fur = add_fur(tail, materials["tail_fur"], 1100, 0.09, seed=12)
    tail_fur.vertex_group_length = "short_tip"
    comb_towards_tip(tail_fur.settings)
    rig = {
        "root": root,
        "lattice": lattice,
        "tail": tail,
        "eyes": [(sign, *make_eye(sign, materials, root)) for sign in (-1, 1)],
        "lupa": make_lupa(materials, root),
        "badge": make_badge(materials, root),
        "lock": make_lock(materials, root),
    }
    make_stage()
    return rig


# ---------------------------------------------------------------- posing


def hide(obj, hidden):
    for item in (obj, *obj.children_recursive):
        item.hide_render = hidden
        item.hide_viewport = hidden


def apply(rig, pose):
    squash = Matrix.Diagonal((pose.sx, pose.sx, pose.sz)).to_4x4()
    deform_lattice(rig["lattice"], squash)
    pivot = squash @ CENTER
    turn = Matrix.Rotation(math.radians(pose.roll), 4, "Y") @ Matrix.Rotation(math.radians(pose.pitch), 4, "X")
    rig["root"].matrix_world = Matrix.Translation(pivot + Vector((0, 0, pose.lift))) @ turn @ Matrix.Translation(-pivot)
    rig["tail"].rotation_euler = (0, math.radians(-pose.tail), 0)
    rig["tail"].data.shape_keys.key_blocks["mirror"].value = pose.mirror
    apply_face(rig, pose, squash)
    for name in ACCESSORIES:
        place, yaw = ACCESSORY_PLACES[name]
        size = getattr(pose, name)
        holder = rig[name]
        holder.location = squash @ Vector(place)
        holder.rotation_euler = (0, 0, math.radians(yaw))
        holder.scale = (max(size, 0.001),) * 3
        hide(holder, size < 0.01)
    bpy.context.view_layer.update()


def deform_lattice(lattice, squash):
    to_local = Matrix.LocRotScale(lattice.location, None, lattice.scale)
    for point in lattice.data.points:
        world = squash @ (to_local @ point.co)
        point.co_deform = to_local.inverted() @ world


def apply_face(rig, pose, squash):
    shown = "closed" if pose.blink else pose.eyes
    for sign, holder, oval, happy, lid in rig["eyes"]:
        local = face_point(sign * EYE_X, EYE_Z, EYE_RADIUS)
        local.x += pose.eye_shift
        holder.location = squash @ (CENTER + local)
        holder.rotation_euler = facing(local)
        holder.scale = (pose.eye_scale,) * 3
        oval.scale.z = pose.eye_height
        hide(oval, shown not in ("open", "side"))
        hide(happy, shown != "happy")
        hide(lid, shown != "closed")


# ---------------------------------------------------------------- animation


def ease(frame, start, end):
    return smoothstep(start, end, frame)


def bump(frame, start, peak, end):
    return ease(frame, start, peak) if frame <= peak else 1 - ease(frame, peak, end)


def progress(beat):
    """0 until the anticipation ends, overshoots a little, settles at exactly 1."""
    return 1.04 * ease(beat, 3, 16) - 0.04 * ease(beat, 15, 21)


def transition_pose(start, end, frame):
    a, b = POSES[start], POSES[end]
    beat = mix(1, BEATS, (frame - 1) / (TRANSITION_FRAMES - 1))
    body, late = progress(beat), progress(beat - 3)
    squeeze = 1 - 0.05 * bump(beat, 1, 5, 10) + 0.03 * bump(beat, 6, 12, 20)
    hop = 0.5 * bump(beat, 3, 13, 23) if abs(b.tail - a.tail) > 60 else 0.0
    shown = ease(beat, 6, 14)
    swap = a if beat < 12.5 else b
    return Pose(
        roll=mix(a.roll, b.roll, body),
        pitch=mix(a.pitch, b.pitch, body),
        sx=mix(a.sx, b.sx, body) / math.sqrt(squeeze),
        sz=mix(a.sz, b.sz, body) * squeeze,
        lift=mix(a.lift, b.lift, body) + hop,
        tail=mix(a.tail, b.tail, late),
        mirror=mix(a.mirror, b.mirror, ease(beat, 8, 18)),
        eyes=swap.eyes,
        eye_shift=swap.eye_shift,
        eye_height=swap.eye_height,
        eye_scale=mix(a.eye_scale, b.eye_scale, body),
        blink=1.0 if 11 < beat < 14 else 0.0,
        **{name: mix(getattr(a, name), getattr(b, name), shown) for name in ACCESSORIES},
    )


# ---------------------------------------------------------------- rendering


def render(rig, pose, path, size, samples):
    apply(rig, pose)
    scene = bpy.context.scene
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.cycles.samples = samples
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    save(fade_shadow(load(path), pose.lift), path)


def fade_shadow(rgba, lift):
    """Ends the floor shadow inside its band: the catcher alone lets it run into the edges and up the frame."""
    size = rgba.shape[0]
    y, x = np.mgrid[0:size, 0:size].astype(np.float32) / size
    spread = 1 - 0.4 * lift
    reach = np.clip((np.hypot((x - 0.54) / (0.42 * spread), (y - 0.915) / (0.085 * spread)) - 0.4) / 0.6, 0, 1)
    keep = 0.5 * (1 - 0.7 * lift) * (1 - reach * reach * (3 - 2 * reach)) * np.clip((y - SHADOW_TOP) / 0.03, 0, 1)
    faded = rgba.copy()
    faded[..., 3] = np.where(is_shadow(rgba), rgba[..., 3] * keep, rgba[..., 3])
    return faded


def is_shadow(rgba):
    lower_half = np.arange(rgba.shape[0])[:, None] > rgba.shape[0] * 0.6
    return lower_half & (rgba[..., :3].max(axis=-1) < 0.02) & (rgba[..., 3] < 0.98)


def keyframe_png(rig, name):
    """The 512 px render of a resting pose: shared by the two transitions that meet in it, so they join exactly."""
    path = BUILD / "keys" / f"{name}.png"
    if not path.exists():
        render(rig, POSES[name], path, FRAME_PX, FRAME_SAMPLES)
    return path


def render_stills(rig):
    for name, pose in POSES.items():
        render(rig, pose, OUT / "stills" / f"{name}.png", STILL_PX, STILL_SAMPLES)


def render_frames(rig):
    for start, end in TRANSITIONS:
        folder = RENDER / f"{start}-{end}"
        folder.mkdir(parents=True, exist_ok=True)
        for frame in range(2, TRANSITION_FRAMES):
            render(rig, transition_pose(start, end, frame), folder / f"{frame:04}.png", FRAME_PX, FRAME_SAMPLES)
        shutil.copy(keyframe_png(rig, start), folder / "0001.png")
        shutil.copy(keyframe_png(rig, end), folder / f"{TRANSITION_FRAMES:04}.png")


# ---------------------------------------------------------------- web files


def resize(rgba, size):
    """Area average with premultiplied alpha, so transparent pixels do not bleed into the fur."""
    if size == rgba.shape[0]:
        return rgba
    common = math.lcm(rgba.shape[0], size)
    up, down = common // rgba.shape[0], common // size
    premultiplied = np.concatenate([rgba[..., :3] * rgba[..., 3:], rgba[..., 3:]], axis=-1)
    big = premultiplied.repeat(up, axis=0).repeat(up, axis=1)
    small = big.reshape(size, down, size, down, 4).mean(axis=(1, 3))
    alpha = small[..., 3:]
    return np.concatenate([np.divide(small[..., :3], alpha, out=np.zeros_like(small[..., :3]), where=alpha > 0), alpha], axis=-1)


def sprite(frames):
    rows = [np.concatenate(frames[i : i + SPRITE_COLS], axis=1) for i in range(0, len(frames), SPRITE_COLS)]
    return np.concatenate(rows, axis=0)


def formats():
    return [name for name, command in ENCODERS.items() if shutil.which(command[0])]


def encode(rgba, target):
    source = BUILD / "encode.png"
    save(rgba, source)
    target.parent.mkdir(parents=True, exist_ok=True)
    for name in formats():
        output = [str(target.with_suffix(f".{name}"))]
        flag = ["-o"] if name == "webp" else []
        subprocess.run([*ENCODERS[name], str(source), *flag, *output], check=True, stdout=subprocess.DEVNULL)


def build_web(_rig=None):
    shutil.rmtree(WEB, ignore_errors=True)
    BUILD.mkdir(exist_ok=True)
    for name in ORDER:
        still = load(BUILD / "keys" / f"{name}.png")
        for size in SIZES:
            encode(resize(still, size), WEB / "stills" / f"{name}-{size}.png")
    for start, end in TRANSITIONS:
        folder = RENDER / f"{start}-{end}"
        frames = [load(folder / f"{f:04}.png") for f in range(1, TRANSITION_FRAMES + 1)]
        for size in SIZES:
            encode(sprite([resize(f, size) for f in frames]), WEB / "sprites" / f"{start}-{end}-{size}.png")
    for name in set(ENCODERS) - set(formats()):
        print(f"CHECK web: {ENCODERS[name][0]} is not installed, no {name} files")


def render_avatar(rig):
    raw = BUILD / "avatar.png"
    aim_camera(Vector((0.0, 0.0, 0.95)), 4.8)
    bpy.data.objects["floor"].hide_render = True
    render(rig, POSES["hello"], raw, STILL_PX, STILL_SAMPLES)
    bpy.data.objects["floor"].hide_render = False
    aim_camera(Vector((0.04, 0.0, 1.14)), 6.05)
    flat = over(load(raw), "#FFE1EE")
    (OUT / "avatar").mkdir(exist_ok=True)
    save(flat, OUT / "avatar" / "echo-avatar-1024.png")
    save(resize(flat, 512), OUT / "avatar" / "echo-avatar-512.png")


def biome_json(value):
    """The repository's formatter keeps a list of plain values on one line."""
    text = json.dumps(value, indent=2)
    one_line = lambda found: f"[{', '.join(item.strip() for item in found[1].split(','))}]"
    return re.sub(r"\[([^\[\]{}]*)\]", one_line, text) + "\n"


def write_manifest():
    manifest = {
        "fps": FPS,
        "sizes": list(SIZES),
        "formats": formats(),
        "poses": ORDER,
        "stills": "web/stills/{pose}-{size}.{format}",
        "transitions": [
            {
                "from": a,
                "to": b,
                "sprite": f"web/sprites/{a}-{b}-{{size}}.{{format}}",
                "frames": TRANSITION_FRAMES,
                "cols": SPRITE_COLS,
                "rows": SPRITE_ROWS,
            }
            for a, b in TRANSITIONS
        ],
    }
    (OUT / "manifest.json").write_text(biome_json(manifest))


# ---------------------------------------------------------------- images and checks


def load(path):
    image = bpy.data.images.load(str(path), check_existing=False)
    width, height = image.size
    pixels = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    bpy.data.images.remove(image)
    return pixels.reshape(height, width, 4)[::-1]


def save(rgba, path):
    height, width = rgba.shape[:2]
    image = bpy.data.images.new("out", width, height, alpha=True)
    image.pixels.foreach_set(np.ascontiguousarray(rgba[::-1], dtype=np.float32).ravel())
    image.filepath_raw, image.file_format = str(path), "PNG"
    image.save()
    bpy.data.images.remove(image)


def over(rgba, hex_color):
    background = np.array([int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5)], dtype=np.float32)
    alpha = rgba[..., 3:]
    rgb = rgba[..., :3] * alpha + background * (1 - alpha)
    return np.concatenate([rgb, np.ones_like(alpha)], axis=-1)


def contact_sheet(_rig=None):
    tile = FRAME_PX // 2
    rows = [[resize(load(BUILD / "keys" / f"{name}.png"), tile) for name in ORDER]]
    picks = np.linspace(1, TRANSITION_FRAMES, 6).round().astype(int)
    for start, end in TRANSITIONS:
        rows.append([resize(load(RENDER / f"{start}-{end}" / f"{f:04}.png"), tile) for f in picks])
    grid = np.concatenate([np.concatenate(row, axis=1) for row in rows], axis=0)
    save(np.concatenate([over(grid, color) for color in SHEET_BACKGROUNDS], axis=1), OUT / "contact-sheet.png")


def oklch_hue(rgb):
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    to_lms = np.array([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]])
    to_lab = np.array([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]])
    _, a, b = to_lab @ np.cbrt(to_lms @ lin)
    return math.degrees(math.atan2(b, a)) % 360


def check_color():
    still = load(OUT / "stills" / "hello.png")
    rgb, alpha = still[..., :3], still[..., 3]
    pink = (alpha > 0.98) & (rgb[..., 0] > 0.55) & (rgb[..., 0] - rgb[..., 1] > 0.15)
    luma = rgb @ np.array([0.2126, 0.7152, 0.0722])
    lit = rgb[pink & (luma >= np.median(luma[pink]))].mean(axis=0)
    brand = np.array([int(FUR_MAIN[i : i + 2], 16) / 255 for i in (1, 3, 5)])
    delta = (oklch_hue(lit) - oklch_hue(brand) + 180) % 360 - 180
    print(f"CHECK color: lit fur #{''.join(f'{round(c * 255):02X}' for c in lit)}, hue delta {delta:+.1f} deg (limit 8)")


def check_framing():
    margin, gap, shadow_top = 1.0, 1.0, 1.0
    for path in sorted(RENDER.rglob("*.png")):
        rgba = load(path)
        size = rgba.shape[0]
        character = (rgba[..., 3] > 0.5) & ~is_shadow(rgba)
        ys, xs = np.nonzero(character)
        margin = min(margin, min(xs.min(), ys.min(), size - 1 - xs.max(), size - 1 - ys.max()) / size)
        gap = min(gap, SHADOW_TOP - ys.max() / size)
        shadows = np.nonzero(is_shadow(rgba) & (rgba[..., 3] > 0.02))[0]
        shadow_top = min(shadow_top, shadows.min() / size)
    print(f"CHECK framing: smallest margin {margin:.1%} (limit 10%), shadow starts at {shadow_top:.1%} "
          f"(limit 85%), character stays {gap:.1%} above the shadow band (limit 0)")


def check_weight():
    for name in formats():
        for column, size in enumerate(SIZES):
            stills = [f.stat().st_size / 1024 for f in (WEB / "stills").glob(f"*-{size}.{name}")]
            sprites = [f.stat().st_size / 1024 for f in (WEB / "sprites").glob(f"*-{size}.{name}")]
            print(f"CHECK weight {name} {size}: largest still {max(stills):.0f}/{BUDGET_KB['still'][column]} KB, "
                  f"largest sprite {max(sprites):.0f}/{BUDGET_KB['sprite'][column]} KB, "
                  f"all {sum(stills) + sum(sprites):.0f}/{BUDGET_KB['total'][column]} KB")


def check(_rig=None):
    check_color()
    check_framing()
    check_weight()


def save_blend(rig):
    apply(rig, POSES["hello"])
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT / "echo.blend"), compress=True)


STEPS = {"blend": save_blend, "stills": render_stills, "frames": render_frames, "web": build_web, "avatar": render_avatar}
REPORTS = {"web": build_web, "sheet": contact_sheet, "check": check}


def main(command):
    if command == "all":
        for folder in (BUILD, RENDER, WEB, OUT / "stills", OUT / "avatar"):
            shutil.rmtree(folder, ignore_errors=True)
    if command in REPORTS:
        REPORTS[command]()
        return write_manifest()
    rig = build()
    for step in STEPS.values() if command == "all" else (STEPS[command],):
        step(rig)
    write_manifest()
    if command == "all":
        contact_sheet()
        check()


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1])
