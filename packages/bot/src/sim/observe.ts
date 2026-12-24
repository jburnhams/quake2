/**
 * The whole world as a planner sees it, copied out of the game: an Observation does not change
 * when the sim steps on.
 */
import { DeadFlag, MoveType, ServerFlags, Solid, type Entity } from '@quake2ts/game';
import { AmmoType, type Vec3 } from '@quake2ts/shared';
import type { LocalHost } from '@quake2ts/server';

export interface PlayerView {
  origin: Vec3;
  velocity: Vec3;
  /** World view angles. */
  viewAngles: Vec3;
  viewHeight: number;
  mins: Vec3;
  maxs: Vec3;
  onGround: boolean;
  waterLevel: number;
  pmFlags: number;
  pmTime: number;
  health: number;
  dead: boolean;
  armor: { type: string; count: number } | null;
  weapon: string | null;
  weaponState: number;
  gunFrame: number;
  weapons: string[];
  /** Counts by AmmoType name in lower case ("shells", "bullets"...), zero counts left out. */
  ammo: Record<string, number>;
  keys: string[];
  items: string[];
  /** Powerup id and its expiry in level seconds (null while unlimited). */
  powerups: Array<[string, number | null]>;
}

export interface MonsterView {
  id: number;
  classname: string;
  origin: Vec3;
  velocity: Vec3;
  yaw: number;
  mins: Vec3;
  maxs: Vec3;
  health: number;
  alive: boolean;
  /** False while it waits, unspawned, for a trigger. */
  active: boolean;
  /** It has the player as its enemy. */
  hunting: boolean;
}

export interface ItemView {
  id: number;
  classname: string;
  origin: Vec3;
}

export interface ProjectileView {
  id: number;
  classname: string;
  origin: Vec3;
  velocity: Vec3;
  owner: number | null;
}

export interface MoverView {
  id: number;
  classname: string;
  /** Submodel name, "*12". */
  model: string;
  origin: Vec3;
  angles: Vec3;
  velocity: Vec3;
  targetname: string | null;
  target: string | null;
  /** moveinfo.state, when it has one. */
  state: number | null;
}

export interface LevelView {
  map: string;
  time: number;
  killedMonsters: number;
  totalMonsters: number;
  foundSecrets: number;
  totalSecrets: number;
  foundGoals: number;
  totalGoals: number;
  /** Level time the intermission began, 0 for none. */
  intermissionTime: number;
  changeMap: string | null;
  /** The game has asked the server for the next map. */
  exited: boolean;
}

export interface Observation {
  player: PlayerView;
  monsters: MonsterView[];
  items: ItemView[];
  projectiles: ProjectileView[];
  movers: MoverView[];
  level: LevelView;
}

const copy = (v: Vec3): Vec3 => ({ x: v.x, y: v.y, z: v.z });
const ITEM_CLASS = /^(item_|weapon_|ammo_|key_)/;

function observePlayer(p: Entity): PlayerView {
  const client = p.client!;
  const inv = client.inventory;
  const ammo: Record<string, number> = {};
  inv.ammo.counts.forEach((count, type) => {
    if (count) ammo[(AmmoType[type] ?? String(type)).toLowerCase()] = count;
  });
  return {
    origin: copy(p.origin),
    velocity: copy(p.velocity),
    viewAngles: copy(client.v_angle ?? p.angles),
    viewHeight: p.viewheight,
    mins: copy(p.mins),
    maxs: copy(p.maxs),
    onGround: !!p.groundentity,
    waterLevel: p.waterlevel,
    pmFlags: client.pm_flags ?? 0,
    pmTime: client.pm_time ?? 0,
    health: p.health,
    dead: p.deadflag !== DeadFlag.Alive,
    armor: inv.armor ? { type: String(inv.armor.armorType), count: inv.armor.armorCount } : null,
    weapon: inv.currentWeapon ?? null,
    weaponState: client.weaponstate ?? 0,
    gunFrame: client.gun_frame ?? 0,
    weapons: [...inv.ownedWeapons],
    ammo,
    keys: [...inv.keys],
    items: [...inv.items],
    // the inventory keeps milliseconds
    powerups: [...inv.powerups].map(([id, until]) => [String(id), until === null ? null : until / 1000] as [string, number | null]),
  };
}

export function observe(host: LocalHost): Observation {
  const { game, name } = host.map;
  const player = host.player!;
  const monsters: MonsterView[] = [];
  const items: ItemView[] = [];
  const projectiles: ProjectileView[] = [];
  const movers: MoverView[] = [];
  game.entities.forEachEntity((e) => {
    if (!e.inUse || e === player) return;
    const id = e.index;
    const classname = e.classname;
    if (e.svflags & ServerFlags.Monster) {
      monsters.push({
        id,
        classname,
        origin: copy(e.origin),
        velocity: copy(e.velocity),
        yaw: e.angles.y,
        mins: copy(e.mins),
        maxs: copy(e.maxs),
        health: e.health,
        alive: e.deadflag === DeadFlag.Alive && e.health > 0,
        active: e.solid !== Solid.Not,
        hunting: e.enemy === player,
      });
    } else if (e.solid === Solid.Trigger && ITEM_CLASS.test(classname)) {
      items.push({ id, classname, origin: copy(e.origin) });
    } else if (e.model?.startsWith('*') && e.solid === Solid.Bsp) {
      movers.push({
        id,
        classname,
        model: e.model,
        origin: copy(e.origin),
        angles: copy(e.angles),
        velocity: copy(e.velocity),
        targetname: e.targetname ?? null,
        target: e.target ?? null,
        state: e.moveinfo?.state ?? null,
      });
    } else if (e.movetype === MoveType.FlyMissile || /grenade|bfg/.test(classname)) {
      projectiles.push({ id, classname, origin: copy(e.origin), velocity: copy(e.velocity), owner: e.owner?.index ?? null });
    }
  });
  const level = game.entities.level;
  return {
    player: observePlayer(player),
    monsters,
    items,
    projectiles,
    movers,
    level: {
      map: name,
      time: game.entities.timeSeconds,
      killedMonsters: (level as { killed_monsters?: number }).killed_monsters ?? 0,
      totalMonsters: (level as { total_monsters?: number }).total_monsters ?? 0,
      foundSecrets: level.found_secrets ?? 0,
      totalSecrets: level.total_secrets ?? 0,
      foundGoals: level.found_goals ?? 0,
      totalGoals: level.total_goals ?? 0,
      intermissionTime: level.intermissiontime ?? 0,
      changeMap: level.changemap ?? null,
      exited: host.serverCommands.some((c) => c.startsWith('gamemap ')),
    },
  };
}
