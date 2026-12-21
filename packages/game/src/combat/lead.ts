/**
 * Bullets and pellets, ported from the rerelease g_weapon.cpp: pierce_trace, fire_lead, fire_bullet
 * and fire_shotgun. A shot first traces from the shooter's origin to the muzzle (so a gun poking
 * through a wall does not fire from inside it), then out 8192 units with its spread, piercing dead
 * monsters, bending as it enters water and leaving a bubble trail.
 *
 * The monsters fire through these. Differences from the C: a trace carries no surface name, so the
 * "brwater" splash colour and the "sky" name check go by the surface flags alone.
 */
import {
  CONTENTS_LAVA,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  CONTENTS_WATER,
  MASK_PROJECTILE,
  MASK_SHOT,
  MASK_WATER,
  SURF_SKY,
  ServerCommand,
  TempEntity,
  normalizeVec3,
  type Vec3,
} from '@quake2ts/shared';
import { T_Damage, type Damageable } from './damage.js';
import { fAngleVectors, fvectoangles, vectoangles321 } from '../fvec.js';
import { DamageFlags } from './damageFlags.js';
import { DamageMod } from './damageMods.js';
import { Entity, ServerFlags, Solid } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import type { GameTraceResult } from '../imports.js';
import { MulticastType } from '../imports.js';
import { EntityFlags } from '../entities/enums.js';
import { PlayerNoise, PNOISE_IMPACT } from '../ai/noise.js';

/** MAX_PIERCE */
const MAX_PIERCE = 16;
/** MAX_EDICTS: pierce_trace's runaway guard. */
const MAX_EDICTS = 8192;

/** `end = start + forward * 8192; end += right * r; end += up * u;` in float32, one rounding per operation. */
const spreadEnd = (start: number, forward: number, right: number, up: number, r: number, u: number): number =>
  f(f(f(start + f(forward * 8192)) + f(right * r)) + f(up * u));

const SPLASH_UNKNOWN = 0;
const SPLASH_BLUE_WATER = 2;
const SPLASH_SLIME = 4;
const SPLASH_LAVA = 5;

const f = Math.fround;

/** pierce_args_t: what a piercing trace went through, put back solid when it is done. */
export abstract class PierceArgs {
  private readonly pierced: Entity[] = [];
  private readonly solidities: Solid[] = [];
  tr!: GameTraceResult;

  constructor(protected readonly sys: EntitySystem) {}

  /** mark: make the entity non-solid so the trace passes through it. */
  mark(ent: Entity): boolean {
    if (this.pierced.length === MAX_PIERCE) return false;
    this.pierced.push(ent);
    this.solidities.push(ent.solid);
    ent.solid = Solid.Not;
    this.sys.linkentity(ent);
    return true;
  }

  /** restore: the entities' previous solidities. */
  restore(): void {
    for (let i = 0; i < this.pierced.length; i++) {
      this.pierced[i]!.solid = this.solidities[i]!;
      this.sys.linkentity(this.pierced[i]!);
    }
    this.pierced.length = 0;
    this.solidities.length = 0;
  }

  /** We hit something; false stops the piercing. May change the mask and end for the re-trace. */
  abstract hit(state: { mask: number; end: Vec3 }): boolean;
}

/** pierce_trace. In C++, `start` is `const vec3_t &`; when callers pass `args.tr.endpos`, mutating `pierce.tr` updates `start` in place. */
export function pierce_trace(start: Vec3, end: Vec3, ignore: Entity, pierce: PierceArgs, mask: number, sys: EntitySystem): void {
  let loopCount = MAX_EDICTS;
  const aliasesTrEndpos = pierce.tr !== undefined && start === pierce.tr.endpos;
  let curStart = start;
  const state = { mask, end: { ...end } };
  while (--loopCount) {
    pierce.tr = sys.trace(curStart, null, null, state.end, ignore, state.mask);
    // didn't hit anything, so we're done
    if (!pierce.tr.ent || pierce.tr.fraction === 1) return;
    // hit callback said we're done
    if (!pierce.hit(state)) return;
    if (aliasesTrEndpos) curStart = pierce.tr.endpos;
  }
}

class FireLeadPierce extends PierceArgs {
  water = false;
  waterStart: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(
    sys: EntitySystem,
    readonly self: Entity,
    readonly start: Vec3,
    readonly aimdir: Vec3,
    readonly damage: number,
    readonly kick: number,
    readonly hspread: number,
    readonly vspread: number,
    readonly mod: DamageMod,
    readonly teImpact: number,
    public mask: number,
  ) {
    super(sys);
  }

  hit(state: { mask: number; end: Vec3 }): boolean {
    const { tr, sys } = this;
    // see if we hit water
    if (tr.contents & MASK_WATER) {
      this.water = true;
      this.waterStart = { ...tr.endpos };

      // CHECK: is this compare ever true?
      const s = this.start;
      if (this.teImpact !== -1 && (s.x !== tr.endpos.x || s.y !== tr.endpos.y || s.z !== tr.endpos.z)) {
        let color: number;
        if (tr.contents & CONTENTS_WATER) color = SPLASH_BLUE_WATER;
        else if (tr.contents & CONTENTS_SLIME) color = SPLASH_SLIME;
        else if (tr.contents & CONTENTS_LAVA) color = SPLASH_LAVA;
        else color = SPLASH_UNKNOWN;

        if (color !== SPLASH_UNKNOWN) {
          sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPLASH, 8, tr.endpos, tr.plane?.normal, color);
        }

        // change bullet's course when it enters water
        const dir = fvectoangles({ x: f(state.end.x - s.x), y: f(state.end.y - s.y), z: f(state.end.z - s.z) });
        const { forward, right, up } = fAngleVectors(dir);
        const r = f(f(this.sys.rng.crandom() * this.hspread) * 2);
        const u = f(f(this.sys.rng.crandom() * this.vspread) * 2);
        state.end = {
          x: spreadEnd(this.waterStart.x, forward.x, right.x, up.x, r, u),
          y: spreadEnd(this.waterStart.y, forward.y, right.y, up.y, r, u),
          z: spreadEnd(this.waterStart.z, forward.z, right.z, up.z, r, u),
        };
      }

      // re-trace ignoring water this time (update both local state and args.mask so a subsequent pierce_trace also ignores water)
      state.mask &= ~MASK_WATER;
      this.mask &= ~MASK_WATER;
      return true;
    }

    const ent = tr.ent!;
    // did we hit an hurtable entity?
    if (ent.takedamage) {
      T_Damage(
        ent as unknown as Damageable, this.self as unknown as Damageable, this.self as unknown as Damageable, this.aimdir, tr.endpos,
        tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, this.damage, this.kick, this.mod === DamageMod.TESLA ? DamageFlags.ENERGY : DamageFlags.BULLET,
        this.mod, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
      );

      // only deadmonster is pierceable, or actual dead monsters that haven't been made non-solid yet
      if (ent.svflags & ServerFlags.DeadMonster || (ent.health <= 0 && ent.svflags & ServerFlags.Monster)) {
        return this.mark(ent);
      }
    } else if (this.teImpact !== -1 && !(tr.surfaceFlags & SURF_SKY)) {
      // send gun puff / flash; don't mark the sky
      sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, this.teImpact, tr.endpos, tr.plane?.normal);
      if (this.self.client) PlayerNoise(this.self, tr.endpos, PNOISE_IMPACT, sys);
    }

    // hit a solid, so we're stopping here
    return false;
  }
}

/** fire_lead (3.21 g_weapon.c): one trace to the spread end, damage to what it hits, the water's bubble trail left out. */
function fire_lead321(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, teImpact: number, hspread: number, vspread: number, mod: DamageMod,
  sys: EntitySystem,
): void {
  let contentMask = MASK_SHOT | MASK_WATER;
  let tr = sys.trace(self.origin, null, null, start, self, MASK_SHOT);
  if (!(tr.fraction < 1)) {
    let { forward, right, up } = fAngleVectors(vectoangles321(aimdir));
    let r = f(sys.rng.crandom() * hspread);
    let u = f(sys.rng.crandom() * vspread);
    if (globalThis.process?.env.Q2TS_TRACE_BULLETS && start.x > 100 && start.x < 130) console.error(`TS_SPREAD r=${r} u=${u} h=${hspread} v=${vspread}`);
    let end = { x: f(start.x + f(8192 * forward.x)), y: f(start.y + f(8192 * forward.y)), z: f(start.z + f(8192 * forward.z)) };
    end = { x: f(end.x + f(r * right.x)), y: f(end.y + f(r * right.y)), z: f(end.z + f(r * right.z)) };
    end = { x: f(end.x + f(u * up.x)), y: f(end.y + f(u * up.y)), z: f(end.z + f(u * up.z)) };
    let waterStart = start;
    if (sys.pointcontents(start) & MASK_WATER) {
      waterStart = { ...start };
      contentMask &= ~MASK_WATER;
    }
    tr = sys.trace(start, null, null, end, self, contentMask);
    if (globalThis.process?.env.Q2TS_TRACE_BULLETS) console.error(`TS_SHOT_QUERY start=${JSON.stringify(start)} end=${JSON.stringify(end)} fraction=${tr.fraction} out=${JSON.stringify(tr.endpos)} ent=${tr.ent?.index ?? 0} mask=${contentMask}`);
    // see if we hit water
    if (tr.contents & MASK_WATER) {
      waterStart = { ...tr.endpos };
      if (!(start.x === tr.endpos.x && start.y === tr.endpos.y && start.z === tr.endpos.z)) {
        // change bullet's course when it enters water
        ({ forward, right, up } = fAngleVectors(vectoangles321({ x: f(end.x - start.x), y: f(end.y - start.y), z: f(end.z - start.z) })));
        r = f(sys.rng.crandom() * hspread * 2);
        u = f(sys.rng.crandom() * vspread * 2);
        end = { x: f(waterStart.x + f(8192 * forward.x)), y: f(waterStart.y + f(8192 * forward.y)), z: f(waterStart.z + f(8192 * forward.z)) };
        end = { x: f(end.x + f(r * right.x)), y: f(end.y + f(r * right.y)), z: f(end.z + f(r * right.z)) };
        end = { x: f(end.x + f(u * up.x)), y: f(end.y + f(u * up.y)), z: f(end.z + f(u * up.z)) };
      }
      // re-trace ignoring water this time
      tr = sys.trace(waterStart, null, null, end, self, MASK_SHOT);
    }
  }
  // send gun puff / flash
  if (!(tr.surfaceFlags & SURF_SKY) && tr.fraction < 1) {
    const ent = (tr.ent as Entity | null) ?? sys.world;
    if (globalThis.process?.env.Q2TS_DEBUG_EDICT && tr.ent?.index === Number(globalThis.process?.env.Q2TS_DEBUG_EDICT)) console.error(`TS_BULLET_TRACE start=${JSON.stringify(start)} aim=${JSON.stringify(aimdir)} end=${JSON.stringify(tr.endpos)} fraction=${tr.fraction} ent=${ent.index} absmin=${JSON.stringify(ent.absmin)} absmax=${JSON.stringify(ent.absmax)}`);
    if (ent.takedamage) {
      T_Damage(
        ent as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, aimdir, tr.endpos,
        tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, damage, kick, DamageFlags.BULLET, mod, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
      );
    } else {
      sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, teImpact, tr.endpos, tr.plane?.normal);
      if (self.client) PlayerNoise(self, tr.endpos, PNOISE_IMPACT, sys);
    }
  }
}

/** fire_lead */
function fire_lead(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, teImpact: number, hspread: number, vspread: number, mod: DamageMod,
  sys: EntitySystem,
): void {
  if (sys.ruleset === 'v321') return fire_lead321(self, start, aimdir, damage, kick, teImpact, hspread, vspread, mod, sys);
  const args = new FireLeadPierce(sys, self, start, aimdir, damage, kick, hspread, vspread, mod, teImpact, MASK_PROJECTILE | MASK_WATER);

  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) args.mask &= ~CONTENTS_PLAYER;

  // special case: we started in water.
  if (sys.pointcontents(start) & MASK_WATER) {
    args.water = true;
    args.waterStart = { ...start };
    args.mask &= ~MASK_WATER;
  }

  try {
    // check initial firing position
    pierce_trace(self.origin, start, self, args, args.mask, sys);

    // we're clear, so do the second pierce
    if (args.tr.fraction === 1) {
      args.restore();
      const { forward, right, up } = fAngleVectors(fvectoangles(aimdir));
      const r = f(sys.rng.crandom() * hspread);
      const u = f(sys.rng.crandom() * vspread);
      const end = {
        x: spreadEnd(start.x, forward.x, right.x, up.x, r, u),
        y: spreadEnd(start.y, forward.y, right.y, up.y, r, u),
        z: spreadEnd(start.z, forward.z, right.z, up.z, r, u),
      };
      pierce_trace(args.tr.endpos, end, self, args, args.mask, sys);
    }

    // if went through water, determine where the end is and make a bubble trail
    if (args.water && teImpact !== -1) {
      const dir = normalizeVec3({
        x: args.tr.endpos.x - args.waterStart.x,
        y: args.tr.endpos.y - args.waterStart.y,
        z: args.tr.endpos.z - args.waterStart.z,
      });
      const pos = { x: args.tr.endpos.x - dir.x * 2, y: args.tr.endpos.y - dir.y * 2, z: args.tr.endpos.z - dir.z * 2 };
      let endpos: Vec3;
      if (sys.pointcontents(pos) & MASK_WATER) endpos = pos;
      else {
        const ignore = args.tr.ent && args.tr.ent !== sys.world ? args.tr.ent : null;
        endpos = sys.trace(pos, null, null, args.waterStart, ignore, MASK_WATER).endpos;
      }
      const mid = {
        x: (args.waterStart.x + endpos.x) * 0.5,
        y: (args.waterStart.y + endpos.y) * 0.5,
        z: (args.waterStart.z + endpos.z) * 0.5,
      };
      sys.multicast(mid, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.BUBBLETRAIL, args.waterStart, endpos);
    }
  } finally {
    args.restore();
  }
}

/** fire_bullet: a single round (machinegun, chaingun). */
export function fire_bullet(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, hspread: number, vspread: number, mod: DamageMod, sys: EntitySystem,
): void {
  fire_lead(self, start, aimdir, damage, kick, mod === DamageMod.TESLA ? -1 : TempEntity.GUNSHOT, hspread, vspread, mod, sys);
}

/** fire_shotgun: count pellets. */
export function fire_shotgun(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, hspread: number, vspread: number, count: number, mod: DamageMod,
  sys: EntitySystem,
): void {
  for (let i = 0; i < count; i++) fire_lead(self, start, aimdir, damage, kick, TempEntity.SHOTGUN, hspread, vspread, mod, sys);
}

/** fire_rail_pierce_t: the slug hurts what it meets and goes on through monsters, players and bboxes. */
class FireRailPierce extends PierceArgs {
  water = false;

  constructor(sys: EntitySystem, readonly self: Entity, readonly aimdir: Vec3, readonly damage: number, readonly kick: number) {
    super(sys);
  }

  hit(state: { mask: number; end: Vec3 }): boolean {
    const { tr, sys, self } = this;
    if (tr.contents & (CONTENTS_SLIME | CONTENTS_LAVA)) {
      state.mask &= ~(CONTENTS_SLIME | CONTENTS_LAVA);
      this.water = true;
      return true;
    }
    const ent = tr.ent!;
    // try to kill it first
    if (ent !== self && ent.takedamage) {
      T_Damage(
        ent as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, this.aimdir, tr.endpos,
        tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, this.damage, this.kick, DamageFlags.NONE, DamageMod.RAILGUN, sys.timeSeconds,
        sys.multicast.bind(sys), undefined, sys,
      );
    }
    // dead, so we don't need to care about checking pierce
    if (!ent.inUse || ent.solid === Solid.Not || ent.solid === Solid.Trigger) return true;
    // ZOID--added so rail goes through SOLID_BBOX entities (gibs, etc)
    if (ent.svflags & ServerFlags.Monster || ent.client || ent.flags & EntityFlags.Damageable || ent.solid === Solid.BoundingBox) {
      return this.mark(ent);
    }
    return false;
  }
}

/** fire_rail (3.21 g_weapon.c): the slug goes on through monsters and clients only, and stops at anything else it hurts. */
function fire_rail321(self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, sys: EntitySystem): void {
  const end = { x: f(start.x + f(8192 * aimdir.x)), y: f(start.y + f(8192 * aimdir.y)), z: f(start.z + f(8192 * aimdir.z)) };
  let from: Vec3 = { ...start };
  let ignore: Entity | null = self;
  let mask = MASK_SHOT | CONTENTS_SLIME | CONTENTS_LAVA;
  let endpos = from;
  while (ignore) {
    const tr = sys.trace(from, null, null, end, ignore, mask);
    if (tr.contents & (CONTENTS_SLIME | CONTENTS_LAVA)) {
      mask &= ~(CONTENTS_SLIME | CONTENTS_LAVA);
    } else {
      const ent = (tr.ent as Entity | null) ?? sys.world;
      ignore = ent.svflags & ServerFlags.Monster || ent.client ? ent : null;
      if (ent !== self && ent.takedamage) {
        T_Damage(
          ent as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, aimdir, tr.endpos,
          tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, damage, kick, DamageFlags.NONE, DamageMod.RAILGUN, sys.timeSeconds,
          sys.multicast.bind(sys), undefined, sys,
        );
      }
    }
    from = tr.endpos;
    endpos = tr.endpos;
  }
  if (self.client) PlayerNoise(self, endpos, PNOISE_IMPACT, sys);
}

/**
 * fire_rail (g_weapon.cpp): a slug 8192 units along aimdir through everything that is not a wall,
 * then the trail sent to each player who can hear some point of it (start, end, or a binary split
 * of the line three deep), and the impact noise for monsters.
 */
export function fire_rail(self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return fire_rail321(self, start, aimdir, damage, kick, sys);
  const args = new FireRailPierce(sys, self, aimdir, damage, kick);
  let mask = MASK_PROJECTILE | CONTENTS_SLIME | CONTENTS_LAVA;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) mask &= ~CONTENTS_PLAYER;
  const end = { x: f(start.x + f(aimdir.x * 8192)), y: f(start.y + f(aimdir.y * 8192)), z: f(start.z + f(aimdir.z * 8192)) };
  try {
    pierce_trace(start, end, self, args, mask, sys);
  } finally {
    args.restore();
  }

  const trEnd = args.tr.endpos;
  for (let i = 1; i <= sys.maxClients; i++) {
    const player = sys.entities[i];
    if (!player?.inUse || !player.client) continue;
    const vo = (player.client as { ps?: { viewoffset?: Vec3 } }).ps?.viewoffset ?? { x: 0, y: 0, z: 0 };
    const org = {
      x: f(player.origin.x + vo.x),
      y: f(player.origin.y + vo.y),
      z: f(f(player.origin.z + vo.z) + (player.viewheight ?? 0)),
    };
    if (binary_positional_search(org, start, trEnd, (a, b) => sys.inPHS(a, b), 3)) {
      sys.unicast(player, false, ServerCommand.temp_entity, TempEntity.RAILTRAIL, start, trEnd);
    }
  }

  if (self.client) PlayerNoise(self, trEnd, PNOISE_IMPACT, sys);
}

/**
 * fire_heatbeam (g_rogue_newweap.cpp fire_beams): the Plasma Beam. One trace 8192 units out that
 * goes on along the same line through water (halving the damage), hurts what it ends on, puffs steam on a wall, and sends the
 * beam itself to everyone.
 */
export function fire_heatbeam(self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, sys: EntitySystem): void {
  let mask = MASK_PROJECTILE | MASK_WATER;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) mask &= ~CONTENTS_PLAYER;
  let water = false;
  let underwater = false;
  let waterStart: Vec3 = { x: 0, y: 0, z: 0 };

  const { forward } = fAngleVectors(fvectoangles(aimdir));
  const end = { x: f(start.x + f(forward.x * 8192)), y: f(start.y + f(forward.y * 8192)), z: f(start.z + f(forward.z * 8192)) };

  if (sys.pointcontents(start) & MASK_WATER) {
    underwater = true;
    waterStart = { ...start };
    mask &= ~MASK_WATER;
  }

  let tr = sys.trace(start, null, null, end, self, mask);

  // see if we hit water
  if (tr.contents & MASK_WATER) {
    water = true;
    waterStart = { ...tr.endpos };
    if (start.x !== tr.endpos.x || start.y !== tr.endpos.y || start.z !== tr.endpos.z) {
      sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.HEATBEAM_SPARKS, waterStart, tr.plane?.normal ?? { x: 0, y: 0, z: 0 });
    }
    // re-trace ignoring water this time
    tr = sys.trace(waterStart, null, null, end, self, mask & ~MASK_WATER);
  }
  const endpoint = { ...tr.endpos };

  // halve the damage if target underwater
  if (water) damage = Math.trunc(damage / 2);

  // send gun puff / flash
  if (!(tr.surfaceFlags & SURF_SKY) && tr.fraction < 1) {
    if (tr.ent && tr.ent.takedamage) {
      T_Damage(
        tr.ent as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, aimdir, tr.endpos,
        tr.plane?.normal ?? { x: 0, y: 0, z: 0 }, damage, kick, DamageFlags.ENERGY, DamageMod.HEATBEAM, sys.timeSeconds,
        sys.multicast.bind(sys), undefined, sys,
      );
    } else if (!water) {
      // the truncated steam entry
      sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.HEATBEAM_STEAM, tr.endpos, tr.plane?.normal ?? { x: 0, y: 0, z: 0 });
      if (self.client) PlayerNoise(self, tr.endpos, PNOISE_IMPACT, sys);
    }
  }

  // if went through water, determine where the end is and make a bubble trail
  if (water || underwater) {
    const dir = normalizeVec3({ x: tr.endpos.x - waterStart.x, y: tr.endpos.y - waterStart.y, z: tr.endpos.z - waterStart.z });
    let pos = { x: tr.endpos.x + dir.x * -2, y: tr.endpos.y + dir.y * -2, z: tr.endpos.z + dir.z * -2 };
    let endpos: Vec3;
    if (sys.pointcontents(pos) & MASK_WATER) endpos = pos;
    else {
      tr = sys.trace(pos, null, null, waterStart, tr.ent && tr.ent !== sys.world ? tr.ent : null, MASK_WATER);
      endpos = tr.endpos;
    }
    pos = { x: (waterStart.x + endpos.x) * 0.5, y: (waterStart.y + endpos.y) * 0.5, z: (waterStart.z + endpos.z) * 0.5 };
    sys.multicast(pos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.BUBBLETRAIL2, waterStart, endpos);
    tr = { ...tr, endpos };
  }

  const beamEnd = !underwater && !water ? tr.endpos : endpoint;
  sys.multicast(self.origin, MulticastType.All, ServerCommand.temp_entity, TempEntity.HEATBEAM, self, start, beamEnd);
}

type SearchCallback = (viewer: Vec3, point: Vec3) => boolean;

const midpoint = (a: Vec3, b: Vec3): Vec3 => ({ x: f(f(a.x + b.x) * 0.5), y: f(f(a.y + b.y) * 0.5), z: f(f(a.z + b.z) * 0.5) });

function binary_positional_search_r(viewer: Vec3, start: Vec3, end: Vec3, cb: SearchCallback, split: number): boolean {
  // check half-way point
  const mid = midpoint(start, end);
  if (cb(viewer, mid)) return true;
  // no more splits
  if (!split) return false;
  // recursively check both sides
  return binary_positional_search_r(viewer, start, mid, cb, split - 1) || binary_positional_search_r(viewer, mid, end, cb, split - 1);
}

/** binary_positional_search: whether any point along the line (start, end, then binary splits) passes the callback. */
export function binary_positional_search(viewer: Vec3, start: Vec3, end: Vec3, cb: SearchCallback, splits: number): boolean {
  if (cb(viewer, start) || cb(viewer, end)) return true;
  return binary_positional_search_r(viewer, start, end, cb, splits);
}
