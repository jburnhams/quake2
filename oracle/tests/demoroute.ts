/**
 * The demo2 attract loop (demos/q2demo1.dm2 in the demo pak, 3.14, 63 s of the original player
 * walking and fighting through "Installation") as a path the fuzzer can follow. The recording has
 * the player's state a frame (10 Hz) but not the usercmds that made it, so a case steers the TS
 * game's player toward where the demo's player was at that time (followDemo) and keeps the usercmds
 * it sent: the route is the loop's, as far as the TS game lets the player walk it.
 */
import { readFileSync } from 'node:fs';
import { PakArchive } from '@quake2ts/engine';
import { FULL_PAK_PATH } from './oracle';
import { readDemo, type DemoTimeline } from '../../apps/explorer/src/labs/demo/timeline';

export const ATTRACT_DEMO = 'demos/q2demo1.dm2';

export interface DemoPoint {
  /** Seconds from the first frame. */
  time: number;
  origin: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  /** Degrees. */
  pitch: number;
  yaw: number;
}

let loaded: DemoPoint[] | undefined;

/** The attract loop's player, a point a frame. */
export function attractLoop(): DemoPoint[] {
  if (loaded) return loaded;
  const buf = readFileSync(FULL_PAK_PATH);
  const pak = PakArchive.fromArrayBuffer('pak0.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const bytes = pak.readFile(ATTRACT_DEMO);
  const demo: DemoTimeline = readDemo(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  loaded = demo.frames.map((fr) => ({
    time: fr.time,
    origin: { ...fr.player.origin },
    velocity: { ...fr.player.velocity },
    pitch: fr.player.viewangles.x,
    yaw: fr.player.viewangles.y,
  }));
  return loaded;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpYaw = (a: number, b: number, t: number) => {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return a + d * t;
};

/** Where the demo's player is at `time` seconds (clamped to the loop), lerped between frames. */
export function demoAt(points: DemoPoint[], time: number): DemoPoint {
  const t = Math.max(0, Math.min(points.at(-1)!.time, time));
  let i = points.findIndex((p) => p.time > t) - 1;
  if (i < 0) i = t >= points.at(-1)!.time ? points.length - 2 : 0;
  const a = points[i]!;
  const b = points[i + 1] ?? a;
  const k = b.time > a.time ? (t - a.time) / (b.time - a.time) : 0;
  // a jump of more than 256 units between frames is a teleport: no lerp
  const far = Math.hypot(b.origin.x - a.origin.x, b.origin.y - a.origin.y) > 256;
  const m = far ? 0 : k;
  return {
    time: t,
    origin: { x: lerp(a.origin.x, b.origin.x, m), y: lerp(a.origin.y, b.origin.y, m), z: lerp(a.origin.z, b.origin.z, m) },
    velocity: { x: lerp(a.velocity.x, b.velocity.x, k), y: lerp(a.velocity.y, b.velocity.y, k), z: lerp(a.velocity.z, b.velocity.z, k) },
    pitch: lerp(a.pitch, b.pitch, k),
    yaw: lerpYaw(a.yaw, b.yaw, k),
  };
}

/**
 * The usercmd that steers a player at `pos` (on the ground or not) toward where the demo's player
 * will be 0.15 s from `time`, looking the way the demo's player looked.
 */
export function followDemo(points: DemoPoint[], time: number, pos: { x: number; y: number; z: number }, onGround: boolean): { forward: number; side: number; buttons: number; pitch: number; yaw: number } {
  const now = demoAt(points, time);
  const ahead = demoAt(points, time + 0.15);
  const dx = ahead.origin.x - pos.x;
  const dy = ahead.origin.y - pos.y;
  const d = Math.hypot(dx, dy);
  const speed = Math.min(400, d * 8);
  const moveYaw = Math.atan2(dy, dx);
  const aimYaw = (now.yaw * Math.PI) / 180;
  const rel = moveYaw - aimYaw;
  // the demo's player rose off the ground faster than a step: it jumped
  const jump = onGround && now.velocity.z > 200;
  return {
    forward: Math.round(speed * Math.cos(rel)),
    side: Math.round(-speed * Math.sin(rel)),
    buttons: jump ? 2 : 0,
    pitch: now.pitch,
    yaw: now.yaw,
  };
}
