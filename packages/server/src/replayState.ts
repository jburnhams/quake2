import { AmmoType, PowerupId, type ReplayInitialState, type ReplayMovedBrush } from '@quake2ts/shared';
import { angleMoveCalc, doorHitBottom, doorHitTop, EntityFlags, moveCalc, restoreActiveWeapon, trainWait, type Entity, type EntitySystem } from '@quake2ts/game';
import type { LocalHost } from './localHost.js';

const TRAIN_START_ON = 1;
const TRAIN_FIX_OFFSET = 16;
const TRAIN_USE_ORIGIN = 32;
const PATH_CORNER_TELEPORT = 1;

function cornerDest(self: Entity, corner: Entity): { x: number; y: number; z: number } {
  if (self.spawnflags & TRAIN_USE_ORIGIN) return { ...corner.origin };
  let dest = {
    x: corner.origin.x - self.mins.x,
    y: corner.origin.y - self.mins.y,
    z: corner.origin.z - self.mins.z,
  };
  if (self.spawnflags & TRAIN_FIX_OFFSET) {
    dest = { x: dest.x - 1, y: dest.y - 1, z: dest.z - 1 };
  }
  return dest;
}

function pickTarget(targetName: string | undefined | null, sys: EntitySystem): Entity | null {
  if (!targetName) return null;
  const choices: Entity[] = [];
  sys.forEachEntity((ent) => {
    if (choices.length < 8 && ent.targetname === targetName) choices.push(ent);
  });
  if (choices.length === 0) return null;
  return choices[sys.rng.irandom(choices.length)]!;
}

const AMMO_NAME_TO_TYPE: Record<string, AmmoType> = {
  bullets: AmmoType.Bullets,
  shells: AmmoType.Shells,
  cells: AmmoType.Cells,
  grenades: AmmoType.Grenades,
  rockets: AmmoType.Rockets,
  slugs: AmmoType.Slugs,
  magslugs: AmmoType.MagSlugs,
  flechettes: AmmoType.Flechettes,
  prox: AmmoType.Prox,
  disruptor: AmmoType.Disruptor,
};

/**
 * Applies known mid-level world & player state (initial velocity, starting weapon/vitals,
 * and already-open doors/plats/movers derived from `.dm2` frame 0) to `LocalHost`
 * immediately before tick 0 of a `.q2rep` replay.
 */
export function applyReplayInitialState(host: LocalHost, state: ReplayInitialState): void {
  const player = host.player;
  if (player) {
    if (state.delta_angles && player.client) {
      player.client.delta_angles = { ...state.delta_angles };
    }
    if (state.velocity) {
      player.velocity = {
        x: state.velocity.x,
        y: state.velocity.y,
        z: state.velocity.z,
      };
    }
    if (state.hand !== undefined) {
      if (!Number.isInteger(state.hand) || state.hand < 0 || state.hand > 2) throw new Error(`Invalid hand preference: ${state.hand}`);
      if (player.client?.pers) (player.client.pers as { hand?: number }).hand = state.hand;
    }
    if (typeof state.maxHealth === 'number' && state.maxHealth > 0) {
      player.max_health = state.maxHealth;
      if (player.client?.pers) (player.client.pers as { max_health?: number }).max_health = state.maxHealth;
    }
    if (typeof state.health === 'number' && state.health > 0) {
      player.health = state.health;
    }
    if (typeof state.armor === 'number' && state.armor > 0) {
      const armorGive =
        state.armorType === 'body'
          ? 'body armor'
          : state.armorType === 'combat'
            ? 'combat armor'
            : 'jacket armor';
      try {
        host.command(`give ${armorGive}`);
        if (player.client?.inventory.armor) {
          player.client.inventory.armor.armorCount = state.armor;
        }
      } catch {
        // ignore if armor command unavailable
      }
    }
    if (state.giveItems && state.giveItems.length > 0) {
      for (const item of state.giveItems) {
        try {
          host.command(`give ${item}`);
        } catch {
          // ignore unknown item name for current mod
        }
      }
    }
    const targetWeaponCmd = state.weaponCmd ?? (state.giveItems && state.giveItems.length > 0 ? 'use blaster' : undefined);
    if (targetWeaponCmd) {
      const weaponName = targetWeaponCmd.replace(/^use\s+/i, '').trim();
      if (weaponName) {
        try {
          if (state.weaponCmd) host.command(`give ${weaponName}`);
          if (!restoreActiveWeapon(player, weaponName, host.map!.game.entities)) host.command(targetWeaponCmd);
        } catch {
          // ignore if weapon name isn't recognized by current mod
        }
      }
    }
    // Restore exact ammo counts AFTER all weapon grants so Pickup_Weapon does not inflate them.
    if (state.ammo && player.client?.inventory.ammo) {
      const invAmmo = player.client.inventory.ammo;
      for (const [name, count] of Object.entries(state.ammo)) {
        const ammoType = AMMO_NAME_TO_TYPE[name.toLowerCase()];
        if (ammoType !== undefined && Number.isFinite(count) && count >= 0) {
          const cap = invAmmo.caps[ammoType] ?? count;
          invAmmo.counts[ammoType] = Math.min(cap, Math.round(count));
        }
      }
    }
    if (state.powerArmor === 'shield' || state.powerArmor === 'screen') {
      try {
        host.command(state.powerArmor === 'shield' ? 'give power shield' : 'give power screen');
        player.flags |= EntityFlags.PowerArmor;
      } catch {
        // ignore if power armor command unavailable
      }
    }
    const applyPowerupTimer = (
      sec: number | undefined,
      field: 'quad_time' | 'invincible_time' | 'enviro_time' | 'breather_time',
      powerupId: PowerupId,
    ): void => {
      if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0 || !player.client || !host.map) return;
      if (sec === 0) {
        player.client[field] = 0;
        player.client.inventory.powerups.delete(powerupId);
        return;
      }
      const sys = host.map.game.entities;
      const until = Math.round((sys.timeSeconds + Math.round(sec * 10) * 0.1) * 10) / 10;
      player.client[field] = until;
      player.client.inventory.powerups.set(powerupId, Math.round(until * 1000));
    };
    applyPowerupTimer(state.quadSec, 'quad_time', PowerupId.QuadDamage);
    applyPowerupTimer(state.invulnSec, 'invincible_time', PowerupId.Invulnerability);
    applyPowerupTimer(state.enviroSec, 'enviro_time', PowerupId.EnviroSuit);
    applyPowerupTimer(state.breatherSec, 'breather_time', PowerupId.Rebreather);
    if (state.machinegun_shots !== undefined) {
      if (!Number.isInteger(state.machinegun_shots) || state.machinegun_shots < 0 || state.machinegun_shots > 9) {
        throw new Error(`Invalid machinegun_shots: ${state.machinegun_shots}`);
      }
      if (player.client) player.client.machinegun_shots = state.machinegun_shots;
    }
  }

  if (typeof state.serverflags === 'number' && host.map) {
    host.map.game.entities.crossLevelFlags = state.serverflags;
  }

  if (state.removedBrushes && state.removedBrushes.length > 0 && host.map) {
    const removedSet = new Set(state.removedBrushes);
    const toRemove: Entity[] = [];
    host.map.game.entities.forEachEntity((ent) => {
      if (ent.inUse && ent.model && removedSet.has(ent.model)) toRemove.push(ent);
    });
    for (const ent of toRemove) {
      host.map.game.entities.freeImmediate(ent);
    }
  }

  const preRestoreMonsterOrigins = new Map<Entity, { x: number; y: number; z: number }>();
  if (state.removedMonsters && state.removedMonsters.length > 0 && host.map) {
    host.map.game.entities.forEachEntity((ent) => {
      if (ent.inUse && ent.classname?.startsWith('monster_')) {
        preRestoreMonsterOrigins.set(ent, { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z });
      }
    });
  }

  if (state.movedBrushes && state.movedBrushes.length > 0 && host.map) {
    const byModel = new Map<string, ReplayMovedBrush>();
    for (const b of state.movedBrushes) {
      byModel.set(b.model, b);
    }

    const hasMotion = (v: { x: number; y: number; z: number } | undefined): v is { x: number; y: number; z: number } =>
      !!v && (v.x !== 0 || v.y !== 0 || v.z !== 0);

    const openedTargets = new Set<string>();
    host.map.game.entities.forEachEntity((ent) => {
      if (!ent.inUse || !ent.model) return;
      const targetOriginAndMotion = byModel.get(ent.model);
      if (!targetOriginAndMotion) return;
      const targetOrigin = targetOriginAndMotion.origin;
      ent.origin = { x: targetOrigin.x, y: targetOrigin.y, z: targetOrigin.z };
      ent.old_origin = { x: targetOrigin.x, y: targetOrigin.y, z: targetOrigin.z };
      if (targetOriginAndMotion.angles) ent.angles = { ...targetOriginAndMotion.angles };
      if (targetOriginAndMotion.velocity !== undefined) ent.velocity = { ...targetOriginAndMotion.velocity };
      if (targetOriginAndMotion.angularVelocity !== undefined) ent.avelocity = { ...targetOriginAndMotion.angularVelocity };
      const movingUp = (
        current: { x: number; y: number; z: number },
        dest: { x: number; y: number; z: number } | undefined,
        motion: { x: number; y: number; z: number },
      ): boolean => !dest || (dest.x - current.x) * motion.x + (dest.y - current.y) * motion.y + (dest.z - current.z) * motion.z >= 0;
      const isLinearDoor = ent.classname === 'func_door' || ent.classname === 'func_water';
      const linearMotion = hasMotion(targetOriginAndMotion.velocity) ? targetOriginAndMotion.velocity : undefined;
      const angularMotion = hasMotion(targetOriginAndMotion.angularVelocity) ? targetOriginAndMotion.angularVelocity : undefined;
      if (linearMotion && isLinearDoor && ent.moveinfo?.end_origin && ent.moveinfo.start_origin) {
        const up = movingUp(ent.origin, ent.moveinfo.end_origin, linearMotion);
        ent.moveinfo.state = up ? 2 : 3;
        const sys = host.map!.game.entities;
        const previous = sys.currentEntity;
        try {
          sys.currentEntity = ent.teammaster ?? ent;
          moveCalc(ent, up ? ent.moveinfo.end_origin! : ent.moveinfo.start_origin!, (entity) => up ? doorHitTop(entity, sys) : doorHitBottom(entity, sys), sys);
        } finally {
          sys.currentEntity = previous;
        }
      } else if (linearMotion && ent.classname === 'func_train' && ent.moveinfo) {
        const sys = host.map!.game.entities;
        const start = ent.target_ent ?? (ent.target ? pickTarget(ent.target, sys) : null);
        const vlen = Math.hypot(linearMotion.x, linearMotion.y, linearMotion.z);
        let bestB: Entity | null = null;
        let bestDist = 1e30;
        let bestAlign = -1;
        const considerEdge = (cornerA: Entity, cornerB: Entity): boolean => {
          const destA = cornerDest(ent, cornerA);
          const destB = cornerDest(ent, cornerB);
          const segX = destB.x - destA.x;
          const segY = destB.y - destA.y;
          const segZ = destB.z - destA.z;
          const segLen2 = segX * segX + segY * segY + segZ * segZ;
          const dot = segX * linearMotion.x + segY * linearMotion.y + segZ * linearMotion.z;
          if (segLen2 > 1e-4 && dot > 0) {
            const relX = ent.origin.x - destA.x;
            const relY = ent.origin.y - destA.y;
            const relZ = ent.origin.z - destA.z;
            const t = Math.max(0, Math.min(1, (relX * segX + relY * segY + relZ * segZ) / segLen2));
            const cpX = destA.x + t * segX;
            const cpY = destA.y + t * segY;
            const cpZ = destA.z + t * segZ;
            const dist = Math.hypot(ent.origin.x - cpX, ent.origin.y - cpY, ent.origin.z - cpZ);
            const align = dot / (Math.sqrt(segLen2) * vlen);
            if (dist < bestDist - 1e-4 || (Math.abs(dist - bestDist) <= 1e-4 && align > bestAlign)) {
              bestDist = dist;
              bestAlign = align;
              return true;
            }
          }
          return false;
        };
        // Include the active segment ending at target_ent (handles open A -> B -> C paths where target_ent = B).
        if (ent.target_ent?.targetname && !(ent.target_ent.spawnflags & PATH_CORNER_TELEPORT)) {
          let prevCorner: Entity | null = null;
          sys.forEachEntity((cand) => {
            if (!prevCorner && cand.inUse && cand.classname === 'path_corner' && cand.target === ent.target_ent!.targetname) {
              prevCorner = cand;
            }
          });
          if (prevCorner && considerEdge(prevCorner, ent.target_ent)) {
            bestB = ent.target_ent;
          }
        }
        const visited = new Set<Entity>();
        let cornerA: Entity | null = start;
        while (cornerA && visited.size < 64 && !visited.has(cornerA)) {
          visited.add(cornerA);
          if (!cornerA.target) break;
          const cornerB = pickTarget(cornerA.target, sys);
          if (!cornerB) break;
          if (cornerB.spawnflags & PATH_CORNER_TELEPORT) {
            cornerA = cornerB;
            continue;
          }
          if (considerEdge(cornerA, cornerB)) {
            bestB = cornerB;
          }
          cornerA = cornerB;
        }
        if (bestB) {
          const destB = cornerDest(ent, bestB);
          ent.target_ent = bestB;
          ent.target = bestB.target;
          ent.moveinfo.wait = bestB.wait ?? 0;
          ent.moveinfo.state = 0;
          ent.moveinfo.start_origin = { ...ent.origin };
          ent.moveinfo.end_origin = { ...destB };
          ent.spawnflags |= TRAIN_START_ON;
          const previous = sys.currentEntity;
          try {
            sys.currentEntity = ent.teammaster ?? ent;
            moveCalc(ent, destB, (entity) => trainWait(entity, sys), sys);
          } finally {
            sys.currentEntity = previous;
          }
        }
      } else if (angularMotion && ent.classname === 'func_rotating') {
        // A continuous rotor does not have a door destination. Its native
        // angular speed comes from its configured movedir and speed, not from
        // differentiating successive compressed angle snapshots.
        if (ent.movedir.x || ent.movedir.y || ent.movedir.z) {
          ent.avelocity = {
            x: ent.movedir.x * ent.speed,
            y: ent.movedir.y * ent.speed,
            z: ent.movedir.z * ent.speed,
          };
        }
      } else if (angularMotion && ent.classname === 'func_door_rotating' && ent.moveinfo) {
        const up = movingUp(ent.angles, ent.moveinfo.end_angles, angularMotion);
        ent.moveinfo.state = up ? 2 : 3;
        const sys = host.map!.game.entities;
        const previous = sys.currentEntity;
        try {
          sys.currentEntity = ent.teammaster ?? ent;
          angleMoveCalc(ent, (entity) => up ? doorHitTop(entity, sys) : doorHitBottom(entity, sys), sys);
        } finally {
          sys.currentEntity = previous;
        }
      } else if (ent.moveinfo) {
        if (ent.classname === 'func_door_rotating') {
          const at = (a: { x: number; y: number; z: number } | undefined, b: { x: number; y: number; z: number } | undefined): boolean =>
            !!a && !!b && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) < 0.01;
          const atEnd = at(ent.moveinfo.end_angles, ent.angles);
          const atStart = at(ent.moveinfo.start_angles, ent.angles);
          if (atEnd && !atStart) ent.moveinfo.state = 0;
          else if (atStart && !atEnd) ent.moveinfo.state = 1;
        } else {
          // Native restore uses memcmp on linear endpoints, not an epsilon. Do not
          // turn a close-but-displaced brush into STATE_TOP, and do not overwrite
          // STATE_UP/STATE_DOWN when its missing motion is not observable.
          const at = (a: { x: number; y: number; z: number } | undefined, b: { x: number; y: number; z: number } | undefined): boolean =>
            !!a && !!b && Object.is(Math.fround(a.x), Math.fround(b.x))
              && Object.is(Math.fround(a.y), Math.fround(b.y))
              && Object.is(Math.fround(a.z), Math.fround(b.z));
          const atEnd = at(ent.moveinfo.end_origin, ent.origin);
          const atStart = at(ent.moveinfo.start_origin, ent.origin);
          const canInfer = ent.moveinfo.state === undefined || ent.moveinfo.state === 0 || ent.moveinfo.state === 1;
          const isPlat = ent.classname === 'func_plat';
          if (canInfer && atEnd && !atStart) ent.moveinfo.state = isPlat ? 1 : 0;
          else if (canInfer && atStart && !atEnd) ent.moveinfo.state = isPlat ? 0 : 1;
        }
      }
      if (ent.target) {
        openedTargets.add(ent.target);
      }
      host.map!.world.link(ent);
    });

    // Open any func_areaportal linked to a displaced door so sound/PVS isn't blocked.
    if (openedTargets.size > 0) {
      host.map.game.entities.forEachEntity((ent) => {
        if (!ent.inUse || ent.classname !== 'func_areaportal') return;
        if (!ent.targetname || !openedTargets.has(ent.targetname)) return;
        const portalNum = (ent as { style?: number; portalnum?: number }).style || (ent as { portalnum?: number }).portalnum || 0;
        if (portalNum > 0) {
          host.map!.game.entities.engine.setAreaPortalState?.(portalNum, true);
        }
      });
    }
  }

  // Remove monsters matched against their pre-restore spawn positions before
  // applying initialActors, so a living actor relocated near a cleared monster's
  // spawn spot is never removed in its place.
  const removedMonsterIds = new Set<number>();
  if (state.removedMonsters && state.removedMonsters.length > 0 && host.map) {
    for (const pos of state.removedMonsters) {
      let best: { ent: Entity; dist: number } | null = null;
      for (const [ent, origin] of preRestoreMonsterOrigins) {
        if (!ent.inUse) continue;
        const d = Math.hypot(origin.x - pos.x, origin.y - pos.y, origin.z - pos.z);
        if (d <= 64 && (!best || d < best.dist)) {
          best = { ent, dist: d };
        }
      }
      if (best) {
        removedMonsterIds.add(best.ent.index);
        host.map.world.unlink(best.ent as never);
        best.ent.solid = 0;
        best.ent.inUse = false;
      }
    }
  }

  if (state.initialActors?.length && host.map) {
    for (const actor of state.initialActors) {
      if (!Number.isInteger(actor.id) || actor.id <= 0 || !Number.isFinite(actor.origin.x) || !Number.isFinite(actor.origin.y) || !Number.isFinite(actor.origin.z)) {
        throw new Error(`Invalid actor restore for entity ${actor.id}`);
      }
      if (removedMonsterIds.has(actor.id)) {
        throw new Error(`Actor ${actor.id} conflicts with removedMonsters while restoring the replay anchor`);
      }
      let restored = false;
      host.map.game.entities.forEachEntity((ent) => {
        if (!ent.inUse || ent.index !== actor.id) return;
        // Pose and transmitted animation are observed; health, AI goals and
        // timer history which the snapshot cannot establish remain untouched.
        ent.origin = { ...actor.origin };
        ent.old_origin = { ...actor.origin };
        if (actor.frame !== undefined) {
          if (!Number.isInteger(actor.frame) || actor.frame < 0) throw new Error(`Invalid actor frame for entity ${actor.id}`);
          ent.frame = actor.frame;
        }
        if (actor.angles) ent.angles = { ...actor.angles };
        if (actor.velocity) {
          if (![actor.velocity.x, actor.velocity.y, actor.velocity.z].every(Number.isFinite)) {
            throw new Error(`Invalid actor velocity for entity ${actor.id}`);
          }
          ent.velocity = { ...actor.velocity };
        }
        host.map!.world.link(ent);
        restored = true;
      });
      if (!restored) throw new Error(`Actor ${actor.id} was not found while restoring the replay anchor`);
    }
  }
}
