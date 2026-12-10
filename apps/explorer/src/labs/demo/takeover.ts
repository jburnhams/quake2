import { AmmoType, WeaponId, type Vec3 } from '@quake2ts/shared';
import { ArmorType } from '@quake2ts/game';
import { applyStartPose, validateStartPosition, type LocalHost } from '@quake2ts/server';
import { viewAt, type DemoTimeline } from './timeline';

export type Vec3Like = Vec3;

export interface MovedMonster {
  readonly spawnOrigin: Vec3Like;
  readonly origin: Vec3Like;
  readonly yaw: number;
}

export interface MovedBrush {
  readonly model: string;
  readonly origin: Vec3Like;
}

/**
 * Snapshot of everything a `.dm2` recording knows at a playhead moment, used by
 * "Play from here" to hand control to the player with the recorded player's gear,
 * vitals, momentum, and best-effort world entity state.
 */
export interface DemoTakeoverState {
  readonly origin: Vec3Like;
  readonly angles: Vec3Like;
  readonly velocity: Vec3Like;
  readonly health: number;
  readonly armor: number;
  readonly armorType: ArmorType;
  readonly currentWeapon: WeaponId;
  readonly ownedWeapons: readonly WeaponId[];
  readonly ammoByType: readonly [AmmoType, number][];
  readonly removedItems: readonly Vec3Like[];
  readonly deadMonsters: readonly Vec3Like[];
  readonly movedMonsters: readonly MovedMonster[];
  readonly movedBrushes: readonly MovedBrush[];
}

const VIEWMODEL_TO_WEAPON: readonly [RegExp, WeaponId, AmmoType | null][] = [
  [/v_shotg2/i, WeaponId.SuperShotgun, AmmoType.Shells],
  [/v_shotg/i, WeaponId.Shotgun, AmmoType.Shells],
  [/v_machn/i, WeaponId.Machinegun, AmmoType.Bullets],
  [/v_chain/i, WeaponId.Chaingun, AmmoType.Bullets],
  [/v_launch/i, WeaponId.GrenadeLauncher, AmmoType.Grenades],
  [/v_handgr/i, WeaponId.HandGrenade, AmmoType.Grenades],
  [/v_rocket/i, WeaponId.RocketLauncher, AmmoType.Rockets],
  [/v_hyperb/i, WeaponId.HyperBlaster, AmmoType.Cells],
  [/v_rail/i, WeaponId.Railgun, AmmoType.Slugs],
  [/v_bfg/i, WeaponId.BFG10K, AmmoType.Cells],
  [/v_ripper/i, WeaponId.IonRipper, AmmoType.Cells],
  [/v_boomer/i, WeaponId.Phalanx, AmmoType.MagSlugs],
  [/v_etfrifle/i, WeaponId.EtfRifle, AmmoType.Flechettes],
  [/v_plasma/i, WeaponId.PlasmaBeam, AmmoType.Cells],
  [/v_prox/i, WeaponId.ProxLauncher, AmmoType.Prox],
  [/v_disint/i, WeaponId.Disruptor, AmmoType.Disruptor],
  [/v_chainf/i, WeaponId.ChainFist, null],
  [/v_blast/i, WeaponId.Blaster, null],
];

const EF_GIB = 0x00000008;

function weaponFromViewmodel(model: string | undefined): { weapon: WeaponId; ammo: AmmoType | null } | null {
  if (!model) return null;
  for (const [re, weapon, ammo] of VIEWMODEL_TO_WEAPON) {
    if (re.test(model)) return { weapon, ammo };
  }
  return null;
}

function distSq(
  a: { readonly x: number; readonly y: number; readonly z: number },
  b: { readonly x: number; readonly y: number; readonly z: number },
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Extracts player vitals, weapons, ammo, momentum, and best-effort world entity deltas
 * from `demo` up through `timeSeconds`.
 */
export function captureDemoTakeover(demo: DemoTimeline, timeSeconds: number): DemoTakeoverState {
  const view = viewAt(demo, timeSeconds);
  const upTo = Math.min(view.frame, demo.frames.length - 1);

  const ownedWeapons = new Set<WeaponId>([WeaponId.Blaster]);
  const ammoByType = new Map<AmmoType, number>();
  let currentWeapon: WeaponId = WeaponId.Blaster;

  // Track entity history up to the playhead for best-effort world sync.
  const seenItems = new Map<number, { origin: Vec3Like; lastFrame: number; nearPlayerOnLast: boolean }>();
  const seenMonsters = new Map<number, { spawnOrigin: Vec3Like; origin: Vec3Like; yaw: number; dead: boolean }>();

  for (let i = 0; i <= upTo; i++) {
    const f = demo.frames[i]!;
    const gunModel = f.player.gun_index > 0 ? demo.modelName(f.player.gun_index) : undefined;
    const mapped = weaponFromViewmodel(gunModel);
    if (mapped) {
      ownedWeapons.add(mapped.weapon);
      if (mapped.ammo !== null) {
        const ammoVal = f.player.stats[3] ?? 0; // STAT_AMMO
        if (ammoVal >= 0) ammoByType.set(mapped.ammo, ammoVal);
      }
      if (i === upTo) currentWeapon = mapped.weapon;
    }

    const pOrigin = f.player.origin;
    for (const [num, ent] of f.entities) {
      const mname = demo.modelName(ent.modelindex);
      if (!mname) continue;
      if (mname.startsWith('models/items/') || mname.startsWith('models/weapons/g_')) {
        const near = distSq(ent.origin, pOrigin) < 320 * 320;
        const prev = seenItems.get(num);
        if (!prev) {
          seenItems.set(num, { origin: { ...ent.origin }, lastFrame: i, nearPlayerOnLast: near });
        } else {
          prev.lastFrame = i;
          prev.nearPlayerOnLast = near;
        }
      } else if (mname.startsWith('models/monsters/')) {
        const isDead = ent.solid === 0 || (ent.effects & EF_GIB) !== 0;
        const prev = seenMonsters.get(num);
        if (!prev) {
          seenMonsters.set(num, {
            spawnOrigin: { ...ent.origin },
            origin: { ...ent.origin },
            yaw: ent.angles.y,
            dead: isDead,
          });
        } else {
          prev.origin = { ...ent.origin };
          prev.yaw = ent.angles.y;
          if (isDead) prev.dead = true;
        }
      }
    }
  }

  // Final weapon check from interpolated view
  const finalWeapon = weaponFromViewmodel(view.weapon?.model);
  if (finalWeapon) {
    currentWeapon = finalWeapon.weapon;
    ownedWeapons.add(finalWeapon.weapon);
    if (finalWeapon.ammo !== null && view.ammo >= 0) {
      ammoByType.set(finalWeapon.ammo, view.ammo);
    }
  }

  const removedItems: Vec3Like[] = [];
  for (const info of seenItems.values()) {
    if (info.lastFrame < upTo && info.nearPlayerOnLast) {
      removedItems.push(info.origin);
    }
  }

  const deadMonsters: Vec3Like[] = [];
  const movedMonsters: MovedMonster[] = [];
  for (const m of seenMonsters.values()) {
    if (m.dead) {
      deadMonsters.push(m.spawnOrigin);
    } else if (distSq(m.spawnOrigin, m.origin) > 8 * 8) {
      movedMonsters.push({ spawnOrigin: m.spawnOrigin, origin: m.origin, yaw: m.yaw });
    }
  }

  const movedBrushes: MovedBrush[] = [];
  const curFrame = demo.frames[upTo];
  if (curFrame) {
    for (const ent of curFrame.entities.values()) {
      const mname = demo.modelName(ent.modelindex);
      if (mname && mname.startsWith('*')) {
        if (Math.abs(ent.origin.x) + Math.abs(ent.origin.y) + Math.abs(ent.origin.z) > 1) {
          movedBrushes.push({ model: mname, origin: { ...ent.origin } });
        }
      }
    }
  }

  // Infer velocity from frame delta if player.velocity is zero (e.g. protocol 25)
  const rawVel = curFrame?.player.velocity ?? { x: 0, y: 0, z: 0 };
  let velocity: Vec3Like = { ...rawVel };
  if (Math.abs(rawVel.x) + Math.abs(rawVel.y) + Math.abs(rawVel.z) < 0.01 && upTo > 0) {
    const prev = demo.frames[upTo - 1]!;
    const dt = Math.max(0.05, curFrame!.time - prev.time);
    velocity = {
      x: (curFrame!.player.origin.x - prev.player.origin.x) / dt,
      y: (curFrame!.player.origin.y - prev.player.origin.y) / dt,
      z: (curFrame!.player.origin.z - prev.player.origin.z) / dt,
    };
  }

  const armor = Math.max(0, Math.round(view.armor));
  const armorType: ArmorType =
    armor > 100 ? ArmorType.BODY : armor > 50 ? ArmorType.COMBAT : ArmorType.JACKET;

  return {
    origin: { ...view.origin },
    angles: { ...view.angles },
    velocity,
    health: Math.max(1, Math.round(view.health || 100)),
    armor,
    armorType,
    currentWeapon,
    ownedWeapons: [...ownedWeapons],
    ammoByType: [...ammoByType.entries()],
    removedItems,
    deadMonsters,
    movedMonsters,
    movedBrushes,
  };
}

/**
 * Applies a captured `DemoTakeoverState` onto a freshly-loaded `LocalHost` map.
 */
export function applyDemoTakeover(host: LocalHost, takeover: DemoTakeoverState): void {
  const player = host.player;
  const client = player?.client;
  if (!player || !client) return;

  // 1. Place player at validated origin, facing yaw, and momentum
  const validOrigin = validateStartPosition(host.map.world, takeover.origin, player);
  applyStartPose(host, { origin: validOrigin ?? takeover.origin, yaw: takeover.angles.y });
  player.velocity = { ...takeover.velocity };

  // 2. Apply vitals, armor, weapons, and ammo
  player.health = takeover.health;
  if (takeover.health > player.max_health) {
    player.max_health = takeover.health;
  }
  const inv = client.inventory;
  for (const w of takeover.ownedWeapons) {
    inv.ownedWeapons.add(w);
  }
  for (const [ammoType, count] of takeover.ammoByType) {
    if (ammoType >= 0 && ammoType < inv.ammo.counts.length) {
      inv.ammo.counts[ammoType] = Math.max(inv.ammo.counts[ammoType] ?? 0, count);
    }
  }
  if (inv.ownedWeapons.has(takeover.currentWeapon)) {
    inv.currentWeapon = takeover.currentWeapon;
  }
  if (takeover.armor > 0) {
    inv.armor = { armorType: takeover.armorType, armorCount: takeover.armor };
  }

  // 3. Best-effort world entity sync (collected items, dead/moved monsters, moved doors)
  const entities = host.map.game.entities;
  const toFree: typeof player[] = [];
  entities.forEachEntity((ent) => {
    if (!ent.inUse || ent === player) return;
    const cn = ent.classname ?? '';
    if (cn.startsWith('item_') || cn.startsWith('ammo_') || cn.startsWith('weapon_')) {
      for (const pos of takeover.removedItems) {
        if (distSq(ent.origin, pos) < 48 * 48) {
          toFree.push(ent);
          return;
        }
      }
    } else if (cn.startsWith('monster_')) {
      for (const pos of takeover.deadMonsters) {
        if (distSq(ent.origin, pos) < 64 * 64) {
          toFree.push(ent);
          return;
        }
      }
      for (const moved of takeover.movedMonsters) {
        if (distSq(ent.origin, moved.spawnOrigin) < 64 * 64) {
          ent.origin = { ...moved.origin };
          ent.angles = { x: ent.angles.x, y: moved.yaw, z: ent.angles.z };
          host.map.world.link(ent);
          return;
        }
      }
    } else if (ent.model && ent.model.startsWith('*')) {
      for (const b of takeover.movedBrushes) {
        if (b.model === ent.model) {
          ent.origin = { ...b.origin };
          host.map.world.link(ent);
          return;
        }
      }
    }
  });
  for (const ent of toFree) {
    entities.free(ent);
  }
}
