/**
 * path_corner and point_combat (rerelease g_misc.cpp). Both are triggers a monster touches when
 * it reaches them (G_TouchTriggers from M_MoveStep), which is what sends a patrolling monster on
 * to the next corner and holds a monster at a combat point.
 */
import { EntityEvent } from '@quake2ts/shared';
import type { SpawnRegistry } from './spawn.js';
import { Entity, ServerFlags, Solid } from './entity.js';
import { EntityFlags } from './enums.js';
import type { EntitySystem } from './system.js';
import { G_PickTarget, roundMs } from './utils.js';
import { AIFlags } from '../ai/constants.js';
import { vectoyaw } from '../ai/m_move.js';
import { bound } from '../save/saveable.js';

export const SPAWNFLAG_PATH_CORNER_TELEPORT = 1;
export const SPAWNFLAG_POINT_COMBAT_HOLD = 1;
export const SPAWNFLAG_HINT_ENDPOINT = 1;
const HOLD_FOREVER = Number.MAX_SAFE_INTEGER;

function useTargetsVia(self: Entity, target: string | undefined, activator: Entity, sys: EntitySystem): void {
  const saved = self.target;
  self.target = target;
  sys.useTargets(self, activator);
  self.target = saved;
}

/** path_corner_touch */
export function path_corner_touch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || other.movetarget !== self) return;
  if (other.enemy) return;

  if (self.pathtarget) useTargetsVia(self, self.pathtarget, other, sys);

  // see m_move; this is just so we don't needlessly check it
  self.flags |= EntityFlags.PartialGround;

  let next = self.target ? G_PickTarget(self.target, sys) : null;

  // [Paril-KEX] don't teleport to a point_combat, it means HOLD for them.
  if (next && next.classname === 'path_corner' && next.spawnflags & SPAWNFLAG_PATH_CORNER_TELEPORT) {
    other.origin = { x: next.origin.x, y: next.origin.y, z: next.origin.z + next.mins.z - other.mins.z };
    next = G_PickTarget(next.target, sys);
    other.event = EntityEvent.OtherTeleport;
  }

  other.goalentity = other.movetarget = next;

  if (self.wait) {
    // 3.21 stores level.time + wait in a float
    other.monsterinfo.pausetime = sys.ruleset === 'v321' ? Math.fround(Math.fround(sys.timeSeconds) + self.wait) : roundMs(sys.timeSeconds + self.wait);
    other.monsterinfo.stand?.(other, sys);
    return;
  }

  if (!other.movetarget) {
    other.monsterinfo.pausetime = HOLD_FOREVER;
    other.monsterinfo.stand?.(other, sys);
  } else {
    const g = other.goalentity!.origin;
    other.ideal_yaw = vectoyaw({ x: g.x - other.origin.x, y: g.y - other.origin.y, z: g.z - other.origin.z }, sys.ruleset === 'v321');
  }
}

/** point_combat_touch */
export function point_combat_touch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || other.movetarget !== self) return;

  const isV321 = sys.ruleset === 'v321';

  if (self.target) {
    other.target = self.target;
    other.goalentity = other.movetarget = G_PickTarget(other.target, sys);
    if (!other.goalentity) {
      other.movetarget = self;
    }
    if (isV321) self.target = undefined;
  } else if (self.spawnflags & SPAWNFLAG_POINT_COMBAT_HOLD && !(other.flags & (EntityFlags.Swim | EntityFlags.Fly))) {
    if (isV321) {
      other.monsterinfo.pausetime = HOLD_FOREVER;
      other.monsterinfo.aiflags |= AIFlags.StandGround;
      other.monsterinfo.stand?.(other, sys);
    } else {
      // already standing
      if (other.monsterinfo.aiflags & AIFlags.StandGround) return;
      other.monsterinfo.pausetime = HOLD_FOREVER;
      other.monsterinfo.aiflags |= AIFlags.StandGround | AIFlags.ThirdEye;
      other.monsterinfo.reached_hold_combat = true;
      other.monsterinfo.stand?.(other, sys);
    }
  }

  if (other.movetarget === self) {
    // [Paril-KEX] a holding monster keeps its movetarget, to check it hasn't moved too far from
    // where it guards. 1998 v3.21 always clears target/movetarget.
    if (isV321 || !(self.spawnflags & SPAWNFLAG_POINT_COMBAT_HOLD)) {
      other.target = undefined;
      other.movetarget = null;
    }
    other.goalentity = other.enemy;
    other.monsterinfo.aiflags &= ~AIFlags.CombatPoint;
  }

  if (self.pathtarget) {
    let activator: Entity;
    if (other.enemy?.client) activator = other.enemy;
    else if (other.oldenemy?.client) activator = other.oldenemy;
    else if (other.activator?.client) activator = other.activator;
    else activator = other;
    useTargetsVia(self, self.pathtarget, activator, sys);
  }
}

/** hint_path_touch (rogue/g_rogue_newai.cpp) */
export function hint_path_touch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || other.movetarget !== self) return;

  const next = self.target ? G_PickTarget(self.target, sys) : null;
  if (!next || (self.spawnflags & SPAWNFLAG_HINT_ENDPOINT && !self.target)) {
    other.goalentity = other.enemy;
    other.movetarget = null;
    other.monsterinfo.aiflags &= ~AIFlags.HintPath;
    return;
  }

  other.goalentity = other.movetarget = next;
  const g = next.origin;
  other.ideal_yaw = vectoyaw({ x: g.x - other.origin.x, y: g.y - other.origin.y, z: g.z - other.origin.z }, sys.ruleset === 'v321');

  if (self.wait) {
    other.nextthink = sys.timeSeconds + self.wait;
  }
}

export function registerPathSpawns(registry: SpawnRegistry) {
  registry.register('path_corner', (entity, context) => {
    if (!entity.targetname) {
      context.warn(`path_corner with no targetname`);
      context.free(entity);
      return;
    }
    const sys = context.entities;
    entity.solid = Solid.Trigger;
    entity.touch = registerPathSpawns_touch(sys);
    entity.mins = { x: -8, y: -8, z: -8 };
    entity.maxs = { x: 8, y: 8, z: 8 };
    entity.svflags |= ServerFlags.NoClient;
    sys.linkentity(entity);
  });

  registry.register('point_combat', (entity, context) => {
    const sys = context.entities;
    if (sys.deathmatch) {
      context.free(entity);
      return;
    }
    entity.solid = Solid.Trigger;
    entity.touch = registerPathSpawns_touch2(sys);
    entity.mins = { x: -8, y: -8, z: -16 };
    entity.maxs = { x: 8, y: 8, z: 16 };
    entity.svflags = ServerFlags.NoClient;
    sys.linkentity(entity);
  });

  registry.register('hint_path', (entity, context) => {
    const sys = context.entities;
    if (sys.deathmatch) {
      context.free(entity);
      return;
    }
    if (!entity.targetname && !entity.target) {
      context.warn('hint_path: unlinked');
      context.free(entity);
      return;
    }
    entity.solid = Solid.Trigger;
    entity.touch = registerPathSpawns_touch3(sys);
    entity.mins = { x: -8, y: -8, z: -8 };
    entity.maxs = { x: 8, y: 8, z: 8 };
    entity.svflags |= ServerFlags.NoClient;
    sys.linkentity(entity);
  });
}

// Callbacks entities hold, named so a save can restore them.
const registerPathSpawns_touch = bound('entities/paths:registerPathSpawns_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => path_corner_touch(self, other, sys));
const registerPathSpawns_touch2 = bound('entities/paths:registerPathSpawns_touch2', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => point_combat_touch(self, other, sys));
const registerPathSpawns_touch3 = bound('entities/paths:registerPathSpawns_touch3', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => hint_path_touch(self, other, sys));
