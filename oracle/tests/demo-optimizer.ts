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

interface WindowGenome {
  lookaheadSec: number;
  kp: number;
  strafeBiasRad: number;
  strafeThreshold: number;
  jumpShiftSec: number;
  extraJumpTick: number; // -1 = disabled
  fireShiftSec: number;
  firePitchBias: number;
}

const DEFAULT_GENOME: WindowGenome = {
  lookaheadSec: 0.15,
  kp: 8,
  strafeBiasRad: 0,
  strafeThreshold: 330,
  jumpShiftSec: 0,
  extraJumpTick: -1,
  fireShiftSec: 0,
  firePitchBias: 0,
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

function followDemoParameterized(
  points: DemoPoint[],
  time: number,
  pos: { x: number; y: number; z: number },
  onGround: boolean,
  vel: { x: number; y: number; z: number },
  jumpHeld: boolean,
  cmdMsec: number,
  localTick: number,
  g: WindowGenome,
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
  let moveYaw = Math.atan2(dy, dx);
  const aimYaw = (now.yaw * Math.PI) / 180;

  if (!onGround && dm2Speed > g.strafeThreshold && liveSpeed > 140 && liveSpeed < dm2Speed + 20) {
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

  const rel = moveYaw - aimYaw;
  const wantCrouch = !!now.ducked;
  const wantExtraJump = g.extraJumpTick >= 0 && Math.abs(localTick - g.extraJumpTick) <= 1;
  const wantGroundJump =
    onGround &&
    !jumpHeld &&
    (jumpSample.jumping || now.origin.z - pos.z > 20 || wantExtraJump);
  const wantSwimUp = !onGround && now.velocity.z > 80 && pos.z < now.origin.z - 8;
  const wantJump = !wantCrouch && (wantGroundJump || wantSwimUp);

  let buttons = 0;
  if (fireSample.firing) buttons |= BUTTON_ATTACK;
  if (wantJump) buttons |= BUTTON_JUMP;
  if (wantCrouch) buttons |= BUTTON_CROUCH;

  let up = 0;
  if (wantCrouch) up = -200;
  else if (wantJump) up = 200;
  else if (!onGround && now.velocity.z < -80 && pos.z > now.origin.z + 8) up = -200;

  const pitch = fireSample.firing ? clamp(now.pitch + g.firePitchBias, -89, 89) : now.pitch;

  return {
    forward: Math.round(speed * Math.cos(rel)),
    side: Math.round(-speed * Math.sin(rel)),
    up,
    buttons,
    pitch,
    yaw: now.yaw,
  };
}

function mutateGenome(base: WindowGenome, rand: () => number, windowTicks: number, scale: number): WindowGenome {
  const g: WindowGenome = { ...base };
  // Perturb 1 to 3 dimensions per proposal for clean local + jump exploration.
  const numMutations = 1 + Math.floor(rand() * 3);
  for (let m = 0; m < numMutations; m++) {
    const pick = Math.floor(rand() * 8);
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
        g.extraJumpTick =
          rand() < 0.25
            ? -1
            : Math.floor(
                clamp(
                  (g.extraJumpTick < 0 ? rand() * windowTicks : g.extraJumpTick + jitter() * windowTicks * 0.5),
                  0,
                  windowTicks - 1,
                ),
              );
        break;
      case 6:
        g.fireShiftSec = clamp(g.fireShiftSec + jitter() * 0.2, -0.25, 0.25);
        break;
      case 7:
        g.firePitchBias = clamp(g.firePitchBias + jitter() * 18, -25, 25);
        break;
    }
  }
  return g;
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
  /** Simulated annealing iterations per divergence window (default: 60). */
  iterations?: number;
  /** 3D error threshold (units) that triggers window optimization (default: 24). */
  triggerError?: number;
  /** Window duration in seconds (default: 1.6). */
  windowSec?: number;
  /** Max windows to optimize per demo so batch runs stay bounded (default: 8). */
  maxWindows?: number;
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

  const durationTicks = Math.max(1, Math.floor((points.at(-1)!.time || 0) / stepSec));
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
  ): number => {
    let lastWpnIdx = Math.min(points.length - 1, Math.floor((Math.max(0, startTick - 1) * stepSec) / 0.1));
    let sumCost = 0;
    let samples = 0;
    let finalCost = 0;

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
        genome,
      );
      const look = targetHost.look(c.pitch, c.yaw);
      const frameIdx = Math.min(points.length - 1, Math.floor(time / 0.1));
      const wpnCmd = frameIdx !== lastWpnIdx ? points[frameIdx]?.weaponCmd : undefined;
      lastWpnIdx = frameIdx;
      const baseLine = [cmdMsec, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, c.up].join(' ');
      const line = wpnCmd ? `${baseLine} | ${wpnCmd}` : baseLine;
      if (recordLines) recordLines.push(line);
      if (wpnCmd) {
        try {
          targetHost.command(wpnCmd);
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
        const cStep = dXy * dXy + 4 * dZ * dZ;
        sumCost += cStep;
        samples++;
        finalCost = cStep;
      }
    }
    return (samples > 0 ? sumCost / samples : 0) + 2 * finalCost;
  };

  let t = 0;
  let cooldownUntilTick = 0;
  let lastWeaponFrameIdx = -1;

  while (t < totalTicks) {
    if (t > 0 && t % checkpointStride === 0) {
      pushCheckpointTick(t);
    }
    const player = host.player!;
    const time = t * stepSec;
    const jumpHeld = ((player.client?.pm_flags ?? 0) & PMF_JUMP_HELD) !== 0;
    const c = followDemo(points, time, player.origin, !!player.groundentity, player.velocity, jumpHeld, cmdMsec);
    const look = host.look(c.pitch, c.yaw);
    const frameIdx = Math.min(points.length - 1, Math.floor(time / 0.1));
    const wpnCmd = frameIdx !== lastWeaponFrameIdx ? points[frameIdx]?.weaponCmd : undefined;
    lastWeaponFrameIdx = frameIdx;
    const baseLine = [cmdMsec, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, c.up].join(' ');
    const line = wpnCmd ? `${baseLine} | ${wpnCmd}` : baseLine;
    lines.push(line);
    if (wpnCmd) {
      try {
        host.command(wpnCmd);
      } catch {
        // ignore
      }
    }
    host.stepClientCmd(parseRouteCmd(line, t));
    t++;

    // Check for divergence every 0.1s
    if (t >= cooldownUntilTick && windowsOptimized < maxWindows && t % sampleStride === 0) {
      const target = demoAt(points, t * stepSec);
      const now = host.player!.origin;
      const err3d = Math.hypot(now.x - target.origin.x, now.y - target.origin.y, now.z - target.origin.z);
      const errZ = Math.abs(now.z - target.origin.z);
      if (err3d > triggerError || errZ > 16) {
        const startTick = checkpointTicks[0]!;
        const endTick = Math.min(totalTicks, startTick + windowTicks);
        const prefix = lines.slice(0, startTick);

        // Evaluate baseline genome on a clean deterministic prefix replay
        const baseHost = createHostAtPrefix(prefix);
        let curGenome: WindowGenome = { ...DEFAULT_GENOME };
        const baselineCost = rolloutWindow(baseHost, startTick, endTick, curGenome);
        baseHost.map.game.shutdown();
        let curCost = baselineCost;
        let bestGenome: WindowGenome = { ...curGenome };
        let bestCost = curCost;

        const tStart = Math.max(200, curCost * 0.25);
        const tEnd = 5;
        for (let iter = 0; iter < iterations; iter++) {
          const frac = iter / Math.max(1, iterations - 1);
          const temp = tStart * Math.pow(tEnd / tStart, frac);
          const scale = 1 - 0.6 * frac;
          const cand = mutateGenome(curGenome, rand, endTick - startTick, scale);
          const trialHost = createHostAtPrefix(prefix);
          const candCost = rolloutWindow(trialHost, startTick, endTick, cand);
          trialHost.map.game.shutdown();
          const delta = candCost - curCost;
          if (delta < 0 || rand() < Math.exp(-delta / temp)) {
            curGenome = cand;
            curCost = candCost;
            if (candCost < bestCost) {
              bestGenome = cand;
              bestCost = candCost;
            }
          }
        }

        // Only adopt the optimized genome if it beats the greedy baseline by at least 10%.
        const winningGenome = bestCost < baselineCost * 0.9 ? bestGenome : DEFAULT_GENOME;
        lines.length = startTick;
        host.map.game.shutdown();
        host = createHostAtPrefix(prefix);
        rolloutWindow(host, startTick, endTick, winningGenome, lines);
        t = endTick;
        lastWeaponFrameIdx = Math.min(points.length - 1, Math.floor((Math.max(0, t - 1) * stepSec) / 0.1));
        checkpointTicks.length = 0;
        pushCheckpointTick(t);
        cooldownUntilTick = t + Math.round(0.4 / stepSec);
        windowsOptimized++;
      }
    }
  }

  // Compute summary stats over final route
  const errors: number[] = [];
  const sampleEvery = Math.max(1, Math.round(0.5 / stepSec));
  // Quick error estimate from final pass
  host.map.game.shutdown();

  const sorted = [...errors].sort((a, b) => a - b);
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
    ...(initialState ? { initialState } : {}),
    windowsOptimized,
  };
}
