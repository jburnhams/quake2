/**
 * Rogue's bad areas (g_rogue_newai.cpp): a trigger box monsters will not walk into, spawned under a
 * moving plat and around a tesla mine that has shocked them, and the switch to attacking that mine.
 */
import type { Vec3 } from '@quake2ts/shared';
import { Entity, MoveType, Solid } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { fAngleVectors, fdot, fnormalized, fsub } from '../fvec.js';
import { AIFlags } from './constants.js';
import { FoundTarget } from './g_ai.js';
import { cleanupHealTarget } from './monster.js';

const f = Math.fround;
const TESLA_DAMAGE_RADIUS = 128;

/** SpawnBadArea; a lifespan of 0 keeps it until freed. */
export function SpawnBadArea(mins: Vec3, maxs: Vec3, lifespan: number, owner: Entity, sys: EntitySystem): Entity {
  const origin = { x: f(f(mins.x + maxs.x) * 0.5), y: f(f(mins.y + maxs.y) * 0.5), z: f(f(mins.z + maxs.z) * 0.5) };
  const badarea = sys.spawn();
  badarea.origin = origin;
  badarea.maxs = fsub(maxs, origin);
  badarea.mins = fsub(mins, origin);
  badarea.touch = () => {};
  badarea.movetype = MoveType.None;
  badarea.solid = Solid.Trigger;
  badarea.classname = 'bad_area';
  sys.linkentity(badarea);
  if (lifespan) {
    badarea.think = (e: Entity) => sys.free(e);
    sys.scheduleThink(badarea, Math.round((sys.timeSeconds + lifespan) * 1000) / 1000);
  }
  badarea.owner = owner;
  return badarea;
}

/** CheckForBadArea: the first bad area the monster's box touches. */
export function CheckForBadArea(ent: Entity, sys: EntitySystem): Entity | null {
  const mins = { x: f(ent.origin.x + ent.mins.x), y: f(ent.origin.y + ent.mins.y), z: f(ent.origin.z + ent.mins.z) };
  const maxs = { x: f(ent.origin.x + ent.maxs.x), y: f(ent.origin.y + ent.maxs.y), z: f(ent.origin.z + ent.maxs.z) };
  for (const hit of sys.findInBox(mins, maxs)) {
    if (hit.solid === Solid.Trigger && hit.classname === 'bad_area') return hit;
  }
  return null;
}

/** IsBadAhead: whether the move goes the way the bad area's centre is, as the monster faces. */
export function IsBadAhead(self: Entity, bad: Entity, move: Vec3): boolean {
  const { forward } = fAngleVectors(self.angles);
  const dpBad = fdot(forward, fnormalized(fsub(bad.origin, self.origin)));
  const dpMove = fdot(forward, fnormalized(move));
  return (dpBad < 0 && dpMove < 0) || (dpBad > 0 && dpMove > 0);
}

/** MarkTeslaArea: a bad area over the tesla's field, once. Returns whether this one is new. */
export function MarkTeslaArea(self: Entity | null, tesla: Entity | null, sys: EntitySystem): boolean {
  if (!tesla || !self) return false;

  let tail: Entity = tesla;
  for (let e = tesla.teamchain; e; e = e.teamchain) {
    tail = tail.teamchain!;
    if (e.classname === 'bad_area') return false;
  }

  let area: Entity;
  const trigger = tesla.teamchain;
  if (trigger && trigger.inUse) {
    // id passes the tesla's end time as the area's lifespan
    area = SpawnBadArea(trigger.absmin, trigger.absmax, tesla.air_finished || tesla.nextthink, tesla, sys);
  } else {
    // otherwise we just guess at how long it'll last
    area = SpawnBadArea(
      { x: -TESLA_DAMAGE_RADIUS, y: -TESLA_DAMAGE_RADIUS, z: tesla.mins.z },
      { x: TESLA_DAMAGE_RADIUS, y: TESLA_DAMAGE_RADIUS, z: TESLA_DAMAGE_RADIUS },
      30, tesla, sys);
  }
  tail.teamchain = area;
  return true;
}

/** TargetTesla: turn on the mine, remembering the player. */
export function TargetTesla(self: Entity | null, tesla: Entity | null, sys: EntitySystem): void {
  if (!self || !tesla) return;

  // PMM - medic bails on healing things
  if (self.monsterinfo.aiflags & AIFlags.Medic) {
    if (self.enemy) cleanupHealTarget(self.enemy, sys);
    self.monsterinfo.aiflags &= ~AIFlags.Medic;
  }

  // store the player enemy in case we lose track of him
  if (self.enemy?.client) self.monsterinfo.last_player_enemy = self.enemy;

  if (self.enemy !== tesla) {
    self.oldenemy = self.enemy;
    self.enemy = tesla;
    if (self.monsterinfo.attack) {
      if (self.health <= 0) return;
      self.monsterinfo.attack(self, sys);
    } else {
      FoundTarget(self, sys);
    }
  }
}
