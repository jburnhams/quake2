"""Builds public/beasts.pak: rigged CC0 animals from strata-threedee as Quake 2 models.

Run with strata-threedee's environment, while its server is up:
    uv run --project ../strata-threedee python apps/explorer/scripts/build-beasts.py
It prints each monster's box, which packages/game/src/entities/monsters/beast.ts copies.
The models are by Quaternius (CC0 1.0); skins use their own palettes, so no game data goes in.
"""

import struct
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from strata_python.model3d import animation, md2, quake2
from strata_python.model3d.animation import Group
from strata_python.model3d.gltf import Glb

SERVER = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8379"
OUT = Path(__file__).resolve().parents[1] / "public" / "beasts.pak"

# folder name -> (library name, height in game units)
BEASTS = {
    "wolf": ("wolf", 44),
    "bull": ("bull", 60),
    "horse": ("horse", 72),
    "deer": ("deer", 64),
    "raptor": ("velociraptor", 56),
    "trex": ("tyrannosaurus", 112),
    "triceratops": ("triceratops", 76),
    "stegosaurus": ("stegosaurus", 80),
}
PLAYERS = ("wolf", "raptor", "deer", "bull")

# The frame layout beast.ts names by number. "kick" is a second attack with its own clip.
LAYOUT = tuple(
    Group(stem, count)
    for stem, count in (
        ("stand", 16), ("walk", 12), ("run", 8), ("attack", 10), ("kick", 10),
        ("jump", 10), ("pain", 6), ("death", 16),
    )
)  # fmt: skip
animation.ACTIONS = (*animation.ACTIONS, "kick")
animation.STEMS = (*animation.STEMS, ("kick", "kick"))
animation.WORDS = {**animation.WORDS, "kick": ("attack_kick", "attack")}
quake2.PLAIN = LAYOUT


def fetch(name: str) -> bytes:
    with urllib.request.urlopen(f"{SERVER}/api/v1/models/{urllib.parse.quote(name)}/model.glb") as r:
        return r.read()


def pak(files: dict[str, bytes]) -> bytes:
    body, directory = bytearray(), bytearray()
    for path, data in sorted(files.items()):
        directory += struct.pack("<56sii", path.encode("ascii"), 12 + len(body), len(data))
        body += data
    return b"PACK" + struct.pack("<ii", 12 + len(body), len(directory)) + bytes(body) + bytes(directory)


files: dict[str, bytes] = {}
for folder, (name, height) in BEASTS.items():
    glb = Glb(fetch(name))
    made, notes = quake2.convert(glb, quake2.Request(folder, "monster", height=height))
    files |= {p: d for p, d in made.items() if not p.endswith(".png")}
    model = md2.read(made[f"models/monsters/{folder}/tris.md2"])
    stand = model.frames[0]
    length, width, tall = stand.max(axis=0) - stand.min(axis=0)
    print(f"{folder}: length {length:.0f} width {width:.0f} height {tall:.0f}; {' '.join(notes)}")
    if folder in PLAYERS:
        made, _ = quake2.convert(glb, quake2.Request(folder, "player", height=48))
        files |= {p: d for p, d in made.items() if not p.endswith(".png")}

OUT.write_bytes(pak(files))
print(f"{OUT}: {len(files)} files, {OUT.stat().st_size / 1e6:.1f} MB")
