/**
 * Rogue's bad areas (g_rogue_newai.cpp): a trigger box spawned under a moving plat and around a tesla
 * mine that has shocked a monster, and the switch to attacking that mine. The boxes keep nobody out:
 * id's CheckForBadArea casts its void* data to `edict_t *&`, writing the hit into its own argument, so
 * it always returns null. Everything that waits on it (backing off, AI_BLOCKED, the monsters' bad_area
 * attacks) is dead code in the game and is left out here.
 */
import type { Vec3 } from '@quake2ts/shared';
import { Entity, MoveType, Solid } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { fsub } from '../fvec.js';
import { AIFlags } from './constants.js';
import { FoundTarget } from './g_ai.js';
import { cleanupHealTarget } from './monster.js';
import { bound, saveable } from '../save/saveable.js';

const f = Math.fround;
const TESLA_DAMAGE_RADIUS = 128;

/** SpawnBadArea; a lifespan of 0 keeps it until freed. */
export function SpawnBadArea(mins: Vec3, maxs: Vec3, lifespan: number, owner: Entity, sys: EntitySystem): Entity {
  const origin = { x: f(f(mins.x + maxs.x) * 0.5), y: f(f(mins.y + maxs.y) * 0.5), z: f(f(mins.z + maxs.z) * 0.5) };
  const badarea = sys.spawn();
  badarea.origin = origin;
  badarea.maxs = fsub(maxs, origin);
  badarea.mins = fsub(mins, origin);
  badarea.touch = SpawnBadArea_touch;
  badarea.movetype = MoveType.None;
  badarea.solid = Solid.Trigger;
  badarea.classname = 'bad_area';
  sys.linkentity(badarea);
  if (lifespan) {
    badarea.think = SpawnBadArea_think(sys);
    sys.scheduleThink(badarea, Math.round((sys.timeSeconds + lifespan) * 1000) / 1000);
  }
  badarea.owner = owner;
  return badarea;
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

// Callbacks entities hold, named so a save can restore them.
const SpawnBadArea_touch = saveable<NonNullable<Entity['touch']>>('ai/badarea:SpawnBadArea_touch', () => {});
const SpawnBadArea_think = bound('ai/badarea:SpawnBadArea_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => sys.free(e));
