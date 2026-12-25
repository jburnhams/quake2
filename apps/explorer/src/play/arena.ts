// Monster deathmatch on a level: its own monsters are left out, the chosen ones are put where the
// level has things to find, they come for the player, and whatever dies comes back. Nothing here is
// React; session.ts ticks it after each game frame.
import type { PlayerClient } from '@quake2ts/game';
import { AmmoType, MASK_MONSTERSOLID, MASK_OPAQUE, WeaponId, type Vec3 } from '@quake2ts/shared';
import { FoundTarget, MulticastType, type Entity } from '@quake2ts/game';
import { applyStartPose, pickOpenYaw, validateStartPosition, type LocalHost, type StartPose } from '@quake2ts/server';
import { MONSTER_KINDS, kindById } from '../labs/monsters/roster';

export const MAX_ENEMIES = 24;
const RESPAWN_SECONDS = 3;
const CORPSE_SECONDS = 10;
/** A new monster waits this long (monster_start_go has run) before it is set on the player. */
const HUNT_AFTER_SECONDS = 0.3;
const MIN_SPAWN_DISTANCE = 320;
/** Monsters are put within this of the player: id's AI chases what it has seen, it does not search a level. */
const MAX_SPAWN_DISTANCE = 1280;
/** A monster out of the player's sight this long is taken away and sent in again. */
const LOST_SECONDS = 8;

export interface ArenaOptions {
  /** How many of each kind (an id of MONSTER_KINDS) are alive at once. */
  readonly enemies: Readonly<Record<string, number>>;
  readonly skill: number;
  /** Start with every weapon and full ammunition, or with the blaster alone. */
  readonly arsenal: boolean;
}

export interface ArenaScore {
  kills: number;
  deaths: number;
  alive: number;
}

/** `"soldier:4,gunner:1"`; unknown kinds and bad counts are left out, the total is capped. */
export function parseEnemies(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  let total = 0;
  for (const part of text.split(',')) {
    const [id, count] = part.split(':');
    const n = Math.min(Math.floor(Number(count)), MAX_ENEMIES - total);
    if (!id || !kindById(id) || out[id] || !(n > 0)) continue;
    out[id] = n;
    total += n;
  }
  return out;
}

export const formatEnemies = (enemies: Readonly<Record<string, number>>): string =>
  MONSTER_KINDS.filter((k) => (enemies[k.id] ?? 0) > 0)
    .map((k) => `${k.id}:${enemies[k.id]}`)
    .join(',');

/** The level's entity lump without its monsters and its exits. */
export function withoutMonsters(raw: string): string {
  return raw.replace(/\{[^{}]*\}/g, (block) =>
    /"classname"\s+"(monster_\w+|misc_insane|target_changelevel)"/.test(block) ? '' : block,
  );
}

/** Where the level puts monsters, pickups, and playable spawns (excludes intermission cameras). */
export function arenaSpots(raw: string): Vec3[] {
  return (raw.match(/\{[^{}]*\}/g) ?? []).flatMap((block) => {
    if (/"classname"\s+"info_player_intermission"/.test(block)) return [];
    if (!/"classname"\s+"(monster_|item_|weapon_|ammo_|info_player_|info_reinforcements_start)/.test(block)) return [];
    const [x, y, z] = /"origin"\s+"([^"]+)"/.exec(block)?.[1]?.trim().split(/\s+/).map(Number) ?? [];
    return [x, y, z].every(Number.isFinite) ? [{ x: x!, y: y!, z: z! }] : [];
  });
}

/** Every weapon, with full ammunition. */
export function armFully(inventory: PlayerClient['inventory']): void {
  for (const weapon of [
    WeaponId.Shotgun,
    WeaponId.SuperShotgun,
    WeaponId.Machinegun,
    WeaponId.Chaingun,
    WeaponId.HandGrenade,
    WeaponId.GrenadeLauncher,
    WeaponId.RocketLauncher,
    WeaponId.HyperBlaster,
    WeaponId.Railgun,
  ])
    inventory.ownedWeapons.add(weapon);
  for (const type of [AmmoType.Shells, AmmoType.Bullets, AmmoType.Grenades, AmmoType.Rockets, AmmoType.Cells, AmmoType.Slugs])
    inventory.ammo.counts[type] = inventory.ammo.caps[type]!;
}

interface Slot {
  readonly classname: string;
  entity: Entity | null;
  born: number;
  /** When the player and it last had a line between them. */
  seen: number;
  /** When its replacement is due, while it has none. */
  due: number;
}

export class Arena {
  readonly score: ArenaScore = { kills: 0, deaths: 0, alive: 0 };
  private readonly slots: Slot[];
  private corpses: { entity: Entity; classname: string; until: number }[] = [];
  private diedAt: number | null = null;

  constructor(
    private readonly host: LocalHost,
    private readonly options: ArenaOptions,
    private readonly spots: readonly Vec3[],
    /** The chosen start, used again after each death; none picks a new one each time. */
    private readonly start: StartPose | null = null,
    private readonly rand: () => number = Math.random,
  ) {
    this.slots = MONSTER_KINDS.flatMap((k) =>
      Array.from({ length: options.enemies[k.id] ?? 0 }, () => ({ classname: k.classname, entity: null, born: 0, seen: 0, due: 0 })),
    );
    this.placePlayer();
    this.arm();
    for (const slot of this.slots) this.fill(slot);
    this.score.alive = this.slots.filter((s) => s.entity).length;
  }

  /** After each game frame. */
  tick(): void {
    const now = this.host.timeSeconds;
    const player = this.host.player;
    if (!player) return;
    const dead = player.health <= 0;
    if (dead && this.diedAt === null) {
      this.diedAt = now;
      this.score.deaths++;
    } else if (this.diedAt !== null && now - this.diedAt >= RESPAWN_SECONDS) {
      this.diedAt = null;
      this.host.map.game.respawn(player);
      this.placePlayer();
      this.arm();
    }

    const { game } = this.host.map;
    for (const slot of this.slots) {
      const e = slot.entity;
      if (!e) {
        if (now >= slot.due) this.fill(slot);
      } else if (!e.inUse || e.health <= 0) {
        this.score.kills++;
        if (e.inUse) this.corpses.push({ entity: e, classname: e.classname, until: now + CORPSE_SECONDS });
        slot.entity = null;
        slot.due = now + RESPAWN_SECONDS;
      } else if (player.health > 0 && now - slot.born >= HUNT_AFTER_SECONDS) {
        if (this.inSight(e, player)) slot.seen = now;
        // smarter monsters search for themselves, so they get longer before being sent in again
        if (now - slot.seen >= LOST_SECONDS * (game.entities.smartMonsters ? 4 : 1)) {
          game.entities.free(e);
          slot.entity = null;
          slot.due = now;
        } else if (!e.enemy) {
          e.enemy = player;
          FoundTarget(e, game.entities);
        }
      }
    }
    this.corpses = this.corpses.filter((c) => {
      if (now < c.until) return true;
      if (c.entity.inUse && c.entity.classname === c.classname && c.entity.health <= 0) game.entities.free(c.entity);
      return false;
    });
    this.score.alive = this.slots.filter((s) => s.entity).length;
  }

  private inSight(monster: Entity, player: Entity): boolean {
    const eye = (e: Entity) => ({ x: e.origin.x, y: e.origin.y, z: e.origin.z + (e.viewheight || 22) });
    return this.host.map.game.trace(eye(player), null, null, eye(monster), player, MASK_OPAQUE).fraction === 1;
  }

  private placePlayer(): void {
    if (this.start) {
      applyStartPose(this.host, this.start);
      return;
    }
    const spot = this.pickSpot(this.slots.flatMap((s) => (s.entity ? [s.entity.origin] : [])));
    if (spot) applyStartPose(this.host, { origin: spot, yaw: pickOpenYaw(this.host.map.world, spot, this.rand) });
  }

  private arm(): void {
    const inventory = this.host.player?.client?.inventory;
    if (this.options.arsenal && inventory) armFully(inventory);
  }

  /**
   * A spot a player fits at, away from `avoid` where one can be found; `near` also asks for one the
   * player could be found from: in their potentially visible set and not across the level.
   */
  private pickSpot(avoid: readonly Vec3[], near?: Entity): Vec3 | null {
    const order = [...this.spots];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(this.rand() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    let close: Vec3 | null = null;
    for (const spot of order) {
      const valid = validateStartPosition(this.host.map.world, spot, this.host.player ?? null);
      if (!valid) continue;
      const far = (a: Vec3) => Math.hypot(a.x - valid.x, a.y - valid.y, a.z - valid.z);
      const reachable = !near || (far(near.origin) <= MAX_SPAWN_DISTANCE && this.host.multicastReaches(MulticastType.Pvs, valid));
      if (reachable && avoid.every((a) => far(a) >= MIN_SPAWN_DISTANCE)) return valid;
      // second best: one that is reachable but close, or any at all
      if (reachable || !close) close = valid;
    }
    return close;
  }

  private fill(slot: Slot): void {
    const player = this.host.player;
    const { game } = this.host.map;
    // a big monster does not fit everywhere a player does
    for (let attempt = 0; attempt < 32; attempt++) {
      // after a while, anywhere on the level: none of the near spots may be wide enough
      const spot = this.pickSpot(player ? [player.origin] : [], attempt < 16 ? player : undefined);
      if (!spot) break;
      const e = this.host.spawn({ classname: slot.classname, origin: `${spot.x} ${spot.y} ${spot.z}`, angle: String(Math.floor(this.rand() * 360)) });
      if (!e) break;
      if (game.trace(e.origin, e.mins, e.maxs, e.origin, e, MASK_MONSTERSOLID).startsolid) {
        game.entities.free(e);
        continue;
      }
      slot.entity = e;
      slot.born = slot.seen = this.host.timeSeconds;
      return;
    }
    slot.due = this.host.timeSeconds + RESPAWN_SECONDS;
  }
}
