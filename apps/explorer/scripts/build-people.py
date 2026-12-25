"""Builds public/people.pk2: KayKit's rigged adventurers as Quake 2 player models.

    git clone https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0 <dir>
    uv run --project ../strata-threedee --with meshoptimizer==0.2.30a0 --with zopfli python apps/explorer/scripts/build-people.py <dir> [palette]
The palette is as for build-beasts.py. The models are by Kay Lousberg (CC0 1.0).
"""

import struct
import sys
from dataclasses import replace
from pathlib import Path

import meshoptimizer
import numpy as np
from strata_python.model3d import pcx, quake2
from strata_python.model3d.gltf import Glb, Json, Surface

from pk2_util import write_pk2

OUT = Path(__file__).resolve().parents[1] / "public" / "people.pk2"

# Every file holds all the weapons at once: each character keeps only what is listed here.
# folder name -> (file, the meshes it is made of besides its body, the clip it attacks with)
PEOPLE = {
    "knight": ("Knight", {"Knight_Helmet", "Knight_Cape", "1H_Sword", "Badge_Shield"}, "1H_Melee_Attack_Slice_Diagonal"),
    "barbarian": ("Barbarian", {"Barbarian_Hat", "Barbarian_Cape", "1H_Axe"}, "1H_Melee_Attack_Chop"),
    "mage": ("Mage", {"Mage_Hat", "Mage_Cape", "2H_Staff"}, "Spellcast_Shoot"),
    "rogue": ("Rogue", {"Rogue_Cape", "2H_Crossbow"}, "2H_Ranged_Shoot"),
    "hooded": ("Rogue_Hooded", {"Rogue_Cape", "2H_Crossbow"}, "2H_Ranged_Shoot"),
}
TRIANGLES = 3900
BODY = ("_ArmLeft", "_ArmRight", "_Body", "_Head", "_Head_Hooded", "_LegLeft", "_LegRight")


class Thinned(Glb):
    """A GLB drawn with fewer triangles: an MD2 holds 4096 and these have about 5300. Only the triangle
    lists change (each corner stays one of the model's own points), so the rig and the colours hold."""

    faces: dict[int, np.ndarray] = {}  # by the primitive's index accessor

    def _surface(self, p: Json, place: np.ndarray) -> Surface:
        surface = super()._surface(p, place)
        return replace(surface, faces=self.faces[p["indices"]]) if p["indices"] in self.faces else surface

    def thin(self, budget: int) -> None:
        primitives = [p for n in self.doc["nodes"] if "mesh" in n for p in self.doc["meshes"][n["mesh"]]["primitives"]]
        keep = min(1.0, budget / sum(self.doc["accessors"][p["indices"]]["count"] // 3 for p in primitives))
        for p in primitives:
            points = self._accessor(p["attributes"]["POSITION"]).astype(np.float32)
            indices = self._accessor(p["indices"])[:, 0].astype(np.uint32)
            out = np.zeros_like(indices)
            count = meshoptimizer.simplify(out, indices, points, target_index_count=int(len(indices) * keep) // 3 * 3,
                                           target_error=1.0)  # fmt: skip
            self.faces[p["indices"]] = out[:count].astype(np.int64).reshape(-1, 3)
        self.surfaces = list(self._scene())


def load(source: Path, file: str, extras: set[str]) -> Thinned:
    glb = Thinned((source / f"{file}.glb").read_bytes())
    glb.faces = {}
    found = set()
    for node in glb.doc["nodes"]:
        name = node.get("name", "")
        if "mesh" not in node:
            continue
        if name in extras or name.endswith(BODY):
            found.add(name)
        else:
            del node["mesh"]
    assert extras <= found, f"{file} lacks {extras - found}"
    glb.thin(TRIANGLES)
    return glb


def pak(files: dict[str, bytes]) -> bytes:
    body, directory = bytearray(), bytearray()
    for path, data in sorted(files.items()):
        directory += struct.pack("<56sii", path.encode("ascii"), 12 + len(body), len(data))
        body += data
    return b"PACK" + struct.pack("<ii", 12 + len(body), len(directory)) + bytes(body) + bytes(directory)


def main() -> None:
    source = Path(sys.argv[1]) / "addons/kaykit_character_pack_adventures/Characters/gltf"
    palette = pcx.palette_from(
        Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).resolve().parents[3] / ".paks/baseq2/pak0.pak").read_bytes()
    )
    files: dict[str, bytes] = {}
    for folder, (file, extras, attack) in PEOPLE.items():
        clips = {"idle": "Idle", "walk": "Walking_A", "run": "Running_A", "attack": attack,
                 "pain": "Hit_A", "death": "Death_A", "jump": "Jump_Full_Short"}  # fmt: skip
        made, notes = quake2.convert(load(source, file, extras), quake2.Request(folder, "player", palette=palette, clips=clips))
        files |= {p: d for p, d in made.items() if not p.endswith(".png")}
        print(f"{folder}: {' '.join(notes)}")

    write_pk2(OUT, files)
    print(f"{OUT}: {len(files)} files, {OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
