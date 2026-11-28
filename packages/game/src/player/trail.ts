/**
 * The player trail (rerelease p_trail.cpp): a two-way list of the last eight places the player
 * stood where it lost sight of the last one, which monsters that lose the player follow.
 *
 * The rerelease keeps the list in the client: `chain` is the next (newer) node and `enemy` the
 * previous (older) one, the head has no chain and the tail no enemy. The nodes are plain edicts
 * (classname player_trail), never linked, so they take edict numbers as soon as the player moves.
 */
import type { Entity } from '../entities/entity.js';
import { MoveType } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { visible } from '../ai/g_ai.js';

const TRAIL_LENGTH = 8;

/** PlayerTrail_Spawn: a new head, or the tail moved to the head once there are eight. */
function PlayerTrail_Spawn(owner: Entity, sys: EntitySystem): Entity {
  const client = owner.client!;
  let len = 0;
  for (let tail = client.trail_tail ?? null; tail; tail = tail.chain) len++;

  let trail: Entity;
  if (len === TRAIL_LENGTH) {
    // unlink the old tail
    trail = client.trail_tail!;
    client.trail_tail = trail.chain;
    client.trail_tail!.enemy = null;
    trail.chain = trail.enemy = null;
  } else {
    // spawn a new head
    trail = sys.spawn();
    trail.classname = 'player_trail';
  }

  // link as new head
  if (client.trail_head) client.trail_head.chain = trail;
  trail.enemy = client.trail_head ?? null;
  client.trail_head = trail;

  // if there's no tail, we become the tail too
  if (!client.trail_tail) client.trail_tail = trail;
  return trail;
}

/** PlayerTrail_Destroy: frees the player's trail (or every trail, with no player). */
export function PlayerTrail_Destroy(player: Entity | null, sys: EntitySystem): void {
  sys.forEachEntity((e) => {
    if (e.classname === 'player_trail' && (!player || e.owner === player)) sys.free(e);
  });
  if (player?.client) {
    player.client.trail_head = player.client.trail_tail = null;
  } else {
    sys.forEachEntity((e) => {
      if (e.client) e.client.trail_head = e.client.trail_tail = null;
    });
  }
}

/** PlayerTrail_Add: drops a node where the player was, once it can no longer see the last one. */
export function PlayerTrail_Add(player: Entity, sys: EntitySystem): void {
  const client = player.client!;
  // if we can still see the head, we don't want a new one.
  if (client.trail_head && visible(player, client.trail_head, sys)) return;
  // don't spawn trails in intermission, if we're dead, if we're noclipping or not on ground yet
  const intermission = (sys.level as { intermissiontime?: number }).intermissiontime;
  if (intermission || player.health <= 0 || player.movetype === MoveType.Noclip || !player.groundentity) return;

  const trail = PlayerTrail_Spawn(player, sys);
  trail.origin = { ...player.old_origin };
  trail.timestamp = sys.timeSeconds;
  trail.owner = player;
}

/**
 * PlayerTrail_Pick: for a monster hunting a player, the first node dropped since it last looked
 * that it can see, or (next) the node after the one it is closest to.
 */
export function PlayerTrail_Pick(self: Entity, next: boolean, sys: EntitySystem): Entity | null {
  // not player or doesn't have a trail yet
  const head = self.enemy?.client?.trail_head;
  if (!head) return null;

  // find which marker head that was dropped while we were searching for this enemy
  let marker: Entity | null = head;
  for (; marker; marker = marker.enemy) {
    if (marker.timestamp <= self.monsterinfo.trail_time) continue;
    break;
  }

  if (next) {
    // find the marker we're closest to
    let closestDist = Infinity;
    let closest: Entity | null = null;
    for (let m2 = marker; m2; m2 = m2.enemy) {
      const dx = m2.origin.x - self.origin.x;
      const dy = m2.origin.y - self.origin.y;
      const dz = m2.origin.z - self.origin.z;
      const len = Math.fround(Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy)) + Math.fround(dz * dz));
      if (len < closestDist) {
        closestDist = len;
        closest = m2;
      }
    }
    // should never happen
    if (!closest) return null;
    // use the next one from the closest one
    return closest.chain;
  }
  // from that marker, find the first one we can see
  for (; marker && !visible(self, marker, sys); marker = marker.enemy) continue;
  return marker;
}
