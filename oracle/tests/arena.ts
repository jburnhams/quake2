/**
 * Maps for the game fuzzer that are made, not shipped: arenas, and random maps.
 *
 * A random map, `rand-<seed>`, is the map fuzzed: its size, height and pillars, where the player
 * starts, and a mix of items, barrels, monsters and path corners with random spawn keys (spawnflags,
 * count, delay, wait, health, power armour, angles), all from the seed. The fuzzer then plays it as
 * it plays any map, and the dump compares what each game made of every key (the state in
 * rgame.ts EdictState: counters, timers, who is after whom) as well as where they ended up. Doors,
 * plats, walls, buttons and triggers are brush entities, which bsp-tools compiles as submodels.
 *
 * Arenas are a room made by bsp-tools' buildArena with the player at one end and
 * monsters at the other, so a case can fight any monster the game has, not only the demo maps'.
 * The map's name says who is there: `arena-brain` is one monster_brain, `arena-brain+mutant` two.
 * Both games load the same compiled BSP (id's from a file, the TS game through its readFile).
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arenaLayout, box, BspWriter, buildArena, type EntityDef } from '../../packages/bsp-tools/src/index';
import { prng, type Rng } from './prng';
import { BUILD_DIR } from './oracle';

/** A map made here (an arena or a random map) rather than read from the demo's pak. */
export const isArena = (map: string) => map.startsWith('arena-') || isRandomMap(map);
export const isRandomMap = (map: string) => /^rand-\d+$/.test(map);

/** The monsters an arena's name asks for, as classnames. */
export const arenaMonsters = (map: string) => map.slice('arena-'.length).split('+').filter(Boolean).map((m) => (m.includes('_') ? m : `monster_${m}`));

const cache = new Map<string, Uint8Array>();

const ITEMS = [
  'item_health', 'item_health_small', 'item_health_large', 'item_health_mega', 'item_armor_shard', 'item_armor_jacket', 'item_armor_combat',
  'item_armor_body', 'item_power_screen', 'item_power_shield', 'item_quad', 'item_invulnerability', 'item_silencer', 'item_breather',
  'item_enviro', 'item_adrenaline', 'item_bandolier', 'item_pack', 'ammo_shells', 'ammo_bullets', 'ammo_cells', 'ammo_rockets',
  'ammo_slugs', 'ammo_grenades', 'weapon_shotgun', 'weapon_supershotgun', 'weapon_machinegun', 'weapon_chaingun', 'weapon_grenadelauncher',
  'weapon_rocketlauncher', 'weapon_hyperblaster', 'weapon_railgun', 'weapon_bfg',
];
/** The monsters ported whole from the rerelease (the others would only show how far they are from it). */
const MONSTERS = ['monster_soldier', 'monster_soldier_light', 'monster_soldier_ss', 'monster_infantry', 'monster_gunner', 'monster_berserk', 'monster_parasite', 'monster_flyer', 'monster_brain', 'monster_tank'];

/**
 * A random map from its number: a room of random size and pillars, the player's start, and a mix
 * of entities with random spawn keys. Each key is one the game reads somewhere (count, wait,
 * delay, spawnflags, health, power armour, a path to follow), so the two games' spawn code and
 * first ticks are held to the same reading of it.
 */
export function randomMapEntities(map: string): { entities: EntityDef[]; size: number; height: number; pillars: number } {
  const rng: Rng = prng(Number(map.slice('rand-'.length)) * 2654435761);
  const size = rng.pick([768, 1024, 1536, 2048]);
  const height = rng.pick([256, 384, 512]);
  const pillars = rng.int(0, 8);
  const layout = arenaLayout({ size, height, pillars });
  const taken: { x: number; y: number }[] = [];
  /** A spot on the floor clear of the pillars and of what was placed, or none after a few tries. */
  const spot = (clear: number) => {
    for (let tries = 0; tries < 30; tries++) {
      const x = Math.round((rng.next() - 0.5) * (size - 160));
      const y = Math.round((rng.next() - 0.5) * (size - 160));
      if (layout.pillars.some((p) => Math.abs(p.origin.x - x) < p.half + 56 && Math.abs(p.origin.y - y) < p.half + 56)) continue;
      if (taken.some((t) => Math.hypot(t.x - x, t.y - y) < clear)) continue;
      taken.push({ x, y });
      return { x, y };
    }
    return undefined;
  };
  const entities: EntityDef[] = [];
  const start = spot(96)!;
  entities.push({ classname: 'info_player_start', properties: { origin: `${start.x} ${start.y} 24`, angle: String(rng.pick([0, 90, 180, 270])) } });
  const number = (lo: number, hi: number) => String(rng.int(lo, hi));
  const withKeys = (classname: string, p: { x: number; y: number }, z: number, keys: Record<string, string>): EntityDef => ({
    classname,
    properties: { origin: `${p.x} ${p.y} ${z}`, angle: String(rng.pick([0, 45, 90, 135, 180, 225, 270, 315])), ...keys },
  });
  let named = 0;
  for (let n = rng.int(4, 22); n > 0; n--) {
    const kind = rng.next();
    const p = spot(kind < 0.55 ? 48 : 112);
    if (!p) continue;
    if (kind < 0.55) {
      const keys: Record<string, string> = {};
      if (rng.chance(0.15)) keys.count = number(1, 100);
      if (rng.chance(0.1)) keys.delay = number(1, 20);
      if (rng.chance(0.1)) keys.wait = number(-1, 60);
      if (rng.chance(0.1)) keys.spawnflags = String(rng.pick([1, 2, 4, 8]));
      entities.push(withKeys(rng.pick(ITEMS), p, 24, keys));
    } else if (kind < 0.7) {
      const keys: Record<string, string> = {};
      if (rng.chance(0.3)) keys.health = number(1, 300);
      if (rng.chance(0.3)) keys.dmg = number(1, 300);
      entities.push(withKeys('misc_explobox', p, 16, keys));
    } else if (kind < 0.76) {
      entities.push(withKeys('misc_deadsoldier', p, 16, rng.chance(0.5) ? { spawnflags: String(rng.pick([1, 2, 4, 8, 16, 32])) } : {}));
    } else {
      const keys: Record<string, string> = {};
      if (rng.chance(0.25)) keys.spawnflags = String(rng.pick([1, 4, 8, 65536]));
      if (rng.chance(0.2)) keys.health = number(1, 400);
      if (rng.chance(0.15)) keys.power_armor_type = String(rng.pick([1, 2]));
      if (rng.chance(0.15)) keys.power_armor_power = number(0, 400);
      if (rng.chance(0.2)) keys.mass = number(50, 800);
      // a path to walk: one to three corners, each naming the next (the last stops or loops back)
      if (rng.chance(0.3)) {
        const count = rng.int(1, 3);
        const spots: { x: number; y: number }[] = [];
        for (let c = 0; c < count; c++) {
          const q = spot(64);
          if (!q) break;
          spots.push(q);
        }
        if (spots.length) {
          const names = spots.map(() => `c${named++}`);
          keys.target = names[0];
          spots.forEach((q, c) => {
            const isLast = c === spots.length - 1;
            // only a corner that exists is named; the last one stops or loops back to the first
            const link: Record<string, string> = isLast ? (rng.chance(0.5) ? { target: names[0] } : {}) : { target: names[c + 1] };
            entities.push({
              classname: 'path_corner',
              properties: { origin: `${q.x} ${q.y} 24`, targetname: names[c], ...link, ...(rng.chance(0.3) ? { wait: number(1, 5) } : {}) },
            });
          });
        }
      }
      entities.push(withKeys(rng.pick(MONSTERS), p, 40, keys));
    }
  }

  // Brush entities: movers, then switches and triggers aimed at them. Each is a box of its own
  // (bsp-tools compiles it as a submodel); the keys are the ones their spawn functions read.
  const movers: string[] = [];
  const brush = (classname: string, p: { x: number; y: number }, half: { x: number; y: number }, z0: number, z1: number, keys: Record<string, string>): EntityDef => ({
    classname,
    properties: { ...keys },
    brushes: [box({ origin: { x: p.x, y: p.y, z: (z0 + z1) / 2 }, size: { x: half.x * 2, y: half.y * 2, z: z1 - z0 }, texture: 'e1u1/brwater' })],
  });
  const angle = () => String(rng.pick([0, 90, 180, 270, -1, -2]));
  for (let n = rng.int(0, 3); n > 0; n--) {
    const p = spot(160);
    if (!p) continue;
    const keys: Record<string, string> = {};
    if (rng.chance(0.5)) keys.targetname = `m${named++}`;
    if (rng.chance(0.3)) keys.speed = number(40, 400);
    if (rng.chance(0.3)) keys.wait = number(-1, 8);
    if (rng.chance(0.3)) keys.lip = number(0, 32);
    if (rng.chance(0.2)) keys.dmg = number(1, 100);
    if (rng.chance(0.2)) keys.accel = number(1, 200);
    const kind = rng.next();
    let ent: EntityDef;
    if (kind < 0.4) {
      if (rng.chance(0.2)) keys.health = number(1, 200);
      if (rng.chance(0.3)) keys.spawnflags = String(rng.pick([1, 2, 4, 16, 32]));
      ent = brush('func_door', p, rng.pick([{ x: 8, y: 64 }, { x: 64, y: 8 }]), 0, rng.pick([96, 128, 160]), { angle: angle(), ...keys });
    } else if (kind < 0.55) {
      if (rng.chance(0.3)) keys.height = number(32, 160);
      ent = brush('func_plat', p, { x: 48, y: 48 }, 0, rng.pick([64, 96]), { ...keys });
    } else if (kind < 0.7) {
      if (rng.chance(0.3)) keys.spawnflags = String(rng.pick([1, 2, 4, 8]));
      ent = brush('func_wall', p, { x: 32, y: 32 }, 0, 64, keys);
    } else if (kind < 0.85) {
      if (rng.chance(0.4)) keys.spawnflags = String(rng.pick([1, 2, 4, 8, 16, 32]));
      ent = brush('func_rotating', p, { x: 32, y: 32 }, 0, 96, keys);
    } else {
      ent = brush('func_conveyor', p, { x: 64, y: 64 }, 0, 16, keys);
    }
    if (ent.properties.targetname) movers.push(ent.properties.targetname);
    entities.push(ent);
  }
  // switches and triggers aimed at a mover (or at nothing)
  for (let n = rng.int(0, 4); n > 0; n--) {
    const p = spot(144);
    if (!p) continue;
    const keys: Record<string, string> = {};
    if (movers.length && rng.chance(0.8)) keys.target = rng.pick(movers);
    if (rng.chance(0.3)) keys.wait = number(-1, 10);
    if (rng.chance(0.2)) keys.delay = number(1, 5);
    if (rng.chance(0.2)) keys.message = 'fuzz';
    if (rng.chance(0.2)) keys.sounds = number(1, 3);
    const kind = rng.next();
    if (kind < 0.25) {
      if (rng.chance(0.3)) keys.speed = number(20, 200);
      if (rng.chance(0.3)) keys.health = number(1, 100);
      entities.push(brush('func_button', p, { x: 16, y: 16 }, 0, 32, { angle: angle(), ...keys }));
    } else if (kind < 0.5) {
      entities.push(brush('trigger_multiple', p, { x: 96, y: 96 }, 0, 64, keys));
    } else if (kind < 0.65) {
      entities.push(brush('trigger_once', p, { x: 96, y: 96 }, 0, 64, keys));
    } else if (kind < 0.8) {
      if (rng.chance(0.5)) keys.dmg = number(1, 50);
      entities.push(brush('trigger_hurt', p, { x: 64, y: 64 }, 0, 64, keys));
    } else if (kind < 0.9) {
      if (rng.chance(0.6)) keys.speed = number(200, 1500);
      entities.push(brush('trigger_push', p, { x: 80, y: 80 }, 0, 64, { angle: angle(), ...keys }));
    } else {
      if (rng.chance(0.5)) keys.count = number(1, 4);
      entities.push(brush('trigger_counter', p, { x: 96, y: 96 }, 0, 64, keys));
    }
  }
  return { entities, size, height, pillars };
}

/** The arena's BSP: 1024 square, no pillars, the player at x -384 facing them, the monsters from x 256 in a row, facing the player. */
export function arenaBsp(map: string): Uint8Array {
  let bytes = cache.get(map);
  if (bytes) return bytes;
  if (isRandomMap(map)) {
    const { entities, size, height, pillars } = randomMapEntities(map);
    bytes = BspWriter.write(buildArena({ size, height, pillars, entities }).bsp);
    cache.set(map, bytes);
    return bytes;
  }
  const monsters = arenaMonsters(map);
  const entities = [
    { classname: 'info_player_start', properties: { origin: '-384 0 24', angle: '0' } },
    ...monsters.map((classname, i) => ({
      classname,
      properties: { origin: `256 ${(i - (monsters.length - 1) / 2) * 128} 40`, angle: '180' },
    })),
  ];
  bytes = BspWriter.write(buildArena({ size: 1024, height: 384, pillars: 0, entities }).bsp);
  cache.set(map, bytes);
  return bytes;
}

/** The arena written where q2rgame can read it. */
export function arenaFile(map: string): string {
  mkdirSync(BUILD_DIR, { recursive: true });
  const file = join(BUILD_DIR, `maps_${map}.bsp`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, arenaBsp(map));
  renameSync(tmp, file); // parallel test files share it: whole or not at all
  return file;
}
