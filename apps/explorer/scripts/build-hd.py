# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow", "zopfli"]
# ///
"""Builds apps/explorer/public/hd.pk2: Berserker@Quake2 HD textures and unit1_ skybox for demo1.

Usage:
    uv run --with pillow --with zopfli python apps/explorer/scripts/build-hd.py [berserker_zip] [demo_pak0]

Reads `maps/demo1.bsp` and the 113 original `.wal` headers from `.paks/baseq2/pak0.pak` (falling
back to `pak.pak` when absent), then pulls the matching diffuse replacements from
`BaseQ2/_BersPak1.pk2` (and `BaseQ2/_BersPak0.pk2` for the 6 HD `env/unit1_*.png` skybox faces).
Writes `textures/wal-sizes.json` so renderers preserve exact original BSP UV tiling even when the
`.wal` headers are absent (e.g. dev builds using the 21-entry `pak.pak` stub or shared texture
names on outdoor maps).
"""

from __future__ import annotations

import io
import json
import struct
import sys
import zipfile
from pathlib import Path

from PIL import Image

from pk2_util import pak_to_entries, write_pk2

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_BERSERKER = Path.home() / "dropbox" / "q2" / "q2bers146_cumulative.zip"
DEFAULT_DEMO_PAK0 = REPO_ROOT / ".paks" / "baseq2" / "pak0.pak"
DEFAULT_DEMO_STUB = REPO_ROOT / "pak.pak"
OUT = Path(__file__).resolve().parents[1] / "public" / "hd.pk2"
MAX_DIM = 512
SKY_WEBP_QUALITY = 82
TEX_WEBP_QUALITY = 78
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
        for tex in demo_tex:
            basename = tex.split("/")[-1]
            raw: bytes | None = None
            for prefix in (f"textures/{tex}", f"overrides/{basename}"):
                for ext in DIFFUSE_EXTS:
                    k = prefix + ext
                    if k in p1_map:
                        raw = p1.read(p1_map[k])
                        break
                    if k in p0_map:
                        raw = p0.read(p0_map[k])
                        break
                if raw is not None:
                    break
            if raw is None:
                missing.append(tex)
                continue
            meta = wal_metadata(pak_entries, tex)
            if meta is not None:
                w, h, has_wal_alpha = meta
                wal_sizes[tex] = [w, h]
            else:
                has_wal_alpha = False
            # Berserker TGAs store specular/height data in alpha even on opaque walls; only preserve
            # alpha when the original WAL uses palette index 255 transparency.
            out_bytes, used_alpha = encode_webp(
                raw,
                quality=TEX_WEBP_QUALITY,
                max_dim=MAX_DIM,
                preserve_alpha=has_wal_alpha,
            )
            if used_alpha:
                alpha_count += 1
            entries[f"textures/{tex}.webp"] = out_bytes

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
        "Includes 6 HD unit1_ skybox faces (from BaseQ2/_BersPak0.pk2), 113 resized\n"
        "diffuse texture replacements for demo1 (from BaseQ2/_BersPak1.pk2, max 512px, WebP),\n"
        "and textures/wal-sizes.json preserving original BSP texel-space UV dimensions.\n\n"
        "Original Berserker@Quake2 credits.txt:\n"
        "--------------------------------------\n"
    )
    entries["CREDITS_HD.txt"] = (header + credits_txt).encode("utf-8")

    write_pk2(OUT, entries)

    size_mb = OUT.stat().st_size / (1024 * 1024)
    print(
        f"Wrote {OUT} ({len(entries)} entries: 6 sky WebP + {len(demo_tex)} tex WebP [{alpha_count} w/ alpha], "
        f"{size_mb:.2f} MiB)"
    )


if __name__ == "__main__":
    main()
