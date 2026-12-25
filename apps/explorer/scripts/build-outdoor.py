# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow", "zopfli"]
# ///
"""Builds apps/explorer/public/outdoor.pk2: self-contained bright outdoor community maps from Action Quake 2.

Usage:
    uv run --with pillow --with zopfli python apps/explorer/scripts/build-outdoor.py [aq2_complete_zip] [demo_pak]

Reads `aq2/action/pak1.pkz` inside `aq2-complete.zip` (default: ~/dropbox/q2/aq2-complete.zip),
extracts 5 completely self-contained sunlit outdoor maps along with every referenced texture
and 6-face skybox (asserting zero missing textures and all 6 sky faces present for every map),
transcodes skyboxes to WebP (q=82, method=6) and textures 1:1 to WebP (q=85, method=6; preserving
palette index 255 transparency as alpha), and writes a deterministic Zopfli-compressed `.pk2`.
"""

from __future__ import annotations

import io
import re
import struct
import sys
import zipfile
from pathlib import Path

from PIL import Image

from pk2_util import pak_to_entries, write_pk2

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_AQ2 = Path.home() / "dropbox" / "q2" / "aq2-complete.zip"
DEFAULT_DEMO_PAK = REPO_ROOT / "pak.pak"
OUT = Path(__file__).resolve().parents[1] / "public" / "outdoor.pk2"

MAPS = ("teamjungle", "beach", "winter", "dusty", "actcity3")
SKY_SUFFIXES = ("rt", "bk", "lf", "ft", "up", "dn")
SKY_WEBP_QUALITY = 82
TEX_WEBP_QUALITY = 85

CREDITS = """\
Action Quake 2 — Bright Outdoor Maps Pack (outdoor.pk2)
=======================================================

Contains self-contained community-made Action Quake 2 maps, textures, and skyboxes
extracted from aq2/action/pak1.pkz with zero retail id Software assets:

- teamjungle  ("teamin' in da jungle" by timm) — bluesky daylight skybox
- beach       ("Abandoned beach resort" by NRGizeR) — sea2 daylight skybox
- winter      ("Fragging 'n Lagging in a Winter Wonderland") — happy daylight skybox
- dusty       ("Dustin' off the ol' QuArK!" by Flunx) — desdusk skybox
- actcity3    ("Actcity3" by Cryp) — actcity3_ skybox

Thank you to the Action Quake 2 / A-Team community mappers and texture artists.
"""


def read_palette(demo_pak: Path) -> bytes:
    entries = pak_to_entries(demo_pak.read_bytes())
    pcx = entries.get("pics/colormap.pcx")
    if pcx is None:
        raise SystemExit(f"pics/colormap.pcx not found in {demo_pak}")
    if len(pcx) < 769 or pcx[-769] != 0x0C:
        raise SystemExit("pics/colormap.pcx does not contain a valid trailing 256-color palette")
    palette = pcx[-768:]
    if len(palette) != 768:
        raise SystemExit(f"Expected 768-byte palette, got {len(palette)}")
    return palette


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


def wal_to_webp(raw: bytes, palette: bytes) -> tuple[bytes, bool]:
    w, h, off0 = struct.unpack("<III", raw[32:44])
    indices = raw[off0 : off0 + w * h]
    if len(indices) != w * h:
        raise ValueError(f"Truncated WAL mip0: expected {w * h} bytes, got {len(indices)}")
    transparent = 255 in indices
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


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_AQ2
    demo_pak = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_DEMO_PAK
    if not src.exists():
        raise SystemExit(f"Source archive not found: {src}")
    if not demo_pak.exists():
        raise SystemExit(f"Demo PAK not found: {demo_pak}")

    palette = read_palette(demo_pak)
    collected: dict[str, bytes] = {}
    converted_tex: set[str] = set()
    converted_sky: set[str] = set()
    alpha_count = 0

    with zipfile.ZipFile(src) as outer:
        pkz_bytes = outer.read("aq2/action/pak1.pkz")

    with zipfile.ZipFile(io.BytesIO(pkz_bytes)) as pkz:
        by_low = {name.lower(): name for name in pkz.namelist() if not name.endswith("/")}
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
                    webp_bytes, has_alpha = wal_to_webp(pkz.read(by_low[wal_key]), palette)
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

    collected["CREDITS_OUTDOOR.txt"] = CREDITS.encode("utf-8")
    write_pk2(OUT, collected)

    size_mb = OUT.stat().st_size / (1024 * 1024)
    print(
        f"Wrote {OUT} ({len(collected)} entries: {len(MAPS)} BSP, {len(converted_sky)} sky WebP, "
        f"{len(converted_tex)} tex WebP [{alpha_count} w/ alpha], {size_mb:.2f} MiB)"
    )


if __name__ == "__main__":
    main()
