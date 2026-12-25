/**
 * The cinematic camera over a bot fight. It stays with whoever is in the action; when a fight is on
 * it stands where everyone in it is on screen, and otherwise it trails its subject. It aims where
 * they will be a moment from now and moves as a damped spring, so a bot snapping its aim or
 * jinking does not throw the picture about. It only looks: nothing here changes the game.
 */
import type { Entity } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { MASK_OPAQUE, angleVectors, type Vec3 } from '@quake2ts/shared';
import { clipMove, slideMove } from './cameraMove';

export type CameraView = { origin: Vec3; angles: Vec3 };

/** Seconds a subject is held, with no fight to stay for, before looking for a better one. */
const HOLD = 14;
/** The shortest it stays, unless its subject has been dead a moment. */
const LEAST = 6;
const DEAD_LINGER = 2;
/** Seconds ahead a moving bot is aimed at. */
const LEAD = 0.5;
/** How long after the last shot between two bots they still count as fighting. */
const ENGAGED = 2;
const FIGHT_RANGE = 1400;
/** Spring times, seconds: where the camera stands and where it looks. */
const MOVE_SMOOTH = 0.45;
const AIM_SMOOTH = 0.15;
/** The fastest the view turns, degrees a second, other than on a cut. */
const MAX_TURN = 140;
/** How often a fight's viewpoint is reconsidered. */
const RETHINK = 0.25;
/** The least between two changes of viewpoint that jump. */
const SETTLE = 1.2;
/** The subject hidden this long means cut to somewhere it can be seen. */
const HIDDEN = 0.6;
/** How far back along its own path a chase stands, and how much of that path is kept. */
const TRAIL_BACK = 130;
const TRAIL_STEP = 16;
/** Half the picture, as tangents, with a margin: the renderer's 90 degrees is top to bottom. */
const TAN_UP = 0.75;
/** Sideways both follow the picture's shape; this much of its width is used to choose viewpoints. */
const SIDE_USED = 0.675;
const NEAREST = 140;
const FARTHEST = 750;
const YAWS = 16;
const PITCHES = [12, 28, 48];

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => ({ x: a.x + b.x * s, y: a.y + b.y * s, z: a.z + b.z * s });
const sub = (a: Vec3, b: Vec3) => add(a, b, -1);
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const length = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
const headOf = (e: Entity): Vec3 => ({ x: e.origin.x, y: e.origin.y, z: e.origin.z + 24 });

/** The angles looking from `from` at `to`, in Quake's sense: positive pitch looks down. */
export function lookAt(from: Vec3, to: Vec3): Vec3 {
  const d = sub(to, from);
  return { x: (-Math.atan2(d.z, Math.hypot(d.x, d.y)) * 180) / Math.PI, y: (Math.atan2(d.y, d.x) * 180) / Math.PI, z: 0 };
}

/** One step of a critically damped spring towards `target`: no overshoot, and it starts and stops gently. */
function spring(at: number, target: number, speed: { v: number }, smooth: number, dt: number): number {
  const w = 2 / smooth;
  const decay = Math.exp(-w * dt);
  const off = at - target;
  const t = (speed.v + w * off) * dt;
  speed.v = (speed.v - w * t) * decay;
  return target + (off + t) * decay;
}

class Sprung {
  private speeds = [{ v: 0 }, { v: 0 }, { v: 0 }];
  at: Vec3 = { x: 0, y: 0, z: 0 };

  snap(to: Vec3): void {
    this.at = { ...to };
    this.speeds = [{ v: 0 }, { v: 0 }, { v: 0 }];
  }

  step(to: Vec3, smooth: number, dt: number): Vec3 {
    const [x, y, z] = this.speeds;
    this.at = { x: spring(this.at.x, to.x, x!, smooth, dt), y: spring(this.at.y, to.y, y!, smooth, dt), z: spring(this.at.z, to.z, z!, smooth, dt) };
    return this.at;
  }
}

type Viewpoint = { yaw: number; pitch: number };

export class Director {
  subject: Entity | null = null;
  /** The one the viewer chose to stay with; null cuts to whoever has the most action. */
  following: Entity | null = null;
  /** The picture's width over its height. */
  aspect = 16 / 9;
  /** While true the camera keeps its subject (the viewer is looking around it). */
  hold = false;
  /** Counts changes of subject, so a viewer's own turn can be dropped with the old one. */
  changes = 0;
  /** What the camera is looking at. */
  focus: Vec3 = { x: 0, y: 0, z: 0 };
  private since = 0;
  private diedAt: number | null = null;
  private last: number | null = null;
  private cutNext = true;
  private view: CameraView = { origin: { x: 0, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 } };
  private readonly stand = new Sprung();
  private readonly aim = new Sprung();
  private viewpoint: Viewpoint | null = null;
  private rethinkAt = 0;
  private hiddenFor = 0;
  private cutAt = 0;
  /** Where each bot's head has been, newest last: places a camera is sure to fit and see along. */
  private trails = new Map<Entity, Vec3[]>();
  private lastHealth = new Map<Entity, number>();
  private heat = new Map<Entity, number>();
  /** When each pair last traded fire. */
  private fights = new Map<Entity, Map<Entity, number>>();

  constructor(
    private readonly host: LocalHost,
    private readonly bots: () => readonly Entity[],
  ) {}

  /** Stays with `bot`, or goes back to choosing for itself. */
  follow(bot: Entity | null): void {
    this.following = bot;
    if (bot) this.take(bot, this.host.timeSeconds);
  }

  /** The viewer asked for someone else. */
  next(): void {
    const bots = this.bots();
    const from = this.subject ? bots.indexOf(this.subject) : -1;
    for (let i = 1; i <= bots.length; i++) {
      const bot = bots[(from + i) % bots.length]!;
      if (bot.health <= 0) continue;
      if (this.following) this.following = bot;
      return this.take(bot, this.host.timeSeconds);
    }
  }

  /** Starts again from `from`, where the viewer left the camera: the next frame cuts. */
  reset(): void {
    this.cutNext = true;
    this.last = null;
  }

  /** The bots in the subject's fight, itself first; one just killed stays in while the camera lingers. */
  parties(now = this.host.timeSeconds): Entity[] {
    const s = this.subject;
    if (!s) return [];
    const found = [s];
    for (let i = 0; i < found.length; i++) {
      for (const [other, when] of this.fights.get(found[i]!) ?? []) {
        if (now - when > ENGAGED || found.includes(other)) continue;
        if (length(sub(other.origin, s.origin)) <= FIGHT_RANGE) found.push(other);
      }
    }
    return found;
  }

  /** Where the camera is at game time `now`. */
  update(now: number): CameraView {
    const dt = this.last === null ? 0 : Math.max(0, Math.min(now - this.last, 0.1));
    this.last = now;
    this.watch(now, dt);
    this.choose(now);
    if (this.subject) this.frame(this.subject, now, dt);
    return this.view;
  }

  private choose(now: number): void {
    const s = this.subject;
    if (s && s.health <= 0) this.diedAt ??= now;
    else this.diedAt = null;
    if (this.following) {
      if (s !== this.following) this.take(this.following, now);
      return;
    }
    if (this.hold && s) return;
    const held = now - this.since;
    const fighting = s !== null && this.parties(now).length > 1;
    const gone = this.diedAt !== null && now - this.diedAt > DEAD_LINGER;
    const dull = s !== null && s.health > 0 && !fighting && held > LEAST && (held > HOLD || (this.heat.get(s) ?? 0) < 0.2);
    if (!s || gone || dull) {
      const best = this.busiest();
      if (best && best !== s && (!s || gone || held > HOLD || (this.heat.get(best) ?? 0) > 1)) this.take(best, now);
    }
  }

  /** Makes `bot` the subject: a glide if it is near and in sight of the camera, else a cut. */
  private take(bot: Entity, now: number): void {
    const near =
      this.subject !== null && length(sub(bot.origin, this.stand.at)) < 600 && this.sees(this.stand.at, headOf(bot), bot);
    if (!near) this.cutNext = true;
    if (bot !== this.subject) this.changes++;
    this.subject = bot;
    this.since = now;
    this.diedAt = null;
    this.viewpoint = null;
    this.rethinkAt = 0;
  }

  /** How much is happening to each, and who is fighting whom. */
  private watch(now: number, dt: number): void {
    const bots = this.bots();
    for (const bot of bots) {
      this.track(bot);
      const hurt = Math.max(0, (this.lastHealth.get(bot) ?? bot.health) - bot.health);
      this.lastHealth.set(bot, bot.health);
      const firing = bot.health > 0 && ((bot.client?.buttons ?? 0) & 1) !== 0;
      this.heat.set(bot, (this.heat.get(bot) ?? 0) * Math.exp(-0.5 * dt) + hurt / 25 + (firing ? dt * 2 : 0));
      if (!firing) continue;
      const forward = angleVectors(bot.client!.v_angle!).forward;
      for (const other of bots) {
        if (other === bot || other.health <= 0) continue;
        const to = sub(other.origin, bot.origin);
        const far = length(to);
        // firing its way, with a clear line
        if (far > FIGHT_RANGE || dot(to, forward) < far * 0.94 || !this.sees(headOf(bot), headOf(other), bot)) continue;
        this.engage(bot, other, now);
        this.engage(other, bot, now);
      }
    }
  }

  private track(bot: Entity): void {
    const head = headOf(bot);
    let trail = this.trails.get(bot);
    if (!trail) this.trails.set(bot, (trail = []));
    const last = trail.at(-1);
    const moved = last ? length(sub(head, last)) : Infinity;
    // a jump of that size is a teleport or a respawn: the old path leads nowhere
    if (last && moved > 200) {
      trail.length = 0;
      if (bot === this.subject) this.cutNext = true;
    }
    if (bot.health > 0 && moved >= TRAIL_STEP) trail.push(head);
    if (trail.length > 2 * Math.ceil(TRAIL_BACK / TRAIL_STEP)) trail.shift();
  }

  private engage(a: Entity, b: Entity, now: number): void {
    let of = this.fights.get(a);
    if (!of) this.fights.set(a, (of = new Map()));
    of.set(b, now);
  }

  private busiest(): Entity | undefined {
    const alive = this.bots().filter((b) => b.health > 0);
    const score = (b: Entity) => (this.heat.get(b) ?? 0) + (b === this.subject ? -1 : 0);
    return alive.sort((a, b) => score(b) - score(a))[0];
  }

  private sees(from: Vec3, to: Vec3, pass: Entity): boolean {
    return this.host.map.game.trace(from, null, null, to, pass, MASK_OPAQUE).fraction === 1;
  }

  /** The latest place on the subject's path that can be seen from `from`. */
  private wayTo(s: Entity, from: Vec3): Vec3 | null {
    const trail = this.trails.get(s) ?? [];
    for (let i = trail.length - 1; i >= 0; i--) {
      const at = add(trail[i]!, { x: 0, y: 0, z: 16 });
      if (this.sees(from, at, s)) return at;
    }
    return null;
  }

  /** Whether `point` is inside the frame of `view`, with nothing in the way. */
  private inPicture(view: CameraView, point: Vec3, pass: Entity): boolean {
    const { forward, right, up } = angleVectors(view.angles);
    const rel = sub(point, view.origin);
    const depth = dot(rel, forward);
    // a little wider than the margin the viewpoints are chosen with
    return depth > 0 && Math.abs(dot(rel, right)) < depth * this.aspect * 0.85 && Math.abs(dot(rel, up)) < depth * 0.95 && this.sees(view.origin, point, pass);
  }

  /** As far from `from` towards `to` as a camera fits. */
  private clip(from: Vec3, to: Vec3, pass: Entity): Vec3 {
    return clipMove(this.host, from, to, pass);
  }

  /** Where `bot` will be in a moment, stopping at walls. */
  private ahead(bot: Entity): Vec3 {
    const head = headOf(bot);
    if (bot.health <= 0) return head;
    // across the floor only: a jump's rise and fall would nod the camera
    return this.clip(head, { x: head.x + bot.velocity.x * LEAD, y: head.y + bot.velocity.y * LEAD, z: head.z }, bot);
  }

  private frame(s: Entity, now: number, dt: number): void {
    const parties = this.parties(now);
    if (parties.length < 2) this.viewpoint = null;
    const { stand, aim } = parties.length > 1 ? this.fight(s, parties, now) : this.chase(s);
    this.hiddenFor = this.inPicture(this.view, headOf(s), s) ? 0 : this.hiddenFor + dt;
    let cut = this.cutNext || this.hiddenFor > HIDDEN;
    // someone in the fight is out of the picture and there is no open way to where they would be in it
    if (!cut && parties.length > 1 && now - this.cutAt > SETTLE && length(sub(this.clip(this.stand.at, stand, s), stand)) > 1) {
      const count = (eye: Vec3) => parties.filter((p) => this.inPicture({ origin: eye, angles: lookAt(eye, aim) }, headOf(p), s)).length;
      cut = count(stand) > count(this.stand.at);
    }
    // along walls rather than through them; left behind a corner, the hidden timer cuts
    if (!cut) {
      const from = this.stand.at;
      // lost round a corner: go the way it went
      const way = this.sees(from, headOf(s), s) ? null : this.wayTo(s, from);
      this.stand.at = slideMove(this.host, from, this.stand.step(way ?? stand, way ? MOVE_SMOOTH / 2 : MOVE_SMOOTH, dt), s);
    }
    if (cut) {
      this.cutAt = now;
      this.stand.snap(stand);
      this.aim.snap(aim);
      this.hiddenFor = 0;
    } else this.aim.step(aim, AIM_SMOOTH, dt);
    this.cutNext = false;

    const origin = { ...this.stand.at };
    const want = lookAt(origin, this.aim.at);
    const max = cut ? 360 : MAX_TURN * dt;
    const step = (from: number, to: number) => from + Math.max(-max, Math.min(max, wrap(to - from)));
    this.view = { origin, angles: { x: step(this.view.angles.x, want.x), y: step(this.view.angles.y, want.y), z: 0 } };
    this.focus = { ...this.aim.at };
  }

  /**
   * Back along the way the subject came and a little above, looking where it is headed; where it
   * has not come far, whichever side of it has the most room.
   */
  private chase(s: Entity): { stand: Vec3; aim: Vec3 } {
    const head = headOf(s);
    const trail = this.trails.get(s) ?? [];
    let past = head;
    let at = head;
    let walked = 0;
    for (let i = trail.length - 1; i >= 0 && walked < TRAIL_BACK; i--) {
      walked += length(sub(trail[i]!, at));
      at = trail[i]!;
      // no further back than can still see it: not round a corner
      if (!this.sees(add(at, { x: 0, y: 0, z: 30 }), head, s)) break;
      past = at;
    }
    let stand = this.clip(past, add(past, { x: 0, y: 0, z: 40 }), s);
    if (length(sub(stand, head)) < 110 || !this.sees(stand, head, s)) {
      const yaw = ((s.client?.v_angle?.y ?? s.angles.y) * Math.PI) / 180;
      const round = [0.35, -0.6, 1.6, -1.6, 2.6].map((off) =>
        this.clip(head, { x: head.x - Math.cos(yaw + off) * 170, y: head.y - Math.sin(yaw + off) * 170, z: head.z + 60 }, s),
      );
      // the nearest of the roomy ones, so it does not hop from side to side
      const roomy = round.filter((p) => length(sub(p, head)) > 110);
      const from = this.stand.at;
      roomy.sort((p, q) => length(sub(p, from)) - length(sub(q, from)));
      stand = roomy[0] ?? round.sort((p, q) => length(sub(q, head)) - length(sub(p, head)))[0]!;
    }
    return { stand, aim: this.ahead(s) };
  }

  /** A viewpoint with the whole fight in the picture, where the level has one. */
  private fight(s: Entity, parties: readonly Entity[], now: number): { stand: Vec3; aim: Vec3 } {
    // each one, now and a moment ahead
    const points = parties.flatMap((p) => [headOf(p), this.ahead(p)]);
    const axis = (k: 'x' | 'y' | 'z') => (Math.min(...points.map((p) => p[k])) + Math.max(...points.map((p) => p[k]))) / 2;
    let aim: Vec3 = { x: axis('x'), y: axis('y'), z: axis('z') };
    const head = headOf(s);
    // the middle of a fight round a corner may be in the wall between: look towards it from the subject
    if (!this.sees(head, aim, s)) aim = this.clip(head, aim, s);

    const stand = (v: Viewpoint): Vec3 => {
      const { forward, right, up } = angleVectors({ x: v.pitch, y: v.yaw, z: 0 });
      let back = NEAREST;
      for (const p of points) {
        const rel = sub(p, aim);
        const depth = dot(rel, forward);
        back = Math.max(back, Math.abs(dot(rel, right)) / (this.aspect * SIDE_USED) - depth, Math.abs(dot(rel, up)) / TAN_UP - depth);
      }
      return this.clip(aim, add(aim, forward, -Math.min(back + 40, FARTHEST)), s);
    };

    const shown = (eye: Vec3): number => {
      const view = { origin: eye, angles: lookAt(eye, aim) };
      return parties.reduce((n, p) => n + (this.inPicture(view, headOf(p), s) ? (p === s ? 3 : 1) : 0), 0);
    };
    const score = (v: Viewpoint): number => {
      const eye = stand(v);
      // not nose to nose, not from a great height, and no further round than it need go
      return shown(eye) * 10 - Math.max(0, 220 - length(sub(eye, aim))) / 30 - v.pitch / 40 - Math.abs(wrap(v.yaw - this.view.angles.y)) / 30;
    };

    // one that still has everyone is kept
    const complete = this.viewpoint !== null && !this.cutNext && shown(stand(this.viewpoint)) === parties.length + 2;
    if (!this.viewpoint || this.cutNext || (!complete && now >= this.rethinkAt)) {
      this.rethinkAt = now + RETHINK;
      let best = this.viewpoint;
      // a new one has to show more than the one it has
      let bestScore = best ? score(best) + 3 : -Infinity;
      for (let i = 0; i < YAWS; i++) {
        for (const pitch of PITCHES) {
          const v = { yaw: (i * 360) / YAWS, pitch };
          const got = score(v);
          if (got > bestScore) [best, bestScore] = [v, got];
        }
      }
      // too far round to swing there through the middle of the fight: cut to it, but not again at once
      const swing = best && this.viewpoint ? Math.abs(wrap(best.yaw - this.viewpoint.yaw)) : 0;
      if (swing <= 90) this.viewpoint = best;
      else if (now - this.cutAt > SETTLE) {
        this.viewpoint = best;
        this.cutNext = true;
      }
    }
    return { stand: stand(this.viewpoint!), aim };
  }
}
