import { AIFlags } from '../ai/constants.js';
/**
 * Things that blow up, ported whole from the rerelease g_misc.cpp: func_explosive (a brush that
 * breaks into debris, with a radius explosion if it has dmg) and misc_explobox (the barrel, which
 * steps, can be pushed, burns for 750 ms when shot and then explodes, at once for a big hit).
 */
import { ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { M_CatagorizePosition, M_WorldEffects, M_droptofloor } from '../ai/monsterStart.js';
import { M_walkmove, vectoyaw } from '../ai/m_move.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { T_RadiusDamage } from '../combat/radius.js';
import { fscale, fsub, flength } from '../fvec.js';
import { MulticastType } from '../imports.js';
import { Entity, EntityFlags, MoveType, ServerFlags, Solid } from './entity.js';
import { EntityEffects } from './enums.js';
import { GIB_DEBRIS, GIB_METALLIC, ThrowDebris321, ThrowGibs } from './monsters/support.js';
import type { SpawnFunction, SpawnRegistry } from './spawn.js';
import type { EntitySystem } from './system.js';
import { becomeExplosion1 } from './train.js';
import { saveables, bound } from '../save/saveable.js';

const f = Math.fround;

const CHAN_AUTO = 0;
const ATTN_NORM = 1;

/** EF_BARREL_EXPLODING is bit 35 of the rerelease's 64-bit effects, added arithmetically. */
const EF_BARREL_EXPLODING = 2 ** 35;

const SPAWNFLAGS_EXPLOSIVE_TRIGGER_SPAWN = 1;
const SPAWNFLAGS_EXPLOSIVE_ANIMATED = 2;
const SPAWNFLAGS_EXPLOSIVE_ANIMATED_FAST = 4;
const SPAWNFLAGS_EXPLOSIVE_INACTIVE = 8;
const SPAWNFLAGS_EXPLOSIVE_ALWAYS_SHOOTABLE = 16;

/** BecomeExplosion2: the smaller, grounded explosion. */
function becomeExplosion2(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION2, self.origin);
  sys.free(self);
}

function func_explosive_explode(self: Entity, inflictor: Entity | null, attacker: Entity | null, sys: EntitySystem): void {
  const classic = sys.ruleset === 'v321';
  if (classic) {
    // 3.21 g_misc.c: bmodel origins are (0 0 0), so the origin is the box centre before anything else uses it
    self.origin = { x: f(self.absmin.x + f(self.size.x * 0.5)), y: f(self.absmin.y + f(self.size.y * 0.5)), z: f(self.absmin.z + f(self.size.z * 0.5)) };
  }
  self.takedamage = false;

  if (self.dmg) T_RadiusDamage(self, attacker, self.dmg, null, self.dmg + 40, DamageFlags.NONE, DamageMod.EXPLOSIVE, sys);

  // velocity = (inflictor origin - origin), normalized in place, times 150
  const v = fsub((inflictor ?? self).origin, self.origin);
  const len = flength(v);
  self.velocity = fscale(len ? fscale(v, f(1 / len)) : v, 150);

  const mass = self.mass || 75;

  if (classic) {
    // 3.21: each chunk starts a random spot in the middle half of the box, thrown at speed 1 (big) or 2 (small)
    const half = { x: f(f(self.size.x * 0.5) * 0.5), y: f(f(self.size.y * 0.5) * 0.5), z: f(f(self.size.z * 0.5) * 0.5) };
    const centre = self.origin;
    const chunk = (name: string, speed: number) => {
      const org = { x: f(centre.x + sys.rng.crandom() * half.x), y: f(centre.y + sys.rng.crandom() * half.y), z: f(centre.z + sys.rng.crandom() * half.z) };
      ThrowDebris321(self, name, speed, org, sys);
    };
    if (mass >= 100) for (let n = Math.min(Math.trunc(mass / 100), 8); n > 0; n--) chunk('models/objects/debris1/tris.md2', 1);
    for (let n = Math.min(Math.trunc(mass / 25), 16); n > 0; n--) chunk('models/objects/debris2/tris.md2', 2);
  }

  // big chunks
  if (!classic && mass >= 100) {
    const count = Math.min(Math.trunc(mass / 100), 8);
    ThrowGibs(self, 1, [{ count, name: 'models/objects/debris1/tris.md2', type: GIB_METALLIC | GIB_DEBRIS }], sys);
  }

  // small chunks
  if (!classic) {
    const count = Math.min(Math.trunc(mass / 25), 16);
    ThrowGibs(self, 2, [{ count, name: 'models/objects/debris2/tris.md2', type: GIB_METALLIC | GIB_DEBRIS }], sys);
  }

  // PMM - if we're part of a train, clean ourselves out of it
  if (self.flags & EntityFlags.TeamSlave && self.teammaster?.inUse) {
    for (let master: Entity | null = self.teammaster; master; master = master.teamchain) {
      if (master.teamchain === self) {
        master.teamchain = self.teamchain;
        break;
      }
    }
  }

  sys.useTargets(self, attacker);

  if (!classic) self.origin = { x: f(f(self.absmin.x + self.absmax.x) * 0.5), y: f(f(self.absmin.y + self.absmax.y) * 0.5), z: f(f(self.absmin.z + self.absmax.z) * 0.5) };

  // `sounds` 1 is the only one there is (noise_index holds its index)
  const noise = self.sounds === 1 ? 'world/brkglas.wav' : undefined;
  if (self.noise_index && noise) sys.positionedSound(self.origin, self, CHAN_AUTO, noise, 1, ATTN_NORM, 0);

  if (self.dmg) becomeExplosion1(self, sys);
  else sys.free(self);
}

export const SP_func_explosive: SpawnFunction = (self, context) => {
  const sys = context.entities;
  if (sys.deathmatch) {
    // auto-remove for deathmatch
    sys.free(self);
    return;
  }

  self.movetype = MoveType.Push;

  sys.modelIndex('models/objects/debris1/tris.md2');
  sys.modelIndex('models/objects/debris2/tris.md2');

  if (self.model) sys.setModel(self, self.model);

  if (self.spawnflags & SPAWNFLAGS_EXPLOSIVE_TRIGGER_SPAWN) {
    self.svflags |= ServerFlags.NoClient;
    self.solid = Solid.Not;
    self.use = func_explosive_spawn(sys);
  } else if (sys.ruleset !== 'v321' && self.spawnflags & SPAWNFLAGS_EXPLOSIVE_INACTIVE) {
    self.solid = Solid.Bsp;
    if (self.targetname) self.use = func_explosive_activate(sys);
  } else {
    self.solid = Solid.Bsp;
    if (self.targetname) self.use = func_explosive_use(sys);
  }

  if (self.spawnflags & SPAWNFLAGS_EXPLOSIVE_ANIMATED) self.effects |= EntityEffects.AnimAll;
  if (self.spawnflags & SPAWNFLAGS_EXPLOSIVE_ANIMATED_FAST) self.effects |= EntityEffects.AnimAllFast;

  // PGM
  // (3.21 has neither the inactive nor the always-shootable spawnflag: a func_explosive with a targetname can only be used)
  if ((sys.ruleset !== 'v321' && self.spawnflags & SPAWNFLAGS_EXPLOSIVE_ALWAYS_SHOOTABLE) || (self.use !== func_explosive_use(sys) && self.use !== func_explosive_activate(sys))) {
    if (!self.health) self.health = 100;
    self.die = func_explosive_die(sys);
    self.takedamage = true;
  }

  if (self.sounds) {
    if (self.sounds === 1) {
      self.noise_index = sys.soundIndex('world/brkglas.wav');
    } else context.warn?.(`${self.classname}: invalid "sounds" ${self.sounds}`);
  }

  sys.linkentity(self);
};

//
// misc_explobox
//

function barrel_explode321(self: Entity, sys: EntitySystem): void {
  // g_misc.c barrel_explode, in the C's order: the splash, then two big chunks, four from the bottom
  // corners and eight little ones, each a random spot in the box (crandom() * size) thrown by ThrowDebris
  T_RadiusDamage(self, self.activator, self.dmg, null, self.dmg + 40, DamageFlags.NONE, DamageMod.BARREL, sys);
  const save = { ...self.origin };
  const centre = { x: f(self.absmin.x + f(0.5 * self.size.x)), y: f(self.absmin.y + f(0.5 * self.size.y)), z: f(self.absmin.z + f(0.5 * self.size.z)) };
  self.origin = centre;
  const randomSpot = (): Vec3 => ({
    x: f(centre.x + sys.rng.crandom() * self.size.x),
    y: f(centre.y + sys.rng.crandom() * self.size.y),
    z: f(centre.z + sys.rng.crandom() * self.size.z),
  });
  let spd = f(f(f(1.5 * self.dmg) / 200));
  ThrowDebris321(self, 'models/objects/debris1/tris.md2', spd, randomSpot(), sys);
  ThrowDebris321(self, 'models/objects/debris1/tris.md2', spd, randomSpot(), sys);
  spd = f(f(1.75 * self.dmg) / 200);
  const min = self.absmin;
  const corners: Vec3[] = [
    { ...min },
    { x: f(min.x + self.size.x), y: min.y, z: min.z },
    { x: min.x, y: f(min.y + self.size.y), z: min.z },
    { x: f(min.x + self.size.x), y: f(min.y + self.size.y), z: min.z },
  ];
  for (const c of corners) ThrowDebris321(self, 'models/objects/debris3/tris.md2', spd, c, sys);
  spd = Math.trunc(Math.trunc(2 * self.dmg) / 200); // int arithmetic
  for (let i = 0; i < 8; i++) ThrowDebris321(self, 'models/objects/debris2/tris.md2', spd, randomSpot(), sys);
  self.origin = save;
  if (self.groundentity) becomeExplosion2(self, sys);
  else becomeExplosion1(self, sys);
}

function barrel_explode(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return barrel_explode321(self, sys);
  self.takedamage = false;
  T_RadiusDamage(self, self.activator, self.dmg, null, self.dmg + 40, DamageFlags.NONE, DamageMod.BARREL, sys);
  ThrowGibs(self, f(f(f(1.5) * self.dmg) / 200), [
    { count: 2, name: 'models/objects/debris1/tris.md2', type: GIB_METALLIC | GIB_DEBRIS },
    { count: 4, name: 'models/objects/debris3/tris.md2', type: GIB_METALLIC | GIB_DEBRIS },
    { count: 8, name: 'models/objects/debris2/tris.md2', type: GIB_METALLIC | GIB_DEBRIS },
  ], sys);
  if (self.groundentity) becomeExplosion2(self, sys);
  else becomeExplosion1(self, sys);
}

function barrel_burn(self: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds >= self.timestamp) self.think = barrelExplodeThink(sys);
  self.effects += self.effects % 2 ** 36 >= EF_BARREL_EXPLODING ? 0 : EF_BARREL_EXPLODING;
  self.sound = sys.soundIndex('weapons/bfg__l1a.wav');
  self.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
}

function barrel_delay(self: Entity, attacker: Entity | null, damage: number, sys: EntitySystem): void {
  // allow "dead" barrels waiting to explode to still receive knockback
  if (self.think === barrelBurnThink(sys) || self.think === barrelExplodeThink(sys)) return;

  if (sys.ruleset === 'v321') {
    // Classic Quake II v3.20/3.21 (g_misc.c barrel_delay): all lethal hits explode after
    // 2 * FRAMETIME (0.20s) — required for exact v3.21 barrel-jump demos like Q2dQ2 base2.
    self.takedamage = false;
    self.nextthink = sys.timeSeconds + 0.2;
    self.think = barrelExplodeThink(sys);
    self.activator = attacker;
    return;
  }

  // allow big booms to immediately blow up barrels (rockets, rail, other explosions) because it feels good and powerful
  if (damage >= 90) {
    self.think = barrelExplodeThink(sys);
    self.activator = attacker;
  } else {
    self.timestamp = sys.timeSeconds + 0.75;
    self.think = barrelBurnThink(sys);
    self.activator = attacker;
  }
}

export const SP_misc_explobox: SpawnFunction = (self, context) => {
  const sys = context.entities;
  if (sys.deathmatch) {
    // auto-remove for deathmatch
    sys.free(self);
    return;
  }

  sys.modelIndex('models/objects/debris1/tris.md2');
  sys.modelIndex('models/objects/debris2/tris.md2');
  sys.modelIndex('models/objects/debris3/tris.md2');
  sys.soundIndex('weapons/bfg__l1a.wav');

  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.Step;

  self.model = 'models/objects/barrels/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 40 };

  if (!self.mass) self.mass = sys.ruleset === 'v321' ? 400 : 50; // g_misc.c: 400 in 3.21, 50 in the rerelease
  if (!self.health) self.health = 10;
  if (!self.dmg) self.dmg = 150;

  self.die = SP_misc_explobox_die(sys);
  self.takedamage = true;
  // 3.21: a pushed barrel steps 1 unit, not 18 (g_misc.c sets AI_NOSTEP; the rerelease does not)
  if (sys.ruleset === 'v321') self.monsterinfo.aiflags = AIFlags.NoStep;
  // (FL_TRAP is bit 32 of the rerelease's 64-bit flags, past the port's 32)

  // barrel_touch: something on the ground that walks into it pushes it
  self.touch = SP_misc_explobox_touch(sys);

  // barrel_start
  if (sys.ruleset === 'v321') {
    // g_misc.c: M_droptofloor after two frames, and nothing after (the barrel never thinks again)
    self.think = SP_misc_explobox_think(sys);
    self.nextthink = f(sys.timeSeconds + 2 * 0.1);
    sys.linkentity(self);
    return;
  }
  self.think = barrel_start_think(sys);
  self.nextthink = sys.timeSeconds + 0.05;
  sys.linkentity(self);
};

export function registerExplosiveSpawns(registry: SpawnRegistry): void {
  registry.register('func_explosive', SP_func_explosive);
  registry.register('misc_explobox', SP_misc_explobox);
}

// Callbacks entities hold, named so a save can restore them.
const SP_misc_explobox_die = bound('entities/explosive:SP_misc_explobox_die', (sys: EntitySystem): NonNullable<Entity['die']> => (e, _inflictor, attacker, damage) => barrel_delay(e, attacker, damage, sys));
const SP_misc_explobox_touch = bound('entities/explosive:SP_misc_explobox_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (barrel, other, _plane, _surf, otherTouchingSelf) => {
    if (!other || !other.groundentity || other.groundentity === barrel) return;
    const classic = sys.ruleset === 'v321';
    // (the rerelease only pushes what is touching the barrel; 3.21 pushes whatever its touch is called for)
    if (!classic && !otherTouchingSelf) return;
    const ratio = f(other.mass / barrel.mass);
    const v = fsub(barrel.origin, other.origin);
    // 20 * ratio * FRAMETIME: a float times the double 0.1 in 3.21 (g_misc.c), then the float parameter
    const dist = classic ? f(f(20 * ratio) * 0.1) : f(f(20 * ratio) * f(sys.frameTimeSeconds || 0.025));
    M_walkmove(barrel, vectoyaw(v, classic), dist, sys);
  });
const SP_misc_explobox_think = bound('entities/explosive:SP_misc_explobox_think', (sys: EntitySystem): NonNullable<Entity['think']> => (barrel) => {
      M_droptofloor(barrel, sys);
    });

saveables('entities/explosive', { SP_func_explosive, SP_misc_explobox });

// Paril: pass activator to explode as attacker
// (3.21 func_explosive_use passes `other` as the attacker; the rerelease passes the activator)
const func_explosive_use = bound('entities/explosive:func_explosive_use', (sys: EntitySystem) => (e: Entity, other: Entity | null, activator?: Entity | null) =>
  func_explosive_explode(e, e, sys.ruleset === 'v321' ? other : (activator ?? null), sys));
const func_explosive_die = bound('entities/explosive:func_explosive_die', (sys: EntitySystem) => (d: Entity, inflictor: Entity | null, attacker: Entity | null) =>
  func_explosive_explode(d, inflictor, attacker, sys));
const func_explosive_spawn = bound('entities/explosive:func_explosive_spawn', (sys: EntitySystem) => (e: Entity) => {
  e.solid = Solid.Bsp;
  e.svflags &= ~ServerFlags.NoClient;
  e.use = undefined;
  sys.linkentity(e);
  sys.killBox(e);
});
/** PGM: func_explosive_activate */
const func_explosive_activate = bound('entities/explosive:func_explosive_activate', (sys: EntitySystem) => (e: Entity, other: Entity | null, activator?: Entity | null) => {
  let approved = false;
  // PMM - looked like target and targetname were flipped here
  if (other?.target && other.target === e.targetname) approved = true;
  if (!approved && activator?.target && activator.target === e.targetname) approved = true;
  if (!approved) return;
  e.use = func_explosive_use(sys);
  if (!e.health) e.health = 100;
  e.die = func_explosive_die(sys);
  e.takedamage = true;
});

const barrelExplodeThink = bound('entities/explosive:barrel_explode', (sys: EntitySystem) => (e: Entity) => barrel_explode(e, sys));
const barrelBurnThink = bound('entities/explosive:barrel_burn', (sys: EntitySystem) => (e: Entity) => barrel_burn(e, sys));
/** PGM - change so barrels will think and hence, blow up */
const barrel_think = bound('entities/explosive:barrel_think', (sys: EntitySystem) => (barrel: Entity) => {
  // the think needs to be first since later stuff may override.
  barrel.think = barrel_think(sys);
  barrel.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
  M_CatagorizePosition(barrel, barrel.origin, sys);
  barrel.flags |= EntityFlags.ImmuneSlime;
  barrel.air_finished = sys.timeSeconds + 100;
  M_WorldEffects(barrel, sys);
});
const barrel_start_think = bound('entities/explosive:barrel_start', (sys: EntitySystem) => (barrel: Entity) => {
  M_droptofloor(barrel, sys);
  barrel.think = barrel_think(sys);
  barrel.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
});
