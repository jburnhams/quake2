/**
 * The viewer's hand on the watching camera. Left alone it is the director's. The mouse looks around
 * whatever is being followed, which stays followed; any movement key takes the camera off it, to fly
 * the level freely: forward is wherever it looks, up and down included, and walls stop it.
 */
import type { Entity } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { angleVectors, type Vec3 } from '@quake2ts/shared';
import { clipMove, slideMove } from './cameraMove';
import { lookAt, type CameraView, type Director } from './director';

export type SpectatorMode = 'auto' | 'follow' | 'free';

/** Units a second, and with Shift. */
const FLY_SPEED = 400;
const FAST_SPEED = 1000;
/** The director keeps its subject this long after the mouse last moved. */
const LOOK_HOLD = 4;

export const MOVE_KEYS: ReadonlySet<string> = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

const clampPitch = (p: number) => Math.max(-89, Math.min(89, p));

export class Spectator {
  private free: CameraView | null = null;
  /** The viewer's turn round the followed bot, added to the director's view. */
  private turn = { yaw: 0, pitch: 0 };
  private turnedFor = Infinity;
  private subjectChange = 0;
  private view: CameraView = { origin: { x: 0, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 } };

  constructor(
    private readonly host: LocalHost,
    private readonly director: Director,
  ) {}

  get mode(): SpectatorMode {
    return this.free ? 'free' : this.director.following ? 'follow' : 'auto';
  }

  /** Degrees to the left and down. */
  look(yaw: number, pitch: number): void {
    if (this.free) {
      const a = this.free.angles;
      this.free.angles = { x: clampPitch(a.x + pitch), y: a.y + yaw, z: 0 };
    } else {
      this.turn = { yaw: this.turn.yaw + yaw, pitch: Math.max(-120, Math.min(120, this.turn.pitch + pitch)) };
      this.turnedFor = 0;
    }
  }

  /** Back to a bot: `bot` to stay with it, null to go where the action is. */
  follow(bot: Entity | null): void {
    if (this.free) {
      this.free = null;
      this.director.reset();
    }
    this.turn = { yaw: 0, pitch: 0 };
    this.director.follow(bot);
  }

  next(): void {
    if (this.free) this.follow(null);
    this.turn = { yaw: 0, pitch: 0 };
    this.director.next();
  }

  /** The camera at game time `now`, `seconds` of the viewer's time after the last, with `keys` held. */
  update(now: number, seconds: number, keys: ReadonlySet<string>): CameraView {
    const moving = [...keys].some((k) => MOVE_KEYS.has(k));
    if (moving && !this.free) {
      this.free = { origin: { ...this.view.origin }, angles: { ...this.view.angles } };
      this.director.following = null;
    }
    if (this.free) {
      if (moving) this.fly(this.free, seconds, keys);
      // the director goes on following the fights, to be up to date when it is wanted again
      this.director.hold = false;
      this.director.update(now);
      return (this.view = this.free);
    }
    this.turnedFor += seconds;
    this.director.hold = this.turnedFor < LOOK_HOLD;
    const view = this.director.update(now);
    // a new subject starts from the director's own view of it
    if (this.director.changes !== this.subjectChange) {
      this.subjectChange = this.director.changes;
      this.turn = { yaw: 0, pitch: 0 };
    }
    return (this.view = this.orbit(view));
  }

  /** The director's view, swung round what it looks at by the viewer's turn. */
  private orbit(view: CameraView): CameraView {
    const { yaw, pitch } = this.turn;
    if (!yaw && !pitch) return view;
    const focus = this.director.focus;
    const from = lookAt(view.origin, focus);
    const distance = Math.hypot(focus.x - view.origin.x, focus.y - view.origin.y, focus.z - view.origin.z);
    const swung = { x: clampPitch(from.x + pitch), y: from.y + yaw, z: 0 };
    const { forward } = angleVectors(swung);
    const want: Vec3 = { x: focus.x - forward.x * distance, y: focus.y - forward.y * distance, z: focus.z - forward.z * distance };
    const origin = clipMove(this.host, focus, want, this.director.subject);
    // turned by as much as the orbit is, from where the director was looking: it lags the focus while
    // turning, and jumping to the focus at the first touch of the mouse would jolt
    const angles = { x: clampPitch(view.angles.x + swung.x - from.x), y: view.angles.y + yaw, z: 0 };
    return { origin, angles };
  }

  private fly(cam: CameraView, seconds: number, keys: ReadonlySet<string>): void {
    const axis = (plus: string[], minus: string[]) => Number(plus.some((k) => keys.has(k))) - Number(minus.some((k) => keys.has(k)));
    const ahead = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
    const side = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']);
    const rise = axis(['Space', 'KeyE'], ['KeyC', 'KeyQ']);
    const { forward, right } = angleVectors(cam.angles);
    const way = {
      x: forward.x * ahead + right.x * side,
      y: forward.y * ahead + right.y * side,
      z: forward.z * ahead + right.z * side + rise,
    };
    const length = Math.hypot(way.x, way.y, way.z);
    if (!length) return;
    const far = ((keys.has('ShiftLeft') || keys.has('ShiftRight') ? FAST_SPEED : FLY_SPEED) * seconds) / length;
    const to = { x: cam.origin.x + way.x * far, y: cam.origin.y + way.y * far, z: cam.origin.z + way.z * far };
    cam.origin = slideMove(this.host, cam.origin, to, this.director.subject);
  }
}
