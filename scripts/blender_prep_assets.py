#!/usr/bin/env python3
"""
scripts/blender_prep_assets.py
Offline Windows Blender 5.3 headless asset builder & hero-car normalizer (0 Token cost).

Usage (Windows PowerShell / CMD from repo root):
  blender --background --python scripts/blender_prep_assets.py

Outputs:
  1. assets/raw/track_clean.glb     - Modular 4-zone HK 80m x 80m circuit shell from data/layout.json
                                      with 0.15m (0.02m bevel) curbs, tunnel dual LED troughs,
                                      Connaught Rd teal arched footbridge, BOC X-frame tower,
                                      Hysan mega-LED frame, HK neon corridor, and MikkTSpace tangents.
  2. assets/raw/hero_car_clean.glb  - Normalized matte-red widebody Lamborghini Huracan (1 unit = 1m,
                                      tires flush on Z=0, <= 45k tris) split into 5 named nodes:
                                      chassis_body, wheel_fl, wheel_fr, wheel_rl, wheel_rr
                                      (wheel origins strictly at geometric centers).
                                      Normalizes assets/raw/hero_car.glb if present, or generates
                                      a high-proportion widebody Huracan fallback aligned to
                                      refs/11_hero_car_studio.jpeg.
"""

from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


# =============================================================================
# Deterministic PRNG (Mulberry32-style integer LCG — never uses unseeded random)
# =============================================================================
class DeterministicRNG:
    def __init__(self, seed: int = 20260852) -> None:
        self.state = seed & 0xFFFFFFFF

    def next_float(self) -> float:
        self.state = (1664525 * self.state + 1013904223) & 0xFFFFFFFF
        return self.state / 4294967296.0

    def uniform(self, lo: float, hi: float) -> float:
        return lo + (hi - lo) * self.next_float()

    def choice(self, seq):
        idx = int(self.next_float() * len(seq)) % len(seq)
        return seq[idx]


# =============================================================================
# Coordinate & Blender 4.x / 5.3 Compatibility Helpers
# =============================================================================
REPO_ROOT = Path(__file__).resolve().parent.parent
LAYOUT_PATH = REPO_ROOT / "data" / "layout.json"
RAW_ASSETS_DIR = REPO_ROOT / "assets" / "raw"


def t2b(x: float, y: float, z: float) -> Vector:
    """Convert Three.js/glTF (+Y up, -Z north) -> Blender (+Z up, +Y north)."""
    return Vector((float(x), float(-z), float(y)))


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_bsdf_input(bsdf, name: str, value) -> None:
    if name in bsdf.inputs:
        bsdf.inputs[name].default_value = value


def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0) -> Tuple[float, float, float, float]:
    h = hex_str.lstrip("#")
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0

    def srgb_to_lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b), alpha)


def make_pbr_material(
    name: str,
    base_hex: str,
    roughness: float = 0.5,
    metallic: float = 0.0,
    coat_weight: float = 0.0,
    coat_roughness: float = 0.25,
    emission_hex: Optional[str] = None,
    emission_strength: float = 0.0,
    alpha: float = 1.0,
) -> bpy.types.Material:
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    set_bsdf_input(bsdf, "Base Color", hex_to_linear_rgba(base_hex, 1.0))
    set_bsdf_input(bsdf, "Metallic", metallic)
    set_bsdf_input(bsdf, "Roughness", roughness)
    set_bsdf_input(bsdf, "Coat Weight", coat_weight)
    set_bsdf_input(bsdf, "Coat Roughness", coat_roughness)
    set_bsdf_input(bsdf, "Alpha", alpha)
    if emission_hex and emission_strength > 0.0:
        set_bsdf_input(bsdf, "Emission Color", hex_to_linear_rgba(emission_hex, 1.0))
        set_bsdf_input(bsdf, "Emission Strength", emission_strength)
    return mat


def ensure_box_uvs(mesh: bpy.types.Mesh, scale: float = 1.0) -> None:
    """Guarantee valid UV coordinates on every mesh so glTF MikkTSpace tangents always export."""
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers.active.data
    verts = mesh.vertices
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop_idx in poly.loop_indices:
            v = verts[mesh.loops[loop_idx].vertex_index].co
            if az >= ax and az >= ay:
                u, w = v.x * scale, v.y * scale
            elif ax >= ay and ax >= az:
                u, w = v.y * scale, v.z * scale
            else:
                u, w = v.x * scale, v.z * scale
            uv_layer[loop_idx].uv = (u, w)


def finalize_mesh_obj(
    name: str,
    bm: bmesh.types.BMesh,
    mat: Optional[bpy.types.Material] = None,
    smooth: bool = False,
    uv_scale: float = 0.25,
    preserve_uvs: bool = False,
    recalc_normals: bool = True,
) -> bpy.types.Object:
    if recalc_normals:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True

    if not preserve_uvs or not mesh.uv_layers:
        ensure_box_uvs(mesh, scale=uv_scale)

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    if mat is not None:
        obj.data.materials.append(mat)
    return obj


def export_glb_safe(filepath: Path, selected_only: bool = False) -> None:
    """Blender 4.x / 5.3 safe glTF 2.0 GLB export with MikkTSpace tangents."""
    filepath.parent.mkdir(parents=True, exist_ok=True)
    rna_props = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
    desired = {
        "filepath": str(filepath),
        "export_format": "GLB",
        "export_yup": True,
        "export_apply": True,
        "export_texcoords": True,
        "export_normals": True,
        "export_tangents": True,
        "export_materials": "EXPORT",
        "use_selection": selected_only,
    }
    kwargs = {k: v for k, v in desired.items() if k in rna_props}
    bpy.ops.export_scene.gltf(**kwargs)


def count_scene_tris(objs: List[bpy.types.Object]) -> int:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in objs:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        mesh.calc_loop_triangles()
        total += len(mesh.loop_triangles)
        eval_obj.to_mesh_clear()
    return total


# =============================================================================
# Closed Catmull-Rom Spline Sampler
# =============================================================================
def catmull_rom_closed(points: List[Vector], samples_per_seg: int = 8) -> List[Vector]:
    n = len(points)
    out: List[Vector] = []
    for i in range(n):
        p0 = points[(i - 1) % n]
        p1 = points[i]
        p2 = points[(i + 1) % n]
        p3 = points[(i + 2) % n]
        for s in range(samples_per_seg):
            t = s / float(samples_per_seg)
            t2 = t * t
            t3 = t2 * t
            pt = 0.5 * (
                (2.0 * p1)
                + (-p0 + p2) * t
                + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
            )
            out.append(pt)
    return out


def compute_spline_frames(pts: List[Vector]) -> Tuple[List[Vector], List[Vector], List[float]]:
    n = len(pts)
    tangents: List[Vector] = []
    rights: List[Vector] = []
    arc_lengths: List[float] = [0.0] * n
    up = Vector((0.0, 0.0, 1.0))

    for i in range(n):
        nxt = pts[(i + 1) % n]
        prv = pts[(i - 1) % n]
        t = (nxt - prv).normalized()
        r = t.cross(up).normalized()
        tangents.append(t)
        rights.append(r)
        if i > 0:
            arc_lengths[i] = arc_lengths[i - 1] + (pts[i] - pts[i - 1]).length

    return tangents, rights, arc_lengths


def add_box_to_bmesh(
    bm: bmesh.types.BMesh,
    center: Vector,
    size: Tuple[float, float, float],
    rot_z: float = 0.0,
    bevel_width: float = 0.0,
) -> List[bmesh.types.BMVert]:
    sx, sy, sz = size
    mat = Matrix.Translation(center) @ Matrix.Rotation(rot_z, 4, "Z") @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    if bevel_width > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel_width,
            segments=1,
            affect="EDGES",
            clamp_overlap=True,
        )
    return verts


# =============================================================================
# PART A: Build Modular 4-Zone Hong Kong Circuit Shell (track_clean.glb)
# =============================================================================
def build_track_clean(layout: dict) -> Path:
    clear_scene()
    rng = DeterministicRNG(20260852)

    # Shared PBR Materials aligned to docs/REFERENCE_BIBLE.md
    mat_asphalt = make_pbr_material("mat_wet_asphalt", "#1A1C22", roughness=0.22, metallic=0.05)
    mat_curb = make_pbr_material("mat_curb_concrete", "#7A7B78", roughness=0.72)
    mat_tunnel_vault = make_pbr_material("mat_tunnel_dark_vault", "#151619", roughness=0.88)
    mat_tunnel_tile = make_pbr_material("mat_tunnel_cream_tile", "#C6C4B8", roughness=0.36)
    mat_tunnel_led = make_pbr_material(
        "mat_tunnel_led_5200k", "#F2F8FF", roughness=0.2, emission_hex="#F2F8FF", emission_strength=6.0
    )
    mat_gantry_steel = make_pbr_material("mat_gantry_concrete_steel", "#55585E", roughness=0.62, metallic=0.35)
    mat_sign_blue = make_pbr_material(
        "mat_hk_highway_blue", "#134A9E", roughness=0.32, emission_hex="#134A9E", emission_strength=1.4
    )
    mat_hketoll = make_pbr_material(
        "mat_hketoll_amber", "#14161A", roughness=0.35, emission_hex="#FF9830", emission_strength=2.2
    )
    mat_stonewall = make_pbr_material("mat_hk_granite_stonewall", "#766A54", roughness=0.84)
    mat_guardrail = make_pbr_material("mat_galv_steel_rail", "#A6ACB2", roughness=0.35, metallic=0.82)
    mat_teal_arch = make_pbr_material("mat_connaught_teal_arch", "#3D8B86", roughness=0.46, metallic=0.38)
    mat_bridge_glass = make_pbr_material("mat_footbridge_glass", "#1D2C3A", roughness=0.14, metallic=0.15)
    mat_barrier_conc = make_pbr_material("mat_barrier_concrete", "#6E6E6A", roughness=0.76)
    mat_warm_lamp = make_pbr_material(
        "mat_warm_wall_lamp_2900k", "#FFD290", roughness=0.2, emission_hex="#FFB95A", emission_strength=5.5
    )
    mat_glass_tower = make_pbr_material("mat_central_dark_glass", "#0D1524", roughness=0.16, metallic=0.55)
    mat_boc_led = make_pbr_material(
        "mat_boc_x_white_led", "#D8F4FF", roughness=0.2, emission_hex="#D8F4FF", emission_strength=5.0
    )
    mat_boa_body = make_pbr_material("mat_boa_white_facade", "#CFD4DC", roughness=0.55)
    mat_boa_red = make_pbr_material(
        "mat_boa_red_led", "#FF2424", roughness=0.2, emission_hex="#FF2424", emission_strength=5.0
    )
    mat_cyan_led = make_pbr_material(
        "mat_central_cyan_led", "#24C8FF", roughness=0.2, emission_hex="#24C8FF", emission_strength=4.5
    )
    mat_magenta_led = make_pbr_material(
        "mat_central_magenta_led", "#FF2E9A", roughness=0.2, emission_hex="#FF2E9A", emission_strength=4.5
    )
    mat_hysan_frame = make_pbr_material("mat_hysan_bezel", "#1B1E26", roughness=0.38, metallic=0.6)
    mat_hysan_screen = make_pbr_material(
        "mat_hysan_blue_mega_led", "#1A6BFF", roughness=0.15, emission_hex="#2E86FF", emission_strength=4.2
    )
    mat_cwb_facade = make_pbr_material("mat_cwb_commercial_facade", "#2D3038", roughness=0.68)
    mat_zebra_yellow = make_pbr_material("mat_hk_zebra_yellow", "#F0B824", roughness=0.38)
    mat_harbour_water = make_pbr_material("mat_victoria_harbour_water", "#050B16", roughness=0.06, metallic=0.25)
    mat_skyline_dark = make_pbr_material("mat_skyline_silhouette", "#0B111E", roughness=0.45, metallic=0.35)
    mat_skyline_gold = make_pbr_material(
        "mat_skyline_gold_accent", "#FFB840", roughness=0.25, emission_hex="#FFB840", emission_strength=3.8
    )
    mat_laser_beam = make_pbr_material(
        "mat_sky_laser_emerald", "#38FFB8", roughness=0.1, emission_hex="#38FFB8", emission_strength=6.5, alpha=0.35
    )

    neon_palette = [
        make_pbr_material("mat_neon_red", "#FF2438", 0.2, 0.0, emission_hex="#FF2438", emission_strength=4.8),
        make_pbr_material("mat_neon_blue", "#1B66FF", 0.2, 0.0, emission_hex="#1B66FF", emission_strength=4.8),
        make_pbr_material("mat_neon_gold", "#FFB81C", 0.2, 0.0, emission_hex="#FFB81C", emission_strength=4.5),
        make_pbr_material("mat_neon_cyan", "#22E4FF", 0.2, 0.0, emission_hex="#22E4FF", emission_strength=4.5),
        make_pbr_material("mat_neon_white", "#FFF4DF", 0.2, 0.0, emission_hex="#FFF4DF", emission_strength=3.8),
    ]

    # 1. Sample closed track centerline spline
    raw_pts = [t2b(p["x"], p["y"], p["z"]) for p in layout["track"]["centerline_points"]]
    samples_per_seg = 7
    pts = catmull_rom_closed(raw_pts, samples_per_seg=samples_per_seg)
    n = len(pts)
    tangents, rights, arc_len = compute_spline_frames(pts)
    half_w = float(layout["track"]["half_width_m"])
    curb_h = float(layout["track"]["curb"]["height_m"])
    curb_w = float(layout["track"]["curb"]["width_m"])
    curb_b = float(layout["track"]["curb"]["bevel_m"])

    # 2. Road ribbon mesh with clean metric UVs (u across road, v along length)
    bm_road = bmesh.new()
    uv_lay = bm_road.loops.layers.uv.new("UVMap")
    left_verts = []
    right_verts = []
    for i in range(n):
        vl = bm_road.verts.new(pts[i] - rights[i] * half_w)
        vr = bm_road.verts.new(pts[i] + rights[i] * half_w)
        left_verts.append(vl)
        right_verts.append(vr)
    total_len = arc_len[-1] + (pts[0] - pts[-1]).length
    for i in range(n):
        j = (i + 1) % n
        v0 = arc_len[i] / 11.0
        v1 = (total_len if j == 0 else arc_len[j]) / 11.0
        f = bm_road.faces.new((left_verts[i], right_verts[i], right_verts[j], left_verts[j]))
        f.normal_update()
        if f.normal.z < 0.0:
            f.normal_flip()
        uvs = [(0.0, v0), (1.0, v0), (1.0, v1), (0.0, v1)]
        for loop, uv in zip(f.loops, uvs):
            loop[uv_lay].uv = uv
    finalize_mesh_obj(
        "track_road_asphalt", bm_road, mat_asphalt, smooth=True, preserve_uvs=True, recalc_normals=False
    )

    # 3. Inner & Outer 0.15m high curbs with 0.02m beveled top shoulders
    def build_curb_ring(name: str, sign: float) -> None:
        # Cross-section profile in (lateral_from_road_edge, z_offset):
        # 0.02m chamfered top corners -> 6 profile points along outer-facing cross section
        profile = [
            (0.0, 0.0),
            (0.0, curb_h - curb_b),
            (curb_b, curb_h),
            (curb_w - curb_b, curb_h),
            (curb_w, curb_h - curb_b),
            (curb_w, 0.0),
        ]
        bm_c = bmesh.new()
        rings = []
        for i in range(n):
            ring = []
            edge_base = pts[i] + rights[i] * (sign * half_w)
            for lat, dz in profile:
                pos = edge_base + rights[i] * (sign * lat) + Vector((0.0, 0.0, dz))
                ring.append(bm_c.verts.new(pos))
            rings.append(ring)
        p_len = len(profile)
        for i in range(n):
            j = (i + 1) % n
            for k in range(p_len):
                kn = (k + 1) % p_len
                if sign > 0:
                    bm_c.faces.new((rings[i][k], rings[i][kn], rings[j][kn], rings[j][k]))
                else:
                    bm_c.faces.new((rings[i][kn], rings[i][k], rings[j][k], rings[j][kn]))
        finalize_mesh_obj(name, bm_c, mat_curb, smooth=False, uv_scale=0.5)

    build_curb_ring("track_curbs_outer", -1.0)
    build_curb_ring("track_curbs_inner", 1.0)

    # 4. Zone 1: Curved Tunnel Shell with Recessed Dual LED Troughs (p01 -> p05)
    t_cfg = layout["zones"]["zone1_tunnel"]["tunnel_shell"]
    idx_start = 1 * samples_per_seg
    idx_end = 5 * samples_per_seg + 2
    half_tun = float(t_cfg["clear_width_m"]) * 0.5
    crown_h = float(t_cfg["crown_height_m"])
    wall_h = 3.2
    shell_thick = 0.65

    bm_tun_vault = bmesh.new()
    bm_tun_lower = bmesh.new()
    bm_led_l = bmesh.new()
    bm_led_r = bmesh.new()

    def sweep_closed_profile(bm_target, profile_2d, i0, i1):
        rings = []
        for idx in range(i0, i1 + 1):
            ii = idx % n
            ring = [
                bm_target.verts.new(pts[ii] + rights[ii] * lx + Vector((0.0, 0.0, lz)))
                for (lx, lz) in profile_2d
            ]
            rings.append(ring)
        p_len = len(profile_2d)
        for s in range(len(rings) - 1):
            for k in range(p_len):
                kn = (k + 1) % p_len
                bm_target.faces.new((rings[s][k], rings[s][kn], rings[s + 1][kn], rings[s + 1][k]))
        # Cap portal entrance & exit faces so manifold normal recalculation is 100% deterministic
        bm_target.faces.new(list(reversed(rings[0])))
        bm_target.faces.new(rings[-1])

    # Solid 0.18m-thick lower cream ceramic walls (left & right)
    wall_t = 0.18
    lower_l_solid = [
        (-half_tun, 0.0),
        (-half_tun, wall_h),
        (-half_tun - wall_t, wall_h),
        (-half_tun - wall_t, 0.0),
    ]
    lower_r_solid = [
        (half_tun, 0.0),
        (half_tun + wall_t, 0.0),
        (half_tun + wall_t, wall_h),
        (half_tun, wall_h),
    ]
    sweep_closed_profile(bm_tun_lower, lower_l_solid, idx_start, idx_end)
    sweep_closed_profile(bm_tun_lower, lower_r_solid, idx_start, idx_end)

    # Closed solid arched vault cross-section with recessed dual LED ceiling troughs
    vault_closed = [
        (-half_tun, wall_h),
        (-half_tun + 1.0, crown_h - 0.9),
        (-3.1, crown_h - 0.15),
        (-2.95, crown_h + 0.12),  # left LED trough recess
        (-2.65, crown_h + 0.12),
        (-2.5, crown_h - 0.10),
        (0.0, crown_h + 0.10),
        (2.5, crown_h - 0.10),
        (2.65, crown_h + 0.12),   # right LED trough recess
        (2.95, crown_h + 0.12),
        (3.1, crown_h - 0.15),
        (half_tun - 1.0, crown_h - 0.9),
        (half_tun, wall_h),
        (half_tun + shell_thick, wall_h),
        (half_tun - 0.5, crown_h + shell_thick),
        (-half_tun + 0.5, crown_h + shell_thick),
        (-half_tun - shell_thick, wall_h),
    ]
    sweep_closed_profile(bm_tun_vault, vault_closed, idx_start, idx_end)

    # Dual continuous ceiling LED strip tubes inside the recessed troughs (closed rectangular tubes)
    led_h = float(t_cfg["dual_led_strip_height_m"]) + 0.35
    for bm_led, ox in ((bm_led_l, -2.8), (bm_led_r, 2.8)):
        strip_prof = [(ox - 0.12, led_h), (ox + 0.12, led_h), (ox + 0.12, led_h + 0.08), (ox - 0.12, led_h + 0.08)]
        sweep_closed_profile(bm_led, strip_prof, idx_start, idx_end)

    finalize_mesh_obj("zone1_tunnel_vault", bm_tun_vault, mat_tunnel_vault, smooth=False, uv_scale=0.2)
    finalize_mesh_obj("zone1_tunnel_ceramic_walls", bm_tun_lower, mat_tunnel_tile, smooth=False, uv_scale=0.35)
    finalize_mesh_obj("zone1_tunnel_led_left", bm_led_l, mat_tunnel_led, smooth=False, uv_scale=0.5)
    finalize_mesh_obj("zone1_tunnel_led_right", bm_led_r, mat_tunnel_led, smooth=False, uv_scale=0.5)

    # Zone 1 Approach Gantry (HKeToll + All Districts / Central Blue Sign)
    ag = layout["zones"]["zone1_tunnel"]["approach_gantry"]
    ag_pos = t2b(*ag["position"])
    bm_ag = bmesh.new()
    span = float(ag["span_m"])
    clr = float(ag["clearance_m"])
    add_box_to_bmesh(bm_ag, ag_pos + Vector((-span * 0.5, 0.0, clr * 0.5)), (0.65, 0.65, clr))
    add_box_to_bmesh(bm_ag, ag_pos + Vector((span * 0.5, 0.0, clr * 0.5)), (0.65, 0.65, clr))
    add_box_to_bmesh(bm_ag, ag_pos + Vector((0.0, 0.0, clr + 0.35)), (span + 0.8, 0.85, 0.70))
    finalize_mesh_obj("zone1_approach_gantry_frame", bm_ag, mat_gantry_steel)

    bm_ag_blue = bmesh.new()
    add_box_to_bmesh(bm_ag_blue, ag_pos + Vector((0.0, -0.46, clr + 1.55)), (11.2, 0.14, 2.05))
    finalize_mesh_obj("zone1_approach_sign_blue", bm_ag_blue, mat_sign_blue)

    bm_ag_toll = bmesh.new()
    add_box_to_bmesh(bm_ag_toll, ag_pos + Vector((-0.2, -0.46, clr + 3.45)), (4.8, 0.22, 1.55))
    finalize_mesh_obj("zone1_approach_hketoll_board", bm_ag_toll, mat_hketoll)

    # Zone 1 Split Tunnel 3-Panel Overhead Gantry
    sg = layout["zones"]["zone1_tunnel"]["split_gantry"]
    sg_pos = t2b(*sg["position"])
    bm_sg = bmesh.new()
    add_box_to_bmesh(bm_sg, sg_pos + Vector((0.0, 0.0, float(sg["clearance_m"]))), (9.6, 0.18, 1.45), rot_z=float(sg["yaw_rad"]))
    finalize_mesh_obj("zone1_split_sign_blue", bm_sg, mat_sign_blue)

    # 5. Zone 2: Central Historic Granite Stonewall + Guardrail + Connaught Rd Footbridge + Landmarks
    z2 = layout["zones"]["zone2_central"]
    sw = z2["granite_stonewall"]
    sw_s = t2b(*sw["start"])
    sw_e = t2b(*sw["end"])
    sw_mid = (sw_s + sw_e) * 0.5
    sw_len = (sw_e - sw_s).length
    sw_h = float(sw["height_m"])
    bm_sw = bmesh.new()
    # Sloped stone retaining wall following uphill climb
    segs = 8
    prev_ring = None
    for k in range(segs + 1):
        f = k / float(segs)
        base = sw_s.lerp(sw_e, f)
        thick = float(sw["thickness_m"])
        ring = [
            bm_sw.verts.new(base + Vector((0.0, 0.0, -0.25))),
            bm_sw.verts.new(base + Vector((0.0, 0.0, sw_h))),
            bm_sw.verts.new(base + Vector((0.0, thick, sw_h))),
            bm_sw.verts.new(base + Vector((0.0, thick, -0.25))),
        ]
        if prev_ring is not None:
            for m in range(4):
                mn = (m + 1) % 4
                bm_sw.faces.new((prev_ring[m], prev_ring[mn], ring[mn], ring[m]))
        prev_ring = ring
    finalize_mesh_obj("zone2_granite_stonewall", bm_sw, mat_stonewall, uv_scale=0.35)

    # Galvanized steel pedestrian guardrail in front of granite wall
    bm_rail = bmesh.new()
    for k in range(segs):
        f0 = k / float(segs)
        f1 = (k + 1) / float(segs)
        p0 = sw_s.lerp(sw_e, f0) + Vector((0.0, -0.55, 0.0))
        p1 = sw_s.lerp(sw_e, f1) + Vector((0.0, -0.55, 0.0))
        add_box_to_bmesh(bm_rail, p0 + Vector((0.0, 0.0, 0.52)), (0.05, 0.05, 1.05))
        mid = (p0 + p1) * 0.5
        seg_l = (p1 - p0).length
        add_box_to_bmesh(bm_rail, mid + Vector((0.0, 0.0, 1.02)), (seg_l, 0.05, 0.05))
        add_box_to_bmesh(bm_rail, mid + Vector((0.0, 0.0, 0.55)), (seg_l, 0.04, 0.04))
    finalize_mesh_obj("zone2_pedestrian_guardrail", bm_rail, mat_guardrail)

    # Connaught Road Curved Teal Arched Pedestrian Footbridge
    fb = z2["connaught_footbridge"]
    fb_c = t2b(*fb["center"])
    fb_span = float(fb["span_z_m"])  # spans across track Y in Blender
    fb_w = float(fb["deck_width_x_m"])
    fb_clr = float(fb["clearance_m"])
    fb_rise = float(fb["arch_rise_m"])

    bm_arch = bmesh.new()
    bm_deck = bmesh.new()
    # Bridge deck & glass side walls
    add_box_to_bmesh(bm_deck, fb_c + Vector((0.0, 0.0, fb_clr + 0.25)), (fb_w, fb_span, 0.50), bevel_width=0.04)
    add_box_to_bmesh(bm_deck, fb_c + Vector((-fb_w * 0.46, 0.0, fb_clr + 1.45)), (0.14, fb_span, 1.90))
    add_box_to_bmesh(bm_deck, fb_c + Vector((fb_w * 0.46, 0.0, fb_clr + 1.45)), (0.14, fb_span, 1.90))
    # Support piers on either side of carriageway
    add_box_to_bmesh(bm_arch, fb_c + Vector((0.0, -fb_span * 0.47, fb_clr * 0.5)), (1.1, 0.9, fb_clr))
    add_box_to_bmesh(bm_arch, fb_c + Vector((0.0, fb_span * 0.47, fb_clr * 0.5)), (1.1, 0.9, fb_clr))
    # Iconic twin parabolic teal steel arches spanning over deck
    arch_segs = 14
    for side_x in (-fb_w * 0.52, fb_w * 0.52):
        for k in range(arch_segs):
            u0 = -1.0 + 2.0 * (k / float(arch_segs))
            u1 = -1.0 + 2.0 * ((k + 1) / float(arch_segs))
            y0 = u0 * (fb_span * 0.5)
            y1 = u1 * (fb_span * 0.5)
            z0 = fb_clr + 0.4 + fb_rise * (1.0 - u0 * u0)
            z1 = fb_clr + 0.4 + fb_rise * (1.0 - u1 * u1)
            p0 = fb_c + Vector((side_x, y0, z0))
            p1 = fb_c + Vector((side_x, y1, z1))
            mid = (p0 + p1) * 0.5
            d = p1 - p0
            seg_len = d.length
            pitch = math.atan2(d.z, d.y)
            mat_seg = (
                Matrix.Translation(mid)
                @ Matrix.Rotation(pitch, 4, "X")
                @ Matrix.Diagonal((0.36, seg_len + 0.08, 0.42, 1.0))
            )
            bmesh.ops.create_cube(bm_arch, size=1.0, matrix=mat_seg)
    finalize_mesh_obj("zone2_connaught_footbridge_teal_arch", bm_arch, mat_teal_arch)
    finalize_mesh_obj("zone2_connaught_footbridge_deck", bm_deck, mat_bridge_glass)

    # Zone 2 Concrete Wall-Lamp Barriers
    wb = z2["wall_lamp_barriers"]
    bm_wb = bmesh.new()
    bm_wl = bmesh.new()
    bx_mid = (wb["start_x"] + wb["end_x"]) * 0.5
    bx_len = wb["end_x"] - wb["start_x"]
    bh = float(wb["height_m"])
    for side_z, lamp_dy in ((wb["left_z"], -0.34), (wb["right_z"], 0.34)):
        c = t2b(bx_mid, 1.38, side_z)
        add_box_to_bmesh(bm_wb, c + Vector((0.0, 0.0, bh * 0.5)), (bx_len, 0.62, bh), bevel_width=0.04)
        x_cur = wb["start_x"] + 2.0
        while x_cur <= wb["end_x"] - 1.0:
            lp = t2b(x_cur, 1.38 + 0.55, side_z) + Vector((0.0, lamp_dy, 0.0))
            add_box_to_bmesh(bm_wl, lp, (0.45, 0.08, 0.22))
            x_cur += float(wb["lamp_spacing_m"])
    finalize_mesh_obj("zone2_wall_lamp_barriers", bm_wb, mat_barrier_conc)
    finalize_mesh_obj("zone2_barrier_warm_lamps", bm_wl, mat_warm_lamp)

    # Zone 2 Iconic Central Landmarks (Bank of China X-Frame, Bank of America Red/Blue, Exchange Cyan/Magenta)
    for lm in z2["landmarks"]:
        pos = t2b(*lm["position"])
        w, d = lm["footprint_m"]
        h = float(lm["height_m"])
        bm_b = bmesh.new()
        bm_e = bmesh.new()
        if lm["id"] == "boc_tower":
            # Stepped 4-quadrant BOC silhouette + signature diagonal X-frame white LED ribs
            add_box_to_bmesh(bm_b, pos + Vector((0.0, 0.0, h * 0.5)), (w, d, h))
            add_box_to_bmesh(bm_b, pos + Vector((-w * 0.22, -d * 0.22, h + 4.5)), (0.22, 0.22, 9.0))
            add_box_to_bmesh(bm_b, pos + Vector((w * 0.22, d * 0.22, h + 4.5)), (0.22, 0.22, 9.0))
            # X-braced diagonal white LED ribs on all 4 vertical faces across 4 tiers
            tiers = 4
            tier_h = h / tiers
            for t in range(tiers):
                zc = (t + 0.5) * tier_h
                # Horizontal tier band
                add_box_to_bmesh(bm_e, pos + Vector((0.0, 0.0, t * tier_h + 0.2)), (w + 0.18, d + 0.18, 0.22))
                diag_len = math.hypot(w, tier_h)
                ang = math.atan2(tier_h, w)
                for face_y in (-d * 0.5 - 0.08, d * 0.5 + 0.08):
                    for sgn in (-1.0, 1.0):
                        m = (
                            Matrix.Translation(pos + Vector((0.0, face_y, zc)))
                            @ Matrix.Rotation(sgn * ang, 4, "Y")
                            @ Matrix.Diagonal((diag_len, 0.16, 0.20, 1.0))
                        )
                        bmesh.ops.create_cube(bm_e, size=1.0, matrix=m)
                for face_x in (-w * 0.5 - 0.08, w * 0.5 + 0.08):
                    for sgn in (-1.0, 1.0):
                        m = (
                            Matrix.Translation(pos + Vector((face_x, 0.0, zc)))
                            @ Matrix.Rotation(sgn * ang, 4, "X")
                            @ Matrix.Diagonal((0.16, diag_len, 0.20, 1.0))
                        )
                        bmesh.ops.create_cube(bm_e, size=1.0, matrix=m)
            finalize_mesh_obj("zone2_boc_tower_body", bm_b, mat_glass_tower)
            finalize_mesh_obj("zone2_boc_tower_x_frame_led", bm_e, mat_boc_led)
        elif lm["id"] == "boa_tower":
            add_box_to_bmesh(bm_b, pos + Vector((0.0, 0.0, h * 0.5)), (w, d, h))
            for col in range(-2, 3):
                for row in range(3):
                    lx = col * 1.4
                    lz = 10.0 + row * 8.5 + (col % 2) * 2.5
                    add_box_to_bmesh(bm_e, pos + Vector((lx, d * 0.5 + 0.08, lz)), (0.35, 0.12, 4.2))
            finalize_mesh_obj("zone2_boa_tower_body", bm_b, mat_boa_body)
            finalize_mesh_obj("zone2_boa_red_strips", bm_e, mat_boa_red)
        else:
            add_box_to_bmesh(bm_b, pos + Vector((0.0, 0.0, h * 0.5)), (w, d, h))
            bm_m = bmesh.new()
            add_box_to_bmesh(bm_e, pos + Vector((-w * 0.5 - 0.08, d * 0.5, h * 0.5)), (0.24, 0.24, h))
            add_box_to_bmesh(bm_e, pos + Vector((w * 0.5 + 0.08, d * 0.5, h * 0.5)), (0.24, 0.24, h))
            add_box_to_bmesh(bm_m, pos + Vector((w * 0.5 + 0.08, -d * 0.5, h * 0.5)), (0.24, 0.24, h))
            finalize_mesh_obj("zone2_exchange_tower_body", bm_b, mat_glass_tower)
            finalize_mesh_obj("zone2_exchange_cyan_trim", bm_e, mat_cyan_led)
            finalize_mesh_obj("zone2_exchange_magenta_trim", bm_m, mat_magenta_led)

    # 6. Zone 3: Causeway Bay Hysan Giant Blue LED + Dense Double-Decker HK Neon Corridor + Zebra Crossing
    z3 = layout["zones"]["zone3_causeway_bay"]
    hy = z3["hysan_mega_led"]
    hy_pos = t2b(*hy["building_center"])
    hy_fw, hy_fd = hy["footprint_m"]
    hy_h = float(hy["building_height_m"])
    bm_hy_b = bmesh.new()
    add_box_to_bmesh(bm_hy_b, hy_pos + Vector((0.0, 0.0, hy_h * 0.5)), (hy_fw, hy_fd, hy_h))
    finalize_mesh_obj("zone3_hysan_podium_tower", bm_hy_b, mat_cwb_facade)

    sc_w, sc_h = hy["screen_size_m"]
    sc_y = float(hy["screen_center_y_m"])
    bm_hy_fr = bmesh.new()
    bm_hy_sc = bmesh.new()
    screen_center = Vector((hy_pos.x - hy_fw * 0.5 - 0.12, hy_pos.y, sc_y))
    add_box_to_bmesh(bm_hy_fr, screen_center + Vector((0.08, 0.0, 0.0)), (0.26, sc_w + 0.6, sc_h + 0.6), bevel_width=0.05)
    add_box_to_bmesh(bm_hy_sc, screen_center + Vector((-0.08, 0.0, 0.0)), (0.08, sc_w, sc_h))
    finalize_mesh_obj("zone3_hysan_led_frame", bm_hy_fr, mat_hysan_frame)
    finalize_mesh_obj("zone3_hysan_mega_led_screen", bm_hy_sc, mat_hysan_screen)

    # Commercial canyon facades & infield blocks
    bm_cwb = bmesh.new()
    nc = z3["neon_commercial_corridor"]
    # South outer commercial row along Z = +38.5
    add_box_to_bmesh(bm_cwb, t2b(0.0, 0.1, 38.6) + Vector((0.0, 0.0, 11.0)), (38.0, 4.4, 22.0))
    # East outer commercial row along X = +38.2
    add_box_to_bmesh(bm_cwb, t2b(38.2, 0.4, 8.0) + Vector((0.0, 0.0, 12.0)), (4.2, 24.0, 24.0))
    for blk in z3["infield_commercial_blocks"]:
        bp = t2b(*blk["position"])
        bw, bd = blk["footprint_m"]
        bh = float(blk["height_m"])
        add_box_to_bmesh(bm_cwb, bp + Vector((0.0, 0.0, bh * 0.5)), (bw, bd, bh))
    finalize_mesh_obj("zone3_cwb_commercial_blocks", bm_cwb, mat_cwb_facade)

    # Double-decker projecting vertical HK neon lightboxes along South corridor (deterministic PRNG)
    sign_bms = [bmesh.new() for _ in neon_palette]
    for s_idx in range(int(nc["vertical_neon_sign_count"])):
        side = -1 if s_idx % 2 == 0 else 1
        x_pos = rng.uniform(float(nc["start_x"]), float(nc["end_x"]))
        z_wall = float(nc["south_side_z"]) if side < 0 else float(nc["north_side_z"])
        z_proj = z_wall - 1.35 if side < 0 else z_wall + 1.35
        elev = rng.uniform(float(nc["elevation_range_m"][0]), float(nc["elevation_range_m"][1]))
        sh = rng.uniform(2.6, 5.2)
        sw_sign = rng.uniform(0.95, 1.55)
        pal_idx = s_idx % len(neon_palette)
        add_box_to_bmesh(sign_bms[pal_idx], t2b(x_pos, elev, z_proj), (0.28, sw_sign, sh))
    for i, bm_n in enumerate(sign_bms):
        if len(bm_n.verts) > 0:
            finalize_mesh_obj(f"zone3_hk_neon_signs_{i}", bm_n, neon_palette[i])
        else:
            bm_n.free()

    # Golden-Yellow HK Zebra Crossing Stripes
    zc = nc["zebra_crossing"]
    zc_c = t2b(*zc["center"])
    bm_zeb = bmesh.new()
    stripe_cnt = int(zc["stripe_count"])
    span_z = float(zc["span_z_m"])
    stripe_w = float(zc["width_x_m"])
    step = span_z / float(stripe_cnt)
    for k in range(stripe_cnt):
        dy = -span_z * 0.5 + (k + 0.5) * step
        add_box_to_bmesh(bm_zeb, zc_c + Vector((0.0, dy, 0.012)), (stripe_w, step * 0.54, 0.012))
    finalize_mesh_obj("zone3_hk_zebra_crossing", bm_zeb, mat_zebra_yellow)

    # 7. Zone 4: Victoria Harbour Water Plane, Skyline Silhouettes & 2 Sky Laser Beams
    z4 = layout["zones"]["zone4_harbour_skyline"]
    wp = z4["water_plane"]
    bm_water = bmesh.new()
    add_box_to_bmesh(bm_water, t2b(*wp["center"]), (float(wp["size_m"][0]), float(wp["size_m"][1]), 0.1))
    finalize_mesh_obj("zone4_victoria_harbour_water", bm_water, mat_harbour_water, uv_scale=0.05)

    bm_sky = bmesh.new()
    bm_sky_acc = bmesh.new()
    for tw in z4["skyline_silhouettes"]:
        tp = t2b(*tw["position"])
        tw_w, tw_d, tw_h = float(tw["width_m"]), float(tw["depth_m"]), float(tw["height_m"])
        add_box_to_bmesh(bm_sky, tp + Vector((0.0, 0.0, tw_h * 0.5)), (tw_w, tw_d, tw_h))
        if tw["id"] == "central_plaza_spire":
            add_box_to_bmesh(bm_sky_acc, tp + Vector((0.0, 0.0, tw_h + 9.0)), (1.2, 1.2, 18.0))
            add_box_to_bmesh(bm_sky_acc, tp + Vector((0.0, -tw_d * 0.5 - 0.15, tw_h * 0.5)), (1.1, 0.25, tw_h * 0.92))
        else:
            add_box_to_bmesh(bm_sky_acc, tp + Vector((0.0, -tw_d * 0.5 - 0.15, tw_h - 1.5)), (tw_w * 0.85, 0.25, 1.8))
    finalize_mesh_obj("zone4_skyline_silhouettes", bm_sky, mat_skyline_dark)
    finalize_mesh_obj("zone4_skyline_crown_accents", bm_sky_acc, mat_skyline_gold)

    # 2 Diagonal Skyward Laser Beam Placeholder Meshes
    for lz in z4["sky_lasers"]:
        p0 = t2b(*lz["origin"])
        p1 = t2b(*lz["target"])
        d = p1 - p0
        length = d.length
        mid = (p0 + p1) * 0.5
        quat = Vector((0.0, 0.0, 1.0)).rotation_difference(d.normalized())
        bm_l = bmesh.new()
        mat_l = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
        bmesh.ops.create_cone(
            bm_l,
            cap_ends=False,
            segments=10,
            radius1=0.25,
            radius2=1.45,
            depth=length,
            matrix=mat_l,
        )
        finalize_mesh_obj(f"zone4_{lz['id']}", bm_l, mat_laser_beam, smooth=True)

    # Export track_clean.glb
    out_path = RAW_ASSETS_DIR / "track_clean.glb"
    export_glb_safe(out_path, selected_only=False)
    tris = count_scene_tris(list(bpy.context.scene.objects))
    print(f"[TRACK] Exported {out_path} | Objects: {len(bpy.context.scene.objects)} | Tris: {tris:,}")
    return out_path


# =============================================================================
# PART B: Hero Car Normalizer OR Procedural Matte-Red Widebody Huracan Builder
# =============================================================================
def set_origin_to_world_point(obj: bpy.types.Object, world_pt: Vector) -> None:
    """Move object origin to exact world_pt without moving world-space geometry."""
    inv = obj.matrix_world.inverted()
    local_pt = inv @ world_pt
    delta = Matrix.Translation(-local_pt)
    obj.data.transform(delta)
    obj.matrix_world.translation = world_pt


def build_procedural_widebody_huracan(layout: dict) -> None:
    """
    Generate a low-slung widebody matte-red Lamborghini Huracan aligned to
    refs/11_hero_car_studio.jpeg (+ refs/06 & refs/07 rear taillights).
    Blender convention: +Y Forward (exports to glTF -Z Forward), +X Right, +Z Up.
    Tires rest flush on Z = 0.000m.
    """
    dims = layout["hero_car"]["dimensions_m"]
    L = float(dims["length"])          # 4.52m
    W = float(dims["width"])           # 2.08m
    H = float(dims["height"])          # 1.165m
    wb = float(dims["wheelbase"])      # 2.62m
    ft = float(dims["front_track"])    # 1.74m
    rt = float(dims["rear_track"])     # 1.78m
    rf = float(dims["front_wheel_diameter"]) * 0.5  # 0.335m
    rr = float(dims["rear_wheel_diameter"]) * 0.5   # 0.345m
    clr = float(dims["ground_clearance"])           # 0.095m

    # Materials matched to refs/11_hero_car_studio.jpeg
    mat_matte_red = make_pbr_material(
        "mat_huracan_matte_red", "#B81D24", roughness=0.44, metallic=0.22, coat_weight=0.16, coat_roughness=0.38
    )
    mat_carbon = make_pbr_material(
        "mat_carbon_fiber", "#1B1D21", roughness=0.28, metallic=0.15, coat_weight=0.65, coat_roughness=0.18
    )
    mat_glass = make_pbr_material(
        "mat_tinted_glass", "#090C12", roughness=0.06, metallic=0.10, coat_weight=1.0, coat_roughness=0.04
    )
    mat_tire = make_pbr_material("mat_tire_rubber", "#151618", roughness=0.72, metallic=0.0)
    mat_rim = make_pbr_material("mat_gunmetal_rim", "#34373D", roughness=0.26, metallic=0.88)
    mat_rotor = make_pbr_material("mat_brake_rotor", "#6E7278", roughness=0.34, metallic=0.85)
    mat_caliper = make_pbr_material("mat_red_caliper", "#D41A22", roughness=0.32, metallic=0.25)
    mat_drl = make_pbr_material(
        "mat_headlight_drl", "#F4FAFF", roughness=0.1, emission_hex="#F4FAFF", emission_strength=6.5
    )
    mat_taillight = make_pbr_material(
        "mat_taillight_led", "#FF1424", roughness=0.1, emission_hex="#FF1424", emission_strength=7.5
    )
    mat_hk_plate = make_pbr_material(
        "mat_hk_yellow_plate", "#F2C220", roughness=0.32, emission_hex="#F2C220", emission_strength=0.45
    )

    chassis_parts: List[bpy.types.Object] = []

    def add_part(name: str, bm: bmesh.types.BMesh, mat: bpy.types.Material, smooth: bool = True) -> None:
        obj = finalize_mesh_obj(name, bm, mat, smooth=smooth, uv_scale=0.5)
        chassis_parts.append(obj)

    # 1. Sculpted Wedge Huracan Main Body Shell (profile stations along Y from rear -2.22 to nose +2.22)
    # Station: (y, half_width_bottom, half_width_belt, half_width_roof, z_bottom, z_belt, z_roof)
    stations = [
        (-2.22, 0.90, 0.94, 0.62, 0.24, 0.84, 0.84),  # Rear fascia
        (-1.85, 0.96, 1.01, 0.68, 0.14, 0.92, 0.96),  # Rear decklid / widebody haunch
        (-1.31, 0.98, 1.04, 0.70, 0.14, 0.94, 1.04),  # Rear axle widebody peak
        (-0.55, 0.95, 0.98, 0.66, 0.13, 0.88, 1.155), # Rear roof peak
        (0.10,  0.94, 0.96, 0.62, 0.13, 0.84, 1.165), # Cabin apex
        (0.85,  0.95, 0.98, 0.64, 0.13, 0.78, 0.86),  # Windshield base
        (1.31,  0.96, 1.02, 0.66, 0.13, 0.72, 0.73),  # Front axle widebody peak
        (1.92,  0.92, 0.90, 0.58, 0.12, 0.56, 0.56),  # Sloping Huracan nose
        (2.22,  0.80, 0.72, 0.44, 0.14, 0.42, 0.42),  # Sharp angular nose tip
    ]
    bm_body = bmesh.new()
    rings = []
    for (y, hwb, hwm, hwr, zb, zm, zr) in stations:
        prof = [
            Vector((-hwb, y, zb)),
            Vector((-hwm, y, zm)),
            Vector((-hwr, y, zr)),
            Vector((hwr, y, zr)),
            Vector((hwm, y, zm)),
            Vector((hwb, y, zb)),
        ]
        rings.append([bm_body.verts.new(p) for p in prof])
    for i in range(len(rings) - 1):
        for k in range(6):
            kn = (k + 1) % 6
            bm_body.faces.new((rings[i][k], rings[i][kn], rings[i + 1][kn], rings[i + 1][k]))
    # Cap front & rear
    bm_body.faces.new(list(reversed(rings[0])))
    bm_body.faces.new(rings[-1])
    # Subtle bevel on body edges for crisp matte-red highlight rolloff
    bmesh.ops.bevel(bm_body, geom=list(bm_body.edges), offset=0.035, segments=2, affect="EDGES", clamp_overlap=True)
    add_part("_part_body_shell", bm_body, mat_matte_red, smooth=True)

    # 2. Riveted Widebody Overfender Arches (4 flared arches matching 11_hero_car_studio)
    bm_flares = bmesh.new()
    for sx in (-1.0, 1.0):
        for (ay, rad, w_off) in ((wb * 0.5, rf + 0.06, ft * 0.5 + 0.14), (-wb * 0.5, rr + 0.06, rt * 0.5 + 0.16)):
            arch_pts = 10
            prev = None
            for k in range(arch_pts + 1):
                ang = math.radians(-15.0 + 210.0 * (k / float(arch_pts)))
                cy = ay + math.cos(ang) * rad
                cz = rad + math.sin(ang) * (rad * 0.88)
                cz = max(0.14, cz)
                v_in = bm_flares.verts.new(Vector((sx * (w_off - 0.12), cy, cz)))
                v_out = bm_flares.verts.new(Vector((sx * w_off, cy, cz - 0.02)))
                v_bot = bm_flares.verts.new(Vector((sx * w_off, cy, max(0.12, cz - 0.09))))
                v_inb = bm_flares.verts.new(Vector((sx * (w_off - 0.12), cy, max(0.12, cz - 0.09))))
                ring = [v_in, v_out, v_bot, v_inb]
                if prev is not None:
                    for m in range(4):
                        mn = (m + 1) % 4
                        if sx > 0:
                            bm_flares.faces.new((prev[m], prev[mn], ring[mn], ring[m]))
                        else:
                            bm_flares.faces.new((prev[mn], prev[m], ring[m], ring[mn]))
                prev = ring
    add_part("_part_widebody_flares", bm_flares, mat_matte_red, smooth=True)

    # 3. Exposed Carbon-Fiber Aero Kit (front splitter, side skirts, fender louvers, mirrors, swan-neck GT wing, diffuser)
    bm_cf = bmesh.new()
    # Front chin splitter + endplates (at exact ground clearance 0.095m)
    add_box_to_bmesh(bm_cf, Vector((0.0, 2.08, clr + 0.02)), (1.96, 0.42, 0.04), bevel_width=0.008)
    for sx in (-1.0, 1.0):
        add_box_to_bmesh(bm_cf, Vector((sx * 0.99, 2.02, clr + 0.08)), (0.04, 0.36, 0.14), bevel_width=0.006)
        # Front intake vertical strakes
        add_box_to_bmesh(bm_cf, Vector((sx * 0.42, 2.14, clr + 0.09)), (0.03, 0.18, 0.14))
        # Side skirt blade + rear vertical winglet ahead of rear tire
        add_box_to_bmesh(bm_cf, Vector((sx * 1.01, 0.0, clr + 0.03)), (0.14, 1.88, 0.05), bevel_width=0.008)
        add_box_to_bmesh(bm_cf, Vector((sx * 1.04, -0.82, clr + 0.11)), (0.04, 0.24, 0.18), bevel_width=0.006)
        # 5-slot front fender carbon louvers
        for slot in range(5):
            add_box_to_bmesh(bm_cf, Vector((sx * 0.83, 1.08 + slot * 0.085, 0.755)), (0.18, 0.04, 0.025))
        # Wing mirrors
        add_box_to_bmesh(bm_cf, Vector((sx * 0.92, 0.62, 0.84)), (0.20, 0.14, 0.09), bevel_width=0.015)
        # Swan-neck rear GT wing uprights & endplates
        add_box_to_bmesh(bm_cf, Vector((sx * 0.46, -1.96, 1.02)), (0.04, 0.16, 0.24))
        add_box_to_bmesh(bm_cf, Vector((sx * 0.92, -2.06, 1.13)), (0.035, 0.30, 0.16), bevel_width=0.005)
    # Main GT wing blade
    add_box_to_bmesh(bm_cf, Vector((0.0, -2.06, 1.14)), (1.84, 0.26, 0.04), bevel_width=0.01)
    # Aggressive rear diffuser & vertical fins
    add_box_to_bmesh(bm_cf, Vector((0.0, -2.14, 0.18)), (1.76, 0.26, 0.18), bevel_width=0.01)
    for fx in (-0.52, -0.26, 0.0, 0.26, 0.52):
        add_box_to_bmesh(bm_cf, Vector((fx, -2.20, 0.17)), (0.03, 0.20, 0.16))
    # Front honeycomb grille recess
    add_box_to_bmesh(bm_cf, Vector((0.0, 2.15, 0.24)), (1.64, 0.12, 0.20))
    add_part("_part_carbon_aero", bm_cf, mat_carbon, smooth=False)

    # 4. Dark Tinted Cockpit Glass (windshield, side glass, louvered engine glass)
    bm_gl = bmesh.new()
    add_box_to_bmesh(bm_gl, Vector((0.0, 0.42, 0.99)), (1.22, 1.12, 0.28), bevel_width=0.03)
    add_box_to_bmesh(bm_gl, Vector((0.0, -0.75, 1.01)), (1.16, 1.10, 0.22), bevel_width=0.025)
    add_part("_part_cockpit_glass", bm_gl, mat_glass, smooth=True)

    # 5. Angular Double-Y Front Headlight DRLs, Widebody Rear LED Taillight Bar & HK Yellow Rear Plate
    bm_hl = bmesh.new()
    for sx in (-1.0, 1.0):
        add_box_to_bmesh(bm_hl, Vector((sx * 0.68, 1.88, 0.54)), (0.34, 0.26, 0.07), rot_z=sx * 0.32)
    add_part("_part_headlights", bm_hl, mat_drl, smooth=False)

    bm_tl = bmesh.new()
    add_box_to_bmesh(bm_tl, Vector((0.0, -2.23, 0.68)), (1.74, 0.05, 0.075), bevel_width=0.008)
    for sx in (-1.0, 1.0):
        add_box_to_bmesh(bm_tl, Vector((sx * 0.72, -2.23, 0.68)), (0.42, 0.06, 0.11), bevel_width=0.008)
    add_part("_part_taillight_bar", bm_tl, mat_taillight, smooth=False)

    bm_pl = bmesh.new()
    add_box_to_bmesh(bm_pl, Vector((0.0, -2.24, 0.48)), (0.52, 0.02, 0.11))
    add_part("_part_hk_rear_plate", bm_pl, mat_hk_plate, smooth=False)

    # 6. Fixed Red Brake Calipers (stay on chassis_body so they don't spin with rims)
    wheel_specs = [
        ("wheel_fl", Vector((-ft * 0.5, wb * 0.5, rf)), rf, 0.265, -1.0),
        ("wheel_fr", Vector((ft * 0.5, wb * 0.5, rf)), rf, 0.265, 1.0),
        ("wheel_rl", Vector((-rt * 0.5, -wb * 0.5, rr)), rr, 0.325, -1.0),
        ("wheel_rr", Vector((rt * 0.5, -wb * 0.5, rr)), rr, 0.325, 1.0),
    ]
    bm_cal = bmesh.new()
    for (_, wpos, wrad, wwid, sx) in wheel_specs:
        cal_pos = wpos + Vector((-sx * 0.02, -0.14 if wpos.y > 0 else 0.14, 0.04))
        add_box_to_bmesh(bm_cal, cal_pos, (0.09, 0.11, 0.17), bevel_width=0.015)
    add_part("_part_brake_calipers", bm_cal, mat_caliper, smooth=True)

    # Join all chassis sub-parts into single named node: chassis_body (origin at 0,0,0)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in chassis_parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = chassis_parts[0]
    bpy.ops.object.join()
    chassis = bpy.context.active_object
    chassis.name = "chassis_body"
    chassis.data.name = "chassis_body_mesh"
    set_origin_to_world_point(chassis, Vector((0.0, 0.0, 0.0)))

    # 7. Four Independent Wheels (wheel_fl, wheel_fr, wheel_rl, wheel_rr) with exact geometric-center origins
    for (wname, wpos, wrad, wwid, sx) in wheel_specs:
        parts = []
        rot_x_axis = Matrix.Rotation(math.pi * 0.5, 4, "Y")

        # Tire cylinder with beveled sidewall
        bm_t = bmesh.new()
        bmesh.ops.create_cone(
            bm_t,
            cap_ends=True,
            segments=28,
            radius1=wrad,
            radius2=wrad,
            depth=wwid,
            matrix=Matrix.Translation(wpos) @ rot_x_axis,
        )
        bmesh.ops.bevel(bm_t, geom=list(bm_t.edges), offset=0.035, segments=2, affect="EDGES", clamp_overlap=True)
        parts.append(finalize_mesh_obj(f"_{wname}_tire", bm_t, mat_tire, smooth=True))

        # Satin-gunmetal 10-spoke Y-forged rim + outer barrel
        bm_r = bmesh.new()
        rim_rad = wrad * 0.72
        bmesh.ops.create_cone(
            bm_r,
            cap_ends=True,
            segments=24,
            radius1=rim_rad,
            radius2=rim_rad,
            depth=wwid + 0.012,
            matrix=Matrix.Translation(wpos) @ rot_x_axis,
        )
        for sp in range(10):
            ang = (2.0 * math.pi * sp) / 10.0
            dy = math.cos(ang) * (rim_rad * 0.48)
            dz = math.sin(ang) * (rim_rad * 0.48)
            sp_mat = (
                Matrix.Translation(wpos + Vector((sx * (wwid * 0.46), dy, dz)))
                @ Matrix.Rotation(ang, 4, "X")
                @ Matrix.Diagonal((0.035, rim_rad * 0.92, 0.028, 1.0))
            )
            bmesh.ops.create_cube(bm_r, size=1.0, matrix=sp_mat)
        parts.append(finalize_mesh_obj(f"_{wname}_rim", bm_r, mat_rim, smooth=False))

        # Brake rotor disc
        bm_d = bmesh.new()
        bmesh.ops.create_cone(
            bm_d,
            cap_ends=True,
            segments=20,
            radius1=rim_rad * 0.80,
            radius2=rim_rad * 0.80,
            depth=0.032,
            matrix=Matrix.Translation(wpos + Vector((-sx * 0.04, 0.0, 0.0))) @ rot_x_axis,
        )
        parts.append(finalize_mesh_obj(f"_{wname}_rotor", bm_d, mat_rotor, smooth=True))

        bpy.ops.object.select_all(action="DESELECT")
        for p in parts:
            p.select_set(True)
        bpy.context.view_layer.objects.active = parts[0]
        bpy.ops.object.join()
        wobj = bpy.context.active_object
        wobj.name = wname
        wobj.data.name = f"{wname}_mesh"
        # Guarantee wheel origin sits strictly at its exact geometric center
        set_origin_to_world_point(wobj, wpos)


def normalize_existing_hero_car(raw_path: Path, layout: dict) -> None:
    """
    Import existing assets/raw/hero_car.glb, normalize to 1 unit = 1m (length = 4.52m,
    bottom flush at Z = 0), enforce <= 45,000 tris, and split into chassis_body +
    wheel_fl, wheel_fr, wheel_rl, wheel_rr with centered wheel origins.
    """
    dims = layout["hero_car"]["dimensions_m"]
    target_len = float(dims["length"])
    wb = float(dims["wheelbase"])
    ft = float(dims["front_track"])
    rt = float(dims["rear_track"])
    rf = float(dims["front_wheel_diameter"]) * 0.5
    rr = float(dims["rear_wheel_diameter"]) * 0.5

    bpy.ops.import_scene.gltf(filepath=str(raw_path))
    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not mesh_objs:
        raise RuntimeError(f"Imported {raw_path} contained zero mesh objects.")

    # Apply existing transforms so bounding box is in world meters
    bpy.ops.object.select_all(action="DESELECT")
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Compute global bounding box across all imported meshes
    all_pts = [o.matrix_world @ Vector(c) for o in mesh_objs for c in o.bound_box]
    min_v = Vector((min(p.x for p in all_pts), min(p.y for p in all_pts), min(p.z for p in all_pts)))
    max_v = Vector((max(p.x for p in all_pts), max(p.y for p in all_pts), max(p.z for p in all_pts)))
    size = max_v - min_v

    # Ensure long axis aligns to Blender +Y (if X is longest, rotate 90 deg around Z)
    rot_fix = Matrix.Identity(4)
    if size.x > size.y * 1.15:
        rot_fix = Matrix.Rotation(math.pi * 0.5, 4, "Z")
        for o in mesh_objs:
            o.data.transform(rot_fix)
        all_pts = [o.matrix_world @ Vector(c) for o in mesh_objs for c in o.bound_box]
        min_v = Vector((min(p.x for p in all_pts), min(p.y for p in all_pts), min(p.z for p in all_pts)))
        max_v = Vector((max(p.x for p in all_pts), max(p.y for p in all_pts), max(p.z for p in all_pts)))
        size = max_v - min_v

    # Scale uniformly to exact target length (4.52m) and seat lowest vertex flush on Z = 0.000m
    scale_factor = target_len / max(size.y, 1e-4)
    center_xy = Vector(((min_v.x + max_v.x) * 0.5, (min_v.y + max_v.y) * 0.5, min_v.z))
    norm_mat = Matrix.Scale(scale_factor, 4) @ Matrix.Translation(-center_xy)
    for o in mesh_objs:
        o.data.transform(norm_mat)
        ensure_box_uvs(o.data, scale=0.5)

    # Try matching pre-named wheel objects; otherwise spatially extract 4 wheel volumes
    required_wheels = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"]
    found_wheels: Dict[str, bpy.types.Object] = {}
    body_objs: List[bpy.types.Object] = []

    for o in mesh_objs:
        lname = o.name.lower()
        if any(k in lname for k in ("wheel", "tire", "tyre", "rim")):
            pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
            ctr = sum(pts, Vector((0.0, 0.0, 0.0))) / len(pts)
            key = f"wheel_{'f' if ctr.y >= 0 else 'r'}{'l' if ctr.x < 0 else 'r'}"
            if key not in found_wheels:
                found_wheels[key] = o
            else:
                body_objs.append(o)
        else:
            body_objs.append(o)

    if len(found_wheels) == 4:
        for wname, wobj in found_wheels.items():
            wobj.name = wname
            pts = [wobj.matrix_world @ Vector(c) for c in wobj.bound_box]
            ctr = sum(pts, Vector((0.0, 0.0, 0.0))) / len(pts)
            set_origin_to_world_point(wobj, ctr)
        bpy.ops.object.select_all(action="DESELECT")
        for b in body_objs:
            b.select_set(True)
        bpy.context.view_layer.objects.active = body_objs[0]
        if len(body_objs) > 1:
            bpy.ops.object.join()
        chassis = bpy.context.active_object
        chassis.name = "chassis_body"
        set_origin_to_world_point(chassis, Vector((0.0, 0.0, 0.0)))
    else:
        # Join all into one mesh and partition faces inside 4 wheel-well bounding boxes
        bpy.ops.object.select_all(action="DESELECT")
        for o in mesh_objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = mesh_objs[0]
        if len(mesh_objs) > 1:
            bpy.ops.object.join()
        merged = bpy.context.active_object
        merged.name = "chassis_body"

        wheel_boxes = {
            "wheel_fl": (Vector((-ft * 0.5, wb * 0.5, rf)), Vector((0.24, rf + 0.04, rf + 0.04))),
            "wheel_fr": (Vector((ft * 0.5, wb * 0.5, rf)), Vector((0.24, rf + 0.04, rf + 0.04))),
            "wheel_rl": (Vector((-rt * 0.5, -wb * 0.5, rr)), Vector((0.27, rr + 0.04, rr + 0.04))),
            "wheel_rr": (Vector((rt * 0.5, -wb * 0.5, rr)), Vector((0.27, rr + 0.04, rr + 0.04))),
        }

        bm_src = bmesh.new()
        bm_src.from_mesh(merged.data)
        bm_src.faces.ensure_lookup_table()
        wheel_face_map: Dict[str, List[int]] = {k: [] for k in required_wheels}

        for f in bm_src.faces:
            fc = f.calc_center_median()
            for wname, (wctr, half_ext) in wheel_boxes.items():
                if (
                    abs(fc.x - wctr.x) <= half_ext.x
                    and abs(fc.y - wctr.y) <= half_ext.y
                    and abs(fc.z - wctr.z) <= half_ext.z
                ):
                    wheel_face_map[wname].append(f.index)
                    break

        src_mats = list(merged.data.materials)
        removed_indices = set()
        for wname, f_indices in wheel_face_map.items():
            wctr = wheel_boxes[wname][0]
            if f_indices:
                removed_indices.update(f_indices)
                bm_w = bm_src.copy()
                bm_w.faces.ensure_lookup_table()
                keep = set(f_indices)
                del_faces = [f for f in bm_w.faces if f.index not in keep]
                bmesh.ops.delete(bm_w, geom=del_faces, context="FACES")
                wobj = finalize_mesh_obj(wname, bm_w, smooth=True, preserve_uvs=True)
                for m in src_mats:
                    wobj.data.materials.append(m)
                pts = [wobj.matrix_world @ Vector(c) for c in wobj.bound_box]
                real_ctr = sum(pts, Vector((0.0, 0.0, 0.0))) / len(pts)
                set_origin_to_world_point(wobj, real_ctr)
            else:
                # Fallback placeholder wheel if source GLB had no geometry inside wheel well
                bm_w = bmesh.new()
                bmesh.ops.create_cone(
                    bm_w,
                    cap_ends=True,
                    segments=24,
                    radius1=rf if "f" in wname else rr,
                    radius2=rf if "f" in wname else rr,
                    depth=0.28,
                    matrix=Matrix.Translation(wctr) @ Matrix.Rotation(math.pi * 0.5, 4, "Y"),
                )
                wobj = finalize_mesh_obj(wname, bm_w, smooth=True)
                set_origin_to_world_point(wobj, wctr)

        if removed_indices:
            del_body = [f for f in bm_src.faces if f.index in removed_indices]
            bmesh.ops.delete(bm_src, geom=del_body, context="FACES")
            bm_src.to_mesh(merged.data)
        bm_src.free()
        set_origin_to_world_point(merged, Vector((0.0, 0.0, 0.0)))

    # Enforce hard triangle redline (<= 45,000 tris) with safe margin at 42,000 tris
    car_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    total_tris = count_scene_tris(car_objs)
    if total_tris > 45000:
        ratio = 42000.0 / float(total_tris)
        print(f"[HERO_CAR] Over 45k budget ({total_tris:,} tris) -> applying Decimate ratio={ratio:.4f}")
        for o in car_objs:
            mod = o.modifiers.new(name="BudgetDecimate", type="DECIMATE")
            mod.ratio = max(0.05, min(1.0, ratio))


def build_or_prep_hero_car(layout: dict) -> Path:
    clear_scene()
    raw_input = RAW_ASSETS_DIR / "hero_car.glb"
    out_path = RAW_ASSETS_DIR / "hero_car_clean.glb"

    if raw_input.exists():
        print(f"[HERO_CAR] Found source model: {raw_input} -> normalizing & splitting 5 parts...")
        normalize_existing_hero_car(raw_input, layout)
    else:
        print(
            f"[HERO_CAR] {raw_input} not found -> generating procedural matte-red widebody Huracan "
            f"(aligned to refs/11_hero_car_studio.jpeg)..."
        )
        build_procedural_widebody_huracan(layout)

    # Clean orphan empties and export strictly the 5 required nodes
    required_nodes = ["chassis_body", "wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"]
    for obj in list(bpy.context.scene.objects):
        if obj.name not in required_nodes:
            bpy.data.objects.remove(obj, do_unlink=True)

    export_glb_safe(out_path, selected_only=False)

    # Print verification report
    car_objs = [bpy.data.objects[n] for n in required_nodes if n in bpy.data.objects]
    tris = count_scene_tris(car_objs)
    all_pts = [o.matrix_world @ Vector(c) for o in car_objs for c in o.bound_box]
    min_v = Vector((min(p.x for p in all_pts), min(p.y for p in all_pts), min(p.z for p in all_pts)))
    max_v = Vector((max(p.x for p in all_pts), max(p.y for p in all_pts), max(p.z for p in all_pts)))
    dim = max_v - min_v
    print(
        f"[HERO_CAR] Exported {out_path} | Nodes: {[o.name for o in car_objs]} | "
        f"Dims(W x L x H): {dim.x:.3f}m x {dim.y:.3f}m x {dim.z:.3f}m | "
        f"Z_min: {min_v.z:.4f}m | Tris: {tris:,} (limit <= 45,000)"
    )
    for w in required_nodes[1:]:
        if w in bpy.data.objects:
            loc = bpy.data.objects[w].location
            print(f"           Origin {w}: Blender({loc.x:+.3f}, {loc.y:+.3f}, {loc.z:+.3f})")
    return out_path


# =============================================================================
# Entrypoint
# =============================================================================
def main() -> None:
    if not LAYOUT_PATH.exists():
        raise FileNotFoundError(f"Missing layout blueprint: {LAYOUT_PATH}")
    with LAYOUT_PATH.open("r", encoding="utf-8") as f:
        layout = json.load(f)

    RAW_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    print("======================================================================")
    print(f" HK Night Racer — Blender {bpy.app.version_string} Offline Asset Prep")
    print("======================================================================")
    build_track_clean(layout)
    build_or_prep_hero_car(layout)
    print("======================================================================")
    print(" DONE: Open tools/qc-viewer.html to inspect GLBs with AgX tone mapping.")
    print("======================================================================")


if __name__ == "__main__":
    main()
