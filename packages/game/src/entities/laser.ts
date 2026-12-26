/**
 * target_laser, ported from the rerelease g_target.cpp. A beam from the laser's origin, along its
 * angles or at the centre of its target, out 2048 units through monsters and players (pierce_trace),
 * hurting each one, until it meets something else; it sparks there the first frame and whenever it
 * swings. old_origin is where the beam ends, for the client to draw it.
 */
import { setWarnSink, warnFor } from './warn.js';
import {
  CONTENTS_DEADMONSTER,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SOLID,
  MASK_SHOT,
  RenderFx,
  ServerCommand,
  TempEntity,
  type Vec3,
} from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { PierceArgs, pierce_trace } from '../combat/lead.js';
import { MulticastType } from '../imports.js';
import { fAngleVectors, fadd, fnormalized, fscale, fsub } from '../fvec.js';
import { Entity, MoveType, ServerFlags, Solid } from './entity.js';
import { EntityFlags } from './enums.js';
import type { EntitySystem } from './system.js';
import type { SpawnRegistry } from './spawn.js';
import { bound } from '../save/saveable.js';

export const SPAWNFLAG_LASER_ON = 0x0001;
const SPAWNFLAG_LASER_RED = 0x0002;
const SPAWNFLAG_LASER_GREEN = 0x0004;
const SPAWNFLAG_LASER_BLUE = 0x0008;
const SPAWNFLAG_LASER_YELLOW = 0x0010;
const SPAWNFLAG_LASER_ORANGE = 0x0020;
const SPAWNFLAG_LASER_FAT = 0x0040;
const SPAWNFLAG_LASER_STOPWINDOW = 0x0080;
const SPAWNFLAG_LASER_LIGHTNING = 0x10000;
export const SPAWNFLAG_LASER_ZAP = 0x80000000 | 0;

/** RF_BEAM_LIGHTNING in the rerelease is RF_BEAM | RF_GLOW. */
const RF_BEAM_LIGHTNING = RenderFx.Beam | RenderFx.Glow;
/** MODELINDEX_WORLD: a beam needs a non-zero model. */
const MODELINDEX_WORLD = 1;
const roundMs = (s: number) => Math.round(s * 1000) / 1000;

/** The colours, as palette indices packed four to an int32 like the C's s.skinnum. */
const i32 = (v: number) => v | 0;

class LaserPierce extends PierceArgs {
  damagedThing = false;

  constructor(sys: EntitySystem, readonly self: Entity, readonly count: number) {
    super(sys);
  }

  hit(): boolean {
    const { tr, self, sys } = this;
    const ent = tr.ent!;
    // hurt it if we can
    if (self.dmg > 0 && ent.takedamage && !(ent.flags & EntityFlags.ImmuneLaser) && self.damage_debounce_time <= sys.timeSeconds) {
      this.damagedThing = true;
      T_Damage(
        ent as unknown as Damageable, self as unknown as Damageable, self.activator as unknown as Damageable, self.movedir, tr.endpos,
        { x: 0, y: 0, z: 0 }, self.dmg, 1, DamageFlags.ENERGY, DamageMod.TARGET_LASER, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
      );
    }

    // if we hit something that's not a monster or player or is immune to lasers, we're done
    if (!(ent.svflags & ServerFlags.Monster) && !ent.client && !(ent.flags & EntityFlags.Damageable)) {
      if (self.spawnflags & SPAWNFLAG_LASER_ZAP) {
        self.spawnflags &= ~SPAWNFLAG_LASER_ZAP;
        sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LASER_SPARKS, this.count, tr.endpos, tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, self.skin);
      }
      return false;
    }

    return this.mark(ent);
  }
}

function target_laser_think(self: Entity, sys: EntitySystem): void {
  const count = self.spawnflags & SPAWNFLAG_LASER_ZAP ? 8 : 4;

  if (self.enemy) {
    const last = self.movedir;
    const point = sys.ruleset === 'v321'
      ? fadd(self.enemy.absmin, fscale(self.enemy.size, 0.5))
      : fscale(fadd(self.enemy.absmin, self.enemy.absmax), 0.5);
    self.movedir = fnormalized(fsub(point, self.origin));
    if (self.movedir.x !== last.x || self.movedir.y !== last.y || self.movedir.z !== last.z) self.spawnflags |= SPAWNFLAG_LASER_ZAP;
  }

  if (sys.ruleset === 'v321') {
    // 3.21 g_target.c:518-555: loop without damage_debounce_time or pierce_trace's fraction===1 bail
    let ignore: Entity = self;
    let start: Vec3 = { ...self.origin };
    const end = fadd(start, fscale(self.movedir, 2048));
    const mask = CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_DEADMONSTER;
    let endpos: Vec3 = start;
    for (let i = 0; i < 64; i++) {
      const tr = sys.trace(start, null, null, end, ignore, mask);
      endpos = tr.endpos;
      if (!tr.ent) break;

      const ent = tr.ent as Entity;
      // hurt it if we can
      if (ent.takedamage && !(ent.flags & EntityFlags.ImmuneLaser)) {
        T_Damage(
          ent as unknown as Damageable, self as unknown as Damageable, self.activator as unknown as Damageable, self.movedir, tr.endpos,
          { x: 0, y: 0, z: 0 }, self.dmg, 1, DamageFlags.ENERGY, DamageMod.TARGET_LASER, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
        );
      }

      // if we hit something that's not a monster or player or is immune to lasers, we're done
      if (!(ent.svflags & ServerFlags.Monster) && !ent.client) {
        if (self.spawnflags & SPAWNFLAG_LASER_ZAP) {
          self.spawnflags &= ~SPAWNFLAG_LASER_ZAP;
          sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LASER_SPARKS, count, tr.endpos, tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, self.skin);
        }
        break;
      }

      ignore = ent;
      start = { ...tr.endpos };
    }

    self.old_origin = { ...endpos };
    self.nextthink = sys.timeSeconds + sys.frameTimeSeconds;
    sys.linkentity(self);
    return;
  }

  const start: Vec3 = { ...self.origin };
  const end = fadd(start, fscale(self.movedir, 2048));

  const args = new LaserPierce(sys, self, count);
  const mask = self.spawnflags & SPAWNFLAG_LASER_STOPWINDOW ? MASK_SHOT : CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_DEADMONSTER;
  try {
    pierce_trace(start, end, self, args, mask, sys);
  } finally {
    // ~pierce_args_t
    args.restore();
  }

  self.old_origin = { ...args.tr.endpos };

  if (args.damagedThing) self.damage_debounce_time = sys.timeSeconds + 0.1;

  self.nextthink = sys.timeSeconds + sys.frameTimeSeconds;
  sys.linkentity(self);
}

function target_laser_on(self: Entity, sys: EntitySystem): void {
  if (!self.activator) self.activator = self;
  self.spawnflags |= SPAWNFLAG_LASER_ZAP | SPAWNFLAG_LASER_ON;
  self.svflags &= ~ServerFlags.NoClient;
  // FL_TRAP is bit 32 of the rerelease's 64-bit flags, past the port's 32
  target_laser_think(self, sys);
}

function target_laser_off(self: Entity): void {
  self.spawnflags &= ~SPAWNFLAG_LASER_ON;
  self.svflags |= ServerFlags.NoClient;
  self.nextthink = 0;
}

function target_laser_use(self: Entity, activator: Entity | null, sys: EntitySystem): void {
  self.activator = activator;
  if (self.spawnflags & SPAWNFLAG_LASER_ON) target_laser_off(self);
  else target_laser_on(self, sys);
}

function target_laser_start(self: Entity, sys: EntitySystem, warn: (msg: string) => void): void {
  self.movetype = MoveType.None;
  self.solid = Solid.Not;
  self.renderfx |= RenderFx.Beam;
  self.modelindex = MODELINDEX_WORLD; // must be non-zero

  // (Q2N64's STOPWINDOW-as-lightning is not ported)
  if (self.spawnflags & SPAWNFLAG_LASER_LIGHTNING) {
    self.renderfx |= RF_BEAM_LIGHTNING; // tell renderer it is lightning
    if (!self.skin) self.skin = i32(0xf3f3f1f1); // default lightning color
  }

  // set the beam diameter
  self.frame = self.spawnflags & SPAWNFLAG_LASER_FAT ? 16 : 4;

  // set the color
  if (!self.skin) {
    if (self.spawnflags & SPAWNFLAG_LASER_RED) self.skin = i32(0xf2f2f0f0);
    else if (self.spawnflags & SPAWNFLAG_LASER_GREEN) self.skin = i32(0xd0d1d2d3);
    else if (self.spawnflags & SPAWNFLAG_LASER_BLUE) self.skin = i32(0xf3f3f1f1);
    else if (self.spawnflags & SPAWNFLAG_LASER_YELLOW) self.skin = i32(0xdcdddedf);
    else if (self.spawnflags & SPAWNFLAG_LASER_ORANGE) self.skin = i32(0xe0e1e2e3);
  }

  if (!self.enemy) {
    if (self.target) {
      const ent = sys.findByTargetName(self.target)[0];
      if (!ent) warn(`${self.classname}: ${self.target} is a bad target`);
      else self.enemy = ent;
    } else {
      // G_SetMovedir
      if (self.angles.x === 0 && self.angles.y === -1 && self.angles.z === 0) self.movedir = { x: 0, y: 0, z: 1 };
      else if (self.angles.x === 0 && self.angles.y === -2 && self.angles.z === 0) self.movedir = { x: 0, y: 0, z: -1 };
      else self.movedir = fAngleVectors(self.angles).forward;
      self.angles = { x: 0, y: 0, z: 0 };
    }
  }
  self.use = target_laser_start_use(sys);
  self.think = target_laser_start_think(sys);

  if (!self.dmg) self.dmg = 1;

  self.mins = { x: -8, y: -8, z: -8 };
  self.maxs = { x: 8, y: 8, z: 8 };
  sys.linkentity(self);

  if (self.spawnflags & SPAWNFLAG_LASER_ON) target_laser_on(self, sys);
  else target_laser_off(self);
}

function target_mal_laser_on(self: Entity, sys: EntitySystem): void {
  if (!self.activator) self.activator = self;
  self.spawnflags |= SPAWNFLAG_LASER_ZAP | SPAWNFLAG_LASER_ON;
  self.svflags &= ~ServerFlags.NoClient;
  self.nextthink = roundMs(sys.timeSeconds + self.wait + self.delay);
}

function target_mal_laser_use(self: Entity, activator: Entity | null, sys: EntitySystem): void {
  self.activator = activator;
  if (self.spawnflags & SPAWNFLAG_LASER_ON) target_laser_off(self);
  else target_mal_laser_on(self, sys);
}

function mal_laser_think2(self: Entity, sys: EntitySystem): void {
  self.svflags |= ServerFlags.NoClient;
  self.think = malLaserThink(sys);
  self.nextthink = roundMs(sys.timeSeconds + self.wait);
  self.spawnflags |= SPAWNFLAG_LASER_ZAP;
}

function mal_laser_think(self: Entity, sys: EntitySystem): void {
  self.svflags &= ~ServerFlags.NoClient;
  target_laser_think(self, sys);
  self.think = malLaserThink2(sys);
  self.nextthink = roundMs(sys.timeSeconds + 0.1);
}

function SP_target_mal_laser(self: Entity, sys: EntitySystem): void {
  self.movetype = MoveType.None;
  self.solid = Solid.Not;
  self.renderfx |= RenderFx.Beam;
  self.modelindex = MODELINDEX_WORLD; // must be non-zero

  self.frame = self.spawnflags & SPAWNFLAG_LASER_FAT ? 16 : 4;

  if (self.spawnflags & SPAWNFLAG_LASER_RED) self.skin = i32(0xf2f2f0f0);
  else if (self.spawnflags & SPAWNFLAG_LASER_GREEN) self.skin = i32(0xd0d1d2d3);
  else if (self.spawnflags & SPAWNFLAG_LASER_BLUE) self.skin = i32(0xf3f3f1f1);
  else if (self.spawnflags & SPAWNFLAG_LASER_YELLOW) self.skin = i32(0xdcdddedf);
  else if (self.spawnflags & SPAWNFLAG_LASER_ORANGE) self.skin = i32(0xe0e1e2e3);

  // G_SetMovedir
  if (self.angles.x === 0 && self.angles.y === -1 && self.angles.z === 0) self.movedir = { x: 0, y: 0, z: 1 };
  else if (self.angles.x === 0 && self.angles.y === -2 && self.angles.z === 0) self.movedir = { x: 0, y: 0, z: -1 };
  else self.movedir = fAngleVectors(self.angles).forward;
  self.angles = { x: 0, y: 0, z: 0 };

  if (!self.delay) self.delay = 0.1;
  if (!self.wait) self.wait = 0.1;
  if (!self.dmg) self.dmg = 5;

  self.mins = { x: -8, y: -8, z: -8 };
  self.maxs = { x: 8, y: 8, z: 8 };

  self.nextthink = roundMs(sys.timeSeconds + self.delay);
  self.think = malLaserThink(sys);
  self.use = malLaserUse(sys);

  sys.linkentity(self);

  if (self.spawnflags & SPAWNFLAG_LASER_ON) target_mal_laser_on(self, sys);
  else target_laser_off(self);
}

export function registerTargetLaser(registry: SpawnRegistry): void {
  // SP_target_laser: let everything else get spawned before we start firing
  registry.register('target_laser', (self, context) => {
    const sys = context.entities;
    setWarnSink(sys, context.warn.bind(context));
    self.think = targetLaserStartThink(sys);
    // FL_TRAP_LASER_FIELD is bit 33, past the port's 32-bit flags
    self.nextthink = sys.timeSeconds + 1;
  });

  // SP_target_mal_laser (xatrix/g_xatrix_target.cpp:47-98)
  registry.register('target_mal_laser', (self, context) => {
    SP_target_mal_laser(self, context.entities);
  });
}

// Callbacks entities hold, named so a save can restore them.
const target_laser_start_use = bound('entities/laser:target_laser_start_use', (sys: EntitySystem): NonNullable<Entity['use']> => (e, _other, activator) => target_laser_use(e, activator ?? null, sys));
const target_laser_start_think = bound('entities/laser:target_laser_start_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => target_laser_think(e, sys));
const targetLaserStartThink = bound('entities/laser:targetLaserStartThink', (sys: EntitySystem) => (e: Entity) => target_laser_start(e, sys, warnFor(sys)));
const malLaserUse = bound('entities/laser:malLaserUse', (sys: EntitySystem): NonNullable<Entity['use']> => (e, _other, activator) => target_mal_laser_use(e, activator ?? null, sys));
const malLaserThink = bound('entities/laser:malLaserThink', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => mal_laser_think(e, sys));
const malLaserThink2 = bound('entities/laser:malLaserThink2', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => mal_laser_think2(e, sys));
