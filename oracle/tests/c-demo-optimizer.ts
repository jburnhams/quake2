/**
 * Phase 1 C-oracle usercmd optimizer: reconstructs exact 125 Hz (or custom clFps) usercmds
 * directly against compiled 1998 Quake II v3.21 C (`oracle/build/q2game321` in `stdio=1` mode),
 * with real 1998 monsters, barrels, movers, and `god=0`.
 *
 * Because every trial runs in the real 1998 C engine with zero BSP reload overhead (~5–15ms/trial),
 * the resulting `.q2rep.json` usercmds are guaranteed valid in original Quake II v3.21 C, giving
 * Phase 2 an exact ground-truth input stream for testing TypeScript engine parity.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { resolve } from 'node:path';
import type { ReplayInitialState } from '@quake2ts/shared';
import { demoAt, followDemo, type DemoPoint } from './demoroute';
import {
  DEFAULT_GENOME,
  followDemoParameterized,
  mutateGenome,
  type WindowGenome,
} from './demo-optimizer';

const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(__dirname, '../build/q2game321');
const PMF_JUMP_HELD = 2;

export interface COracleState {
  origin: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  onGround: boolean;
  waterlevel: number;
  pmFlags: number;
  health: number;
  exited: boolean;
  deltaPitch: number;
  deltaYaw: number;
}

function parseStateLine(line: string): COracleState {
  const p = line.trim().split(/\s+/);
  return {
    origin: { x: Number(p[1]), y: Number(p[2]), z: Number(p[3]) },
    velocity: { x: Number(p[4]), y: Number(p[5]), z: Number(p[6]) },
    onGround: Number(p[7]) !== 0,
    waterlevel: Number(p[8]),
    pmFlags: Number(p[9]),
    health: Number(p[10]),
    exited: Number(p[11]) !== 0,
    deltaPitch: Number(p[12]),
    deltaYaw: Number(p[13]),
  };
}

export class COracleSession {
  private proc: ChildProcessWithoutNullStreams;
  private rl: Interface;
  private queue: Array<{ resolve: (line: string) => void; reject: (err: Error) => void }> = [];
  private buffer: string[] = [];
  private initCmds: string[];
  private stderrBuf = '';
  private closedError: Error | null = null;

  constructor(opts: {
    bspPath: string;
    map: string;
    start: { origin: { x: number; y: number; z: number }; yaw: number };
    skill?: number;
    god?: boolean;
    nomonsters?: boolean;
    initialState?: ReplayInitialState;
    binPath?: string;
  }) {
    const args = [
      opts.bspPath,
      opts.map,
      '0',
      '-',
      'stdio=1',
      `skill=${opts.skill ?? 0}`,
      `god=${opts.god ? '1' : '0'}`,
      ...(opts.nomonsters ? ['nomonsters=1'] : []),
      `start=${opts.start.origin.x},${opts.start.origin.y},${opts.start.origin.z},${opts.start.yaw}`,
    ];
    if (opts.initialState?.velocity) {
      const v = opts.initialState.velocity;
      args.push(`vel=${v.x},${v.y},${v.z}`);
    }
    if (opts.initialState?.health && opts.initialState.health > 0) {
      args.push(`hp=${opts.initialState.health}`);
    }
    this.initCmds = [];
    for (const item of opts.initialState?.giveItems ?? []) {
      this.initCmds.push(`give ${item}`);
    }
    if (opts.initialState?.ammo) {
      for (const [ammoName, count] of Object.entries(opts.initialState.ammo)) {
        if (count > 0) this.initCmds.push(`give ${ammoName} ${count}`);
      }
    }

    this.proc = spawn(opts.binPath ?? Q2GAME321_BIN, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stderr.on('data', (chunk: Buffer) => {
      if (this.stderrBuf.length < 4096) this.stderrBuf += chunk.toString('utf8');
    });
    const failPending = (err: Error) => {
      if (!this.closedError) this.closedError = err;
      while (this.queue.length > 0) {
        this.queue.shift()!.reject(this.closedError);
      }
    };
    this.proc.on('error', (err) => failPending(err));
    this.proc.on('exit', (code, signal) => {
      const detail = this.stderrBuf.trim();
      failPending(
        new Error(
          `q2game321 exited unexpectedly (code=${code}, signal=${signal})${detail ? `: ${detail}` : ''}`,
        ),
      );
    });
    this.rl = createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      const next = this.queue.shift();
      if (next) next.resolve(line);
      else this.buffer.push(line);
    });
  }

  private nextLine(): Promise<string> {
    if (this.buffer.length > 0) return Promise.resolve(this.buffer.shift()!);
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => this.queue.push({ resolve, reject }));
  }

  async ready(): Promise<COracleState> {
    const line = await this.nextLine();
    for (const c of this.initCmds) await this.cmd(c);
    return parseStateLine(line);
  }

  async reset(): Promise<COracleState> {
    this.proc.stdin.write('RESET\n');
    const line = await this.nextLine();
    for (const c of this.initCmds) await this.cmd(c);
    return parseStateLine(line);
  }

  async cmd(text: string): Promise<void> {
    this.proc.stdin.write(`CMD ${text}\n`);
    await this.nextLine();
  }

  async step(routeLine: string): Promise<COracleState> {
    this.proc.stdin.write(`STEP ${routeLine}\n`);
    return parseStateLine(await this.nextLine());
  }

  async batch(routeLines: readonly string[]): Promise<COracleState> {
    this.proc.stdin.write(`BATCH ${routeLines.length}\n`);
    if (routeLines.length > 0) {
      this.proc.stdin.write(`${routeLines.join('\n')}\n`);
    }
    return parseStateLine(await this.nextLine());
  }

  close(): void {
    try {
      this.proc.stdin.write('QUIT\n');
      this.proc.stdin.end();
    } catch {
      // ignore
    }
    this.rl.close();
    this.proc.kill();
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface COptimizeDemoOptions {
  readonly id: string;
  readonly game: string;
  readonly map: string;
  readonly protocol?: number;
  readonly bspPath: string;
  readonly points: DemoPoint[];
  readonly maxTicks?: number;
  readonly clFps?: number;
  readonly skill?: number;
  readonly god?: boolean;
  readonly nomonsters?: boolean;
  readonly initialState?: ReplayInitialState;
  readonly iterations?: number;
  readonly windowSec?: number;
  readonly triggerError?: number;
  readonly maxWindows?: number;
  readonly verbose?: boolean;
}

export interface COptimizedRoute {
  readonly id: string;
  readonly game: string;
  readonly map: string;
  readonly protocol: number;
  readonly start: {
    readonly origin: { x: number; y: number; z: number };
    readonly yaw: number;
    readonly preserveDeltaAngles: boolean;
  };
  readonly god: boolean;
  readonly skill: number;
  readonly tickMs: number;
  readonly ruleset: 'v321';
  readonly initialState?: ReplayInitialState;
  readonly lines: string[];
}

export interface COptimizeDemoResult {
  readonly route: COptimizedRoute;
  readonly medianErr3d: number;
  readonly p95Err3d: number;
  readonly maxErr3d: number;
  readonly endErr3d: number;
  readonly endHealth: number;
  readonly exited: boolean;
}

/**
 * Reconstructs exact 125 Hz (or `clFps`) usercmds directly against compiled 1998 Quake II v3.21 C
 * (`q2game321`) using windowed 2-stage simulated annealing + greedy local polish.
 */
export async function optimizeDemoAgainstCOracle(opts: COptimizeDemoOptions): Promise<COptimizeDemoResult> {
  const { points, map } = opts;
  const startOrigin = { ...points[0]!.origin };
  const startYaw = points[0]!.yaw;
  const cmdMsec = opts.clFps ? Math.max(1, Math.min(255, Math.round(1000 / opts.clFps))) : 8;
  const stepSec = cmdMsec / 1000;
  const iterations = opts.iterations ?? 200;
  const windowSec = opts.windowSec ?? 2.6;
  const triggerError = opts.triggerError ?? 36;
  const maxWindows = opts.maxWindows ?? 16;

  // Trim trailing intermission camera teleports (>800u single-frame jump at end of level)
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

  const session = new COracleSession({
    bspPath: opts.bspPath,
    map,
    start: { origin: startOrigin, yaw: startYaw },
    skill: opts.skill ?? 0,
    god: opts.god ?? false,
    nomonsters: opts.nomonsters ?? false,
    initialState: opts.initialState,
  });

  try {
    let state = await session.ready();
    const lines: string[] = [];
    const rand = mulberry32(1337);
    const checkpointTicks: number[] = [0];
    const pushCheckpointTick = (tick: number) => {
      checkpointTicks.push(tick);
      if (checkpointTicks.length > 3) checkpointTicks.shift();
    };

    const rolloutWindow = async (
      prefix: readonly string[],
      startTick: number,
      endTick: number,
      genome: WindowGenome,
      recordLines?: string[],
    ): Promise<{ cost: number; endState: COracleState }> => {
      let st = await session.reset();
      if (prefix.length > 0) st = await session.batch(prefix);
      let lastWpnIdx = Math.min(points.length - 1, Math.floor((Math.max(0, startTick - 1) * stepSec) / 0.1));
      let sumCost = 0;
      let samples = 0;
      let finalCost = 0;
      const winLen = Math.max(1, endTick - startTick);

      for (let t = startTick; t < endTick; t++) {
        const time = t * stepSec;
        const jumpHeld = (st.pmFlags & PMF_JUMP_HELD) !== 0;
        const c = followDemoParameterized(
          points,
          time,
          st.origin,
          st.onGround,
          st.velocity,
          jumpHeld,
          cmdMsec,
          t - startTick,
          winLen,
          genome,
          st.waterlevel,
        );
        const lookPitch = Math.fround(c.pitch - st.deltaPitch);
        const lookYaw = Math.fround(c.yaw - st.deltaYaw);
        const frameIdx = Math.min(points.length - 1, Math.floor(time / 0.1));
        const wpnCmd = frameIdx !== lastWpnIdx ? points[frameIdx]?.weaponCmd : undefined;
        lastWpnIdx = frameIdx;
        const baseLine = [cmdMsec, c.buttons, lookPitch, lookYaw, 0, c.forward, c.side, c.up].join(' ');
        const line = wpnCmd ? `${baseLine} | ${wpnCmd}` : baseLine;
        if (recordLines) recordLines.push(line);
        st = await session.step(line);

        if ((t - startTick + 1) % sampleStride === 0 || t === endTick - 1) {
          const target = demoAt(points, (t + 1) * stepSec);
          const dXy = Math.hypot(st.origin.x - target.origin.x, st.origin.y - target.origin.y);
          const dZ = Math.abs(st.origin.z - target.origin.z);
          const zWeight = target.origin.z > st.origin.z + 12 ? 8 : 4;
          let cStep = dXy * dXy + zWeight * dZ * dZ;
          if (st.health <= 0) cStep += 1e7;
          sumCost += cStep;
          samples++;
          finalCost = cStep;
        }
      }
      return { cost: (samples > 0 ? sumCost / samples : 0) + 2 * finalCost, endState: st };
    };

    let t = 0;
    let cooldownUntilTick = 0;
    let lastWeaponFrameIdx = -1;
    let windowsOptimized = 0;

    while (t < totalTicks) {
      if (t > 0 && t % checkpointStride === 0) pushCheckpointTick(t);
      const time = t * stepSec;
      const jumpHeld = (state.pmFlags & PMF_JUMP_HELD) !== 0;
      const c = followDemo(points, time, state.origin, state.onGround, state.velocity, jumpHeld, cmdMsec, state.waterlevel);
      const lookPitch = Math.fround(c.pitch - state.deltaPitch);
      const lookYaw = Math.fround(c.yaw - state.deltaYaw);
      const frameIdx = Math.min(points.length - 1, Math.floor(time / 0.1));
      const wpnCmd = frameIdx !== lastWeaponFrameIdx ? points[frameIdx]?.weaponCmd : undefined;
      lastWeaponFrameIdx = frameIdx;
      const baseLine = [cmdMsec, c.buttons, lookPitch, lookYaw, 0, c.forward, c.side, c.up].join(' ');
      const line = wpnCmd ? `${baseLine} | ${wpnCmd}` : baseLine;
      lines.push(line);
      state = await session.step(line);
      t++;

      if (t % sampleStride === 0 && t >= cooldownUntilTick && windowsOptimized < maxWindows) {
        const target = demoAt(points, t * stepSec);
        const err3d = Math.hypot(state.origin.x - target.origin.x, state.origin.y - target.origin.y, state.origin.z - target.origin.z);
        const errZ = Math.abs(state.origin.z - target.origin.z);
        if (err3d > triggerError || errZ > 16 || state.health <= 0) {
          const startTick = checkpointTicks[0]!;
          const endTick = Math.min(totalTicks, startTick + windowTicks);
          const prefix = lines.slice(0, startTick);

          let hasFiring = false;
          let firstFireLocalTick = -1;
          for (let tk = startTick; tk < endTick; tk++) {
            if (demoAt(points, tk * stepSec).firing) {
              hasFiring = true;
              firstFireLocalTick = tk - startTick;
              break;
            }
          }

          const winStartMs = Date.now();
          let curGenome: WindowGenome = { ...DEFAULT_GENOME };
          const baseRes = await rolloutWindow(prefix, startTick, endTick, curGenome);
          let curCost = baseRes.cost;
          let bestGenome: WindowGenome = { ...curGenome };
          let bestCost = curCost;

          const seeds: WindowGenome[] = [{ ...DEFAULT_GENOME, autoDoubleJump: true }];
          if (hasFiring) {
            for (const fs of [-0.1, -0.04, 0.04, 0.1]) {
              for (const fp of [-15, 0, 15, 30]) {
                seeds.push({ ...DEFAULT_GENOME, autoDoubleJump: true, fireShiftSec: fs, firePitchBias: fp });
              }
            }
          }

          const tStart = Math.max(200, curCost * 0.25);
          const tEnd = 5;
          const polishStart = Math.floor(iterations * 0.68);
          let itersRun = 0;

          for (let iter = 0; iter < iterations; iter++) {
            itersRun = iter + 1;
            const inSeed = iter < seeds.length;
            const inPolish = iter >= polishStart;
            if (iter === seeds.length || iter === polishStart) {
              curGenome = { ...bestGenome };
              curCost = bestCost;
            }
            const frac = inPolish
              ? (iter - polishStart) / Math.max(1, iterations - polishStart - 1)
              : iter / Math.max(1, polishStart - 1);
            const temp = inPolish ? 1 : tStart * Math.pow(tEnd / tStart, frac);
            const scale = inPolish ? 0.22 - 0.18 * frac : 1 - 0.55 * frac;
            const cand = inSeed
              ? seeds[iter]!
              : mutateGenome(curGenome, rand, endTick - startTick, scale, hasFiring, firstFireLocalTick);
            const res = await rolloutWindow(prefix, startTick, endTick, cand);
            const delta = res.cost - curCost;
            if (delta < 0 || (!inSeed && !inPolish && rand() < Math.exp(-delta / temp))) {
              curGenome = cand;
              curCost = res.cost;
              if (res.cost < bestCost) {
                bestGenome = cand;
                bestCost = res.cost;
                if (bestCost < 400) break;
              }
            }
          }

          windowsOptimized++;
          const elapsedS = ((Date.now() - winStartMs) / 1000).toFixed(1);
          const adopted = bestCost < baseRes.cost * 0.9;
          if (opts.verbose) {
            console.log(
              `  [C-SA ${opts.id}] win#${windowsOptimized} ${(startTick * stepSec).toFixed(1)}s..${(endTick * stepSec).toFixed(1)}s (${itersRun} iters, ${elapsedS}s): base=${Math.round(baseRes.cost)} -> best=${Math.round(bestCost)} ${adopted ? 'ADOPTED' : 'kept-base'}`,
            );
          }

          const chosen = adopted ? bestGenome : DEFAULT_GENOME;
          const winLines: string[] = [];
          const finalRes = await rolloutWindow(prefix, startTick, endTick, chosen, winLines);
          lines.length = startTick;
          lines.push(...winLines);
          state = finalRes.endState;
          t = endTick;
          cooldownUntilTick = endTick;
          checkpointTicks.length = 0;
          checkpointTicks.push(Math.max(0, endTick - checkpointStride));
          lastWeaponFrameIdx = Math.min(points.length - 1, Math.floor((Math.max(0, endTick - 1) * stepSec) / 0.1));
        }
      }
    }

    // Final full verification pass in C from tick 0
    let verState = await session.reset();
    const errs: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      verState = await session.step(lines[i]!);
      if ((i + 1) % sampleStride === 0 || i === lines.length - 1) {
        const target = demoAt(points, (i + 1) * stepSec);
        errs.push(Math.hypot(verState.origin.x - target.origin.x, verState.origin.y - target.origin.y, verState.origin.z - target.origin.z));
      }
    }
    const sorted = [...errs].sort((a, b) => a - b);
    const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;

    return {
      route: {
        id: opts.id,
        game: opts.game,
        map,
        protocol: opts.protocol ?? 34,
        start: { origin: startOrigin, yaw: startYaw, preserveDeltaAngles: true },
        god: opts.god ?? false,
        skill: opts.skill ?? 0,
        tickMs: cmdMsec,
        ruleset: 'v321',
        initialState: opts.initialState,
        lines,
      },
      medianErr3d: pct(0.5),
      p95Err3d: pct(0.95),
      maxErr3d: sorted.at(-1) ?? 0,
      endErr3d: errs.at(-1) ?? 0,
      endHealth: verState.health,
      exited: verState.exited,
    };
  } finally {
    session.close();
  }
}
