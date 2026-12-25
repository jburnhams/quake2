/**
 * A deathmatch opponent. It plays through usercmds as a person does, and knows only what one
 * would: the other player when seen, their shots when near enough to hear, and being hurt. Three
 * layers, each at its own rate: where to go (about once a second, over the level's movement map),
 * how to move in a fight (a few times a second, trying moves until its budget is spent) and aiming
 * and firing (every usercmd). Its skills are the monsters' (game/src/ai/traits.ts). It draws no
 * random numbers, so the same game plays the same way.
 */
import {
  DeadFlag,
  NAV_JUMP,
  Solid,
  WeaponStateEnum,
  chanceOf,
  factor,
  parseMonsterSkills,
  traitsFor,
  type Entity,
  type MonsterTraits,
  type NavGraph,
  type NavStep,
} from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { BUTTON_ATTACK } from '../sim/usercmd.js';
import { AmmoType, MASK_OPAQUE, MASK_PLAYERSOLID, WeaponId, type UserCommand, type Vec3 } from '@quake2ts/shared';

/** What a player can do: jump a ledge, and drop from a fair height. */
const LEAP = { up: 40, down: 192 };
const SIGHT_RANGE = 2000;
const HEARING_RANGE = 1200;
const RUN = 300;

// best first at each range; [weapon, ammo, per shot, console name, bolt speed (0: instant), nearest, farthest]
const WEAPONS: readonly (readonly [WeaponId, AmmoType | null, number, string, number, number, number])[] = [
  [WeaponId.Railgun, AmmoType.Slugs, 1, 'railgun', 0, 300, 4000],
  [WeaponId.RocketLauncher, AmmoType.Rockets, 1, 'rocket launcher', 650, 160, 1500],
  [WeaponId.SuperShotgun, AmmoType.Shells, 2, 'super shotgun', 0, 0, 400],
  [WeaponId.Chaingun, AmmoType.Bullets, 1, 'chaingun', 0, 0, 900],
  [WeaponId.HyperBlaster, AmmoType.Cells, 1, 'hyperblaster', 1000, 0, 800],
  [WeaponId.Machinegun, AmmoType.Bullets, 1, 'machinegun', 0, 0, 1200],
  [WeaponId.Shotgun, AmmoType.Shells, 1, 'shotgun', 0, 0, 800],
  [WeaponId.Blaster, null, 0, 'blaster', 1000, 0, 4000],
];

type Move = readonly [forward: number, side: number, jump: boolean];
/** In the order tried: a small budget gets only the first few. */
const MOVES: readonly Move[] = [
  [0, 1, false],
  [0, -1, false],
  [1, 0, false],
  [-1, 0, false],
  [1, 1, false],
  [1, -1, false],
  [-1, 1, false],
  [-1, -1, false],
  [0, 1, true],
  [0, -1, true],
  [0, 0, false],
];

const place = (p: Vec3) => `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`;
const eye = (e: Entity): Vec3 => ({ x: e.origin.x, y: e.origin.y, z: e.origin.z + e.viewheight });
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const turnTo = (from: number, to: number, most: number) => {
  const d = ((((to - from) % 360) + 540) % 360) - 180;
  return from + Math.max(-most, Math.min(most, d));
};

/** How a bot with no gun fights: it closes in, and whoever runs it strikes when `wantsStrike` is set. */
export interface BotStyle {
  readonly melee?: boolean;
  /** The one gun it uses (its console name), whatever else it carries. */
  readonly only?: string;
}

export class DeathmatchBot {
  /** A melee bot's: it is facing the enemy it sees, and has had time to react. */
  wantsStrike = false;
  private readonly skills: MonsterTraits;
  private target: Entity | null = null;
  private yaw = 0;
  private pitch = 0;
  private ticks = 0;
  private health = 100;
  private move: Move = MOVES[0]!;
  private way: NavStep[] = [];
  private next = 0;
  private goal: Vec3 | null = null;
  private stuckAt: Vec3 | null = null;
  /** Places it could not get to, and until when to leave them be. */
  private readonly hopeless = new Map<string, number>();
  /** Where the enemy was last known to be, when, and whether it is in sight now. */
  private known: { at: Vec3; time: number; since: number; seen: boolean } | null = null;

  constructor(
    private readonly host: LocalHost,
    readonly entity: Entity,
    skills = 'regular',
    private readonly style: BotStyle = {},
  ) {
    this.skills = traitsFor(parseMonsterSkills(skills), entity.index);
    // many bots plan on different frames
    this.ticks = entity.index * 3;
    this.yaw = entity.angles.y;
  }

  /** The usercmd for this frame, against `enemy`. */
  think(enemies: Entity | readonly Entity[], msec: number): Partial<UserCommand> {
    const me = this.entity;
    const now = this.host.timeSeconds;
    this.ticks++;
    if (me.health <= 0) {
      this.known = null;
      this.way = [];
      this.health = 100;
      this.wantsStrike = false;
      return { msec };
    }
    const enemy = this.pick(enemies);
    if (!enemy) return { msec };
    this.perceive(enemy, now);
    const fighting = this.known?.seen === true;
    if (this.ticks % 20 === 1 || this.next >= this.way.length) this.choose(now);

    let [forward, side, jump] = [0, 0, false];
    let moveYaw: number | null = null;
    const step = this.way[this.next];
    if (step) {
      if (Math.hypot(step.at.x - me.origin.x, step.at.y - me.origin.y) < 24 && Math.abs(step.at.z - me.origin.z) < 40) this.next++;
      moveYaw = (Math.atan2(step.at.y - me.origin.y, step.at.x - me.origin.x) * 180) / Math.PI;
      forward = 1;
      jump = (step.kind === NAV_JUMP || step.at.z - me.origin.z > 18) && distance(step.at, me.origin) < 96;
    } else if (this.goal) {
      moveYaw = (Math.atan2(this.goal.y - me.origin.y, this.goal.x - me.origin.x) * 180) / Math.PI;
      forward = distance(this.goal, me.origin) > 32 ? 1 : 0;
    }
    // wedged against something: hop, and think again
    if (this.ticks % 40 === 0) {
      if (this.stuckAt && distance(this.stuckAt, me.origin) < 24 && forward) {
        jump = true;
        this.way = [];
        if (this.goal) this.hopeless.set(place(this.goal), now + 30);
      }
      this.stuckAt = { ...me.origin };
    }

    const trigger = fighting ? this.fight(enemy, now, msec) : 0;
    this.wantsStrike = this.style.melee === true && trigger !== 0;
    const buttons = this.style.melee ? 0 : trigger;
    if (fighting && this.style.melee) {
      // close: straight at them, weaving. Further off, or above or below, the way there.
      const d = Math.hypot(enemy.origin.x - me.origin.x, enemy.origin.y - me.origin.y);
      if (d < 320 && Math.abs(enemy.origin.z - me.origin.z) < 48) {
        const weave = d > 96 ? (Math.floor(now * 2 + me.index) % 2 === 0 ? 0.5 : -0.5) : 0;
        [forward, side, jump] = [d > 40 ? 1 : 0, weave, false];
        moveYaw = null;
      }
    } else if (fighting) {
      const period = Math.max(4, Math.round(16 - this.skills.reasoning));
      if (this.ticks % period === 0) this.move = this.tactic(enemy);
      [forward, side, jump] = this.move;
      moveYaw = null;
    } else if (moveYaw !== null) {
      this.look(moveYaw, 0, msec);
    }

    // the move is in map terms when travelling, and in view terms when fighting
    if (moveYaw !== null) {
      const off = ((moveYaw - this.yaw) * Math.PI) / 180;
      [forward, side] = [Math.cos(off) * forward, -Math.sin(off) * forward];
    }
    const speed = RUN * factor(this.skills.speed, 0.7, 1);
    const delta = me.client?.delta_angles ?? { x: 0, y: 0, z: 0 };
    return {
      msec,
      angles: { x: this.pitch - delta.x, y: this.yaw - delta.y, z: -delta.z },
      forwardmove: forward * speed,
      sidemove: side * speed,
      upmove: jump && this.ticks % 2 === 0 ? 200 : 0,
      buttons,
    };
  }

  /**
   * Which of the others to mind: the nearest living one in plain sight, else the one it already
   * had, else the nearest. Turning to another forgets what it knew of the last.
   */
  private pick(enemies: Entity | readonly Entity[]): Entity | undefined {
    if (!Array.isArray(enemies)) return enemies as Entity;
    const me = this.entity;
    const alive = (enemies as readonly Entity[]).filter((e) => e !== me && e.health > 0 && e.deadflag === DeadFlag.Alive);
    const nearest = [...alive].sort((a, b) => distance(me.origin, a.origin) - distance(me.origin, b.origin));
    const seen = nearest.find((e) => this.host.map.game.trace(eye(me), null, null, eye(e), me, MASK_OPAQUE).fraction === 1);
    const kept = this.target && alive.includes(this.target) ? this.target : undefined;
    // a clear change of who is closest, not a few units either way
    const better = seen && (!kept || distance(me.origin, seen.origin) < distance(me.origin, kept.origin) * 0.7);
    const next = better ? seen : (kept ?? nearest[0] ?? (enemies as readonly Entity[])[0]);
    if (next !== this.target) this.known = null;
    this.target = next ?? null;
    return next;
  }

  private perceive(enemy: Entity, now: number): void {
    const me = this.entity;
    const t = this.skills;
    const hurt = me.health < this.health;
    this.health = me.health;
    if (enemy.health <= 0 || enemy.deadflag !== DeadFlag.Alive) {
      this.known = null;
      return;
    }
    const d = distance(me.origin, enemy.origin);
    const facing = (Math.atan2(enemy.origin.y - me.origin.y, enemy.origin.x - me.origin.x) * 180) / Math.PI;
    // a wider eye for a sharper one; anything very close is noticed
    const inView = Math.abs(turnTo(0, facing - this.yaw, 180)) < 30 + t.sight * 8 || d < 96;
    const seen =
      inView && d < SIGHT_RANGE * factor(t.sight, 0.4, 1.6) && this.host.map.game.trace(eye(me), null, null, eye(enemy), me, MASK_OPAQUE).fraction === 1;
    const heard = enemy.client?.weaponstate === WeaponStateEnum.WEAPON_FIRING && d < HEARING_RANGE * factor(t.hearing, 0.2, 2);
    if (seen || heard || hurt) {
      this.known = { at: { ...enemy.origin }, time: now, since: seen ? (this.known?.seen ? this.known.since : now) : now, seen };
    } else if (this.known) {
      this.known = { ...this.known, seen: false };
      if (now - this.known.time > 10 * factor(t.memory, 0.1, 3)) this.known = null;
    }
  }

  /** Where to go: after the enemy when fit to, else for whatever is most worth the walk. */
  private choose(now: number): void {
    const me = this.entity;
    const inventory = me.client!.inventory;
    const armed = [...inventory.ownedWeapons].some((w) => w !== WeaponId.Blaster);
    const bold = this.style.melee || (me.health > 70 - this.skills.aggression * 4 && (armed || this.skills.aggression >= 7));
    let goal: Vec3 | null = this.known && bold ? this.known.at : null;
    // every so often an armed or eager bot stops collecting and goes looking about the level
    const prowl = !goal && me.health > 40 && (armed || this.skills.aggression >= 7) && Math.floor(now / 10) % 2 === 1;
    if (!goal && !prowl) {
      let best = 0;
      this.host.map.game.entities.forEachEntity((e) => {
        if (!e.inUse || e.solid !== Solid.Trigger || (this.hopeless.get(place(e.origin)) ?? 0) > now) return;
        const c = e.classname;
        const worth = c.startsWith('weapon_')
          ? inventory.ownedWeapons.has(c.slice(7) as WeaponId) ? 1 : 8
          : c.startsWith('item_health') ? (me.health < 100 ? (110 - me.health) / 10 : 0)
          : c.startsWith('item_armor') ? 4
          : c.startsWith('ammo_') ? 2 : 0;
        const value = worth / (200 + distance(me.origin, e.origin));
        if (value > best) [best, goal] = [value, { ...e.origin }];
      });
    }
    // nothing to fetch: go looking for them
    goal ??= this.known?.at ?? this.roam(now);
    // a drop with no way back up (the map leaves out lifts and ladders) is a trap: do not go
    if (goal && !this.thereAndBack(goal)) {
      this.hopeless.set(place(goal), now + 60);
      goal = this.roam(now);
      if (goal && !this.thereAndBack(goal)) this.hopeless.set(place(goal), now + 60);
    }
    this.goal = goal;
    this.way = goal ? this.route(me.origin, goal) : [];
    this.next = 0;
  }

  private route(a: Vec3, b: Vec3): NavStep[] {
    const graph: NavGraph | null = this.host.map.game.entities.navGraph;
    const from = graph?.nearest(a);
    const to = graph?.nearest(b);
    return graph && from !== undefined && to !== undefined ? graph.route(from, to, LEAP, 20000) : [];
  }

  /** Whether the map shows a way back from a place it shows a way to (or shows neither). */
  private thereAndBack(goal: Vec3): boolean {
    const graph = this.host.map.game.entities.navGraph;
    const from = graph?.nearest(this.entity.origin);
    const to = graph?.nearest(goal);
    if (!graph || from === undefined || to === undefined || from === to) return true;
    if (graph.route(from, to, LEAP, 20000).at(-1)?.to !== to) return true;
    return graph.route(to, from, LEAP, 20000).at(-1)?.to === from;
  }

  private roam(now: number): Vec3 | null {
    const starts: Vec3[] = [];
    this.host.map.game.entities.forEachEntity((e) => {
      if (e.inUse && /^(info_player|item_|weapon_|ammo_)/.test(e.classname)) starts.push(e.origin);
    });
    const open = starts.filter((s) => (this.hopeless.get(place(s)) ?? 0) <= now);
    return open[Math.floor(chanceOf(this.entity.index, Math.floor(now / 8)) * open.length)] ?? null;
  }

  /** Aims, picks a weapon and says whether the trigger is down. */
  private fight(enemy: Entity, now: number, msec: number): number {
    const me = this.entity;
    const t = this.skills;
    const inventory = me.client!.inventory;
    const d = distance(me.origin, enemy.origin);
    const usable = (w: (typeof WEAPONS)[number]) => inventory.ownedWeapons.has(w[0]) && (w[1] === null || (inventory.ammo.counts[w[1]] ?? 0) >= w[2]);
    const best =
      WEAPONS.find((w) => w[3] === this.style.only && usable(w)) ??
      WEAPONS.find((w) => !this.style.only && usable(w) && d >= w[5] && d <= w[6]) ??
      WEAPONS[WEAPONS.length - 1]!;
    // asked now and then, as a request stands while the old weapon is put away
    if (best[0] !== inventory.currentWeapon && this.ticks % 40 === 0) this.host.map.game.clientCommand(me, ['use', ...best[3].split(' ')]);

    const held = WEAPONS.find((w) => w[0] === inventory.currentWeapon);
    const flight = held?.[4] && t.aim > 3 ? (d / held[4]) * Math.min(1, (t.aim - 3) / 5) : 0;
    const from = eye(me);
    const at = {
      x: enemy.origin.x + enemy.velocity.x * flight,
      y: enemy.origin.y + enemy.velocity.y * flight,
      // rockets at the feet, everything else at the chest
      z: enemy.origin.z + (held?.[0] === WeaponId.RocketLauncher && t.aim >= 6 ? -16 : 8),
    };
    // a hand that wanders, more for a poor shot
    const sway = (10 - t.aim) * 0.9;
    const beat = Math.floor(now * 4);
    const yaw = (Math.atan2(at.y - from.y, at.x - from.x) * 180) / Math.PI + (chanceOf(me.index, beat) * 2 - 1) * sway;
    const pitch = (-Math.atan2(at.z - from.z, Math.hypot(at.x - from.x, at.y - from.y)) * 180) / Math.PI + (chanceOf(me.index + 1, beat) * 2 - 1) * sway * 0.5;
    this.look(yaw, pitch, msec);
    const reacted = now - this.known!.since >= Math.max(0.1, 0.9 - t.reasoning * 0.08);
    const onTarget = Math.abs(turnTo(0, yaw - this.yaw, 180)) < 8;
    return reacted && onTarget ? BUTTON_ATTACK : 0;
  }

  private look(yaw: number, pitch: number, msec: number): void {
    const most = (360 * factor(this.skills.agility, 0.3, 2.5) * msec) / 1000;
    this.yaw = turnTo(this.yaw, yaw, most);
    this.pitch = turnTo(this.pitch, pitch, most);
  }

  /**
   * The best of the moves it has time to weigh: each is judged by where a short run that way
   * would leave it, against what it can see (no looking into the game's future).
   */
  private tactic(enemy: Entity): Move {
    const me = this.entity;
    const budget = Math.max(2, Math.round(MOVES.length * factor(this.skills.reasoning, 0.2, 2)));
    const trace = this.host.map.game.trace;
    const hurt = me.health < 60 - this.skills.aggression * 4;
    const inventory = me.client!.inventory;
    const want = hurt ? 900 : inventory.currentWeapon === WeaponId.SuperShotgun ? 160 : inventory.currentWeapon === WeaponId.Blaster ? 320 : 500;
    const yaw = (this.yaw * Math.PI) / 180;
    let best: Move = [0, 0, false];
    let score = -Infinity;
    // start the sidesteps on a different side as time goes, so it is not read
    const flip = chanceOf(me.index, this.ticks) < 0.5 ? -1 : 1;
    for (const [forward, side, jump] of MOVES.slice(0, budget)) {
      const s = side * flip;
      const step = { x: Math.cos(yaw) * forward + Math.sin(yaw) * s, y: Math.sin(yaw) * forward - Math.cos(yaw) * s };
      const lifted = { x: me.origin.x, y: me.origin.y, z: me.origin.z + 18 };
      const end = trace(lifted, me.mins, me.maxs, { x: lifted.x + step.x * 120, y: lifted.y + step.y * 120, z: lifted.z }, me, MASK_PLAYERSOLID).endpos;
      const floor = trace(end, me.mins, me.maxs, { ...end, z: end.z - 82 }, me, MASK_PLAYERSOLID);
      const moved = Math.hypot(end.x - me.origin.x, end.y - me.origin.y);
      const clear = trace({ ...end, z: end.z + 22 }, null, null, eye(enemy), me, MASK_OPAQUE).fraction === 1;
      const value =
        -Math.abs(distance(end, enemy.origin) - want) / 100 +
        // keep moving: a still target is an easy one
        moved / 60 +
        (clear === !hurt ? 2 : 0) +
        (floor.fraction === 1 ? -20 : 0) +
        (jump ? (this.skills.evasion - 6) / 4 : 0) +
        chanceOf(me.index + Math.round(moved), this.ticks) * (10 - this.skills.evasion) * 0.1;
      if (value > score) [best, score] = [[forward, s, jump], value];
    }
    return best;
  }
}
