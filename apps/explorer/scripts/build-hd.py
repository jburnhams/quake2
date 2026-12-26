# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow", "zopfli"]
# ///
"""Builds apps/explorer/public/hd.pk2: compressed Berserker@Quake2 HD pack for demo1.

Usage:
    uv run --with pillow --with zopfli python apps/explorer/scripts/build-hd.py [berserker_zip] [demo_pak0]

Includes:
- 6 HD `env/unit1_*.webp` skybox faces (from `BaseQ2/_BersPak0.pk2`)
- Per-WAL resolution-capped diffuse replacements for `demo1` (from `BaseQ2/_BersPak1.pk2`,
  `min(512, max(128, max(wal_w, wal_h) * 4))`, WebP q=75 method=6)
- `textures/wal-sizes.json` preserving exact original BSP texel-space UV dimensions
- Sparse, black-floored world emissive glow masks (`textures/<tex>_light.webp`, max 256px, q=70)
- Genuinely community-retextured HD MD2 skins (`mean_channel_diff >= 20.0` vs original `.pcx`,
  strictly excluding id-derived upscales/copies, max 256px, WebP q=74)
- Sparse, black-floored MD2 emissive glow masks (`<skin_stem>_light.webp`, max 128px, q=68)
- Community-retextured HD HUD icons & digit sprites (`pics/*.webp`, `mean_channel_diff >= 20.0`, q=78)
"""

from __future__ import annotations

import io
import json
import struct
import sys
import zipfile
from pathlib import Path

from PIL import Image, ImageChops

from pk2_util import pak_to_entries, write_pk2

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_BERSERKER = Path.home() / "dropbox" / "q2" / "q2bers146_cumulative.zip"
DEFAULT_DEMO_PAK0 = REPO_ROOT / ".paks" / "baseq2" / "pak0.pak"
DEFAULT_DEMO_STUB = REPO_ROOT / "pak.pak"
OUT = Path(__file__).resolve().parents[1] / "public" / "hd.pk2"
MAX_DIM = 512
MIN_DIM = 128
SKY_WEBP_QUALITY = 82
TEX_WEBP_QUALITY = 75
WORLD_LIGHT_MAX_DIM = 256
WORLD_LIGHT_QUALITY = 70
MD2_SKIN_MAX_DIM = 256
MD2_SKIN_QUALITY = 74
MD2_SKIN_MIN_MEAN_DIFF = 20.0
MD2_LIGHT_MAX_DIM = 128
MD2_LIGHT_QUALITY = 68
HUD_PIC_QUALITY = 78
HUD_PIC_ALPHA_QUALITY = 95
HUD_PIC_MIN_MEAN_DIFF = 20.0
HUD_PIC_PREFIXES = ("i_", "w_", "a_", "p_", "k_", "num_", "anum_")
EMISSIVE_BLACK_FLOOR = 10
SKY_SUFFIXES = ("rt", "bk", "lf", "ft", "up", "dn")
DIFFUSE_EXTS = (".tga", ".png", ".jpg", ".jpeg")


def bsp_textures(bsp: bytes) -> list[str]:
    ti_ofs, ti_len = struct.unpack("<ii", bsp[8 + 5 * 8 : 8 + 6 * 8])
    names: set[str] = set()
    for i in range(ti_len // 76):
        base = ti_ofs + i * 76
        name = bsp[base + 40 : base + 72].split(b"\x00", 1)[0].decode("latin-1").lower()
        if name:
            names.add(name)
    return sorted(names)


def pak_md2_skins(pak_entries: dict[str, bytes]) -> dict[str, tuple[int, int]]:
    """Collects unique embedded `.pcx` skin paths and their MD2 (skinWidth, skinHeight)."""
    stems: dict[str, tuple[int, int]] = {}
    for name, data in sorted(pak_entries.items()):
        if not name.endswith(".md2") or len(data) < 68:
            continue
        ident, _ver, sw, sh, _fs, num_skins, _xyz, _st, _tris, _gl, _fr, off_skins = struct.unpack(
            "<12i", data[:48]
        )
        if ident != 0x32504449 or num_skins <= 0:
            continue
        for i in range(num_skins):
            start = off_skins + i * 64
            if start + 64 > len(data):
                break
            skin = data[start : start + 64].split(b"\x00", 1)[0].decode("ascii", errors="ignore").lower()
            if skin:
                stems[skin] = (sw, sh)
    return stems


def has_real_alpha(img: Image.Image) -> bool:
    if img.mode in ("RGBA", "LA"):
        alpha_min, _ = img.getchannel("A").getextrema()
        return alpha_min < 255
    if img.mode == "P" and "transparency" in img.info:
        rgba = img.convert("RGBA")
        alpha_min, _ = rgba.getchannel("A").getextrema()
        return alpha_min < 255
    return False


def wal_metadata(pak_entries: dict[str, bytes], tex_name: str) -> tuple[int, int, bool] | None:
    wal = pak_entries.get(f"textures/{tex_name}.wal")
    if wal is None or len(wal) < 100:
        return None
    w, h, off0 = struct.unpack("<III", wal[32:44])
    if w == 0 or h == 0:
        return None
    return w, h, (255 in wal[off0 : off0 + w * h])


def encode_webp(raw: bytes, *, quality: int, max_dim: int | None, preserve_alpha: bool) -> tuple[bytes, bool]:
    with Image.open(io.BytesIO(raw)) as img:
        img.load()
        use_alpha = preserve_alpha and has_real_alpha(img)
        # Convert before resizing so opaque Berserker specular alpha channels never premultiply RGB to zero.
        img = img.convert("RGBA" if use_alpha else "RGB")
        if max_dim is not None and max(img.width, img.height) > max_dim:
            img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        if use_alpha:
            img.save(out, format="WEBP", quality=quality, alpha_quality=100, method=6)
            return out.getvalue(), True
        img.save(out, format="WEBP", quality=quality, method=6)
        return out.getvalue(), False


def encode_emissive_webp(raw: bytes, *, quality: int, max_dim: int, floor_black: int) -> bytes | None:
    with Image.open(io.BytesIO(raw)) as img:
        img.load()
        img = img.convert("RGB")
        if max(img.width, img.height) > max_dim:
            img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
        pixels = img.get_flattened_data() if hasattr(img, "get_flattened_data") else img.getdata()
        non_black = 0
        cleaned: list[tuple[int, int, int]] = []
        for r, g, b in pixels:
            if max(r, g, b) < floor_black:
                cleaned.append((0, 0, 0))
            else:
                non_black += 1
                cleaned.append((r, g, b))
        if non_black == 0:
            return None
        img.putdata(cleaned)
        out = io.BytesIO()
        img.save(out, format="WEBP", quality=quality, method=6)
        return out.getvalue()


def mean_channel_diff(pcx_bytes: bytes, candidate_bytes: bytes) -> tuple[float, tuple[int, int], tuple[int, int]]:
    with Image.open(io.BytesIO(pcx_bytes)) as pimg, Image.open(io.BytesIO(candidate_bytes)) as cimg:
        pimg.load()
        cimg.load()
        p_rgb = pimg.convert("RGB")
        c_rgb = cimg.convert("RGB")
        c_resized = c_rgb.resize(p_rgb.size, Image.Resampling.BILINEAR)
        diff = ImageChops.difference(p_rgb, c_resized)
        hist = diff.histogram()
        total = sum((i % 256) * count for i, count in enumerate(hist))
        denom = p_rgb.width * p_rgb.height * 3
        return (total / denom if denom > 0 else 0.0), p_rgb.size, c_rgb.size


def find_in_paks(prefixes: tuple[str, ...], p1_map: dict[str, str], p0_map: dict[str, str], p1: zipfile.ZipFile, p0: zipfile.ZipFile) -> bytes | None:
    for prefix in prefixes:
        for ext in DIFFUSE_EXTS:
            k = prefix + ext
            if k in p1_map:
                return p1.read(p1_map[k])
            if k in p0_map:
                return p0.read(p0_map[k])
    return None


def main() -> None:
    bers_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_BERSERKER
    default_demo = DEFAULT_DEMO_PAK0 if DEFAULT_DEMO_PAK0.exists() else DEFAULT_DEMO_STUB
    demo_pak = Path(sys.argv[2]) if len(sys.argv) > 2 else default_demo
    if not bers_path.exists():
        raise SystemExit(f"Berserker archive not found: {bers_path}")
    if not demo_pak.exists():
        raise SystemExit(f"Demo PAK not found: {demo_pak}")

    print(f"Using demo PAK: {demo_pak}")
    pak_entries = {k.lower(): v for k, v in pak_to_entries(demo_pak.read_bytes()).items()}
    bsp = pak_entries.get("maps/demo1.bsp")
    if bsp is None:
        raise SystemExit(f"maps/demo1.bsp not found in {demo_pak}")
    demo_tex = bsp_textures(bsp)
    print(f"demo1 references {len(demo_tex)} textures")

    md2_skins = pak_md2_skins(pak_entries)
    print(f"demo PAK references {len(md2_skins)} unique MD2 skin paths")

    entries: dict[str, bytes] = {}
    wal_sizes: dict[str, list[int]] = {}
    with zipfile.ZipFile(bers_path) as outer:
        credits_txt = outer.read("credits.txt").decode("cp1251", errors="replace")
        p0_bytes = outer.read("BaseQ2/_BersPak0.pk2")
        p1_bytes = outer.read("BaseQ2/_BersPak1.pk2")

    with zipfile.ZipFile(io.BytesIO(p0_bytes)) as p0, zipfile.ZipFile(io.BytesIO(p1_bytes)) as p1:
        p0_map = {n.lower(): n for n in p0.namelist() if not n.endswith("/")}
        p1_map = {n.lower(): n for n in p1.namelist() if not n.endswith("/")}

        # 6 HD unit1_ skybox faces from _BersPak0.pk2 -> WebP
        for suf in SKY_SUFFIXES:
            key = f"env/unit1_{suf}.png"
            if key not in p0_map:
                raise SystemExit(f"Missing sky face {key} in _BersPak0.pk2")
            webp_bytes, _ = encode_webp(
                p0.read(p0_map[key]), quality=SKY_WEBP_QUALITY, max_dim=None, preserve_alpha=False
            )
            entries[f"env/unit1_{suf}.webp"] = webp_bytes

        missing: list[str] = []
        alpha_count = 0
        world_light_count = 0
        world_light_bytes = 0
        world_tex_bytes = 0
        for tex in demo_tex:
            basename = tex.split("/")[-1]
            raw = find_in_paks((f"textures/{tex}", f"overrides/{basename}"), p1_map, p0_map, p1, p0)
            if raw is None:
                missing.append(tex)
                continue
            meta = wal_metadata(pak_entries, tex)
            if meta is not None:
                w, h, has_wal_alpha = meta
                wal_sizes[tex] = [w, h]
                target_max_dim = min(MAX_DIM, max(MIN_DIM, max(w, h) * 4))
            else:
                has_wal_alpha = False
                target_max_dim = MAX_DIM
            # Berserker TGAs store specular/height data in alpha even on opaque walls; only preserve
            # alpha when the original WAL uses palette index 255 transparency.
            out_bytes, used_alpha = encode_webp(
                raw,
                quality=TEX_WEBP_QUALITY,
                max_dim=target_max_dim,
                preserve_alpha=has_wal_alpha,
            )
            if used_alpha:
                alpha_count += 1
            entries[f"textures/{tex}.webp"] = out_bytes
            world_tex_bytes += len(out_bytes)

            light_raw = find_in_paks(
                (f"textures/{tex}_light", f"overrides/{basename}_light"), p1_map, p0_map, p1, p0
            )
            if light_raw is not None:
                light_webp = encode_emissive_webp(
                    light_raw,
                    quality=WORLD_LIGHT_QUALITY,
                    max_dim=WORLD_LIGHT_MAX_DIM,
                    floor_black=EMISSIVE_BLACK_FLOOR,
                )
                if light_webp is not None:
                    entries[f"textures/{tex}_light.webp"] = light_webp
                    world_light_count += 1
                    world_light_bytes += len(light_webp)

        # Genuinely community-retextured HD MD2 skins (strictly excluding id-derived upscales/copies)
        md2_skin_bytes = 0
        md2_skin_count = 0
        md2_light_bytes = 0
        md2_light_count = 0
        print(f"Checking MD2 skins (threshold mean_channel_diff >= {MD2_SKIN_MIN_MEAN_DIFF}):")
        for skin_path in sorted(md2_skins):
            stem = skin_path.rsplit(".", 1)[0]
            cand_raw = None
            for ext in DIFFUSE_EXTS:
                k = stem + ext
                if k in p0_map:
                    cand_raw = p0.read(p0_map[k])
                    break
            if cand_raw is not None and skin_path in pak_entries:
                diff_val, pcx_sz, bers_sz = mean_channel_diff(pak_entries[skin_path], cand_raw)
                if diff_val >= MD2_SKIN_MIN_MEAN_DIFF:
                    out_bytes, _ = encode_webp(
                        cand_raw,
                        quality=MD2_SKIN_QUALITY,
                        max_dim=MD2_SKIN_MAX_DIM,
                        preserve_alpha=False,
                    )
                    entries[f"{stem}.webp"] = out_bytes
                    md2_skin_count += 1
                    md2_skin_bytes += len(out_bytes)
                    print(
                        f"  INCLUDE {stem}.webp (diff={diff_val:5.1f}, pcx={pcx_sz[0]}x{pcx_sz[1]}, "
                        f"bers={bers_sz[0]}x{bers_sz[1]}, {len(out_bytes):,} B)"
                    )

            light_raw = None
            for ext in DIFFUSE_EXTS:
                k = f"{stem}_light{ext}"
                if k in p0_map:
                    light_raw = p0.read(p0_map[k])
                    break
            if light_raw is not None:
                light_webp = encode_emissive_webp(
                    light_raw,
                    quality=MD2_LIGHT_QUALITY,
                    max_dim=MD2_LIGHT_MAX_DIM,
                    floor_black=EMISSIVE_BLACK_FLOOR,
                )
                if light_webp is not None:
                    entries[f"{stem}_light.webp"] = light_webp
                    md2_light_count += 1
                    md2_light_bytes += len(light_webp)

        # Community-retextured HD HUD icons & digit sprites (strictly mean_channel_diff >= 20.0)
        hud_pic_count = 0
        hud_pic_alpha_count = 0
        hud_pic_bytes = 0
        for pak_name in sorted(pak_entries):
            if not pak_name.startswith("pics/") or not pak_name.endswith(".pcx"):
                continue
            base_name = pak_name[len("pics/") :]
            if not base_name.startswith(HUD_PIC_PREFIXES):
                continue
            stem = pak_name.rsplit(".", 1)[0]
            cand_raw = None
            for ext in DIFFUSE_EXTS:
                k = stem + ext
                if k in p0_map:
                    cand_raw = p0.read(p0_map[k])
                    break
            if cand_raw is None:
                continue
            diff_val, _pcx_sz, _bers_sz = mean_channel_diff(pak_entries[pak_name], cand_raw)
            if diff_val < HUD_PIC_MIN_MEAN_DIFF:
                continue
            with Image.open(io.BytesIO(cand_raw)) as img:
                img.load()
                use_alpha = has_real_alpha(img)
                img = img.convert("RGBA" if use_alpha else "RGB")
                out = io.BytesIO()
                if use_alpha:
                    img.save(out, format="WEBP", quality=HUD_PIC_QUALITY, alpha_quality=HUD_PIC_ALPHA_QUALITY, method=6)
                    hud_pic_alpha_count += 1
                else:
                    img.save(out, format="WEBP", quality=HUD_PIC_QUALITY, method=6)
                out_bytes = out.getvalue()
            entries[f"{stem}.webp"] = out_bytes
            hud_pic_count += 1
            hud_pic_bytes += len(out_bytes)

    if missing:
        raise SystemExit(f"Unmatched demo1 textures: {missing}")

    unmatched_wal = [t for t in demo_tex if t not in wal_sizes]
    if unmatched_wal:
        raise SystemExit(
            f"Missing .wal metadata for {len(unmatched_wal)} demo1 textures "
            f"(pass full pak0.pak, not stub pak.pak): {unmatched_wal[:5]}"
        )

    entries["textures/wal-sizes.json"] = json.dumps(wal_sizes, sort_keys=True, separators=(",", ":")).encode("utf-8")
    print(f"Recorded {len(wal_sizes)} original WAL sizes in textures/wal-sizes.json")

    header = (
        "Berserker@Quake2 HD Pack for demo1 (hd.pk2)\n"
        "===========================================\n\n"
        f"Includes 6 HD unit1_ skybox faces (from BaseQ2/_BersPak0.pk2),\n"
        f"{len(demo_tex)} per-WAL capped diffuse texture replacements for demo1\n"
        f"(from BaseQ2/_BersPak1.pk2, min(512, max(128, max(w,h)*4)), WebP q={TEX_WEBP_QUALITY}),\n"
        f"{world_light_count} sparse world emissive glow masks (*_light.webp, max {WORLD_LIGHT_MAX_DIM}px, q={WORLD_LIGHT_QUALITY}),\n"
        f"{md2_skin_count} community-retextured HD MD2 skins (mean_diff >= {MD2_SKIN_MIN_MEAN_DIFF}, max {MD2_SKIN_MAX_DIM}px, q={MD2_SKIN_QUALITY}),\n"
        f"{md2_light_count} sparse MD2 emissive glow masks (*_light.webp, max {MD2_LIGHT_MAX_DIM}px, q={MD2_LIGHT_QUALITY}),\n"
        f"{hud_pic_count} community-retextured HD HUD pics (pics/*.webp, mean_diff >= {HUD_PIC_MIN_MEAN_DIFF}, q={HUD_PIC_QUALITY}),\n"
        "and textures/wal-sizes.json preserving original BSP texel-space UV dimensions.\n\n"
        "Original Berserker@Quake2 credits.txt:\n"
        "--------------------------------------\n"
    )
    entries["CREDITS_HD.txt"] = (header + credits_txt).encode("utf-8")

    write_pk2(OUT, entries)

    size_kb = OUT.stat().st_size / 1024
    print(
        f"Wrote {OUT} ({len(entries)} entries: 6 sky + {len(demo_tex)} tex [{alpha_count} alpha, {world_tex_bytes/1024:.1f} KB] "
        f"+ {world_light_count} world _light [{world_light_bytes/1024:.1f} KB] "
        f"+ {md2_skin_count} md2 skins [{md2_skin_bytes/1024:.1f} KB] "
        f"+ {md2_light_count} md2 _light [{md2_light_bytes/1024:.1f} KB] "
        f"+ {hud_pic_count} hud pics [{hud_pic_alpha_count} alpha, {hud_pic_bytes/1024:.1f} KB] "
        f"= {size_kb:.1f} KB [{size_kb/1024:.2f} MiB])"
    )


if __name__ == "__main__":
    main()
