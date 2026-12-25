/**
 * The cinematic camera over a bot fight: it stays with whoever is in the action, moves between a
 * chase over the shoulder, a slow circle and a high wide shot, and glides rather than jumps.
 * It only looks: nothing here changes the game.
 */
import type { Entity } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { MASK_OPAQUE, type Vec3 } from '@quake2ts/shared';

export type CameraView = { origin: Vec3; angles: Vec3 };

/** [behind, above, degrees a second it circles, degrees off the subject's back it starts] */
const SHOTS = [
  [130, 40, 0, 25],
  [170, 60, 22, 90],
  [90, 24, 0, -30],
  [280, 170, 8, 150],
] as const;
/** Seconds a shot is held before the camera looks for a better one. */
const HOLD = 7;
/** The shortest it stays, unless its subject has been dead a moment. */
const LEAST = 3;
const DEAD_LINGER = 1.5;
const BOX = 6;

const ease = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
const turn = (from: number, to: number, share: number) => from + (((((to - from) % 360) + 540) % 360) - 180) * share;

export class Director {
  subject: Entity | null = null;
  /** The one the viewer chose to stay with; null cuts to whoever has the most action. */
  following: Entity | null = null;
  private shot = 0;
  private deadBefore = false;
  private since = 0;
  private diedAt: number | null = null;
  private last: number | null = null;
  private view: CameraView = { origin: { x: 0, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 } };
  private lastHealth = new Map<Entity, number>();
  private heat = new Map<Entity, number>();

  constructor(
    private readonly host: LocalHost,
    private readonly bots: () => readonly Entity[],
  ) {}

  /** Stays with `bot`, or goes back to choosing for itself. */
  follow(bot: Entity | null): void {
    this.following = bot;
    if (bot) this.cut(bot, this.host.timeSeconds);
  }

  /** The viewer asked for someone else. */
  next(): void {
    const bots = this.bots();
    const from = this.subject ? bots.indexOf(this.subject) : -1;
    for (let i = 1; i <= bots.length; i++) {
      const bot = bots[(from + i) % bots.length]!;
      if (bot.health <= 0) continue;
      if (this.following) this.following = bot;
      return this.cut(bot, this.host.timeSeconds);
    }
  }

  /** Where the camera is at game time `now`. */
  update(now: number): CameraView {
    const dt = this.last === null ? 0 : Math.max(0, Math.min(now - this.last, 0.1));
    this.last = now;
    this.watch(dt);
    const s = this.subject;
    if (s && s.health <= 0) this.diedAt ??= now;
    else this.diedAt = null;
    const held = now - this.since;
    const gone = this.diedAt !== null && now - this.diedAt > DEAD_LINGER;
    let fresh = false;
    if (this.following) {
      // through death and back: a new angle now and then, and on coming back, which is elsewhere
      const back = s !== null && s.health > 0 && this.deadBefore;
      if (s !== this.following || back || (held > HOLD && this.following.health > 0)) {
        this.cut(this.following, now);
        fresh = true;
      }
    } else if (!s || gone || (held > HOLD && s.health > 0)) {
      const best = this.busiest();
      if (best) {
        this.cut(best, now);
        fresh = true;
      }
    } else if (held > LEAST && (this.heat.get(s) ?? 0) < 0.2) {
      const best = this.busiest();
      if (best && best !== s && (this.heat.get(best) ?? 0) > 1) {
        this.cut(best, now);
        fresh = true;
      }
    }
    this.deadBefore = !fresh && this.diedAt !== null;
    if (this.subject) this.frame(this.subject, now, fresh || dt === 0 ? 1 : dt, fresh || dt === 0);
    return this.view;
  }

  private cut(bot: Entity, now: number): void {
    this.subject = bot;
    this.since = now;
    this.diedAt = null;
    this.shot = (this.shot + 1) % SHOTS.length;
    this.last = null;
  }

  /** How much is happening to each: firing and being hurt, fading over a few seconds. */
  private watch(dt: number): void {
    for (const bot of this.bots()) {
      const hurt = Math.max(0, (this.lastHealth.get(bot) ?? bot.health) - bot.health);
      this.lastHealth.set(bot, bot.health);
      const firing = bot.health > 0 && bot.client?.buttons ? 1 : 0;
      this.heat.set(bot, (this.heat.get(bot) ?? 0) * (1 - ease(0.5, dt)) + hurt / 25 + firing * dt * 2);
    }
  }

  private busiest(): Entity | undefined {
    const alive = this.bots().filter((b) => b.health > 0);
    const score = (b: Entity) => (this.heat.get(b) ?? 0) + (b === this.subject ? -1 : 0);
    return alive.sort((a, b) => score(b) - score(a))[0];
  }

  /** The nearest other living bot the subject can see. */
  private opponent(s: Entity): Entity | undefined {
    const eye = { x: s.origin.x, y: s.origin.y, z: s.origin.z + 22 };
    return this.bots()
      .filter((b) => b !== s && b.health > 0)
      .sort((a, b) => Math.hypot(a.origin.x - s.origin.x, a.origin.y - s.origin.y) - Math.hypot(b.origin.x - s.origin.x, b.origin.y - s.origin.y))
      .find((b) => this.host.map.game.trace(eye, null, null, b.origin, s, MASK_OPAQUE).fraction === 1);
  }

  private frame(s: Entity, now: number, dt: number, snap: boolean): void {
    const [back, up, circle, off] = SHOTS[this.shot]!;
    const facing = s.client?.v_angle?.y ?? s.angles.y;
    const around = ((facing + 180 + off + circle * (now - this.since)) * Math.PI) / 180;
    const head = { x: s.origin.x, y: s.origin.y, z: s.origin.z + 24 };
    const want = { x: head.x + Math.cos(around) * back, y: head.y + Math.sin(around) * back, z: head.z + up };
    // never through a wall or a ceiling
    const mins = { x: -BOX, y: -BOX, z: -BOX };
    const maxs = { x: BOX, y: BOX, z: BOX };
    const to = this.host.map.game.trace(head, mins, maxs, want, s, MASK_OPAQUE).endpos;
    const share = snap ? 1 : ease(4, dt);
    const at = this.view.origin;
    let origin = { x: at.x + (to.x - at.x) * share, y: at.y + (to.y - at.y) * share, z: at.z + (to.z - at.z) * share };
    // gliding between two clear places may still cross a corner
    if (this.host.map.game.trace(head, mins, maxs, origin, s, MASK_OPAQUE).fraction < 1) origin = { ...to };
    const foe = this.opponent(s);
    const aim = foe ? { x: (head.x + foe.origin.x) / 2, y: (head.y + foe.origin.y) / 2, z: (head.z + foe.origin.z) / 2 } : head;
    const yaw = (Math.atan2(aim.y - origin.y, aim.x - origin.x) * 180) / Math.PI;
    const pitch = (-Math.atan2(aim.z - origin.z, Math.hypot(aim.x - origin.x, aim.y - origin.y)) * 180) / Math.PI;
    const turned = snap ? 1 : ease(6, dt);
    this.view = {
      origin,
      angles: { x: turn(this.view.angles.x, pitch, turned), y: turn(this.view.angles.y, yaw, turned), z: 0 },
    };
  }
}
