# /// script
# requires-python = ">=3.11"
# dependencies = ["zopfli"]
# ///
"""Shared deterministic Zopfli `.pk2` (ZIP 2.0) writer and `.pak` -> `.pk2` repacker.

Usage:
    uv run --with zopfli python apps/explorer/scripts/pk2_util.py repack <in.pak> <out.pk2>
"""

from __future__ import annotations

import concurrent.futures
import os
import struct
import sys
import zipfile
import zlib
from pathlib import Path

import zopfli.zlib

# Pre-compressed formats stored directly (method=0) for zero-CPU browser reads.
STORED_EXTENSIONS = frozenset({".webp", ".jpg", ".jpeg", ".png", ".ogg"})

# Fixed DOS timestamp: 2025-01-01 00:00:00 for deterministic archives.
DOS_TIME = 0
DOS_DATE = ((2025 - 1980) << 9) | (1 << 5) | 1


def _compress_entry(task: tuple[str, bytes, int]) -> tuple[str, int, int, bytes, int]:
    """Returns (name, method, crc32, payload, raw_len)."""
    name, data, iterations = task
    crc = zlib.crc32(data) & 0xFFFFFFFF
    raw_len = len(data)
    ext = Path(name).suffix.lower()
    if raw_len == 0 or ext in STORED_EXTENSIONS:
        return name, 0, crc, data, raw_len
    # zopfli.zlib.compress returns a zlib wrapper (2-byte header + deflate + 4-byte adler32).
    raw_deflate = zopfli.zlib.compress(data, numiterations=iterations)[2:-4]
    if len(raw_deflate) < raw_len:
        return name, 8, crc, raw_deflate, raw_len
    return name, 0, crc, data, raw_len


def pak_to_entries(pak_bytes: bytes) -> dict[str, bytes]:
    """Parses a Quake II `PACK` archive into a dict of `{entry_path: bytes}`."""
    if len(pak_bytes) < 12:
        raise ValueError("PAK file is too short")
    ident, dirofs, dirlen = struct.unpack("<4sii", pak_bytes[:12])
    if ident != b"PACK":
        raise ValueError(f"Invalid PAK header: {ident!r}")
    if dirlen < 0 or dirlen % 64 != 0 or dirofs < 0 or dirofs + dirlen > len(pak_bytes):
        raise ValueError("Invalid PAK directory bounds")
    entries: dict[str, bytes] = {}
    for i in range(dirlen // 64):
        ent = pak_bytes[dirofs + i * 64 : dirofs + (i + 1) * 64]
        name = ent[:56].split(b"\x00", 1)[0].decode("latin-1")
        ofs, length = struct.unpack("<ii", ent[56:64])
        if ofs < 0 or length < 0 or ofs + length > len(pak_bytes):
            raise ValueError(f"Invalid entry bounds for {name}")
        entries[name] = pak_bytes[ofs : ofs + length]
    return entries


def write_pk2(out_path: Path, entries: dict[str, bytes], *, zopfli_iterations: int = 15) -> None:
    """Writes a deterministic Zopfli-compressed `.pk2` (ZIP 2.0) and verifies every member."""
    normalized: dict[str, bytes] = {}
    for raw_name, data in entries.items():
        norm = raw_name.replace("\\", "/").lstrip("/")
        if not norm:
            raise ValueError(f"Invalid empty archive entry name: {raw_name!r}")
        if norm in normalized:
            raise ValueError(f"Duplicate normalized archive entry name: {norm!r}")
        normalized[norm] = data
    items = sorted(normalized.items(), key=lambda kv: kv[0])
    tasks = [(name, data, zopfli_iterations) for name, data in items]

    needs_compress = sum(
        1 for name, data in items if data and Path(name).suffix.lower() not in STORED_EXTENSIONS
    )
    workers = min(os.cpu_count() or 1, max(1, needs_compress))
    if needs_compress > 1 and workers > 1:
        with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as pool:
            results = list(pool.map(_compress_entry, tasks))
    else:
        results = [_compress_entry(t) for t in tasks]

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")

    local_chunks: list[bytes] = []
    cd_chunks: list[bytes] = []
    offset = 0

    for name, method, crc, payload, raw_len in results:
        name_bytes = name.encode("utf-8")
        flags = 0 if name.isascii() else 0x0800
        comp_len = len(payload)
        version = 20 if method == 8 else 10

        local_header = struct.pack(
            "<IHHHHHIIIHH",
            0x04034B50,
            version,
            flags,
            method,
            DOS_TIME,
            DOS_DATE,
            crc,
            comp_len,
            raw_len,
            len(name_bytes),
            0,
        )
        local_chunks.append(local_header)
        local_chunks.append(name_bytes)
        local_chunks.append(payload)

        cd_header = struct.pack(
            "<IHHHHHHIIIHHHHHII",
            0x02014B50,
            version,
            version,
            flags,
            method,
            DOS_TIME,
            DOS_DATE,
            crc,
            comp_len,
            raw_len,
            len(name_bytes),
            0,
            0,
            0,
            0,
            0,
            offset,
        )
        cd_chunks.append(cd_header)
        cd_chunks.append(name_bytes)

        offset += len(local_header) + len(name_bytes) + comp_len

    cd_bytes = b"".join(cd_chunks)
    eocd = struct.pack(
        "<IHHHHIIH",
        0x06054B50,
        0,
        0,
        len(results),
        len(results),
        len(cd_bytes),
        offset,
        0,
    )

    tmp_path.write_bytes(b"".join(local_chunks) + cd_bytes + eocd)

    with zipfile.ZipFile(tmp_path) as zf:
        bad = zf.testzip()
        if bad is not None:
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(f"ZIP CRC verification failed for member {bad}")
        for name, expected in items:
            actual = zf.read(name)
            if actual != expected:
                tmp_path.unlink(missing_ok=True)
                raise RuntimeError(f"ZIP content mismatch for member {name}")

    tmp_path.replace(out_path)


def _main(argv: list[str]) -> None:
    if len(argv) != 4 or argv[1] != "repack":
        raise SystemExit(f"Usage: {argv[0]} repack <in.pak> <out.pk2>")
    src = Path(argv[2])
    dst = Path(argv[3])
    raw = src.read_bytes()
    entries = pak_to_entries(raw)
    write_pk2(dst, entries)
    src_len = len(raw)
    dst_len = dst.stat().st_size
    pct = (1.0 - dst_len / src_len) * 100.0 if src_len else 0.0
    print(f"Repacked {src.name} ({src_len:,} B) -> {dst.name} ({dst_len:,} B, -{pct:.1f}%, {len(entries)} files)")


if __name__ == "__main__":
    _main(sys.argv)
