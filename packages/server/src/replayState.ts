import { AmmoType, type ReplayInitialState } from '@quake2ts/shared';
import type { LocalHost } from './localHost.js';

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
    if (state.velocity) {
      player.velocity = {
        x: state.velocity.x,
        y: state.velocity.y,
        z: state.velocity.z,
      };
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
          host.command(targetWeaponCmd);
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
  }

  if (state.movedBrushes && state.movedBrushes.length > 0 && host.map) {
    const byModel = new Map<string, { x: number; y: number; z: number }>();
    for (const b of state.movedBrushes) {
      byModel.set(b.model, b.origin);
    }

    const openedTargets = new Set<string>();
    host.map.game.entities.forEachEntity((ent) => {
      if (!ent.inUse || !ent.model) return;
      const targetOrigin = byModel.get(ent.model);
      if (!targetOrigin) return;
      ent.origin = { x: targetOrigin.x, y: targetOrigin.y, z: targetOrigin.z };
      ent.old_origin = { x: targetOrigin.x, y: targetOrigin.y, z: targetOrigin.z };
      if (ent.moveinfo) {
        // STATE_TOP = 0 in Quake II door/plat moveinfo
        ent.moveinfo.state = 0;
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

  if (state.removedMonsters && state.removedMonsters.length > 0 && host.map) {
    for (const pos of state.removedMonsters) {
      let best: { ent: Parameters<Parameters<typeof host.map.game.entities.forEachEntity>[0]>[0]; dist: number } | null = null;
      host.map.game.entities.forEachEntity((ent) => {
        if (!ent.inUse || !ent.classname?.startsWith('monster_')) return;
        const d = Math.hypot(ent.origin.x - pos.x, ent.origin.y - pos.y, ent.origin.z - pos.z);
        if (d <= 64 && (!best || d < best.dist)) {
          best = { ent, dist: d };
        }
      });
      if (best) {
        const target = (best as { ent: { inUse: boolean; solid: number } }).ent;
        host.map.world.unlink(target as never);
        target.solid = 0;
        target.inUse = false;
      }
    }
  }
}
