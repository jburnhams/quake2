# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow", "zopfli"]
# ///
"""Builds apps/explorer/public/outdoor.pk2: self-contained bright outdoor community maps from Action Quake 2.

Usage:
    uv run --with pillow --with zopfli python apps/explorer/scripts/build-outdoor.py [aq2_complete_zip] [demo_pak0] [berserker_zip] [retail_pak0]

Reads `aq2/action/pak1.pkz` inside `aq2-complete.zip` (default: ~/dropbox/q2/aq2-complete.zip),
extracts 5 completely self-contained sunlit outdoor maps along with every referenced texture
and 6-face skybox (asserting zero missing textures and all 6 sky faces present for every map).
Any texture name that matches an id Software `baseq2/pak0.pak` texture is replaced 1:1 (exact
original WAL dimensions and index-255 alpha) using community-made diffuse replacements from
Berserker@Quake2 (`BaseQ2/_BersPak1.pk2` / `_BersPak0.pk2`), ensuring zero id Software pixels
are included in `outdoor.pk2`.
"""

from __future__ import annotations

import io
import re
import struct
import sys
import zipfile
from pathlib import Path

from PIL import Image, ImageStat

from pk2_util import pak_to_entries, write_pk2

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_AQ2 = Path.home() / "dropbox" / "q2" / "aq2-complete.zip"
DEFAULT_DEMO_PAK0 = REPO_ROOT / ".paks" / "baseq2" / "pak0.pak"
DEFAULT_DEMO_STUB = REPO_ROOT / "pak.pak"
DEFAULT_RETAIL_PAK0 = Path.home() / ".local" / "share" / "quake2" / "baseq2" / "pak0.pak"
DEFAULT_BERSERKER = Path.home() / "dropbox" / "q2" / "q2bers146_cumulative.zip"
OUT = Path(__file__).resolve().parents[1] / "public" / "outdoor.pk2"

MAPS = ("teamjungle", "beach", "winter", "dusty", "actcity3")
SKY_SUFFIXES = ("rt", "bk", "lf", "ft", "up", "dn")
DIFFUSE_EXTS = (".tga", ".png", ".jpg", ".jpeg")
ID_PREFIXES = ("e1u", "e2u", "e3u")
SKY_WEBP_QUALITY = 82
TEX_WEBP_QUALITY = 85

CREDITS = """\
Action Quake 2 — Bright Outdoor Maps Pack (outdoor.pk2)
=======================================================

Contains self-contained community-made Action Quake 2 maps, textures, and skyboxes
extracted from aq2/action/pak1.pkz with zero id Software assets:

- teamjungle  ("teamin' in da jungle" by timm) — bluesky daylight skybox
- beach       ("Abandoned beach resort" by NRGizeR) — sea2 daylight skybox
- winter      ("Fragging 'n Lagging in a Winter Wonderland") — happy daylight skybox
- dusty       ("Dustin' off the ol' QuArK!" by Flunx) — desdusk skybox
- actcity3    ("Actcity3" by Cryp) — actcity3_ skybox

Base Quake 2 texture names referenced by these maps (42 textures under e1u*/e2u*/e3u*)
are replaced 1:1 with community-made textures from Berserker@Quake2 (BaseQ2/_BersPak1.pk2).

Thank you to the Action Quake 2 / A-Team community mappers and texture artists, and
to the Berserker@Quake2 team and texture contributors.
"""


def read_palette(pak_path: Path) -> bytes:
    entries = pak_to_entries(pak_path.read_bytes())
    pcx = entries.get("pics/colormap.pcx")
    if pcx is None:
        raise SystemExit(f"pics/colormap.pcx not found in {pak_path}")
    if len(pcx) < 769 or pcx[-769] != 0x0C:
        raise SystemExit("pics/colormap.pcx does not contain a valid trailing 256-color palette")
    palette = pcx[-768:]
    if len(palette) != 768:
        raise SystemExit(f"Expected 768-byte palette, got {len(palette)}")
    return palette


def collect_id_textures(*pak_paths: Path) -> set[str]:
    names: set[str] = set()
    for p in pak_paths:
        if not p.exists():
            continue
        for k in pak_to_entries(p.read_bytes()):
            kl = k.lower()
            if kl.startswith("textures/") and kl.endswith(".wal"):
                names.add(kl[len("textures/") : -len(".wal")])
    return names


def is_id_texture(tex: str, id_tex_names: set[str]) -> bool:
    tl = tex.lower()
    if tl in id_tex_names:
        return True
    return not id_tex_names and tl.startswith(ID_PREFIXES)


def bsp_dependencies(bsp: bytes) -> tuple[list[str], str]:
    if bsp[:4] != b"IBSP":
        raise ValueError("Not an IBSP file")
    ent_ofs, ent_len = struct.unpack("<ii", bsp[8:16])
    ws = bsp[ent_ofs : ent_ofs + min(ent_len, 4096)].decode("latin-1", errors="replace").split("}")[0]
    sky_match = re.search(r'"sky"\s+"([^"]+)"', ws)
    sky = sky_match.group(1).strip().lower() if sky_match else ""

    ti_ofs, ti_len = struct.unpack("<ii", bsp[8 + 5 * 8 : 8 + 6 * 8])
    texs: set[str] = set()
    for i in range(ti_len // 76):
        base = ti_ofs + i * 76
        name = bsp[base + 40 : base + 72].split(b"\x00", 1)[0].decode("latin-1").lower()
        if name:
            texs.add(name)
    return sorted(texs), sky


def has_real_alpha(img: Image.Image) -> bool:
    if img.mode in ("RGBA", "LA"):
        alpha_min, _ = img.getchannel("A").getextrema()
        return alpha_min < 255
    if img.mode == "P" and "transparency" in img.info:
        alpha_min, _ = img.convert("RGBA").getchannel("A").getextrema()
        return alpha_min < 255
    return False


def encode_webp(img: Image.Image, *, quality: int, preserve_alpha: bool) -> bytes:
    out = io.BytesIO()
    if preserve_alpha and has_real_alpha(img):
        img.convert("RGBA").save(out, format="WEBP", quality=quality, alpha_quality=100, method=6)
    else:
        img.convert("RGB").save(out, format="WEBP", quality=quality, method=6)
    return out.getvalue()


def wal_info(raw: bytes) -> tuple[int, int, bool]:
    w, h, off0 = struct.unpack("<III", raw[32:44])
    indices = raw[off0 : off0 + w * h]
    if len(indices) != w * h:
        raise ValueError(f"Truncated WAL mip0: expected {w * h} bytes, got {len(indices)}")
    return w, h, (255 in indices)


def wal_to_webp(raw: bytes, palette: bytes) -> tuple[bytes, bool]:
    w, h, transparent = wal_info(raw)
    off0 = struct.unpack("<I", raw[40:44])[0]
    indices = raw[off0 : off0 + w * h]
    if transparent:
        buf = bytearray(w * h * 4)
        for i, idx in enumerate(indices):
            o = i * 4
            if idx == 255:
                buf[o : o + 4] = b"\x00\x00\x00\x00"
            else:
                p = idx * 3
                buf[o] = palette[p]
                buf[o + 1] = palette[p + 1]
                buf[o + 2] = palette[p + 2]
                buf[o + 3] = 255
        img = Image.frombytes("RGBA", (w, h), bytes(buf))
        return encode_webp(img, quality=TEX_WEBP_QUALITY, preserve_alpha=True), True
    buf = bytearray(w * h * 3)
    for i, idx in enumerate(indices):
        o = i * 3
        p = idx * 3
        buf[o] = palette[p]
        buf[o + 1] = palette[p + 1]
        buf[o + 2] = palette[p + 2]
    img = Image.frombytes("RGB", (w, h), bytes(buf))
    return encode_webp(img, quality=TEX_WEBP_QUALITY, preserve_alpha=False), False


def find_berserker_bump(
    tex: str, p0: zipfile.ZipFile, p0_map: dict[str, str], p1: zipfile.ZipFile, p1_map: dict[str, str]
) -> bytes | None:
    basename = tex.split("/")[-1]
    for prefix in (f"textures/{tex}_bump", f"overrides/{basename}_bump"):
        for ext in DIFFUSE_EXTS:
            k = prefix + ext
            if k in p1_map:
                return p1.read(p1_map[k])
            if k in p0_map:
                return p0.read(p0_map[k])
    return None


def bake_bump_shading(rgb_img: Image.Image, bump_raw: bytes) -> Image.Image:
    """Bakes directional normal shading and optional height AO from a Berserker *_bump.* map."""
    with Image.open(io.BytesIO(bump_raw)) as raw_bump:
        raw_bump.load()
        # Separate RGB normal map and optional alpha height map BEFORE resizing so alpha never premultiplies RGB.
        bump_rgb = raw_bump.convert("RGB")
        if bump_rgb.size != rgb_img.size:
            bump_rgb = bump_rgb.resize(rgb_img.size, Image.Resampling.BILINEAR)
        height_ch: Image.Image | None = None
        if raw_bump.mode in ("RGBA", "LA"):
            a = raw_bump.getchannel("A")
            if ImageStat.Stat(a).stddev[0] > 2.0:
                height_ch = a if a.size == rgb_img.size else a.resize(rgb_img.size, Image.Resampling.BILINEAR)

    w, h = rgb_img.size
    diff_px = rgb_img.tobytes()
    norm_px = bump_rgb.tobytes()
    h_px = height_ch.tobytes() if height_ch is not None else None
    mean_h = ImageStat.Stat(height_ch).mean[0] if height_ch is not None else 0.0

    lx, ly, lz = 0.42, 0.52, 0.74
    out = bytearray(w * h * 3)
    for i in range(w * h):
        o = i * 3
        nx = (norm_px[o] - 128.0) / 127.0
        ny = (norm_px[o + 1] - 128.0) / 127.0
        nz = (norm_px[o + 2] - 128.0) / 127.0
        ndotl = nx * lx + ny * ly + nz * lz
        if ndotl < 0.0:
            ndotl = 0.0
        elif ndotl > 1.0:
            ndotl = 1.0
        shade = 1.0 + 0.9 * (ndotl - lz)
        if h_px is not None:
            shade *= 1.0 + 0.35 * (h_px[i] - mean_h) / 128.0
        if shade < 0.35:
            shade = 0.35
        elif shade > 1.45:
            shade = 1.45
        r = int(diff_px[o] * shade + 0.5)
        g = int(diff_px[o + 1] * shade + 0.5)
        b = int(diff_px[o + 2] * shade + 0.5)
        out[o] = 0 if r < 0 else (255 if r > 255 else r)
        out[o + 1] = 0 if g < 0 else (255 if g > 255 else g)
        out[o + 2] = 0 if b < 0 else (255 if b > 255 else b)
    return Image.frombytes("RGB", (w, h), bytes(out))


def find_berserker_diffuse(
    tex: str, p0: zipfile.ZipFile, p0_map: dict[str, str], p1: zipfile.ZipFile, p1_map: dict[str, str]
) -> bytes | None:
    basename = tex.split("/")[-1]
    for prefix in (f"textures/{tex}", f"overrides/{basename}"):
        for ext in DIFFUSE_EXTS:
            k = prefix + ext
            if k in p1_map:
                return p1.read(p1_map[k])
            if k in p0_map:
                return p0.read(p0_map[k])
    return None


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_AQ2
    demo_pak = Path(sys.argv[2]) if len(sys.argv) > 2 else (DEFAULT_DEMO_PAK0 if DEFAULT_DEMO_PAK0.exists() else DEFAULT_DEMO_STUB)
    bers_path = Path(sys.argv[3]) if len(sys.argv) > 3 else DEFAULT_BERSERKER
    retail_pak = Path(sys.argv[4]) if len(sys.argv) > 4 else DEFAULT_RETAIL_PAK0
    if not src.exists():
        raise SystemExit(f"Source archive not found: {src}")
    if not demo_pak.exists():
        raise SystemExit(f"Demo PAK not found: {demo_pak}")
    if not bers_path.exists():
        raise SystemExit(f"Berserker archive not found: {bers_path}")

    id_tex_names = collect_id_textures(demo_pak, retail_pak)
    if not id_tex_names:
        print("Warning: no baseq2/pak0.pak texture index found; falling back to e1u*/e2u*/e3u* prefix check")
    else:
        print(f"Loaded {len(id_tex_names)} id Software texture names for exclusion check")

    palette = read_palette(demo_pak)
    collected: dict[str, bytes] = {}
    converted_tex: set[str] = set()
    converted_sky: set[str] = set()
    replaced_id: list[str] = []
    missing_id_replacements: list[str] = []
    alpha_count = 0

    with zipfile.ZipFile(src) as outer:
        pkz_bytes = outer.read("aq2/action/pak1.pkz")

    with zipfile.ZipFile(bers_path) as b_outer:
        p0_bytes = b_outer.read("BaseQ2/_BersPak0.pk2")
        p1_bytes = b_outer.read("BaseQ2/_BersPak1.pk2")

    with (
        zipfile.ZipFile(io.BytesIO(pkz_bytes)) as pkz,
        zipfile.ZipFile(io.BytesIO(p0_bytes)) as p0,
        zipfile.ZipFile(io.BytesIO(p1_bytes)) as p1,
    ):
        by_low = {name.lower(): name for name in pkz.namelist() if not name.endswith("/")}
        p0_map = {n.lower(): n for n in p0.namelist() if not n.endswith("/")}
        p1_map = {n.lower(): n for n in p1.namelist() if not n.endswith("/")}

        for map_name in MAPS:
            bsp_key = f"maps/{map_name}.bsp"
            if bsp_key not in by_low:
                raise SystemExit(f"Missing map {bsp_key} in aq2/action/pak1.pkz")
            bsp = pkz.read(by_low[bsp_key])
            collected[bsp_key] = bsp

            texs, sky = bsp_dependencies(bsp)
            missing_tex: list[str] = []
            for tex in texs:
                if tex in converted_tex:
                    continue
                wal_key = f"textures/{tex}.wal"
                if wal_key in by_low:
                    raw_wal = pkz.read(by_low[wal_key])
                    if is_id_texture(tex, id_tex_names):
                        # Read only dimensions and index-255 alpha flag from the WAL header;
                        # never copy id Software pixels into outdoor.pk2.
                        w, h, wal_alpha = wal_info(raw_wal)
                        bers_raw = find_berserker_diffuse(tex, p0, p0_map, p1, p1_map)
                        if bers_raw is None:
                            missing_id_replacements.append(tex)
                            continue
                        with Image.open(io.BytesIO(bers_raw)) as raw_img:
                            raw_img.load()
                            use_alpha = wal_alpha and has_real_alpha(raw_img)
                            # Strip specular alpha BEFORE resizing or shading so RGB is never multiplied by alpha=0.
                            img = raw_img.convert("RGBA" if use_alpha else "RGB")
                            if not use_alpha:
                                bump_raw = find_berserker_bump(tex, p0, p0_map, p1, p1_map)
                                if bump_raw is not None:
                                    img = bake_bump_shading(img, bump_raw)
                            if img.size != (w, h):
                                img = img.resize((w, h), Image.Resampling.LANCZOS)
                            if use_alpha:
                                alpha_count += 1
                            collected[f"textures/{tex}.webp"] = encode_webp(
                                img, quality=TEX_WEBP_QUALITY, preserve_alpha=use_alpha
                            )
                        replaced_id.append(tex)
                        converted_tex.add(tex)
                        continue

                    webp_bytes, has_alpha = wal_to_webp(raw_wal, palette)
                    collected[f"textures/{tex}.webp"] = webp_bytes
                    converted_tex.add(tex)
                    if has_alpha:
                        alpha_count += 1
                    continue

                found = False
                for ext in (".tga", ".png", ".jpg", ".jpeg", ".webp"):
                    k = f"textures/{tex}{ext}"
                    if k in by_low:
                        with Image.open(io.BytesIO(pkz.read(by_low[k]))) as img:
                            img.load()
                            if has_real_alpha(img):
                                alpha_count += 1
                            collected[f"textures/{tex}.webp"] = encode_webp(
                                img, quality=TEX_WEBP_QUALITY, preserve_alpha=True
                            )
                        converted_tex.add(tex)
                        found = True
                        break
                if not found:
                    missing_tex.append(tex)
            if missing_tex:
                raise SystemExit(f"{map_name} has missing textures: {missing_tex}")

            if not sky:
                raise SystemExit(f"{map_name} has no worldspawn.sky")
            for suf in SKY_SUFFIXES:
                face_id = f"{sky}{suf}"
                if face_id in converted_sky:
                    continue
                found_face = False
                for ext in (".png", ".tga", ".jpg", ".jpeg", ".pcx", ".webp"):
                    k = f"env/{sky}{suf}{ext}"
                    if k in by_low:
                        with Image.open(io.BytesIO(pkz.read(by_low[k]))) as img:
                            img.load()
                            collected[f"env/{sky}{suf}.webp"] = encode_webp(
                                img, quality=SKY_WEBP_QUALITY, preserve_alpha=False
                            )
                        converted_sky.add(face_id)
                        found_face = True
                        break
                if not found_face:
                    raise SystemExit(f"{map_name} is missing sky face env/{sky}{suf}.*")
            print(f"  {map_name:12s} tex={len(texs):3d} sky={sky}")

    if missing_id_replacements:
        raise SystemExit(f"Missing Berserker replacements for id textures: {missing_id_replacements}")

    collected["CREDITS_OUTDOOR.txt"] = CREDITS.encode("utf-8")
    write_pk2(OUT, collected)

    size_mb = OUT.stat().st_size / (1024 * 1024)
    print(
        f"Wrote {OUT} ({len(collected)} entries: {len(MAPS)} BSP, {len(converted_sky)} sky WebP, "
        f"{len(converted_tex)} tex WebP [{alpha_count} w/ alpha, {len(replaced_id)} id->Berserker replaced], {size_mb:.2f} MiB)"
    )


if __name__ == "__main__":
    main()
