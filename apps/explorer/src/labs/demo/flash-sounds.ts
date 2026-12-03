// CL_ParseMuzzleFlash2 (3.21 cl_fx.c): the sound each monster's muzzle flash makes, by its MZ2_
// number, on the monster's weapon channel at full volume. The tank's machine gun picks one of five
// ("tank/tnkatk2a.wav" to "e") each shot. Generated from id's switch; MZ2_ numbers from q_shared.h.
const NORM = 1;
const NONE = 0;

const TABLE: ReadonlyArray<readonly [string, number, readonly number[]]> = [
  ['infantry/infatck1.wav', NORM, [26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 63, 64, 65, 66, 67, 68, 69, 141]],
  ['soldier/solatck3.wav', NORM, [43, 44, 85, 88, 91, 94, 97, 100]],
  ['gunner/gunatck2.wav', NORM, [45, 46, 47, 48, 49, 50, 51, 52]],
  ['infantry/infatck1.wav', NONE, [73, 74, 75, 76, 77, 138, 152]],
  ['soldier/solatck2.wav', NORM, [39, 40, 83, 86, 89, 92, 95, 98, 143]],
  ['flyer/flyatck3.wav', NORM, [58, 59]],
  ['medic/medatck1.wav', NORM, [60]],
  ['hover/hovatck1.wav', NORM, [62]],
  ['floater/fltatck1.wav', NORM, [82]],
  ['soldier/solatck1.wav', NORM, [41, 42, 84, 87, 90, 93, 96, 99]],
  ['tank/tnkatck3.wav', NORM, [1, 2, 3, 144, 145, 146, 149, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190]],
  ['tank/tnkatk2?.wav', NORM, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]],
  ['chick/chkatck2.wav', NORM, [57, 142]],
  ['tank/tnkatck1.wav', NORM, [23, 24, 25]],
  ['tank/rocket.wav', NORM, [70, 71, 72, 78, 79, 80, 81, 191, 192, 193, 194]],
  ['gunner/gunatck3.wav', NORM, [53, 54, 55, 56]],
  ['makron/bfg_fire.wav', NORM, [101]],
  ['makron/blaster.wav', NORM, [102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118]],
  ['boss3/xfire.wav', NORM, [120, 121, 122, 123, 124, 125]],
  ['weapons/disint2.wav', NORM, [148]],
];

const BY_FLASH = new Map<number, { name: string; attenuation: number }>();
for (const [name, attenuation, flashes] of TABLE) for (const flash of flashes) BY_FLASH.set(flash, { name, attenuation });

/** The sound a monster's muzzle flash makes, or undefined for a flash with none. */
export function monsterFlashSound(flash: number): { name: string; attenuation: number } | undefined {
  const sound = BY_FLASH.get(flash);
  if (!sound) return undefined;
  return sound.name.includes('?') ? { ...sound, name: sound.name.replace('?', 'abcde'[Math.floor(Math.random() * 5)]!) } : sound;
}
