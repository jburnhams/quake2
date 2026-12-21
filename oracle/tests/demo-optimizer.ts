/**
 * Windowed Simulated Annealing optimizer for `.dm2` → usercmd conversion.
 *
 * Because `.dm2` only records 10 Hz player state snapshots (not the original 40–125 Hz usercmds),
 * a single greedy `followDemo` pass can miss frame-exact jumps, crate double-jumps, air-strafes,
 * or barrel-jump shots by 1–2 ticks. Whenever a divergence spike (>24u 3D or >16u Z) occurs,
 * this optimizer rewinds `LocalHost` to a recent `createSave` checkpoint and runs Simulated
 * Annealing over a short 1.6s window to find the exact jump/strafe/fire timings that best match
 * the `.dm2` trajectory.
 */
import { applyReplayInitialState, LocalHost } from '@quake2ts/server';
import type { ReplayInitialState, UserCommand } from '@quake2ts/shared';
import type { DemoTimeline } from '../../apps/explorer/src/labs/demo/timeline';
import {
  demoAt,
  detectRemovedMonstersForDemo,
  followDemo,
  type DemoPoint,
  type RecordedDemoRoute,
} from './demoroute';

const PMF_JUMP_HELD = 2;
const BUTTON_ATTACK = 1 << 0;
const BUTTON_JUMP = 1 << 3;
const BUTTON_CROUCH = 1 << 4;

export interface WindowGenome {
  lookaheadSec: number;
  kp: number;
  strafeBiasRad: number;
  strafeThreshold: number;
  jumpShiftSec: number;
  /** Up to 3 explicit jump trigger ticks within the window (-1 = disabled). */
  j1: number;
  j2: number;
  j3: number;
  /** Piecewise heading offsets (radians) for first and second halves of the window. */
  steer1: number;
  steer2: number;
  /** When true, automatically tap jump on every onGround && !jumpHeld tick when dm2 is rising or above pos.z. */
  autoDoubleJump: boolean;
  /** Explicit fire trigger tick (-1 = use dm2 firing signal). */
  fireTick: number;
  fireShiftSec: number;
  firePitchBias: number;
  fireYawBias: number;
}

export const DEFAULT_GENOME: WindowGenome = {
  lookaheadSec: 0.15,
  kp: 8,
  strafeBiasRad: 0,
  strafeThreshold: 330,
  jumpShiftSec: 0,
  j1: -1,
  j2: -1,
  j3: -1,
  steer1: 0,
  steer2: 0,
  autoDoubleJump: false,
  fireTick: -1,
  fireShiftSec: 0,
  firePitchBias: 0,
  fireYawBias: 0,
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function normalizeAngleRad(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function parseRouteCmd(line: string, t: number): UserCommand {
  const [msec, buttons, pitch, yaw, roll, forwardmove, sidemove, upmove] = line
    .split('|')[0]!
    .trim()
    .split(/\s+/)
    .map(Number) as number[];
  return {
    msec,
    buttons,
    angles: { x: pitch, y: yaw, z: roll },
    forwardmove,
    sidemove,
    upmove,
    sequence: t,
    lightlevel: 0,
    impulse: 0,
  } as UserCommand;
}

export function followDemoParameterized(
  points: DemoPoint[],
  time: number,
  pos: { x: number; y: number; z: number },
  onGround: boolean,
  vel: { x: number; y: number; z: number },
  jumpHeld: boolean,
  cmdMsec: number,
  localTick: number,
  windowTicks: number,
  g: WindowGenome,
  waterlevel = 0,
): { forward: number; side: number; up: number; buttons: number; pitch: number; yaw: number } {
  const now = demoAt(points, time);
  const ahead = demoAt(points, time + g.lookaheadSec);
  const jumpSample = demoAt(points, Math.max(0, time + g.jumpShiftSec));
  const fireSample = demoAt(points, Math.max(0, time + g.fireShiftSec));

  const dx = ahead.origin.x - pos.x;
  const dy = ahead.origin.y - pos.y;
  const d = Math.hypot(dx, dy);
  const dm2Speed = Math.hypot(now.velocity.x, now.velocity.y);
  const liveSpeed = Math.hypot(vel.x, vel.y);
  let speed = Math.min(400, d * g.kp);
  const steerBias = localTick < windowTicks * 0.5 ? g.steer1 : g.steer2;
  let moveYaw = Math.atan2(dy, dx) + steerBias;
  const aimYaw = (now.yaw * Math.PI) / 180;

  if (!onGround && dm2Speed > g.strafeThreshold && liveSpeed > 140 && liveSpeed < dm2Speed + 30) {
    const velYaw = Math.atan2(vel.y, vel.x);
    const desiredTurn = normalizeAngleRad(moveYaw - velYaw);
    if (Math.abs(desiredTurn) < 1.6) {
      const accelSpeed = (cmdMsec / 1000) * 300;
      const cosOpt = Math.min(1, Math.max(0, (300 - accelSpeed) / liveSpeed));
      const thetaOpt = clamp(Math.acos(cosOpt) + g.strafeBiasRad, 0.05, Math.PI * 0.55);
      const sign = desiredTurn >= 0 ? 1 : -1;
      const strafeAngle = Math.max(thetaOpt, Math.min(Math.abs(desiredTurn), Math.PI * 0.55));
      moveYaw = velYaw + sign * strafeAngle;
      speed = 400;
    }
  }

  const wantCrouch = !!now.ducked;
  const hasExplicitJumps = g.j1 >= 0 || g.j2 >= 0 || g.j3 >= 0;
  const wantExplicitJump =
    (g.j1 >= 0 && localTick >= g.j1 && localTick <= g.j1 + 3) ||
    (g.j2 >= 0 && localTick >= g.j2 && localTick <= g.j2 + 3) ||
    (g.j3 >= 0 && localTick >= g.j3 && localTick <= g.j3 + 3);
  const wantAutoDouble =
    g.autoDoubleJump &&
    (ahead.velocity.z > 250 || now.velocity.z > 250 || ahead.origin.z - pos.z > 16);
  const wantGroundJump =
    onGround &&
    !jumpHeld &&
    (wantAutoDouble ||
      (hasExplicitJumps
        ? wantExplicitJump
        : jumpSample.jumping || now.origin.z - pos.z > 20));
  const onLadder = !onGround && liveSpeed < 100 && dm2Speed < 120;
  const wantSwimUp = (waterlevel > 0 || onLadder) && !onGround && now.velocity.z > 80 && pos.z < now.origin.z - 8;
  const wantJump = !wantCrouch && (wantGroundJump || wantSwimUp);

  const wantFire =
    g.fireTick >= 0
      ? localTick >= g.fireTick && localTick <= g.fireTick + 2
      : fireSample.firing;

  let buttons = 0;
  if (wantFire) buttons |= BUTTON_ATTACK;
  if (wantJump) buttons |= BUTTON_JUMP;
  if (wantCrouch) buttons |= BUTTON_CROUCH;

  let up = 0;
  if (wantCrouch) up = -200;
  else if (wantJump) up = 200;
  else if ((waterlevel > 0 || onLadder) && !onGround && now.velocity.z < -80 && pos.z > now.origin.z + 8) up = -200;

  const pitch = wantFire ? clamp(now.pitch + g.firePitchBias, -89, 89) : now.pitch;
  const yaw = wantFire ? now.yaw + g.fireYawBias : now.yaw;
  const rel = moveYaw - ((yaw * Math.PI) / 180);

  return {
    forward: Math.round(speed * Math.cos(rel)),
    side: Math.round(-speed * Math.sin(rel)),
    up,
    buttons,
    pitch,
    yaw,
  };
}

function mutateJumpTick(cur: number, rand: () => number, windowTicks: number, scale: number): number {
  if (rand() < 0.15) return -1;
  if (cur < 0) return Math.floor(rand() * windowTicks);
  return Math.floor(clamp(cur + (rand() * 2 - 1) * scale * windowTicks * 0.4, 0, windowTicks - 1));
}

export function mutateGenome(
  base: WindowGenome,
  rand: () => number,
  windowTicks: number,
  scale: number,
  hasFiring: boolean,
  firstFireLocalTick = -1,
): WindowGenome {
  const g: WindowGenome = { ...base };
  const numMutations = 1 + Math.floor(rand() * 3);
  const dimCount = hasFiring ? 15 : 11;
  for (let m = 0; m < numMutations; m++) {
    const pick = Math.floor(rand() * dimCount);
    const jitter = () => (rand() * 2 - 1) * scale;
    switch (pick) {
      case 0:
        g.lookaheadSec = clamp(g.lookaheadSec + jitter() * 0.1, 0.03, 0.28);
        break;
      case 1:
        g.kp = clamp(g.kp + jitter() * 5, 4, 16);
        break;
      case 2:
        g.strafeBiasRad = clamp(g.strafeBiasRad + jitter() * 0.35, -0.45, 0.45);
        break;
      case 3:
        g.strafeThreshold = clamp(g.strafeThreshold + jitter() * 60, 240, 360);
        break;
      case 4:
        g.jumpShiftSec = clamp(g.jumpShiftSec + jitter() * 0.2, -0.25, 0.25);
        break;
      case 5:
        g.j1 = mutateJumpTick(g.j1, rand, windowTicks, scale);
        break;
      case 6:
        g.j2 = mutateJumpTick(g.j2, rand, windowTicks, scale);
        break;
      case 7:
        g.j3 = mutateJumpTick(g.j3, rand, windowTicks, scale);
        break;
      case 8:
        g.steer1 = clamp(g.steer1 + jitter() * 0.5, -0.8, 0.8);
        break;
      case 9:
        g.steer2 = clamp(g.steer2 + jitter() * 0.5, -0.8, 0.8);
        break;
      case 10:
        g.autoDoubleJump = !g.autoDoubleJump;
        break;
      case 11:
        if (g.fireTick < 0 && firstFireLocalTick >= 0) {
          g.fireTick = Math.floor(clamp(firstFireLocalTick + (rand() * 2 - 1) * 30, 0, windowTicks - 1));
        } else {
          g.fireTick = mutateJumpTick(g.fireTick, rand, windowTicks, scale);
        }
        break;
      case 12:
        g.fireShiftSec = clamp(g.fireShiftSec + jitter() * 0.25, -0.3, 0.3);
        break;
      case 13:
        g.firePitchBias = clamp(g.firePitchBias + jitter() * 25, -45, 45);
        break;
      case 14:
        g.fireYawBias = clamp(g.fireYawBias + jitter() * 25, -45, 45);
        break;
    }
  }
  return g;
}

interface FastPlayerSnapshot {
  origin: { x: number; y: number; z: number };
  old_origin: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  angles: { x: number; y: number; z: number };
  mins: { x: number; y: number; z: number };
  maxs: { x: number; y: number; z: number };
  viewheight: number;
  waterlevel: number;
  watertype: number;
  groundentity: unknown;
  groundentity_linkcount: number;
  flags: number;
  health: number;
  clientFields: Record<string, unknown>;
  hostFrame: number;
  hostSentFrame: boolean;
  hostTimeMs: number;
  hostMsecAccum: number;
  gameTimeSeconds: number;
}

function captureFastPlayerSnapshot(host: LocalHost): FastPlayerSnapshot {
  const p = host.player!;
  const c = p.client as unknown as Record<string, unknown>;
  const clientFields: Record<string, unknown> = {
    pm_flags: c.pm_flags,
    pm_time: c.pm_time,
    pm_type: c.pm_type,
    buttons: c.buttons,
    oldbuttons: c.oldbuttons,
    latched_buttons: c.latched_buttons,
    v_angle: c.v_angle ? { ...(c.v_angle as object) } : undefined,
    cmd_angles: c.cmd_angles ? { ...(c.cmd_angles as object) } : undefined,
    delta_angles: c.delta_angles ? { ...(c.delta_angles as object) } : undefined,
    ps: c.ps ? structuredClone(c.ps) : undefined,
    weaponstate: c.weaponstate,
    weapon_think_time: c.weapon_think_time,
    weapon_fire_finished: c.weapon_fire_finished,
    weapon_thunk: c.weapon_thunk,
    next_drown_time: c.next_drown_time,
    old_waterlevel: c.old_waterlevel,
    fall_time: c.fall_time,
    fall_value: c.fall_value,
  };
  const h = host as unknown as Record<string, unknown>;
  return {
    origin: { ...p.origin },
    old_origin: { ...p.old_origin },
    velocity: { ...p.velocity },
    angles: { ...p.angles },
    mins: { ...p.mins },
    maxs: { ...p.maxs },
    viewheight: p.viewheight,
    waterlevel: p.waterlevel,
    watertype: p.watertype,
    groundentity: p.groundentity,
    groundentity_linkcount: p.groundentity_linkcount,
    flags: p.flags,
    health: p.health,
    clientFields,
    hostFrame: h.frameNumber as number,
    hostSentFrame: h.sentFrame as boolean,
    hostTimeMs: h.timeMs as number,
    hostMsecAccum: h.clientMsecAccum as number,
    gameTimeSeconds: host.map.game.entities.timeSeconds,
  };
}

function restoreFastPlayerSnapshot(host: LocalHost, snap: FastPlayerSnapshot): void {
  const p = host.player!;
  p.origin = { ...snap.origin };
  p.old_origin = { ...snap.old_origin };
  p.velocity = { ...snap.velocity };
  p.angles = { ...snap.angles };
  p.mins = { ...snap.mins };
  p.maxs = { ...snap.maxs };
  p.viewheight = snap.viewheight;
  p.waterlevel = snap.waterlevel;
  p.watertype = snap.watertype;
  p.groundentity = snap.groundentity as typeof p.groundentity;
  p.groundentity_linkcount = snap.groundentity_linkcount;
  p.flags = snap.flags;
  p.health = snap.health;
  const c = p.client as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(snap.clientFields)) {
    if (v !== undefined) {
      c[k] = typeof v === 'object' && v !== null ? structuredClone(v) : v;
    }
  }
  const h = host as unknown as Record<string, unknown>;
  h.frameNumber = snap.hostFrame;
  h.sentFrame = snap.hostSentFrame;
  h.timeMs = snap.hostTimeMs;
  h.clientMsecAccum = snap.hostMsecAccum;
  const ents = host.map.game.entities as unknown as Record<string, unknown>;
  ents.currentTimeSeconds = snap.gameTimeSeconds;
  if (ents.pool && typeof ents.pool === 'object') {
    (ents.pool as Record<string, unknown>).now = snap.gameTimeSeconds;
  }
  if (ents.targetAwareness && typeof ents.targetAwareness === 'object') {
    (ents.targetAwareness as Record<string, unknown>).timeSeconds = snap.gameTimeSeconds;
  }
  host.map.world.link(p);
}

/** Captures a lightweight fingerprint of non-player dynamic world movers/triggers to detect world mutation. */
function snapshotWorldMovers(host: LocalHost): string {
  const parts: string[] = [];
  host.map.game.entities.forEachEntity((e) => {
    if (!e.inUse || e.classname === 'player') return;
    if (e.model?.startsWith('*') || e.classname.startsWith('trigger_')) {
      parts.push(
        `${e.index}:${Math.round(e.origin.x)},${Math.round(e.origin.y)},${Math.round(e.origin.z)}:${e.nextthink.toFixed(2)}`,
      );
    }
  });
  return parts.join('|');
}

export interface OptimizeDemoOptions {
  id: string;
  game: string;
  map: string;
  protocol: number;
  mapBytes: Uint8Array;
  points: DemoPoint[];
  maxTicks?: number;
  god?: boolean;
  initialState?: ReplayInitialState;
  demo?: DemoTimeline;
  clFps?: number;
  /** Engine gameplay ruleset (`'rerelease'` default, or `'v321'` for classic v3.20/3.21 demos). */
  ruleset?: 'rerelease' | 'v321';
  /** Simulated annealing iterations per divergence window (default: 60). */
  iterations?: number;
  /** 3D error threshold (units) that triggers window optimization (default: 24). */
  triggerError?: number;
  /** Window duration in seconds (default: 1.6). */
  windowSec?: number;
  /** Max windows to optimize per demo so batch runs stay bounded (default: 8). */
  maxWindows?: number;
  /** Log per-window SA progress to stderr. */
  verbose?: boolean;
}

/**
 * Generates an optimized usercmd route using greedy `followDemo` plus windowed Simulated
 * Annealing whenever 3D trajectory error exceeds `triggerError`.
 */
export function optimizeDemoUsercmds(opts: OptimizeDemoOptions): RecordedDemoRoute & { windowsOptimized: number } {
  const { id, game, map, protocol, mapBytes, points } = opts;
  let initialState = opts.initialState ? { ...opts.initialState } : undefined;
  const cmdMsec = opts.clFps && opts.clFps > 0 ? Math.max(1, Math.min(25, Math.round(1000 / opts.clFps))) : 25;
  const stepSec = cmdMsec / 1000;
  const iterations = opts.iterations ?? 60;
  const triggerError = opts.triggerError ?? 24;
  const windowSec = opts.windowSec ?? 2.0;
  const maxWindows = opts.maxWindows ?? 8;

  const p0 = points[0]!;
  const startOrigin = { x: Math.round(p0.origin.x), y: Math.round(p0.origin.y), z: Math.round(p0.origin.z) };
  const startYaw = Math.round(p0.yaw);
  const start = `${startOrigin.x},${startOrigin.y},${startOrigin.z},${startYaw}`;
  const mapPath = `maps/${map}.bsp`;

  const createHost = (): LocalHost => {
    const h = new LocalHost({
      readFile: (p) => (p === mapPath ? mapBytes : undefined),
      seed: 5489,
      ruleset: opts.ruleset,
    });
    h.loadMap(map);
    const p = h.player!;
    p.origin = { ...startOrigin };
    p.old_origin = { ...startOrigin };
    p.angles = { x: 0, y: startYaw, z: 0 };
    if (opts.god !== false) p.flags |= 0x00000010;
    h.map.world.link(p);
    if (initialState) {
      applyReplayInitialState(h, initialState);
    }
    return h;
  };

  let host = new LocalHost({
    readFile: (p) => (p === mapPath ? mapBytes : undefined),
    seed: 5489,
    ruleset: opts.ruleset,
  });
  host.loadMap(map);
  const player0 = host.player!;
  player0.origin = { ...startOrigin };
  player0.old_origin = { ...startOrigin };
  player0.angles = { x: 0, y: startYaw, z: 0 };
  if (opts.god !== false) player0.flags |= 0x00000010;
  host.map.world.link(player0);
  if (opts.demo) {
    const removedMonsters = detectRemovedMonstersForDemo(opts.demo, host);
    if (removedMonsters.length > 0) {
      initialState = { ...(initialState ?? {}), removedMonsters };
    }
  }
  if (initialState) {
    applyReplayInitialState(host, initialState);
  }

  // Trim trailing intermission camera teleports (a >800u single-frame jump at the end of a level)
  // so the final optimization window steers into the exit trigger rather than backward toward the camera.
  let effectiveEndTime = points.at(-1)!.time || 0;
  for (let i = Math.max(1, points.length - 5); i < points.length; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    if (Math.hypot(cur.origin.x - prev.origin.x, cur.origin.y - prev.origin.y, cur.origin.z - prev.origin.z) > 800) {
      effectiveEndTime = prev.time;
      break;
    }
  }
  const durationTicks = Math.max(1, Math.floor(effectiveEndTime / stepSec));
  const totalTicks = Math.min(opts.maxTicks ?? durationTicks, durationTicks);
  const windowTicks = Math.max(8, Math.round(windowSec / stepSec));
  const checkpointStride = Math.max(1, Math.round(0.4 / stepSec));
  const sampleStride = Math.max(1, Math.round(0.1 / stepSec));

  const lines: string[] = [];
  const rand = mulberry32(1337);
  let windowsOptimized = 0;

  // Replay exact prefix on a fresh LocalHost so every SA trial preserves 100% of entity
  // callbacks (think/touch/use/moveinfo), PRNG state, and player.client movement state.
  const createHostAtPrefix = (prefixLines: readonly string[]): LocalHost => {
    const trialHost = createHost();
    for (let i = 0; i < prefixLines.length; i++) {
      const raw = prefixLines[i]!;
      const parts = raw.split('|');
      for (let k = 1; k < parts.length; k++) {
        const c = parts[k]!.trim();
        if (c) {
          try { trialHost.command(c); } catch { /* ignore */ }
        }
      }
      trialHost.stepClientCmd(parseRouteCmd(raw, i));
    }
    return trialHost;
  };

  const pointByDecisec = new Map<number, DemoPoint>();
  for (const pt of points) {
    pointByDecisec.set(Math.round(pt.time * 10), pt);
  }
  const cmdsForStep = (frameIdx: number): string[] => {
    const nextPt = pointByDecisec.get(frameIdx + 1);
    return [nextPt?.weaponCmd, ...(nextPt?.extraCmds ?? [])].filter((c): c is string => Boolean(c));
  };

  const checkpointTicks: number[] = [0];
  const pushCheckpointTick = (tick: number) => {
    checkpointTicks.push(tick);
    if (checkpointTicks.length > 3) checkpointTicks.shift();
  };

  const rolloutWindow = (
    targetHost: LocalHost,
    startTick: number,
    endTick: number,
    genome: WindowGenome,
    recordLines?: string[],
    recordErrors?: Map<number, number>,
  ): number => {
    let lastWpnIdx = Math.min(points.length - 1, Math.floor((Math.max(0, startTick - 1) * stepSec) / 0.1));
    let sumCost = 0;
    let samples = 0;
    let finalCost = 0;
    const winLen = Math.max(1, endTick - startTick);

    for (let t = startTick; t < endTick; t++) {
      const player = targetHost.player!;
      const time = t * stepSec;
      const jumpHeld = ((player.client?.pm_flags ?? 0) & PMF_JUMP_HELD) !== 0;
      const c = followDemoParameterized(
        points,
        time,
        player.origin,
        !!player.groundentity,
        player.velocity,
        jumpHeld,
        cmdMsec,
        t - startTick,
        winLen,
        genome,
        player.waterlevel ?? 0,
      );
      const look = targetHost.look(c.pitch, c.yaw);
      const frameIdx = Math.floor(time / 0.1 + 1e-9);
      const stepCmds = frameIdx !== lastWpnIdx ? cmdsForStep(frameIdx) : [];
      lastWpnIdx = frameIdx;
      const baseLine = [cmdMsec, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, c.up].join(' ');
      const line = stepCmds.length > 0 ? `${baseLine} | ${stepCmds.join(' | ')}` : baseLine;
      if (recordLines) recordLines.push(line);
      for (const cmd of stepCmds) {
        try {
          targetHost.command(cmd);
        } catch {
          // ignore
        }
      }
      targetHost.stepClientCmd(parseRouteCmd(line, t));

      if ((t - startTick + 1) % sampleStride === 0 || t === endTick - 1) {
        const target = demoAt(points, (t + 1) * stepSec);
        const now = targetHost.player!.origin;
        const dXy = Math.hypot(now.x - target.origin.x, now.y - target.origin.y);
        const dZ = Math.abs(now.z - target.origin.z);
        const zWeight = target.origin.z > now.z + 12 ? 8 : 4;
        const cStep = dXy * dXy + zWeight * dZ * dZ;
        sumCost += cStep;
        samples++;
        finalCost = cStep;
        if (recordErrors) {
          recordErrors.set(t + 1, Math.hypot(dXy, dZ));
        }
      }
    }
    return (samples > 0 ? sumCost / samples : 0) + 2 * finalCost;
  };

  let t = 0;
  let cooldownUntilTick = 0;
  let lastWeaponFrameIdx = -1;
  const errorByTick = new Map<number, number>();

  while (t < totalTicks) {
    if (t > 0 && t % checkpointStride === 0) {
      pushCheckpointTick(t);
    }
    const player = host.player!;
    const time = t * stepSec;
    const jumpHeld = ((player.client?.pm_flags ?? 0) & PMF_JUMP_HELD) !== 0;
    const c = followDemo(points, time, player.origin, !!player.groundentity, player.velocity, jumpHeld, cmdMsec, player.waterlevel ?? 0);
    const look = host.look(c.pitch, c.yaw);
    const frameIdx = Math.floor(time / 0.1 + 1e-9);
    const stepCmds = frameIdx !== lastWeaponFrameIdx ? cmdsForStep(frameIdx) : [];
    lastWeaponFrameIdx = frameIdx;
    const baseLine = [cmdMsec, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, c.up].join(' ');
    const line = stepCmds.length > 0 ? `${baseLine} | ${stepCmds.join(' | ')}` : baseLine;
    lines.push(line);
    for (const cmd of stepCmds) {
      try {
        host.command(cmd);
      } catch {
        // ignore
      }
    }
    host.stepClientCmd(parseRouteCmd(line, t));
    t++;

    // Check for divergence every 0.1s (and always sample the final tick for short routes)
    if (t % sampleStride === 0 || t === totalTicks) {
      const target = demoAt(points, t * stepSec);
      const now = host.player!.origin;
      const err3d = Math.hypot(now.x - target.origin.x, now.y - target.origin.y, now.z - target.origin.z);
      const errZ = Math.abs(now.z - target.origin.z);
      errorByTick.set(t, err3d);

      if (
        t % sampleStride === 0 &&
        t >= cooldownUntilTick &&
        windowsOptimized < maxWindows &&
        (err3d > triggerError || errZ > 16)
      ) {
        const startTick = checkpointTicks[0]!;
        const endTick = Math.min(totalTicks, startTick + windowTicks);
        const prefix = lines.slice(0, startTick);

        // Detect firing on the exact command ticks that rolloutWindow will evaluate.
        let hasFiring = false;
        let firstFireLocalTick = -1;
        for (let tk = startTick; tk < endTick; tk++) {
          if (demoAt(points, tk * stepSec).firing) {
            hasFiring = true;
            firstFireLocalTick = tk - startTick;
            break;
          }
        }

        // Create clean checkpoint host at `startTick` and inspect nearby barrels/buttons BEFORE
        // running the baseline rollout (so a barrel destroyed during the greedy pass isn't missed).
        const baseHost = createHostAtPrefix(prefix);
        const worldBefore = snapshotWorldMovers(baseHost);
        let needsFullWorldFire = false;
        if (hasFiring) {
          const pFire = demoAt(points, (startTick + Math.max(0, firstFireLocalTick)) * stepSec).origin;
          baseHost.map.game.entities.forEachEntity((e) => {
            if (needsFullWorldFire) return;
            if (e.classname !== 'misc_explobox' && !(e.classname === 'func_button' && e.health > 0)) return;
            const cx = (e.absmin.x !== 0 || e.absmax.x !== 0) ? (e.absmin.x + e.absmax.x) / 2 : e.origin.x;
            const cy = (e.absmin.y !== 0 || e.absmax.y !== 0) ? (e.absmin.y + e.absmax.y) / 2 : e.origin.y;
            const cz = (e.absmin.z !== 0 || e.absmax.z !== 0) ? (e.absmin.z + e.absmax.z) / 2 : e.origin.z;
            if (Math.hypot(cx - pFire.x, cy - pFire.y, cz - pFire.z) < 220) {
              needsFullWorldFire = true;
            }
          });
        }

        let curGenome: WindowGenome = { ...DEFAULT_GENOME };
        const baselineCost = rolloutWindow(baseHost, startTick, endTick, curGenome);
        baseHost.map.game.shutdown();
        let curCost = baselineCost;
        let bestGenome: WindowGenome = { ...curGenome };
        let bestCost = curCost;
        const topCandidates: Array<{ cost: number; genome: WindowGenome }> = [];
        const recordTop = (cost: number, genome: WindowGenome) => {
          if (cost >= baselineCost * 0.9) return;
          if (topCandidates.some((c) => Math.abs(c.cost - cost) < 1e-6)) return;
          topCandidates.push({ cost, genome: { ...genome } });
          topCandidates.sort((a, b) => a.cost - b.cost);
          if (topCandidates.length > 3) topCandidates.length = 3;
        };

        const tStart = Math.max(200, curCost * 0.25);
        const tEnd = 5;
        const winStartMs = Date.now();
        let itersRun = 0;

        const polishStartFast = Math.floor(iterations * 0.7);
        if (!needsFullWorldFire) {
          let fastHost = createHostAtPrefix(prefix);
          let snap = captureFastPlayerSnapshot(fastHost);
          for (let iter = 0; iter < iterations; iter++) {
            itersRun = iter + 1;
            const inPolish = iter >= polishStartFast;
            if (iter === polishStartFast) {
              curGenome = { ...bestGenome };
              curCost = bestCost;
            }
            const frac = inPolish
              ? (iter - polishStartFast) / Math.max(1, iterations - polishStartFast - 1)
              : iter / Math.max(1, polishStartFast - 1);
            const temp = inPolish ? 1 : tStart * Math.pow(tEnd / tStart, frac);
            const scale = inPolish ? 0.25 - 0.2 * frac : 1 - 0.55 * frac;
            const cand =
              iter === 0
                ? { ...DEFAULT_GENOME, autoDoubleJump: true }
                : mutateGenome(curGenome, rand, endTick - startTick, scale, hasFiring, firstFireLocalTick);
            restoreFastPlayerSnapshot(fastHost, snap);
            const candCost = rolloutWindow(fastHost, startTick, endTick, cand);
            // If this trial triggered a door/lift/trigger mutation, recreate fastHost cleanly so
            // subsequent trials never inherit mutated world state.
            if (snapshotWorldMovers(fastHost) !== worldBefore) {
              fastHost.map.game.shutdown();
              fastHost = createHostAtPrefix(prefix);
              snap = captureFastPlayerSnapshot(fastHost);
            }
            recordTop(candCost, cand);
            const delta = candCost - curCost;
            if (delta < 0 || (!inPolish && rand() < Math.exp(-delta / temp))) {
              curGenome = cand;
              curCost = candCost;
              if (candCost < bestCost) {
                bestGenome = cand;
                bestCost = candCost;
                if (bestCost < 400) break;
              }
            }
          }
          fastHost.map.game.shutdown();
        } else {
          // Barrel-jump / shootable-button windows run full-world prefix replays so explosions
          // and triggers are simulated faithfully on every SA trial. Scale iteration count by
          // measured per-trial wall time (target ~35s budget, clamped to [25, min(iterations, 200)]).
          const fireSeeds: WindowGenome[] = [];
          for (const fs of [-0.1, -0.04, 0.04]) {
            for (const fp of [-10, 0, 10]) {
              fireSeeds.push({ ...DEFAULT_GENOME, autoDoubleJump: true, fireShiftSec: fs, firePitchBias: fp });
            }
          }
          let firingIters = Math.min(iterations, 200);
          let polishStartFire = Math.floor(firingIters * 0.65);
          for (let iter = 0; iter < firingIters; iter++) {
            const iterStartMs = Date.now();
            itersRun = iter + 1;
            const inPolish = iter >= polishStartFire;
            if (iter === polishStartFire) {
              curGenome = { ...bestGenome };
              curCost = bestCost;
            }
            const frac = inPolish
              ? (iter - polishStartFire) / Math.max(1, firingIters - polishStartFire - 1)
              : iter / Math.max(1, polishStartFire - 1);
            const temp = inPolish ? 1 : tStart * Math.pow(tEnd / tStart, frac);
            const scale = inPolish ? 0.22 - 0.18 * frac : 1 - 0.55 * frac;
            const cand =
              iter < fireSeeds.length
                ? fireSeeds[iter]!
                : mutateGenome(curGenome, rand, endTick - startTick, scale, true, firstFireLocalTick);
            const trialHost = createHostAtPrefix(prefix);
            const candCost = rolloutWindow(trialHost, startTick, endTick, cand);
            trialHost.map.game.shutdown();
            if (iter === 0) {
              const iterMs = Math.max(20, Date.now() - iterStartMs);
              const maxBudget = Math.max(1, Math.min(iterations, 200));
              const minBudget = Math.min(25, maxBudget);
              firingIters = clamp(Math.floor(35_000 / iterMs), minBudget, maxBudget);
              polishStartFire = Math.floor(firingIters * 0.65);
            }
            recordTop(candCost, cand);
            const delta = candCost - curCost;
            if (delta < 0 || (!inPolish && rand() < Math.exp(-delta / temp))) {
              curGenome = cand;
              curCost = candCost;
              if (candCost < bestCost) {
                bestGenome = cand;
                bestCost = candCost;
                if (bestCost < 400) break;
              }
            }
          }
        }

        // Verify the top candidates on a fresh LocalHost so world/mover/monster interactions
        // match 100% deterministically, and adopt only if the best verified candidate beats the
        // baseline by at least 10%.
        let winningGenome: WindowGenome = DEFAULT_GENOME;
        let verifiedCost = baselineCost;
        if (topCandidates.length > 0 && bestCost < baselineCost * 0.9) {
          for (const cand of topCandidates) {
            const verifyHost = createHostAtPrefix(prefix);
            const vCost = rolloutWindow(verifyHost, startTick, endTick, cand.genome);
            verifyHost.map.game.shutdown();
            if (vCost < verifiedCost) {
              verifiedCost = vCost;
              if (vCost < baselineCost * 0.9) {
                winningGenome = cand.genome;
              }
            }
          }
        }
        if (opts.verbose) {
          const adopted = winningGenome !== DEFAULT_GENOME ? 'ADOPTED' : 'kept-base';
          console.error(
            `  [SA ${id}] win#${windowsOptimized + 1} ${(startTick * stepSec).toFixed(1)}s..${(endTick * stepSec).toFixed(1)}s ` +
              `(${needsFullWorldFire ? 'fire' : 'fast'}, ${itersRun} iters, ${((Date.now() - winStartMs) / 1000).toFixed(1)}s): ` +
              `base=${baselineCost.toFixed(0)} -> best=${bestCost.toFixed(0)} (ver=${verifiedCost.toFixed(0)}) ${adopted}`,
          );
        }

        lines.length = startTick;
        for (const k of errorByTick.keys()) {
          if (k > startTick) errorByTick.delete(k);
        }
        host.map.game.shutdown();
        host = createHostAtPrefix(prefix);
        rolloutWindow(host, startTick, endTick, winningGenome, lines, errorByTick);
        t = endTick;
        lastWeaponFrameIdx = Math.min(points.length - 1, Math.floor((Math.max(0, t - 1) * stepSec) / 0.1));
        checkpointTicks.length = 0;
        pushCheckpointTick(t);
        cooldownUntilTick = t + Math.round(0.4 / stepSec);
        windowsOptimized++;
      }
    }
  }

  host.map.game.shutdown();

  const sorted = [...errorByTick.values()].sort((a, b) => a - b);
  return {
    id,
    game,
    map,
    protocol,
    start,
    lines,
    medianError: sorted[Math.floor(sorted.length / 2)] ?? 0,
    maxError: sorted[sorted.length - 1] ?? 0,
    ...(cmdMsec !== 25 ? { tickMs: cmdMsec } : {}),
    ...(opts.ruleset && opts.ruleset !== 'rerelease' ? { ruleset: opts.ruleset } : {}),
    ...(initialState ? { initialState } : {}),
    windowsOptimized,
  };
}
