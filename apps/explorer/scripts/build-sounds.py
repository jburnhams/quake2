# /// script
# requires-python = ">=3.11"
# dependencies = ["zopfli"]
# ///
"""Builds public/sounds.pk2: the animals' voices and the hand weapons' swings, all CC0.

    uv run --with zopfli python apps/explorer/scripts/build-sounds.py <dir>

<dir> holds these, unpacked: cows/ (qubodup's sci-fi cow pack), creature/ (rubberduck's 80 CC0
creature SFX) and rpg/ (Kenney's RPG sounds), all from opengameart.org:
    content/sci-fi-aliens-and-cows-pack, content/80-cc0-creature-sfx, content/50-rpg-sound-effects
Each sound is written as id's are: a 22 kHz mono 16-bit WAV. Needs ffmpeg.
"""

import struct
import subprocess
import sys
from pathlib import Path

from pk2_util import write_pk2

OUT = Path(__file__).resolve().parents[1] / "public" / "sounds.pk2"

# body -> (sight, attack, pain, death)
ANIMALS = {
    "cow": ("moo-notification", "moo-notification", "moo-death", "moo-death"),
    "wolf": ("howl", "barking_01", "hurt_01", "hurt_02"),
    "bull": ("grunt_03", "grunt_02", "grunt_04", "monster_01"),
    "horse": ("nose", "grunt_05", "hurt_03", "monster_02"),
    "deer": ("breath", "grunt_04", "hurt_04", "hurt_05"),
    "raptor": ("scream_01", "scream_02", "hurt_02", "monster_03"),
    "trex": ("roar_01", "roar_02", "monster_04", "monster_05"),
    "triceratops": ("roar_02", "grunt_01", "troll_02", "monster_06"),
    "stegosaurus": ("troll_01", "troll_03", "grunt_01", "monster_07"),
}
WEAPONS = {"knight": "knifeSlice", "barbarian": "chop", "rogue": "knifeSlice2"}


def wav(source: Path, name: str) -> bytes:
    found = sorted(p for p in source.rglob(f"{name}.*") if p.suffix in (".wav", ".ogg"))
    assert found, f"no sound {name} under {source}"
    return subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(found[0]), "-ac", "1", "-ar", "22050",
         "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", "-f", "wav", "-"],
        check=True, capture_output=True,
    ).stdout  # fmt: skip


def sized(data: bytes) -> bytes:
    """ffmpeg cannot go back to fill a pipe's lengths in: the RIFF's, and the data chunk's."""
    at = data.index(b"data")
    return data[:4] + struct.pack("<I", len(data) - 8) + data[8 : at + 4] + struct.pack("<I", len(data) - at - 8) + data[at + 8 :]


def pak(files: dict[str, bytes]) -> bytes:
    body, directory = bytearray(), bytearray()
    for path, data in sorted(files.items()):
        directory += struct.pack("<56sii", path.encode("ascii"), 12 + len(body), len(data))
        body += data
    return b"PACK" + struct.pack("<ii", 12 + len(body), len(directory)) + bytes(body) + bytes(directory)


def main() -> None:
    source = Path(sys.argv[1])
    files: dict[str, bytes] = {}
    for body, names in ANIMALS.items():
        for kind, name in zip(("sight", "attack", "pain", "death"), names, strict=True):
            files[f"sound/bodies/{body}/{kind}.wav"] = sized(wav(source, name))
    for body, name in WEAPONS.items():
        files[f"sound/bodies/{body}/attack.wav"] = sized(wav(source, name))

    write_pk2(OUT, files)
    print(f"{OUT}: {len(files)} files, {OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
