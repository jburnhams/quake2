// The labs' 3D camera: an orbit around a target, in Quake's axes (x forward, y left,
// z up; positive pitch looks down), framed on what a lab draws so all of it is in view.
// Pure, so the framing is tested without WebGL. The input (drags, keys, wheel, touch) is
// strata-react's SceneViewport; its camera turns right and looks up with positive angles, where
// Quake's turn left and look down, so `toCamera` and `fromCamera` are the one place that is said.
import type { OrbitCamera } from 'strata-react/scene';

export type Vec = { readonly x: number; readonly y: number; readonly z: number };

export interface Orbit {
  readonly target: Vec;
  /** Degrees; the direction the camera looks, as a Quake yaw. */
  readonly yaw: number;
  /** Degrees; positive looks down. Kept inside ±89 so the view never flips. */
  readonly pitch: number;
  /** Units from the target. */
  readonly distance: number;
}

const RAD = Math.PI / 180;
export const MIN_DISTANCE = 64;
export const MAX_DISTANCE = 8192;

/** The viewport's camera for an orbit; `standing` puts the eye at the target. */
export function toCamera(o: Orbit, standing = false): OrbitCamera {
  return { target: [o.target.x, o.target.y, o.target.z], distance: standing ? 0 : o.distance, yaw: -o.yaw, pitch: -o.pitch };
}

/** The orbit the viewport's camera is at. A standing eye has no distance of its own, so `distance` says what to keep. */
export function fromCamera(c: OrbitCamera, distance = c.distance): Orbit {
  return { target: { x: c.target[0], y: c.target[1], z: c.target[2] }, yaw: -c.yaw, pitch: -c.pitch, distance };
}

/** A target that moves (a recorded player), and angles the person's own turn is added to. */
export interface LabFollow {
  readonly target: Vec;
  readonly yaw?: number;
  readonly pitch?: number;
}

/** The person's own orbit, moved onto what the camera follows. */
export function following(o: Orbit, follow: LabFollow | undefined): Orbit {
  return follow ? { ...o, target: follow.target, yaw: o.yaw + (follow.yaw ?? 0), pitch: clampPitch(o.pitch + (follow.pitch ?? 0)) } : o;
}

/** The person's own part of an orbit that follows something: what is left once the followed target and angles are taken off. */
export function ownTurn(seen: Orbit, follow: LabFollow | undefined, own: Orbit): Orbit {
  return follow ? { ...seen, target: own.target, yaw: seen.yaw - (follow.yaw ?? 0), pitch: seen.pitch - (follow.pitch ?? 0) } : seen;
}

/**
 * A view of a path from its right side and above (the path runs from its first point to its
 * last), so a jump shows as an arc. Where a level has no room on that side, clipEye pulls the
 * camera in and the arrow keys turn it round.
 */
export function framePoints(points: readonly Vec[]): Orbit {
  if (points.length === 0) return { target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 20, distance: 512 };
  const min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)), z: Math.min(...points.map((p) => p.z)) };
  const max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)), z: Math.max(...points.map((p) => p.z)) };
  const target = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
  const first = points[0]!;
  const last = points.at(-1)!;
  const heading = Math.atan2(last.y - first.y, last.x - first.x) / RAD;
  const extent = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  return { target, yaw: heading + 90, pitch: 35, distance: clampDistance(extent * 0.9 + 160) };
}

const clampDistance = (d: number) => Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, d));
const clampPitch = (p: number) => Math.min(89, Math.max(-89, p));

/** The view in words, for the canvas's description; `standing` for a camera at the target looking out. */
export function describeOrbit(o: Orbit, standing = false): string {
  const compass = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east'];
  const facing = compass[Math.round((((o.yaw % 360) + 360) % 360) / 45) % 8];
  const tilt = o.pitch > 5 ? `looking down ${Math.round(o.pitch)}°` : o.pitch < -5 ? `looking up ${Math.round(-o.pitch)}°` : 'level';
  if (standing) return `Facing ${facing}, ${tilt}.`;
  return `Facing ${facing}, ${tilt}, ${Math.round(o.distance)} units from the middle of what is drawn.`;
}

/**
 * Pulls the camera in towards the target until it is inside the level, as a third-person camera
 * does: the renderer draws what the camera's cluster can see, so an eye in a wall or in the void
 * outside the map sees nothing. `trace` sweeps from the target to the eye and returns how far it
 * got (0 to 1); the eye stops short of whatever it hit.
 */
export function clipEye(target: Vec, eye: Vec, trace: (from: Vec, to: Vec) => number): Vec {
  const fraction = Math.max(0, trace(target, eye) - 0.02);
  return { x: target.x + (eye.x - target.x) * fraction, y: target.y + (eye.y - target.y) * fraction, z: target.z + (eye.z - target.z) * fraction };
}
