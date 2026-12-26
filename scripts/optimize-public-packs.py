#!/usr/bin/env python3
"""
Optimizes and expands the public Explorer asset packs in apps/explorer/public/:
  - Stage A (sounds.pk2): WAV -> Ogg Vorbis (q=4, 22050 Hz mono, ZIP_STORED).
  - Stage B (beasts.pk2, people.pk2): Animated, UV-safe, manifold half-edge MD2
    decimation + texCoord deduplication + glCommands strip + Zopfli DEFLATE.
  - Stage C (hd.pk2, outdoor.pk2): Synthesizes original Berserker-format `.lit`
    relighting files from BSP geometry/lights + skybox sun vectors, synthesizes
    sparse `*_light.webp` emissive glow masks for glowing textures, and repacks
    with `.webp`/`.ogg` ZIP_STORED and `.bsp`/`.lit`/`.json`/`.txt` Zopfli-deflated.

Run via:
  uv run --with pillow --with numpy --with zopfli python3 scripts/optimize-public-packs.py
"""
from __future__ import annotations

import argparse
import heapq
import io
import math
import os
import re
import shutil
import struct
import subprocess
import tempfile
import time
import zipfile
import zlib
from collections import defaultdict
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image
import zopfli.zlib


REPO_ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = REPO_ROOT / "apps" / "explorer" / "public"
OUTDOOR_MAPS = ("teamjungle", "beach", "winter", "dusty", "actcity3")
SURF_LIGHT = 0x1
SURF_SKY = 0x4
SURF_WARP = 0x8
SURF_TRANS33 = 0x10
SURF_TRANS66 = 0x20
SURF_NODRAW = 0x80


# ---------------------------------------------------------------------------
# Standard ZIP writer with Zopfli raw RFC 1951 DEFLATE
# ---------------------------------------------------------------------------

def write_zopfli_zip(out_path: Path, entries: list[tuple[str, bytes, bool]], iterations: int = 5) -> None:
    """Writes a valid ZIP archive using Zopfli deflate for compressible entries and STORED otherwise."""
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
    dos_time = 0
    dos_date = (2026 - 1980) << 9 | (1 << 5) | 1
    central_records: list[bytes] = []
    offset = 0

    with open(tmp_path, "wb") as f:
        for name, raw, compress in entries:
            name_bytes = name.replace("\\", "/").encode("utf-8")
            crc = zlib.crc32(raw) & 0xFFFFFFFF
            if compress and len(raw) > 0:
                comp = zopfli.zlib.compress(raw, numiterations=iterations)[2:-4]
                if len(comp) < len(raw):
                    method = 8
                    payload = comp
                else:
                    method = 0
                    payload = raw
            else:
                method = 0
                payload = raw

            local_hdr = struct.pack(
                "<IHHHHHIIIHH",
                0x04034B50,
                20,  # version needed
                0x0800 if any(b > 127 for b in name_bytes) else 0,
                method,
                dos_time,
                dos_date,
                crc,
                len(payload),
                len(raw),
                len(name_bytes),
                0,
            )
            f.write(local_hdr)
            f.write(name_bytes)
            f.write(payload)

            central_records.append(
                struct.pack(
                    "<IHHHHHHIIIHHHHHII",
                    0x02014B50,
                    20,
                    20,
                    0x0800 if any(b > 127 for b in name_bytes) else 0,
                    method,
                    dos_time,
                    dos_date,
                    crc,
                    len(payload),
                    len(raw),
                    len(name_bytes),
                    0,
                    0,
                    0,
                    0,
                    0,
                    offset,
                )
                + name_bytes
            )
            offset += len(local_hdr) + len(name_bytes) + len(payload)

        cd_offset = offset
        cd_bytes = b"".join(central_records)
        f.write(cd_bytes)
        eocd = struct.pack(
            "<IHHHHIIH",
            0x06054B50,
            0,
            0,
            len(entries),
            len(entries),
            len(cd_bytes),
            cd_offset,
            0,
        )
        f.write(eocd)

    with zipfile.ZipFile(tmp_path, "r") as zf:
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f"Corrupt ZIP entry {bad} in {tmp_path}")
    tmp_path.replace(out_path)


# ---------------------------------------------------------------------------
# Stage A: sounds.pk2 (WAV -> Ogg Vorbis)
# ---------------------------------------------------------------------------

def optimize_sounds(src_pk2: Path, dst_pk2: Path) -> None:
    print(f"\n[Stage A] Optimizing {dst_pk2.name} (WAV -> Ogg Vorbis q=4, 22050 Hz mono)...")
    t0 = time.time()
    entries: list[tuple[str, bytes, bool]] = []
    with zipfile.ZipFile(src_pk2, "r") as zf, tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for info in sorted(zf.infolist(), key=lambda i: i.filename):
            if info.is_dir():
                continue
            raw = zf.read(info.filename)
            low = info.filename.lower()
            if low.endswith(".wav"):
                in_wav = tmp / "in.wav"
                out_ogg = tmp / "out.ogg"
                in_wav.write_bytes(raw)
                subprocess.run(
                    [
                        "ffmpeg", "-y", "-v", "error", "-i", str(in_wav),
                        "-c:a", "libvorbis", "-q:a", "4", "-ar", "22050", "-ac", "1",
                        str(out_ogg),
                    ],
                    check=True,
                )
                entries.append((info.filename[:-4] + ".ogg", out_ogg.read_bytes(), False))
            elif low.endswith(".ogg"):
                entries.append((info.filename, raw, False))
            else:
                entries.append((info.filename, raw, True))
    write_zopfli_zip(dst_pk2, entries)
    print(f"  {src_pk2.stat().st_size/1048576:.2f} -> {dst_pk2.stat().st_size/1048576:.2f} MiB ({len(entries)} entries, {time.time()-t0:.1f}s)")


# ---------------------------------------------------------------------------
# Stage B: Animated UV-safe half-edge MD2 decimation + lossless cleanup
# ---------------------------------------------------------------------------

def parse_md2_raw(data: bytes) -> dict:
    hdr = struct.unpack_from("<17i", data, 0)
    (magic, ver, sw, sh, fsize, nskins, nverts, nst, ntris, nglcmds, nframes,
     oskins, ost, otris, oframes, oglcmds, oend) = hdr
    if magic != 0x32504449 or ver != 8:
        raise ValueError(f"Not an MD2 v8 file (magic={hex(magic)}, ver={ver})")
    skins = data[oskins:oskins + nskins * 64]
    st = [struct.unpack_from("<2h", data, ost + i * 4) for i in range(nst)]
    tris = [struct.unpack_from("<6H", data, otris + i * 12) for i in range(ntris)]
    frames = []
    for fi in range(nframes):
        off = oframes + fi * fsize
        scale = struct.unpack_from("<3f", data, off)
        trans = struct.unpack_from("<3f", data, off + 12)
        name = data[off + 24:off + 40]
        verts = np.frombuffer(data, dtype=np.uint8, count=nverts * 4, offset=off + 40).reshape(nverts, 4).copy()
        frames.append((scale, trans, name, verts))
    return {
        "skin_w": sw,
        "skin_h": sh,
        "skins": skins,
        "st": st,
        "tris": tris,
        "frames": frames,
        "nverts": nverts,
    }


def serialize_md2_opt(md2: dict, keep_verts: np.ndarray, new_tris: list[tuple[int, int, int, int, int, int]]) -> bytes:
    """Rebuilds MD2 with compacted surviving vertices, deduplicated texCoords, and stripped glCommands."""
    sw = md2["skin_w"]
    sh = md2["skin_h"]
    skins = md2["skins"]
    nskins = len(skins) // 64
    old_st = md2["st"]
    frames = md2["frames"]
    nverts = len(keep_verts)

    # Deduplicate surviving texCoords
    st_map: dict[tuple[int, int], int] = {}
    new_st: list[tuple[int, int]] = []
    compact_tris = bytearray()

    def intern_tc(old_idx: int) -> int:
        uv = old_st[old_idx]
        hit = st_map.get(uv)
        if hit is None:
            hit = len(new_st)
            st_map[uv] = hit
            new_st.append(uv)
        return hit

    for v0, v1, v2, t0, t1, t2 in new_tris:
        compact_tris += struct.pack("<6H", v0, v1, v2, intern_tc(t0), intern_tc(t1), intern_tc(t2))

    st_bytes = b"".join(struct.pack("<2h", s, t) for s, t in new_st)
    fsize = 40 + nverts * 4
    frames_buf = bytearray()
    for scale, trans, name, verts in frames:
        frames_buf += struct.pack("<6f", scale[0], scale[1], scale[2], trans[0], trans[1], trans[2])
        frames_buf += name
        frames_buf += verts[keep_verts].tobytes()

    oskins = 68
    ost = oskins + len(skins)
    otris = ost + len(st_bytes)
    oframes = otris + len(compact_tris)
    oglcmds = oframes + len(frames_buf)
    oend = oglcmds
    hdr = struct.pack(
        "<17i",
        0x32504449, 8, sw, sh, fsize, nskins, nverts, len(new_st), len(new_tris), 0, len(frames),
        oskins, ost, otris, oframes, oglcmds, oend,
    )
    return hdr + skins + st_bytes + bytes(compact_tris) + bytes(frames_buf)


def tri_unit_normal(p0: np.ndarray, p1: np.ndarray, p2: np.ndarray) -> np.ndarray | None:
    n = np.cross(p1 - p0, p2 - p0)
    ln = float(np.linalg.norm(n))
    if ln <= 1e-6:
        return None
    return n / ln


def compute_vertex_quadrics(pos0: np.ndarray, tris: list[tuple[int, int, int]]) -> np.ndarray:
    nverts = pos0.shape[0]
    Q = np.zeros((nverts, 4, 4), dtype=np.float64)
    p0 = pos0[np.array([t[0] for t in tris])]
    p1 = pos0[np.array([t[1] for t in tris])]
    p2 = pos0[np.array([t[2] for t in tris])]
    normals = np.cross(p1 - p0, p2 - p0)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    valid = lengths[:, 0] > 1e-8
    normals[valid] /= lengths[valid]
    normals[~valid] = 0.0
    d = -np.einsum("ij,ij->i", normals, p0)
    planes = np.concatenate([normals, d[:, None]], axis=1)  # (T, 4)
    K = np.einsum("ti,tj->tij", planes, planes)
    for ti, (v0, v1, v2) in enumerate(tris):
        if not valid[ti]:
            continue
        k = K[ti]
        Q[v0] += k
        Q[v1] += k
        Q[v2] += k
    return Q


def compute_triangle_colors(md2: dict, tris: list[tuple[int, int, int, int, int, int]], skin_rgb: np.ndarray | None) -> np.ndarray | None:
    if skin_rgb is None:
        return None
    h, w, _ = skin_rgb.shape
    st = md2["st"]
    cols = np.zeros((len(tris), 3), dtype=np.float32)
    for ti, (_v0, _v1, _v2, t0, t1, t2) in enumerate(tris):
        cu = int(round((st[t0][0] + st[t1][0] + st[t2][0]) / 3.0))
        cv = int(round((st[t0][1] + st[t1][1] + st[t2][1]) / 3.0))
        cu = max(0, min(w - 1, cu))
        cv = max(0, min(h - 1, cv))
        cols[ti] = skin_rgb[cv, cu]
    return cols


def decimate_md2(data: bytes, target_verts: int | None, skin_rgb: np.ndarray | None = None) -> tuple[bytes, dict]:
    md2 = parse_md2_raw(data)
    nverts = md2["nverts"]
    old_tris = md2["tris"]
    frames = md2["frames"]
    nframes = len(frames)

    if target_verts is None or nverts <= target_verts or nverts < 100:
        keep = np.arange(nverts, dtype=np.int32)
        out = serialize_md2_opt(md2, keep, old_tris)
        return out, {"verts_before": nverts, "verts_after": nverts, "tris_before": len(old_tris), "tris_after": len(old_tris)}

    # Sample up to 8 evenly spaced animation frames for rigidity and no-flip checks.
    sample_count = min(8, nframes)
    sample_indices = sorted({int(round(i * (nframes - 1) / max(1, sample_count - 1))) for i in range(sample_count)})
    pos_frames = []
    for fi in sample_indices:
        scale, trans, _, verts = frames[fi]
        xyz = verts[:, :3].astype(np.float64)
        p = xyz * np.array(scale, dtype=np.float64) + np.array(trans, dtype=np.float64)
        pos_frames.append(p)
    pos_arr = np.stack(pos_frames, axis=0)  # (S, V, 3)
    pos0 = pos_arr[0]

    # Build topology (keep per-triangle (t0, t1, t2) intact because beasts/people use per-triangle UV islands).
    tri_v = [[t[0], t[1], t[2]] for t in old_tris]
    tri_t = [[t[3], t[4], t[5]] for t in old_tris]
    tri_alive = [True] * len(old_tris)
    tri_key_set: set[tuple[int, int, int]] = set()
    v_alive = [True] * nverts
    v_tris: list[set[int]] = [set() for _ in range(nverts)]
    edge_tris: dict[tuple[int, int], set[int]] = defaultdict(set)

    for ti, (v0, v1, v2, _t0, _t1, _t2) in enumerate(old_tris):
        for v in (v0, v1, v2):
            v_tris[v].add(ti)
        for a, b in ((v0, v1), (v1, v2), (v2, v0)):
            edge_tris[(a, b) if a < b else (b, a)].add(ti)
        tri_key_set.add(tuple(sorted((v0, v1, v2))))

    # Pin boundary/non-manifold vertices and sharp color-border vertices (preserving spots, eyes, armor trim).
    pinned = [False] * nverts
    for (a, b), ts in edge_tris.items():
        if len(ts) != 2:
            pinned[a] = True
            pinned[b] = True

    tri_col = compute_triangle_colors(md2, old_tris, skin_rgb)
    if tri_col is not None:
        for v in range(nverts):
            if pinned[v] or not v_tris[v]:
                continue
            cols = tri_col[list(v_tris[v])]
            spread = float(np.linalg.norm(cols - cols.mean(axis=0), axis=1).max())
            if spread >= 35.0:
                pinned[v] = True

    Q = compute_vertex_quadrics(pos0, [(t[0], t[1], t[2]) for t in old_tris])
    v_ver = [0] * nverts

    def v_neighbors(v: int) -> set[int]:
        nb: set[int] = set()
        for ti in v_tris[v]:
            for w in tri_v[ti]:
                if w != v:
                    nb.add(w)
        return nb

    def half_edge_cost(u: int, v: int) -> float | None:
        if pinned[u] or not v_alive[u] or not v_alive[v] or u == v:
            return None
        # Rigidity check across sampled frames
        diffs = pos_arr[:, u, :] - pos_arr[:, v, :]
        dists = np.linalg.norm(diffs, axis=1)
        d0 = float(dists[0])
        if d0 > 1e-4:
            max_drift = float(np.max(np.abs(dists - d0)))
            if max_drift > 0.35 * d0:
                return None

        shared_tris = v_tris[u] & v_tris[v]
        if len(shared_tris) != 2:
            return None

        pv = pos0[v]
        vh = np.array([pv[0], pv[1], pv[2], 1.0], dtype=np.float64)
        qem = float(vh @ (Q[u] + Q[v]) @ vh)
        deg_v = len(v_neighbors(v))
        valence_pen = max(0, deg_v - 9) * 0.25
        return max(0.0, qem) + 0.05 * (d0 * d0) + valence_pen

    def can_collapse(u: int, v: int) -> bool:
        """Verifies collapse u->v keeps topology manifold, duplicate-free, and non-flipping across frames."""
        if pinned[u] or not v_alive[u] or not v_alive[v] or u == v:
            return False
        shared = v_tris[u] & v_tris[v]
        if len(shared) != 2:
            return False
        nb_u = v_neighbors(u)
        nb_v = v_neighbors(v)
        if len(nb_u & nb_v) != 2:
            return False

        shared_keys = {tuple(sorted(tri_v[ti])) for ti in shared}
        new_keys: set[tuple[int, int, int]] = set()
        for ti in v_tris[u]:
            if ti in shared:
                continue
            a, b, c = tri_v[ti]
            na = v if a == u else a
            nb = v if b == u else b
            nc = v if c == u else c
            if na == nb or nb == nc or nc == na:
                return False
            key = tuple(sorted((na, nb, nc)))
            if key in new_keys or (key in tri_key_set and key not in shared_keys):
                return False
            new_keys.add(key)

            old_n = np.cross(pos_arr[:, b] - pos_arr[:, a], pos_arr[:, c] - pos_arr[:, a])
            new_n = np.cross(pos_arr[:, nb] - pos_arr[:, na], pos_arr[:, nc] - pos_arr[:, na])
            old_len = np.linalg.norm(old_n, axis=1)
            new_len = np.linalg.norm(new_n, axis=1)
            if np.any(new_len <= 1e-6):
                return False
            valid_old = old_len > 1e-6
            if np.any(valid_old):
                dots = np.einsum("ij,ij->i", old_n[valid_old], new_n[valid_old]) / (old_len[valid_old] * new_len[valid_old])
                if float(np.min(dots)) < 0.3:
                    return False
        return True

    heap: list[tuple[float, int, int, int, int]] = []
    seen_edges: set[tuple[int, int]] = set()
    for (a, b), ts in edge_tris.items():
        if len(ts) != 2:
            continue
        for u, v in ((a, b), (b, a)):
            if (u, v) in seen_edges:
                continue
            seen_edges.add((u, v))
            c = half_edge_cost(u, v)
            if c is not None:
                heapq.heappush(heap, (c, u, v, 0, 0))

    active_verts = nverts
    while active_verts > target_verts and heap:
        _cost, u, v, vu, vv = heapq.heappop(heap)
        if vu != v_ver[u] or vv != v_ver[v]:
            continue
        if not can_collapse(u, v):
            continue

        shared = list(v_tris[u] & v_tris[v])
        incident_u = list(v_tris[u])
        for ti in shared:
            tri_alive[ti] = False
            tri_key_set.discard(tuple(sorted(tri_v[ti])))
            for w in tri_v[ti]:
                v_tris[w].discard(ti)

        # Remap vertex u -> v ONLY; keep each surviving triangle's existing (t0, t1, t2) UV island intact.
        for ti in incident_u:
            if not tri_alive[ti]:
                continue
            tv = tri_v[ti]
            tri_key_set.discard(tuple(sorted(tv)))
            for k in range(3):
                if tv[k] == u:
                    tv[k] = v
            tri_key_set.add(tuple(sorted(tv)))
            v_tris[v].add(ti)

        v_tris[u].clear()
        v_alive[u] = False
        Q[v] += Q[u]
        v_ver[u] += 1
        v_ver[v] += 1
        active_verts -= 1

        nb_v = v_neighbors(v)
        for w in nb_v:
            for a, b in ((v, w), (w, v)):
                c = half_edge_cost(a, b)
                if c is not None:
                    heapq.heappush(heap, (c, a, b, v_ver[a], v_ver[b]))

    keep_verts = np.array([v for v in range(nverts) if v_alive[v]], dtype=np.int32)
    remap = np.full(nverts, -1, dtype=np.int32)
    remap[keep_verts] = np.arange(len(keep_verts), dtype=np.int32)

    final_tris: list[tuple[int, int, int, int, int, int]] = []
    for ti, alive in enumerate(tri_alive):
        if not alive:
            continue
        a, b, c = tri_v[ti]
        t0, t1, t2 = tri_t[ti]
        ra, rb, rc = int(remap[a]), int(remap[b]), int(remap[c])
        if ra >= 0 and rb >= 0 and rc >= 0 and ra != rb and rb != rc and rc != ra:
            final_tris.append((ra, rb, rc, t0, t1, t2))

    out = serialize_md2_opt(md2, keep_verts, final_tris)
    return out, {
        "verts_before": nverts,
        "verts_after": len(keep_verts),
        "tris_before": len(old_tris),
        "tris_after": len(final_tris),
    }


def render_md2_ortho(data: bytes, skin_rgb: np.ndarray | None = None, size: int = 220, axis: str = "front") -> Image.Image:
    """Quick orthographic color-shaded Z-buffered preview for visual QA of MD2 decimation."""
    md2 = parse_md2_raw(data)
    scale, trans, _, verts = md2["frames"][0]
    p = verts[:, :3].astype(np.float64) * np.array(scale) + np.array(trans)
    if axis == "front":
        sx, sy, sz = p[:, 1], p[:, 2], p[:, 0]
    else:
        sx, sy, sz = p[:, 0], p[:, 2], p[:, 1]
    mins = np.array([sx.min(), sy.min()])
    maxs = np.array([sx.max(), sy.max()])
    span = max(float(maxs[0] - mins[0]), float(maxs[1] - mins[1]), 1.0)
    cx, cy = 0.5 * (mins + maxs)
    pad = size * 0.82 / span
    px = (sx - cx) * pad + size * 0.5
    py = size * 0.5 - (sy - cy) * pad

    img = np.full((size, size, 3), 24, dtype=np.uint8)
    zbuf = np.full((size, size), -1e9, dtype=np.float64)
    light_dir = np.array([0.35, 0.55, 0.75])
    light_dir /= np.linalg.norm(light_dir)
    tri_col = compute_triangle_colors(md2, md2["tris"], skin_rgb)
    fallback_col = np.array([215.0, 205.0, 185.0], dtype=np.float32)

    for ti, (v0, v1, v2, *_rest) in enumerate(md2["tris"]):
        x0, y0, z0 = px[v0], py[v0], sz[v0]
        x1, y1, z1 = px[v1], py[v1], sz[v1]
        x2, y2, z2 = px[v2], py[v2], sz[v2]
        n = np.cross(
            np.array([x1 - x0, y0 - y1, z1 - z0]),
            np.array([x2 - x0, y0 - y2, z2 - z0]),
        )
        nl = float(np.linalg.norm(n))
        if nl <= 1e-6:
            continue
        shade = 0.30 + 0.70 * abs(float(np.dot(n / nl, light_dir)))
        base_col = tri_col[ti] if tri_col is not None else fallback_col
        col = np.clip(base_col * shade, 0, 255).astype(np.uint8)
        minx = max(0, int(math.floor(min(x0, x1, x2))))
        maxx = min(size - 1, int(math.ceil(max(x0, x1, x2))))
        miny = max(0, int(math.floor(min(y0, y1, y2))))
        maxy = min(size - 1, int(math.ceil(max(y0, y1, y2))))
        denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(denom) < 1e-6:
            continue
        for yy in range(miny, maxy + 1):
            for xx in range(minx, maxx + 1):
                w0 = ((y1 - y2) * (xx - x2) + (x2 - x1) * (yy - y2)) / denom
                w1 = ((y2 - y0) * (xx - x2) + (x0 - x2) * (yy - y2)) / denom
                w2 = 1.0 - w0 - w1
                if w0 >= 0 and w1 >= 0 and w2 >= 0:
                    zz = w0 * z0 + w1 * z1 + w2 * z2
                    if zz > zbuf[yy, xx]:
                        zbuf[yy, xx] = zz
                        img[yy, xx] = col
    return Image.fromarray(img)


def optimize_model_pack(src_pk2: Path, dst_pk2: Path, full_target: int, min_verts_to_decimate: int, qa_models: dict[str, tuple[bytes, bytes, np.ndarray | None]]) -> None:
    print(f"\n[Stage B] Optimizing {dst_pk2.name} (target={full_target} verts for models > {min_verts_to_decimate})...")
    t0 = time.time()
    entries: list[tuple[str, bytes, bool]] = []
    with zipfile.ZipFile(src_pk2, "r") as zf:
        names = {i.filename.lower(): i.filename for i in zf.infolist() if not i.is_dir()}
        skin_cache: dict[str, np.ndarray] = {}

        def load_skin(model_path: str) -> np.ndarray | None:
            folder = model_path.rsplit("/", 1)[0] if "/" in model_path else ""
            skin_key = f"{folder}/skin.pcx".lower() if folder else "skin.pcx"
            if skin_key in skin_cache:
                return skin_cache[skin_key]
            actual = names.get(skin_key)
            if not actual:
                return None
            im = Image.open(io.BytesIO(zf.read(actual))).convert("RGB")
            arr = np.asarray(im, dtype=np.float32)
            skin_cache[skin_key] = arr
            return arr

        for info in sorted(zf.infolist(), key=lambda i: i.filename):
            if info.is_dir():
                continue
            raw = zf.read(info.filename)
            low = info.filename.lower()
            if low.endswith(".md2"):
                md2 = parse_md2_raw(raw)
                skin_rgb = load_skin(info.filename)
                tgt = full_target if md2["nverts"] > min_verts_to_decimate else None
                opt, stats = decimate_md2(raw, tgt, skin_rgb=skin_rgb)
                entries.append((info.filename, opt, True))
                print(
                    f"  {info.filename:38s} verts {stats['verts_before']:4d}->{stats['verts_after']:4d} "
                    f"tris {stats['tris_before']:4d}->{stats['tris_after']:4d} "
                    f"raw {len(raw)/1024:6.1f}->{len(opt)/1024:6.1f}K"
                )
                if info.filename in ("players/knight/tris.md2", "models/monsters/cow/tris.md2"):
                    qa_models[f"{dst_pk2.name}:{info.filename}"] = (raw, opt, skin_rgb)
            else:
                entries.append((info.filename, raw, True))
    write_zopfli_zip(dst_pk2, entries)
    print(f"  {src_pk2.stat().st_size/1048576:.2f} -> {dst_pk2.stat().st_size/1048576:.2f} MiB ({time.time()-t0:.1f}s)")


# ---------------------------------------------------------------------------
# Stage C: BSP light/sun extraction, `.lit` synthesis & emissive masks
# ---------------------------------------------------------------------------

def parse_bsp_entities(bsp: bytes) -> list[dict[str, str]]:
    ofs, length = struct.unpack_from("<ii", bsp, 8)
    raw = bsp[ofs:ofs + length].decode("ascii", "replace")
    out = []
    for block in re.findall(r"\{[^{}]*\}", raw):
        props = {}
        for k, v in re.findall(r'"([^"]+)"\s+"([^"]*)"', block):
            props[k.lower()] = v
        if props:
            out.append(props)
    return out


def parse_bsp_surf_lights(bsp: bytes) -> list[tuple[tuple[float, float, float], str]]:
    """Returns (centroid, tex_name) for every SURF_LIGHT non-sky/non-warp face."""
    # Quake 2 IBSP v38 lump indices: 2=vertices, 5=texInfo, 6=faces, 11=edges, 12=surfEdges
    lumps = [struct.unpack_from("<ii", bsp, 8 + i * 8) for i in range(19)]
    v_ofs, v_len = lumps[2]
    ti_ofs, ti_len = lumps[5]
    f_ofs, f_len = lumps[6]
    e_ofs, e_len = lumps[11]
    se_ofs, se_len = lumps[12]

    verts = [struct.unpack_from("<3f", bsp, v_ofs + i * 12) for i in range(v_len // 12)]
    texinfo = []
    for off in range(ti_ofs, ti_ofs + ti_len, 76):
        flags = struct.unpack_from("<i", bsp, off + 32)[0]
        tex = bsp[off + 40:off + 72].split(b"\0", 1)[0].decode("ascii", "replace").lower()
        texinfo.append((flags, tex))
    edges = [struct.unpack_from("<2H", bsp, e_ofs + i * 4) for i in range(e_len // 4)]
    surf_edges = [struct.unpack_from("<i", bsp, se_ofs + i * 4)[0] for i in range(se_len // 4)]

    results: list[tuple[tuple[float, float, float], str]] = []
    skip_flags = SURF_SKY | SURF_WARP | SURF_NODRAW
    for off in range(f_ofs, f_ofs + f_len, 20):
        first_edge, num_edges = struct.unpack_from("<ih", bsp, off + 4)
        ti_idx = struct.unpack_from("<h", bsp, off + 10)[0]
        if ti_idx < 0 or ti_idx >= len(texinfo):
            continue
        flags, tex = texinfo[ti_idx]
        if not (flags & SURF_LIGHT) or (flags & skip_flags):
            continue
        if any(k in tex for k in ("sky", "water", "wter", "clip", "rocks")):
            continue
        sx = sy = sz = 0.0
        cnt = 0
        for i in range(num_edges):
            ei = surf_edges[first_edge + i]
            vi = edges[ei][0] if ei >= 0 else edges[-ei][1]
            vx, vy, vz = verts[vi]
            sx += vx
            sy += vy
            sz += vz
            cnt += 1
        if cnt > 0:
            results.append(((sx / cnt, sy / cnt, sz / cnt), tex))
    return results


def compute_sky_sun_dir(zf: zipfile.ZipFile, sky_name: str) -> tuple[float, float, float]:
    """Matches packages/engine/src/render/enhancedEnv.ts computeSkyboxSunLight orientation."""
    suffix_to_gl = {"rt": 0, "lf": 1, "up": 2, "ft": 4, "bk": 5}
    names = {i.filename.lower(): i.filename for i in zf.infolist() if not i.is_dir()}
    wx = wy = wz = wsum = 0.0
    for suf, face_idx in suffix_to_gl.items():
        path = next((names[f"env/{sky_name.lower()}{suf}{ext}"] for ext in (".webp", ".png", ".tga", ".jpg") if f"env/{sky_name.lower()}{suf}{ext}" in names), None)
        if not path:
            continue
        im = Image.open(io.BytesIO(zf.read(path))).convert("RGB")
        im.thumbnail((64, 64))
        arr = np.asarray(im, dtype=np.float32) / 255.0
        h, w, _ = arr.shape
        max_y = h if face_idx == 2 else max(1, (h + 1) // 2)
        for y in range(0, max_y, 2):
            tc = ((y + 0.5) / h) * 2.0 - 1.0
            for x in range(0, w, 2):
                sc = ((x + 0.5) / w) * 2.0 - 1.0
                r, g, b = float(arr[y, x, 0]), float(arr[y, x, 1]), float(arr[y, x, 2])
                luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
                if luma <= 0.35:
                    continue
                wt = luma ** 4
                if face_idx == 0:
                    gx, gy, gz = 1.0, -tc, -sc
                elif face_idx == 1:
                    gx, gy, gz = -1.0, -tc, sc
                elif face_idx == 2:
                    gx, gy, gz = sc, 1.0, tc
                elif face_idx == 4:
                    gx, gy, gz = sc, -tc, 1.0
                else:
                    gx, gy, gz = -sc, -tc, -1.0
                qx, qy, qz = -gz, -gx, gy
                ln = math.sqrt(qx * qx + qy * qy + qz * qz) or 1.0
                wx += (qx / ln) * wt
                wy += (qy / ln) * wt
                wz += (qz / ln) * wt
                wsum += wt
    if wsum <= 1e-6:
        return (0.25, 0.16, 0.95)
    ln = math.sqrt(wx * wx + wy * wy + wz * wz) or 1.0
    dx, dy, dz = wx / ln, wy / ln, wz / ln
    if dz < 0.25:
        dz = 0.25
        ln = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
        dx, dy, dz = dx / ln, dy / ln, dz / ln
    return (dx, dy, dz)


def classify_accent_color(tex_name: str, fallback: tuple[float, float, float] | None = None) -> tuple[float, float, float]:
    t = tex_name.lower()
    if any(k in t for k in ("slime", "acid", "toxic")):
        return (0.25, 0.95, 0.25)
    if any(k in t for k in ("red", "warn", "alarm", "lava", "fire", "colamc")):
        return (1.0, 0.24, 0.14)
    if any(k in t for k in ("comp", "blu", "cyan", "mon", "screen", "crlite")):
        return (0.25, 0.72, 1.0)
    if fallback is not None:
        return fallback
    return (1.0, 0.74, 0.40)


def synthesize_lit_text(
    bsp: bytes,
    sun_dir: tuple[float, float, float],
    ambient: tuple[float, float, float],
    max_lights: int = 90,
) -> str:
    ents = parse_bsp_entities(bsp)
    raw_candidates: list[tuple[tuple[float, float, float], tuple[float, float, float], float]] = []

    # First collect SURF_LIGHT face centroids
    for origin, tex in parse_bsp_surf_lights(bsp):
        col = classify_accent_color(tex)
        raw_candidates.append((origin, col, 145.0))

    # Then BSP light entities (preferring saturated colored lights or warm accents)
    for e in ents:
        if e.get("classname", "").lower() != "light":
            continue
        if int(e.get("spawnflags", "0") or "0") & 1:
            continue
        org_s = e.get("origin", "")
        parts = org_s.split()
        if len(parts) < 3:
            continue
        try:
            ox, oy, oz = float(parts[0]), float(parts[1]), float(parts[2])
            intensity = float(e.get("light", "160") or "160")
        except ValueError:
            continue
        intensity = max(110.0, min(190.0, intensity * 0.65))
        col_s = e.get("_color", "")
        cp = col_s.split()
        if len(cp) >= 3:
            try:
                cr, cg, cb = float(cp[0]), float(cp[1]), float(cp[2])
                mx = max(cr, cg, cb, 1e-4)
                mn = min(cr, cg, cb)
                sat = (mx - mn) / mx
                if sat >= 0.22:
                    raw_candidates.append(((ox, oy, oz), (cr / mx, cg / mx, cb / mx), intensity))
                    continue
            except ValueError:
                pass
        raw_candidates.append(((ox, oy, oz), (1.0, 0.80, 0.56), min(150.0, intensity)))

    # Deduplicate within 96 units
    kept: list[tuple[tuple[float, float, float], tuple[float, float, float], float]] = []
    min_dist2 = 96.0 * 96.0
    for origin, col, intensity in raw_candidates:
        if len(kept) >= max_lights:
            break
        ox, oy, oz = origin
        if any((ox - kx) ** 2 + (oy - ky) ** 2 + (oz - kz) ** 2 < min_dist2 for (kx, ky, kz), _, _ in kept):
            continue
        kept.append((origin, col, intensity))

    lines = [
        "// Procedurally generated relight file (scripts/optimize-public-packs.py)",
        "{",
        '"classname" "worldspawn"',
        f'"ambient" "{ambient[0]:.3f} {ambient[1]:.3f} {ambient[2]:.3f}"',
        "}",
        "{",
        '"classname" "sun"',
        f'"origin" "{sun_dir[0]*20000:.0f} {sun_dir[1]*20000:.0f} {sun_dir[2]*20000:.0f}"',
        "}",
    ]
    for i, ((ox, oy, oz), (cr, cg, cb), intensity) in enumerate(kept):
        lines += [
            f"// Accent {i}",
            "{",
            '"classname" "light"',
            f'"origin" "{ox:.0f} {oy:.0f} {oz:.0f}"',
            f'"color" "{cr:.2f} {cg:.2f} {cb:.2f}"',
            f'"light" "{intensity:.0f}"',
            "}",
        ]
    return "\n".join(lines) + "\n"


def synthesize_emissive_webp(diffuse_bytes: bytes, force_bright: bool = False) -> tuple[bytes, Image.Image] | None:
    """Extracts a sparse <=256px WebP emissive mask when bright/neon pixels cover 1.5%-60% of the texture."""
    im = Image.open(io.BytesIO(diffuse_bytes)).convert("RGB")
    im.thumbnail((256, 256), Image.Resampling.LANCZOS)
    arr = np.asarray(im, dtype=np.float32) / 255.0
    mx = arr.max(axis=2)
    mn = arr.min(axis=2)
    sat = np.where(mx > 1e-4, (mx - mn) / np.maximum(mx, 1e-4), 0.0)
    luma = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]

    if force_bright:
        mask = (luma > 0.66) | ((sat > 0.58) & (mx > 0.62))
    else:
        mask = (luma > 0.72) | ((sat > 0.62) & (mx > 0.66))
    frac = float(mask.mean())
    if frac < 0.015 or frac > 0.60:
        return None

    strength = np.clip((luma - 0.58) / 0.42, 0.0, 1.0)
    neon = np.clip((mx - 0.50) / 0.50, 0.0, 1.0) * np.clip((sat - 0.42) / 0.45, 0.0, 1.0)
    gain = np.where(mask, np.maximum(strength, neon * 0.9), 0.0)
    out_arr = np.clip(arr * gain[:, :, None] * 255.0, 0, 255).astype(np.uint8)
    mask_im = Image.fromarray(out_arr)
    buf = io.BytesIO()
    mask_im.save(buf, format="WEBP", quality=70, method=6)
    return buf.getvalue(), mask_im


def optimize_hd_pack(src_hd: Path, dst_hd: Path, emissive_samples: list[tuple[str, Image.Image, Image.Image]]) -> None:
    print(f"\n[Stage C1] Optimizing & expanding {dst_hd.name} (demo1.lit + missing emissive masks + Zopfli)...")
    t0 = time.time()
    pak_path = REPO_ROOT / ".paks" / "baseq2" / "pak0.pak"
    if not pak_path.exists():
        pak_path = REPO_ROOT / "pak.pak"

    # Extract demo1.bsp
    pak_data = pak_path.read_bytes()
    _, dirofs, dirlen = struct.unpack_from("<4sii", pak_data, 0)
    demo1_bsp = None
    for i in range(dirlen // 64):
        nm = pak_data[dirofs + i * 64:dirofs + i * 64 + 56].split(b"\0", 1)[0].decode("ascii", "replace").lower()
        if nm == "maps/demo1.bsp":
            ofs, ln = struct.unpack_from("<ii", pak_data, dirofs + i * 64 + 56)
            demo1_bsp = pak_data[ofs:ofs + ln]
            break
    if demo1_bsp is None:
        raise RuntimeError(f"maps/demo1.bsp not found in {pak_path}")

    entries_map: dict[str, tuple[bytes, bool]] = {}
    added_emissives = 0
    glow_keywords = ("light", "lite", "lamp", "comp", "mon", "sign", "lava", "slime")
    with zipfile.ZipFile(src_hd, "r") as zf:
        sun_dir = compute_sky_sun_dir(zf, "unit1_")
        names = {i.filename.lower() for i in zf.infolist() if not i.is_dir()}
        for info in sorted(zf.infolist(), key=lambda i: i.filename):
            if info.is_dir():
                continue
            raw = zf.read(info.filename)
            low = info.filename.lower()
            entries_map[info.filename] = (raw, not low.endswith(".webp"))

        # Synthesize missing sparse emissive masks for glowing demo1 textures
        for info in sorted(zf.infolist(), key=lambda i: i.filename):
            fn = info.filename
            low = fn.lower()
            if not (low.startswith("textures/") and low.endswith(".webp") and not low.endswith("_light.webp")):
                continue
            light_name = fn[:-5] + "_light.webp"
            if light_name.lower() in names or light_name in entries_map:
                continue
            if not any(k in low for k in glow_keywords):
                continue
            res = synthesize_emissive_webp(zf.read(fn), force_bright=False)
            if res is not None:
                webp_bytes, mask_im = res
                entries_map[light_name] = (webp_bytes, False)
                added_emissives += 1
                if len(emissive_samples) < 8:
                    diff_im = Image.open(io.BytesIO(zf.read(fn))).convert("RGB")
                    diff_im.thumbnail((256, 256))
                    emissive_samples.append((fn, diff_im, mask_im))

    lit_text = synthesize_lit_text(demo1_bsp, sun_dir, (0.07, 0.055, 0.045), max_lights=90)
    entries_map["maps/demo1.lit"] = (lit_text.encode("utf-8"), True)

    if "CREDITS_HD.txt" in entries_map:
        credits = entries_map["CREDITS_HD.txt"][0].decode("utf-8", "replace")
        note = "\n\nAdditional procedural assets (scripts/optimize-public-packs.py):\n- maps/demo1.lit (synthesized from demo1.bsp lights/SURF_LIGHT faces & unit1_ skybox sun)\n"
        if added_emissives:
            note += f"- {added_emissives} sparse synthesized world emissive masks (*_light.webp)\n"
        if "optimize-public-packs.py" not in credits:
            entries_map["CREDITS_HD.txt"] = ((credits.rstrip() + note).encode("utf-8"), True)

    entries = [(k, v[0], v[1]) for k, v in sorted(entries_map.items())]
    write_zopfli_zip(dst_hd, entries)
    print(f"  {src_hd.stat().st_size/1048576:.2f} -> {dst_hd.stat().st_size/1048576:.2f} MiB (demo1.lit + {added_emissives} new _light.webp, {time.time()-t0:.1f}s)")


def optimize_outdoor_pack(src_out: Path, dst_out: Path, emissive_samples: list[tuple[str, Image.Image, Image.Image]]) -> None:
    print(f"\n[Stage C2] Optimizing & expanding {dst_out.name} (5 .lit files + emissive masks + Zopfli)...")
    t0 = time.time()
    ambients = {
        "teamjungle": (0.08, 0.10, 0.09),
        "beach": (0.08, 0.10, 0.12),
        "winter": (0.10, 0.11, 0.13),
        "dusty": (0.10, 0.08, 0.06),
        "actcity3": (0.07, 0.08, 0.10),
    }
    entries_map: dict[str, tuple[bytes, bool]] = {}
    surf_light_textures: set[str] = set()
    added_emissives = 0

    with zipfile.ZipFile(src_out, "r") as zf:
        names = {i.filename.lower(): i.filename for i in zf.infolist() if not i.is_dir()}
        for info in sorted(zf.infolist(), key=lambda i: i.filename):
            if info.is_dir():
                continue
            raw = zf.read(info.filename)
            low = info.filename.lower()
            entries_map[info.filename] = (raw, not low.endswith(".webp"))

        for map_name in OUTDOOR_MAPS:
            bsp_key = f"maps/{map_name}.bsp"
            bsp = zf.read(names[bsp_key])
            ents = parse_bsp_entities(bsp)
            sky = ents[0].get("sky", "unit1_").strip() if ents else "unit1_"
            sun_dir = compute_sky_sun_dir(zf, sky)
            lit_text = synthesize_lit_text(bsp, sun_dir, ambients[map_name], max_lights=80)
            entries_map[f"maps/{map_name}.lit"] = (lit_text.encode("utf-8"), True)
            for _, tex in parse_bsp_surf_lights(bsp):
                surf_light_textures.add(tex.lower())

        for tex in sorted(surf_light_textures):
            tex_key = f"textures/{tex}.webp"
            if tex_key not in names:
                continue
            light_name = f"textures/{tex}_light.webp"
            if light_name.lower() in names or light_name in entries_map:
                continue
            raw = zf.read(names[tex_key])
            res = synthesize_emissive_webp(raw, force_bright=True)
            if res is not None:
                webp_bytes, mask_im = res
                entries_map[light_name] = (webp_bytes, False)
                added_emissives += 1
                diff_im = Image.open(io.BytesIO(raw)).convert("RGB")
                diff_im.thumbnail((256, 256))
                if len(emissive_samples) < 16:
                    emissive_samples.append((tex_key, diff_im, mask_im))

    if "CREDITS_OUTDOOR.txt" in entries_map:
        credits = entries_map["CREDITS_OUTDOOR.txt"][0].decode("utf-8", "replace")
        note = (
            "\nAdditional procedural assets (scripts/optimize-public-packs.py):\n"
            "- maps/{teamjungle,beach,winter,dusty,actcity3}.lit (generated from each map's BSP lights and skybox sun)\n"
            f"- {added_emissives} sparse synthesized emissive masks (*_light.webp) for SURF_LIGHT textures\n"
        )
        if "optimize-public-packs.py" not in credits:
            entries_map["CREDITS_OUTDOOR.txt"] = ((credits.rstrip() + note).encode("utf-8"), True)

    entries = [(k, v[0], v[1]) for k, v in sorted(entries_map.items())]
    write_zopfli_zip(dst_out, entries)
    print(f"  {src_out.stat().st_size/1048576:.2f} -> {dst_out.stat().st_size/1048576:.2f} MiB (5 .lit + {added_emissives} new _light.webp, {time.time()-t0:.1f}s)")


def save_qa_sheets(qa_dir: Path, qa_models: dict[str, tuple[bytes, bytes, np.ndarray | None]], emissive_samples: list[tuple[str, Image.Image, Image.Image]]) -> None:
    qa_dir.mkdir(parents=True, exist_ok=True)
    if qa_models:
        tile = 220
        rows = len(qa_models)
        sheet = Image.new("RGB", (tile * 4, tile * rows), (18, 18, 22))
        for r, (label, (before, after, skin_rgb)) in enumerate(sorted(qa_models.items())):
            print(f"  Rendering QA tile for {label}...")
            imgs = [
                render_md2_ortho(before, skin_rgb=skin_rgb, size=tile, axis="front"),
                render_md2_ortho(after, skin_rgb=skin_rgb, size=tile, axis="front"),
                render_md2_ortho(before, skin_rgb=skin_rgb, size=tile, axis="side"),
                render_md2_ortho(after, skin_rgb=skin_rgb, size=tile, axis="side"),
            ]
            for c, im in enumerate(imgs):
                sheet.paste(im, (c * tile, r * tile))
        out_path = qa_dir / "md2-decimate-compare.png"
        sheet.save(out_path)
        print(f"  Saved {out_path}")

    if emissive_samples:
        tile = 160
        cols = 4
        pairs = emissive_samples[:12]
        rows = (len(pairs) + (cols // 2) - 1) // (cols // 2)
        sheet = Image.new("RGB", (tile * cols, tile * rows), (16, 16, 20))
        for idx, (label, diff_im, mask_im) in enumerate(pairs):
            r = idx // 2
            c = (idx % 2) * 2
            d = diff_im.resize((tile, tile), Image.Resampling.LANCZOS)
            m = mask_im.resize((tile, tile), Image.Resampling.LANCZOS)
            sheet.paste(d, (c * tile, r * tile))
            sheet.paste(m, ((c + 1) * tile, r * tile))
        out_path = qa_dir / "emissive-contact-sheet.png"
        sheet.save(out_path)
        print(f"  Saved {out_path}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--backup-dir", type=Path, default=None, help="Directory holding original unmodified .pk2 files")
    parser.add_argument("--qa-dir", type=Path, default=None, help="Directory to write visual QA comparison PNGs")
    args = parser.parse_args()

    src_dir = args.backup_dir if args.backup_dir else PUBLIC_DIR
    qa_models: dict[str, tuple[bytes, bytes, np.ndarray | None]] = {}
    emissive_samples: list[tuple[str, Image.Image, Image.Image]] = []

    optimize_sounds(src_dir / "sounds.pk2", PUBLIC_DIR / "sounds.pk2")
    optimize_model_pack(src_dir / "beasts.pk2", PUBLIC_DIR / "beasts.pk2", full_target=650, min_verts_to_decimate=700, qa_models=qa_models)
    optimize_model_pack(src_dir / "people.pk2", PUBLIC_DIR / "people.pk2", full_target=900, min_verts_to_decimate=1000, qa_models=qa_models)
    optimize_hd_pack(src_dir / "hd.pk2", PUBLIC_DIR / "hd.pk2", emissive_samples)
    optimize_outdoor_pack(src_dir / "outdoor.pk2", PUBLIC_DIR / "outdoor.pk2", emissive_samples)

    if args.qa_dir:
        save_qa_sheets(args.qa_dir, qa_models, emissive_samples)

    print("\n=== Final public pack sizes ===")
    total_before = total_after = 0
    for name in ("beasts.pk2", "people.pk2", "sounds.pk2", "outdoor.pk2", "hd.pk2"):
        sb = (src_dir / name).stat().st_size
        sa = (PUBLIC_DIR / name).stat().st_size
        total_before += sb
        total_after += sa
        print(f"  {name:14s}: {sb/1048576:5.2f} MiB -> {sa/1048576:5.2f} MiB ({(sa-sb)/sb*100:+5.1f}%)")
    print(f"  {'TOTAL':14s}: {total_before/1048576:5.2f} MiB -> {total_after/1048576:5.2f} MiB ({(total_after-total_before)/total_before*100:+5.1f}%)")


if __name__ == "__main__":
    main()
