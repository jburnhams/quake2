"""Builds public/sounds.pak: the threedee animals' sounds and the hand weapons' swings.

    python apps/explorer/scripts/build-sounds.py <dir> [server]

<dir> holds Kenney's RPG sounds (CC0, opengameart.org/content/50-rpg-sound-effects) unpacked. The
animals' sounds are the ones strata-threedee keeps with each model (`threedee sound list cow`), taken
from its server. Each is written as id's are: a 22 kHz mono 16-bit WAV. Needs ffmpeg.
"""

import json
import struct
import subprocess
import sys
import urllib.request
from pathlib import Path

SOURCE = Path(sys.argv[1])
SERVER = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8379"
OUT = Path(__file__).resolve().parents[1] / "public" / "sounds.pak"

# body -> its model's name in the library
ANIMALS = {
    "cow": "cow", "wolf": "wolf", "bull": "bull", "horse": "horse", "deer": "deer", "raptor": "velociraptor",
    "trex": "t-rex", "triceratops": "triceratops", "stegosaurus": "stegosaurus",
}  # fmt: skip
# what the game plays -> the library's action, and which of its takes (`sight` is another idle)
KINDS = {
    "sight": ("idle", 1), "idle": ("idle", 0), "walk": ("walk", 0), "run": ("run", 0),
    "attack": ("attack", 0), "pain": ("pain", 0), "death": ("death", 0), "jump": ("jump", 0),
}  # fmt: skip
WEAPONS = {"knight": "knifeSlice", "barbarian": "chop", "rogue": "knifeSlice2"}


def get(path: str) -> bytes:
    with urllib.request.urlopen(f"{SERVER}{path}") as r:
        return r.read()


def takes(name: str) -> dict[str, list[int]]:
    model = json.loads(get(f"/api/v1/models/{name}/meta"))["id"]
    found: dict[str, list[int]] = {}
    for s in json.loads(get(f"/api/models/{model}"))["sounds"]:
        found.setdefault(s["action"], []).append(s["id"])
    return found


def convert(data: bytes) -> bytes:
    return subprocess.run(
        ["ffmpeg", "-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", "22050",
         "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", "-f", "wav", "-"],
        input=data, check=True, capture_output=True,
    ).stdout  # fmt: skip


def wav(name: str) -> bytes:
    found = sorted(SOURCE.rglob(f"{name}.ogg"))
    assert found, f"no sound {name} under {SOURCE}"
    return convert(found[0].read_bytes())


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


files: dict[str, bytes] = {}
for body, name in ANIMALS.items():
    found = takes(name)
    for kind, (action, take) in KINDS.items():
        ids = found.get(action)
        assert ids, f"{name} has no {action} sound"
        files[f"sound/bodies/{body}/{kind}.wav"] = sized(convert(get(f"/api/sounds/{ids[take % len(ids)]}.wav")))
for body, name in WEAPONS.items():
    files[f"sound/bodies/{body}/attack.wav"] = sized(wav(name))

OUT.write_bytes(pak(files))
print(f"{OUT}: {len(files)} files, {OUT.stat().st_size / 1e6:.1f} MB")
