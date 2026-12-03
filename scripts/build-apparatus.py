"""Build the Sound Lab apparatus with Blender 4.4 and export its named pivots."""

import json
import math
from pathlib import Path
import subprocess

import bpy
from mathutils import Matrix, Vector


ROOT = Path(__file__).resolve().parents[1]
spec = json.loads(subprocess.check_output(
    ["node", str(ROOT / "scripts" / "apparatus-profiles.mjs")], cwd=ROOT
))
G = spec["dimensions"]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = "METRIC"
scene.name = "Sound Lab · Standing wave apparatus"


def xyz(point):
    """Convert the application's right-handed, Y-up metre coordinates."""
    x, y, z = point
    return x, -z, y


def material(name, color, metal, roughness, transmission=0):
    def linear(channel):
        value = int(channel, 16) / 255
        return value / 12.92 if value <= .04045 else ((value + .055) / 1.055) ** 2.4
    rgba = tuple(linear(color[i:i + 2]) for i in (0, 2, 4)) + (1,)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.diffuse_color = rgba
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Transmission Weight"].default_value = transmission
    return mat


enamel = material("Petrol blue · powder-coated aluminum", "284c59", .48, .33)
steel = material("Satin stainless steel", "afc4cc", .88, .25)
cut_metal = material("Exposed aluminum section", "a0cad3", .68, .25)
brass = material("Machined brass", "d3a15c", .75, .26)
dark = material("Graphite · anodized alloy", "253039", .59, .35)
rubber = material("Nitrile isolation", "101921", .02, .84)
seal = material("Copper-brown elastomer", "b45d3e", .03, .63)
glass = material("Clear bore demonstration shell", "d9eff3", 0, .15, .94)
ivory = material("Engraved and painted marks", "e3e4d6", .12, .44)
green = material("Status lens", "4bb992", .22, .25)
led_shader = green.node_tree.nodes.get("Principled BSDF")
led_shader.inputs["Emission Color"].default_value = (.04, .34, .21, 1)
led_shader.inputs["Emission Strength"].default_value = .7


def pivot(name, parent=None, point=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    scene.collection.objects.link(obj)
    obj.empty_display_size = .012
    obj.parent = parent
    obj.location = xyz(point)
    return obj


def finish(obj, name, parent, point, mat, bevel=0):
    obj.name = name
    obj.parent = parent
    obj.location = xyz(point)
    obj.data.materials.append(mat)
    if bevel:
        edge = obj.modifiers.new("Machined edge radius", "BEVEL")
        edge.width = bevel
        edge.segments = 2
        edge.harden_normals = True
        obj.modifiers.new("Weighted corner normals", "WEIGHTED_NORMAL")
    return obj


def box(name, parent, point, size, mat, bevel=.001):
    bpy.ops.mesh.primitive_cube_add(size=1)
    obj = bpy.context.object
    x, y, z = size
    obj.data.transform(Matrix.Diagonal((x, z, y, 1)))
    return finish(obj, name, parent, point, mat, bevel)


def cylinder(name, parent, point, radius, length, mat, axis="y", segments=24, bevel=.00025):
    bpy.ops.mesh.primitive_cylinder_add(vertices=segments, radius=radius, depth=length)
    obj = bpy.context.object
    if axis != "y":
        obj.data.transform(Matrix.Rotation(math.pi / 2, 4, "Y" if axis == "x" else "X"))
    for poly in obj.data.polygons:
        poly.use_smooth = len(poly.vertices) == 4
    return finish(obj, name, parent, point, mat, bevel)


shared_profiles = {}


def profile(name, parent, key, mat, point=(0, 0, 0), share=False):
    cache_key = (key, mat.name)
    if share and cache_key in shared_profiles:
        obj = bpy.data.objects.new(name, shared_profiles[cache_key])
        scene.collection.objects.link(obj)
        obj.parent = parent
        obj.location = xyz(point)
        return obj
    data = spec["meshes"][key]
    positions, normals = data["positions"], data["normals"]
    vertices, faces, indices = [], [], {}
    for start in range(0, len(positions), 9):
        face = []
        for index in range(start, start + 9, 3):
            vertex = tuple(round(v, 8) for v in xyz(positions[index:index + 3]))
            if vertex not in indices:
                indices[vertex] = len(vertices)
                vertices.append(vertex)
            face.append(indices[vertex])
        faces.append(face)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.normals_split_custom_set([xyz(normals[i:i + 3]) for i in range(0, len(normals), 3)])
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    finish(obj, name, parent, point, mat)
    if share:
        shared_profiles[cache_key] = mesh
    return obj


def bolt(parent, point, axis="y"):
    cylinder("Hex fastener", parent, point, .0034, .0024, steel, axis, 6)
    lifted = list(point)
    lifted["xyz".index(axis)] += .0012
    cylinder("Socket", parent, lifted, .0014, .0005, dark, axis, 6, .00006)


def knob(parent, point, radius, depth, body, axis):
    cylinder("Fluted knob", parent, point, radius, depth, body, axis, 32, .0006)
    for index in range(16):
        angle = index * math.tau / 16
        x, y, z = point
        offset = (x, y + radius * math.sin(angle), z + radius * math.cos(angle)) if axis == "x" else (
            x + radius * math.cos(angle), y + radius * math.sin(angle), z)
        cylinder("Grip flute", parent, offset, .0009, depth * .86, body, axis, 8, .0001)


root = pivot("AcousticBench")
bench = pivot("bench-base", root)
deck = pivot("BenchDeck", bench)
_, height, depth = G["bench"]["size"]
_, deck_y, deck_z = G["bench"]["center"]
box("Cast instrument deck", deck, (0, deck_y, deck_z), (1, height, depth), enamel, .005)
box("Inset top plate", deck, (0, .034, .025), (.977, .001, .370), dark, .0004)
for side, label in ((-1, "Left"), (1, "Right")):
    box("Brushed side rail", deck, (0, .018, deck_z + side * depth / 2), (.982, .003, .0025), steel, .00055)
    for end in ("Front", "Back"):
        z = .18 if end == "Front" else -.13
        foot = pivot(f"Foot{label}{end}", bench)
        cylinder("Vibration damping foot", foot, (0, .0045, z), .023, .008, rubber, bevel=.0018)
        cylinder("Steel foot seat", foot, (0, .010, z), .017, .005, steel, bevel=.001)
        bolt(foot, (0, .035, z))

rail = pivot("rail", root)
guide = G["guide"]
rails = G["rails"]
rail_specs = [
    ("RailRear", rails["centerY"], rails["z"][0], rails["radiusM"], "railBracket"),
    ("RailFront", rails["centerY"], rails["z"][1], rails["radiusM"], "railBracket"),
    ("ProbeGuide", guide["centerY"], guide["centerZ"], guide["radiusM"], "guideBracket"),
]
for name, y, z, radius, key in rail_specs:
    cylinder(name, rail, (0, y, z), radius, 1, steel, "x", 40, 0)
for label in ("Left", "Right"):
    bracket = pivot(f"RailBracket{label}", rail)
    for _, y, z, radius, key in rail_specs:
        profile("Bored pedestal", bracket, key, enamel, (0, 0, z))
        for x in (-.0108, .0108):
            # Use larger rings around the bore without occluding the rail.
            sleeve = profile("Pedestal liner", bracket, "probeBush" if key == "guideBracket" else "supportBush", steel, (x, y, z))
            sleeve.scale.x = .035
        bolt(bracket, (0, y + radius + .007, z))

scale = pivot("scale", root)
box("ScaleBacking", scale, (0, .086, .098), (1, .025, .004), steel, .0005)
for label in ("Left", "Right"):
    box(f"ScaleMount{label}", scale, (0, .076, .091), (.011, .014, .015), dark)

tube = pivot("tube-wall", root)
profile("TubeFull", tube, "full", glass)
profile("TubeCut", tube, "cut", cut_metal)
collars = pivot("tube-collars", root)
for label in ("Left", "Right"):
    collar = pivot(f"Collar{label}", collars)
    profile(f"Collar{label}Full", collar, "collarFull", steel, share=True)
    profile(f"Collar{label}Cut", collar, "collarCut", steel, share=True)
    for z in (-.028, .028):
        box("Collar clamp ear", collar, (0, -.013, z), (.030, .010, .011), dark)
        bolt(collar, (0, -.007, z))

s = G["support"]
for label in ("Left", "Right"):
    support = pivot(f"{label.lower()}-support", root)
    profile(f"{label}SupportBody", support, "support", enamel, share=True)
    profile(f"{label}Saddle", support, "saddle", rubber, share=True)
    for end, z in zip(("Rear", "Front"), rails["z"]):
        profile(f"{label}Bush{end}", support, "supportBush", brass, (0, rails["centerY"], z), share=True)
        bolt(support, (0, s["topY"] + .001, z))
    height = s["saddleBottomY"] - s["topY"]
    box("Saddle stem", support, (0, s["topY"] + height / 2, 0), (.037, height, .037), enamel, .002)
    box("Machined stem flange", support, (0, .098, 0), (.045, .004, .044), steel)
    box("Support underside pad", support, (0, s["bottomY"] - .001, 0), (.060, .002, .055), rubber)
    for x in (-.020, .020):
        box("Support face rib", support, (x, .070, .096), (.005, .009, .002), dark, .0006)

cap = pivot("end-cap", root)
profile("CapDisk", cap, "cap", steel)
profile("CapSeal", cap, "seal", seal)
cylinder("Sealing hub", cap, (-.008, 0, 0), .011, .006, brass, "x", 40)
cylinder("Spindle", cap, (-.014, 0, 0), .008, .013, steel, "x")
knob(cap, (-.0245, 0, 0), .015, .010, dark, "x")
cylinder("Knob face", cap, (-.030, 0, 0), .011, .002, brass, "x")
stand = pivot("cap-stand", root)
_, y, z = G["capStand"]["center"]
width, height, depth = G["capStand"]["size"]
box("Cap docking fixture", stand, (0, y - .001, z), (width, height - .002, depth), enamel, .002)
box("Docking pad", stand, (0, G["bench"]["topY"] + height - .001, z), (.055, .002, .041), rubber)
for x in (-.038, .038):
    bolt(stand, (x, .0445, z))

probe = pivot("probe-carriage", root)
z = guide["centerZ"]
profile("ProbeBody", probe, "probe", enamel, (0, 0, z))
profile("ProbeBush", probe, "probeBush", steel, (0, guide["centerY"], z))
cylinder("ProbePost", probe, (0, .129, z), .0037, 1, steel, segments=24, bevel=0)
arm = pivot("ProbeArm", probe)
box("ProbeBoom", arm, (0, 0, z / 2), (.010, .007, -z + .010), dark)
cylinder("Sensor socket", arm, (0, -.007, 0), .0055, .008, steel)
cylinder("Sensor tip", arm, (0, -.012, 0), .0038, .002, brass)
knob(probe, (0, .076, z - .021), .009, .011, brass, "z")
cylinder("Cable strain relief", probe, (0, .063, z - .017), .004, .010, rubber, "z")

readout = pivot("readout", root)
box("Instrument enclosure", readout, (0, 0, 0), G["readout"]["size"], enamel, .005)
box("Recessed screen bezel", readout, (0, .006, .0545), (.160, .053, .003), dark, .002)
for x in (-.080, .080):
    bolt(readout, (x, -.024, .055), "z")
for i in range(6):
    box("Cooling fin", readout, (.0944, -.008, -.019 + i * .006), (.001, .018, .002), dark, .0001)
cylinder("Power indicator", readout, (.079, .020, .055), .0021, .0024, green, "z", 16)
cylinder("Coaxial input", readout, (-.078, .002, -.058), .005, .007, brass, "z")
box("Instrument serial plate", readout, (-.034, -.025, .055), (.044, .002, .0014), ivory, .00025)

# Combine small repeat details by finish while retaining all mechanical pivots and
# measured meshes. Blender keeps the unmerged authoring scene in the .blend.
protected = {"CapDisk", "CapSeal", "ProbeBody", "ProbeBush", "ProbePost", "ProbeBoom",
             "ScaleBacking", "ScaleMountLeft", "ScaleMountRight", "TubeFull", "TubeCut"}
protected.update(name for name, *_ in rail_specs)
for label in ("Left", "Right"):
    protected.update(f"{label}{suffix}" for suffix in ("SupportBody", "Saddle", "BushRear", "BushFront"))
    protected.update(f"Collar{label}{suffix}" for suffix in ("Full", "Cut"))

assets = ROOT / "src" / "assets"
assets.mkdir(parents=True, exist_ok=True)
bpy.context.preferences.filepaths.save_version = 0

# Present the working 0.60 m bench in Blender; reset to neutral local pivots
# for export so the web app sets the geometry for any supported condition.
length = .60
bench_length = length + G["bench"]["lengthMarginM"]
rail_length = length + rails["lengthMarginM"]
support_x = length / 2 - G["supportInsetM"]
pose = {}


def preview_pose(name, x=None, y=None, stretch=None, hide=False):
    obj = bpy.data.objects[name]
    pose[name] = (obj.location.copy(), obj.scale.copy(), obj.hide_viewport, obj.hide_render)
    if x is not None:
        obj.location.x = x
    if y is not None:
        obj.location.z = y
    if stretch is not None:
        obj.scale.x = stretch
    obj.hide_viewport = obj.hide_render = hide


preview_pose("BenchDeck", stretch=bench_length)
for name, *_ in rail_specs:
    preview_pose(name, stretch=rail_length)
for side, sign in (("Left", -1), ("Right", 1)):
    for end in ("Front", "Back"):
        preview_pose(f"Foot{side}{end}", x=sign * (bench_length / 2 - .038))
    preview_pose(f"RailBracket{side}", x=sign * (rail_length / 2 - .012))
    preview_pose(f"{side.lower()}-support", x=sign * support_x)
    preview_pose(f"Collar{side}", x=sign * support_x, y=G["tube"]["centerY"])
    preview_pose(f"Collar{side}Full", hide=True)
    preview_pose(f"ScaleMount{side}", x=sign * support_x)
preview_pose("ScaleBacking", stretch=length)
preview_pose("tube-wall", y=G["tube"]["centerY"])
preview_pose("TubeFull", stretch=length, hide=True)
preview_pose("TubeCut", stretch=length)
stored_x = -length / 2 - .025
preview_pose("cap-stand", x=stored_x)
preview_pose("end-cap", x=stored_x, y=G["cap"]["storedCenter"][1])
bpy.data.objects["end-cap"].location.y = -G["cap"]["storedCenter"][2]
preview_pose("readout", x=length / 2 - .12, y=G["readout"]["center"][1])
bpy.data.objects["readout"].location.y = -G["readout"]["center"][2]
top = G["tube"]["centerY"] + .042
bottom = guide["bodyTopY"]
preview_pose("ProbePost", y=(top + bottom) / 2)
bpy.data.objects["ProbePost"].scale.z = top - bottom
preview_pose("ProbeArm", y=top)
bpy.ops.object.select_all(action="DESELECT")
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.clip_start = .001
            space.shading.color_type = "MATERIAL"
            space.region_3d.view_location = xyz((0, .085, .025))
            space.region_3d.view_distance = 1.07
            space.region_3d.view_rotation = Vector(xyz((.40, .50, 1))).to_track_quat("Z", "Y")
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "resources" / "sound-apparatus.blend"), compress=True)
for name, transform in pose.items():
    obj = bpy.data.objects[name]
    obj.location, obj.scale, obj.hide_viewport, obj.hide_render = transform

for parent in [obj for obj in bpy.data.objects if obj.type == "EMPTY"]:
    by_material = {}
    for obj in parent.children:
        if obj.type == "MESH" and obj.name not in protected:
            by_material.setdefault(obj.data.materials[0], []).append(obj)
    for objects in by_material.values():
        if len(objects) < 2:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objects:
            bpy.context.view_layer.objects.active = obj
            for modifier in list(obj.modifiers):
                bpy.ops.object.modifier_apply(modifier=modifier.name)
            obj.select_set(True)
        bpy.ops.object.join()

bpy.ops.export_scene.gltf(filepath=str(assets / "sound-apparatus.glb"), export_format="GLB",
                          export_apply=True, export_texcoords=False, export_yup=True)
