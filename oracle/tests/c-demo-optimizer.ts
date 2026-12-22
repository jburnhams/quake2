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
import { cpus } from 'node:os';
import { createInterface, type Interface } from 'node:readline';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReplayInitialState } from '@quake2ts/shared';
import { demoAt, followDemo, type DemoPoint } from './demoroute';
import {
  DEFAULT_GENOME,
  followDemoParameterized,
  mutateGenome,
  type WindowGenome,
} from './demo-optimizer';

const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(dirname(fileURLToPath(import.meta.url)), '../build/q2game321');
const PMF_JUMP_HELD = 2;

/** Builds replay-only initialization commands for `q2game321`, matching `applyReplayInitialState`. */
export function replayInitialStateCommands(state?: ReplayInitialState): string[] {
  if (!state) return [];
  const out: string[] = [];
  if (state.maxHealth && state.maxHealth > 0) {
    out.push(`@maxhealth ${Math.round(state.maxHealth)}`);
  }
  if (typeof state.serverflags === 'number' && state.serverflags !== 0) {
    out.push(`@serverflags ${state.serverflags}`);
  }
  if (state.armor && state.armor > 0) {
    const armorType = state.armorType === 'body' ? 'body' : state.armorType === 'combat' ? 'combat' : 'jacket';
    out.push(`give ${armorType} armor`, `@armor ${armorType} ${state.armor}`);
  }
  for (const item of state.giveItems ?? []) out.push(`give ${item}`);
  if (state.weaponCmd) {
    const weaponName = state.weaponCmd.replace(/^use\s+/i, '').trim();
    if (weaponName) out.push(`give ${weaponName}`, `@weapon ${weaponName}`);
  } else if (state.giveItems?.length) {
    out.push('@weapon blaster');
  }
  // Weapon and bandolier/pack grants alter ammo/caps; restore exact counts afterwards instead of adding twice.
  for (const [ammoName, count] of Object.entries(state.ammo ?? {})) {
    if (Number.isFinite(count) && count >= 0) out.push(`@ammo ${ammoName} ${Math.round(count)}`);
  }
  if (state.powerArmor) {
    out.push(`@powerarmor ${state.powerArmor} 1`);
  }
  if (state.quadSec && state.quadSec > 0) out.push(`@quad ${state.quadSec}`);
  if (state.invulnSec && state.invulnSec > 0) out.push(`@invuln ${state.invulnSec}`);
  if (state.enviroSec && state.enviroSec > 0) out.push(`@enviro ${state.enviroSec}`);
  if (state.breatherSec && state.breatherSec > 0) out.push(`@breather ${state.breatherSec}`);
  for (const model of state.removedBrushes ?? []) {
    out.push(`@removebrush ${model}`);
  }
  for (const brush of state.movedBrushes ?? []) {
    out.push(`@brush ${brush.model} ${brush.origin.x} ${brush.origin.y} ${brush.origin.z}`);
    if (brush.angles) out.push(`@angles ${brush.model} ${brush.angles.x} ${brush.angles.y} ${brush.angles.z}`);
    if (brush.velocity) out.push(`@velocity ${brush.model} ${brush.velocity.x} ${brush.velocity.y} ${brush.velocity.z}`);
    if (brush.angularVelocity) out.push(`@avelocity ${brush.model} ${brush.angularVelocity.x} ${brush.angularVelocity.y} ${brush.angularVelocity.z}`);
  }
  // Remove monsters against pre-restore spawn positions before moving living actors.
  for (const pos of state.removedMonsters ?? []) out.push(`@remove ${pos.x} ${pos.y} ${pos.z}`);
  for (const actor of state.initialActors ?? []) {
    out.push(`@actor ${actor.id} ${actor.origin.x} ${actor.origin.y} ${actor.origin.z}${actor.angles ? ` ${actor.angles.x} ${actor.angles.y} ${actor.angles.z}` : ''}`);
    if (actor.frame !== undefined) out.push(`@actorframe ${actor.id} ${actor.frame}`);
    if (actor.velocity) out.push(`@actorvelocity ${actor.id} ${actor.velocity.x} ${actor.velocity.y} ${actor.velocity.z}`);
  }
  if (state.delta_angles) out.push(`@delta_angles ${state.delta_angles.x} ${state.delta_angles.y} ${state.delta_angles.z}`);
  if (state.hand !== undefined) out.push(`@hand ${state.hand}`);
  if (state.machinegun_shots !== undefined) out.push(`@mgshots ${state.machinegun_shots}`);
  return out;
}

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
  ammo: number;
  armor: number;
  moverDisp: number;
  gunIndex: number;
  gunFrame: number;
  weaponState: number;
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
    ammo: p[14] !== undefined ? Number(p[14]) : 0,
    armor: p[15] !== undefined ? Number(p[15]) : 0,
    moverDisp: p[16] !== undefined ? Number(p[16]) : 0,
    gunIndex: p[17] !== undefined ? Number(p[17]) : 0,
    gunFrame: p[18] !== undefined ? Number(p[18]) : 0,
    weaponState: p[19] !== undefined ? Number(p[19]) : 0,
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
    this.initCmds = replayInitialStateCommands(opts.initialState);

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

  private nextLine(timeoutMs = 60_000): Promise<string> {
    if (this.buffer.length > 0) return Promise.resolve(this.buffer.shift()!);
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: (line: string) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        const idx = this.queue.indexOf(entry);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new Error(`q2game321 timed out after ${timeoutMs}ms waiting for response`));
      }, timeoutMs);
      this.queue.push(entry);
    });
  }

  async ready(): Promise<COracleState> {
    const line = await this.nextLine();
    if (this.initCmds.length === 0) return parseStateLine(line);
    for (const c of this.initCmds) await this.cmd(c);
    this.proc.stdin.write('STATE\n');
    return parseStateLine(await this.nextLine());
  }

  async reset(): Promise<COracleState> {
    this.proc.stdin.write('RESET\n');
    const line = await this.nextLine();
    if (this.initCmds.length === 0) return parseStateLine(line);
    for (const c of this.initCmds) await this.cmd(c);
    this.proc.stdin.write('STATE\n');
    return parseStateLine(await this.nextLine());
  }

  async cmd(text: string): Promise<void> {
    this.proc.stdin.write(`CMD ${text}\n`);
    const reply = await this.nextLine();
    if (reply !== 'OK') {
      throw new Error(`q2game321 rejected command "${text}": ${reply}`);
    }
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

  /** Advance the live checkpoint state by `routeLines` (same as `batch`, used with `trial`). */
  async commit(routeLines: readonly string[]): Promise<COracleState> {
    this.proc.stdin.write(`COMMIT ${routeLines.length}\n`);
    if (routeLines.length > 0) {
      this.proc.stdin.write(`${routeLines.join('\n')}\n`);
    }
    return parseStateLine(await this.nextLine());
  }

  /**
   * Fork a copy-on-write leaf child from the current checkpoint, execute `routeLines`,
   * and return every 100ms server-frame state (`frames`) plus the final state (`endState`),
   * leaving the session checkpoint completely untouched.
   */
  async trial(routeLines: readonly string[]): Promise<{ frames: COracleState[]; endState: COracleState }> {
    this.proc.stdin.write(`TRIAL ${routeLines.length}\n`);
    if (routeLines.length > 0) {
      this.proc.stdin.write(`${routeLines.join('\n')}\n`);
    }
    const frames: COracleState[] = [];
    for (;;) {
      const line = await this.nextLine();
      if (line.startsWith('ERR')) {
        throw new Error(`q2game321 TRIAL failed: ${line}`);
      }
      if (line.startsWith('F ')) {
        frames.push(parseStateLine(line));
      } else {
        return { frames, endState: parseStateLine(line) };
      }
    }
  }

  /**
   * Fork up to `workers` concurrent copy-on-write leaf children from the current checkpoint,
   * execute each candidate's `routeLines` in parallel, and return results in input order.
   */
  async trials(
    candidates: readonly (readonly string[])[],
    workers = Math.max(1, Math.min(cpus().length, 16)),
  ): Promise<Array<{ frames: COracleState[]; endState: COracleState }>> {
    if (candidates.length === 0) return [];
    const w = Math.max(1, Math.min(64, Math.floor(workers)));
    this.proc.stdin.write(`TRIALS ${candidates.length} ${w}\n`);
    for (const c of candidates) {
      this.proc.stdin.write(`LINES ${c.length}\n`);
      if (c.length > 0) this.proc.stdin.write(`${c.join('\n')}\n`);
    }
    const results: Array<{ frames: COracleState[]; endState: COracleState } | undefined> = Array.from(
      { length: candidates.length },
      () => undefined,
    );
    let curIdx = -1;
    let curFrames: COracleState[] = [];
    for (;;) {
      const line = await this.nextLine();
      if (line.startsWith('ERR')) {
        throw new Error(`q2game321 TRIALS failed: ${line}`);
      }
      if (line === 'ENDTRIALS') break;
      if (line.startsWith('T ')) {
        curIdx = Number(line.slice(2).trim());
        curFrames = [];
        continue;
      }
      if (line.startsWith('F ')) {
        curFrames.push(parseStateLine(line));
      } else if (line.startsWith('S ')) {
        if (curIdx >= 0 && curIdx < candidates.length) {
          results[curIdx] = { frames: curFrames, endState: parseStateLine(line) };
        }
        curIdx = -1;
      }
    }
    const out: Array<{ frames: COracleState[]; endState: COracleState }> = [];
    for (let i = 0; i < candidates.length; i++) {
      const r = results[i];
      if (!r) throw new Error(`q2game321 TRIALS missing result for candidate ${i}`);
      out.push(r);
    }
    return out;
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

export interface RecedingHorizonOptions {
  readonly id: string;
  readonly game: string;
  readonly map: string;
  readonly protocol?: number;
  readonly bspPath: string;
  readonly points: DemoPoint[];
  readonly maxFrames?: number;
  readonly maxTicks?: number;
  readonly clFps?: number;
  readonly skill?: number;
  readonly god?: boolean;
  readonly nomonsters?: boolean;
  readonly initialState?: ReplayInitialState;
  readonly horizonFrames?: number;
  readonly itersPerFrame?: number;
  readonly workers?: number;
  readonly exitsLevel?: boolean;
  readonly verbose?: boolean;
}

interface FrameGene {
  fwd0: number;
  side0: number;
  fwd1: number;
  side1: number;
  upMode: 'none' | 'crouch' | 'jump';
  jumpStart: number;
  jumpEnd: number;
  yawBias: number;
  fireTick: number;
  fireLen: number;
  firePitchBias: number;
}

const PMF_DUCKED = 1;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function cloneGene(g: FrameGene): FrameGene {
  return { ...g };
}

function seedGeneFromDemo(
  points: DemoPoint[],
  frameIdx: number,
  nTicks: number,
  curOrigin: { x: number; y: number; z: number },
  destSnap?: DemoPoint,
): FrameGene {
  const snap = destSnap;
  const hasNextSnap = snap !== undefined || frameIdx + 1 < points.length;
  const t0 = frameIdx * 0.1;
  const p0 = demoAt(points, t0);
  const p1 = demoAt(points, t0 + 0.1);
  let dx = (snap ? snap.origin.x : p1.origin.x) - curOrigin.x;
  let dy = (snap ? snap.origin.y : p1.origin.y) - curOrigin.y;
  if (!hasNextSnap && Math.hypot(dx, dy) <= 0.5) {
    dx = p1.velocity.x * 0.1;
    dy = p1.velocity.y * 0.1;
  }
  const yawRad = (p0.yaw * Math.PI) / 180;
  const fx = Math.cos(yawRad);
  const fy = Math.sin(yawRad);
  const rx = fy;
  const ry = -fx;
  const wishFwd = dx * fx + dy * fy;
  const wishSide = dx * rx + dy * ry;
  const mag = Math.hypot(wishFwd, wishSide);
  let fwd = 0;
  let side = 0;
  if (mag > 0.5) {
    const scale = Math.min(400, (mag / 0.1) * 1.35);
    fwd = Math.round(clamp((wishFwd / mag) * scale, -400, 400));
    side = Math.round(clamp((wishSide / mag) * scale, -400, 400));
  }
  // Read discrete crouch/jump flags from the destination snapshot (demoAt shifts them at exact snapshot times).
  const wantCrouch = Boolean(snap?.ducked ?? p1.ducked);
  const wantJump = !wantCrouch && Boolean((snap?.jumping ?? p1.jumping) || (snap?.velocity.z ?? p1.velocity.z) > 160);
  const hasFire = Boolean(snap?.firing);
  const holdFire = Boolean(snap?.fireHold);
  return {
    fwd0: fwd,
    side0: side,
    fwd1: fwd,
    side1: side,
    upMode: wantCrouch ? 'crouch' : wantJump ? 'jump' : 'none',
    jumpStart: 0,
    jumpEnd: wantJump ? Math.max(2, Math.min(nTicks, 6)) : 0,
    yawBias: 0,
    fireTick: holdFire || hasFire ? 0 : -1,
    fireLen: holdFire ? nTicks : hasFire ? Math.min(nTicks, 4) : 0,
    firePitchBias: 0,
  };
}

function allowFirePitchForPoint(pt?: DemoPoint): boolean {
  return Boolean(
    !pt?.fireHold &&
      ((pt?.gunModel && /v_rocket|v_launch|v_handgr|v_blast/i.test(pt.gunModel)) ||
        (pt?.pitch ?? 0) > 30),
  );
}

function mutateFrameGene(
  g: FrameGene,
  nTicks: number,
  rand: () => number,
  scale: number,
  allowFire: boolean,
  preferHoldFire = false,
  allowFirePitch = false,
): FrameGene {
  const out = cloneGene(g);
  const pick = rand();
  if (pick < 0.45) {
    const step = Math.max(8, Math.round(400 * scale));
    const delta = () => Math.round((rand() * 2 - 1) * step);
    if (rand() < 0.5) {
      out.fwd0 = clamp(out.fwd0 + delta(), -400, 400);
      out.side0 = clamp(out.side0 + delta(), -400, 400);
      if (rand() < 0.6) {
        out.fwd1 = out.fwd0;
        out.side1 = out.side0;
      }
    } else {
      out.fwd1 = clamp(out.fwd1 + delta(), -400, 400);
      out.side1 = clamp(out.side1 + delta(), -400, 400);
    }
  } else if (pick < 0.65) {
    // Cardinal / diagonal snap (speedrunners hold WASD = +-400 / 0)
    const vals = [-400, 0, 400];
    const nf = vals[Math.floor(rand() * 3)]!;
    const ns = vals[Math.floor(rand() * 3)]!;
    if (rand() < 0.5) {
      out.fwd0 = nf;
      out.side0 = ns;
    } else {
      out.fwd1 = nf;
      out.side1 = ns;
    }
  } else if (pick < 0.85) {
    // Jump / crouch timing
    const r = rand();
    if (r < 0.25) {
      out.upMode = 'none';
    } else if (r < 0.4) {
      out.upMode = 'crouch';
    } else {
      out.upMode = 'jump';
      const s = Math.floor(rand() * nTicks);
      const len = 1 + Math.floor(rand() * Math.max(1, nTicks - s));
      out.jumpStart = s;
      out.jumpEnd = Math.min(nTicks, s + len);
    }
  } else if (pick < 0.94 || !allowFire) {
    out.yawBias = clamp(out.yawBias + (rand() * 2 - 1) * 18 * scale, -25, 25);
    if (rand() < 0.25) out.yawBias = 0;
  } else {
    if (preferHoldFire) {
      const r = rand();
      if (r < 0.55) {
        // Keep fire asserted across the entire frame (grenade cooking / continuous MG/CG fire).
        out.fireTick = 0;
        out.fireLen = nTicks;
        out.firePitchBias = allowFirePitch ? clamp(out.firePitchBias + (rand() * 2 - 1) * 30 * scale, -35, 35) : 0;
      } else if (r < 0.85) {
        // Hold through tick nTicks - 1 so RunFrame() sees BUTTON_ATTACK asserted.
        out.fireTick = Math.floor(rand() * nTicks);
        out.fireLen = nTicks - out.fireTick;
        out.firePitchBias = allowFirePitch ? clamp(out.firePitchBias + (rand() * 2 - 1) * 30 * scale, -35, 35) : 0;
      } else if (r < 0.95) {
        out.fireTick = Math.floor(rand() * nTicks);
        out.fireLen = 1 + Math.floor(rand() * Math.max(1, nTicks - out.fireTick));
        out.firePitchBias = allowFirePitch ? clamp(out.firePitchBias + (rand() * 2 - 1) * 30 * scale, -35, 35) : 0;
      } else {
        out.fireTick = -1;
        out.fireLen = 0;
        out.firePitchBias = 0;
      }
    } else if (rand() < 0.2) {
      out.fireTick = -1;
      out.fireLen = 0;
      out.firePitchBias = 0;
    } else {
      out.fireTick = Math.floor(rand() * nTicks);
      out.fireLen = 1 + Math.floor(rand() * nTicks);
      out.firePitchBias = allowFirePitch ? clamp(out.firePitchBias + (rand() * 2 - 1) * 30 * scale, -35, 35) : 0;
    }
  }
  return out;
}

/**
 * Incremental receding-horizon hill-climber against `q2game321` using `TRIAL` + `COMMIT`
 * copy-on-write `fork()` checkpointing at every 100 ms server frame.
 */
export async function recedingHorizonOptimizeAgainstCOracle(
  opts: RecedingHorizonOptions,
): Promise<COptimizeDemoResult> {
  const { points, map } = opts;
  const startOrigin = { ...points[0]!.origin };
  const startYaw = points[0]!.yaw;
  const cmdMsec = opts.clFps ? Math.max(1, Math.min(255, Math.round(1000 / opts.clFps))) : 8;
  const stepSec = cmdMsec / 1000;
  const baseHorizon = opts.horizonFrames ?? 5;
  const itersPerFrame = opts.itersPerFrame ?? 180;
  const workers = Math.max(1, Math.min(64, Math.floor(opts.workers ?? Math.min(cpus().length, 16))));

  // Trim trailing intermission camera teleports (>800u single-frame jump at end of level)
  let effectiveEndTime = points.at(-1)!.time || 0;
  let trimmedIntermissionTeleport = false;
  for (let i = Math.max(1, points.length - 5); i < points.length; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    if (Math.hypot(cur.origin.x - prev.origin.x, cur.origin.y - prev.origin.y, cur.origin.z - prev.origin.z) > 800) {
      effectiveEndTime = prev.time;
      trimmedIntermissionTeleport = true;
      break;
    }
  }
  const expectExit = Boolean(opts.exitsLevel) || trimmedIntermissionTeleport;
  const demoTail = Math.max(1, Math.floor(effectiveEndTime / 0.1 + 1e-6));
  const exitTailFrames =
    expectExit && opts.maxFrames === undefined && opts.maxTicks === undefined ? 3 : 0;
  const maxServerFrames =
    opts.maxFrames !== undefined
      ? Math.max(1, Math.min(opts.maxFrames, demoTail))
      : demoTail + exitTailFrames;

  // Precompute exact tick counts per 100 ms server frame at `cmdMsec`, honoring an optional `maxTicks` cap.
  const frameTickCounts: number[] = [];
  const frameStartTicks: number[] = [];
  let accum = 0;
  let totalTicks = 0;
  const maxTickCap = opts.maxTicks !== undefined && opts.maxTicks > 0 ? Math.floor(opts.maxTicks) : Infinity;
  for (let f = 0; f < maxServerFrames && totalTicks < maxTickCap; f++) {
    frameStartTicks.push(totalTicks);
    const fullN = Math.ceil((100 - accum) / cmdMsec);
    const n = Math.min(fullN, maxTickCap - totalTicks);
    frameTickCounts.push(n);
    totalTicks += n;
    accum = (accum + n * cmdMsec) % 100;
  }
  const effectiveServerFrames = frameTickCounts.length;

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
    let curState = await session.ready();
    const rand = mulberry32(4242);
    const committedLines: string[] = [];
    let prevHorizon: FrameGene[] = [];

    // Map 10 Hz bucket (Math.round(time * 10)) -> DemoPoint for time-aligned command, firing,
    // and stat lookups even if readDemo dropped an invalid frame.
    const pointByDecisec = new Map<number, DemoPoint>();
    for (const pt of points) {
      pointByDecisec.set(Math.round(pt.time * 10), pt);
    }

    const snapAt = (frameIdx: number): DemoPoint | undefined => pointByDecisec.get(frameIdx + 1);

    const renderFrame = (
      frameIdx: number,
      gene: FrameGene,
      deltaPitch: number,
      deltaYaw: number,
    ): string[] => {
      const n = frameTickCounts[frameIdx]!;
      const startTick = frameStartTicks[frameIdx]!;
      const half = n >> 1;
      const nextPt = snapAt(frameIdx);
      const cmds = [nextPt?.weaponCmd, ...(nextPt?.extraCmds ?? [])].filter((c): c is string => Boolean(c));
      const cmdSuffix = cmds.length > 0 ? ` | ${cmds.join(' | ')}` : '';
      const out: string[] = [];
      for (let j = 0; j < n; j++) {
        const time = (startTick + j) * stepSec;
        const target = demoAt(points, time);
        const firing = gene.fireTick >= 0 && j >= gene.fireTick && j < gene.fireTick + gene.fireLen;
        const pitch = clamp(target.pitch + (firing ? gene.firePitchBias : 0), -89, 89);
        const yaw = target.yaw + gene.yawBias;
        const lookPitch = Math.fround(pitch - deltaPitch);
        const lookYaw = Math.fround(yaw - deltaYaw);
        const fwd = j < half ? gene.fwd0 : gene.fwd1;
        const side = j < half ? gene.side0 : gene.side1;
        const up =
          gene.upMode === 'crouch'
            ? -400
            : gene.upMode === 'jump' && j >= gene.jumpStart && j < gene.jumpEnd
              ? 400
              : 0;
        const buttons = firing ? 1 : 0;
        const base = `${cmdMsec} ${buttons} ${lookPitch} ${lookYaw} 0 ${fwd} ${side} ${up}`;
        out.push(j === 0 && cmdSuffix ? `${base}${cmdSuffix}` : base);
      }
      return out;
    };

    const buildHorizonLines = (startFrame: number, genes: readonly FrameGene[]): string[] => {
      const lines: string[] = [];
      for (let h = 0; h < genes.length; h++) {
        lines.push(...renderFrame(startFrame + h, genes[h]!, curState.deltaPitch, curState.deltaYaw));
      }
      return lines;
    };

    type ScoredTrial = {
      cost: number;
      err0: number;
      maxErr: number;
      hpErr0: number;
      ammoErr0: number;
      exited: boolean;
      frames: COracleState[];
      lines: string[];
    };

    const scoreTrialResult = (
      startFrame: number,
      genes: readonly FrameGene[],
      res: { frames: COracleState[]; endState: COracleState },
      lines: string[],
    ): ScoredTrial => {
      let cost = 0;
      let err0 = 9999;
      let maxErr = 0;
      let hpErr0 = 0;
      let ammoErr0 = 0;
      let exited = false;
      for (let h = 0; h < genes.length; h++) {
        const ranFrame = res.frames[h] !== undefined;
        const st = res.frames[h] ?? res.endState;
        if (st.exited) {
          exited = true;
          if (expectExit) {
            if (h === 0) err0 = 0;
            cost -= 500;
            break;
          }
          // Penalize unexpected exits instead of returning a zero-cost shortcut.
          cost += 1e6;
        }
        const isTailFrame = startFrame + h >= demoTail;
        if (!isTailFrame) {
          const target = demoAt(points, (startFrame + h + 1) * 0.1);
          const snapPt = pointByDecisec.get(startFrame + h + 1);
          const prevSnap = pointByDecisec.get(startFrame + h);
          const dPos = Math.hypot(
            st.origin.x - target.origin.x,
            st.origin.y - target.origin.y,
            st.origin.z - target.origin.z,
          );
          const dVel = Math.hypot(
            st.velocity.x - target.velocity.x,
            st.velocity.y - target.velocity.y,
            st.velocity.z - target.velocity.z,
          );
          if (h === 0) err0 = dPos;
          if (dPos > maxErr) maxErr = dPos;
          const w = h === 0 ? 2.8 : h === 1 ? 1.6 : 1.0;
          cost += w * (dPos * dPos + 0.006 * dVel * dVel);
          if (snapPt?.health !== undefined && snapPt.health > 0) {
            const dHp = Math.abs(st.health - snapPt.health);
            if (h === 0) hpErr0 = dHp;
            cost += w * Math.min(35, 0.35 * dHp * dHp);
            const prevHp = h === 0 ? curState.health : (res.frames[h - 1]?.health ?? res.endState.health);
            if (ranFrame && prevSnap?.health !== undefined && snapPt.health >= prevSnap.health && st.health < prevHp) {
              // Unexpected damage on a frame where the .dm2 took none
              cost += 120;
            }
          }
          if (snapPt?.armor !== undefined) {
            const dArm = st.armor - snapPt.armor;
            cost += w * Math.min(25, 0.35 * dArm * dArm);
          }
          if (
            snapPt?.ammo !== undefined &&
            (snapPt.ammo > 0 || (Boolean(snapPt.firing) && (prevSnap?.ammo ?? 0) > 0))
          ) {
            const dAmmo = st.ammo - snapPt.ammo;
            if (h === 0) ammoErr0 = Math.abs(dAmmo);
            if (snapPt.ammo > 0) {
              cost += w * Math.min(20, 0.15 * dAmmo * dAmmo);
            }
          }
          if (Boolean(st.pmFlags & PMF_DUCKED) !== Boolean(target.ducked)) {
            cost += 40;
          }
        } else if (h === 0) {
          err0 = 0;
        }
        cost += 0.03 * genes[h]!.yawBias * genes[h]!.yawBias;
        cost += 0.04 * genes[h]!.firePitchBias * genes[h]!.firePitchBias;
        if (st.health <= 0) {
          cost += 1e8;
        }
        if (expectExit && startFrame + h >= demoTail && !st.exited && h === genes.length - 1) {
          cost += 1500;
        }
      }
      return { cost, err0, maxErr, hpErr0, ammoErr0, exited, frames: res.frames, lines };
    };

    const scoreHorizon = async (
      startFrame: number,
      genes: readonly FrameGene[],
    ): Promise<ScoredTrial> => {
      const lines = buildHorizonLines(startFrame, genes);
      const res = await session.trial(lines);
      return scoreTrialResult(startFrame, genes, res, lines);
    };

    const scoreHorizonBatch = async (
      startFrame: number,
      geneSets: readonly (readonly FrameGene[])[],
    ): Promise<ScoredTrial[]> => {
      if (geneSets.length === 0) return [];
      if (geneSets.length === 1 || workers <= 1) {
        const out = [];
        for (const gs of geneSets) out.push(await scoreHorizon(startFrame, gs));
        return out;
      }
      const lineSets = geneSets.map((gs) => buildHorizonLines(startFrame, gs));
      const resSets = await session.trials(lineSets, workers);
      return resSets.map((res, i) => scoreTrialResult(startFrame, geneSets[i]!, res, lineSets[i]!));
    };

    for (let f = 0; f < effectiveServerFrames; f++) {
      // Expand lookahead near firing frames (barrel boosts) and the final 1.2s approaching level exit
      let nearFire = false;
      for (let k = Math.max(0, f - 1); k < Math.min(effectiveServerFrames, f + 6); k++) {
        const s = snapAt(k);
        if (s?.firing || s?.fireHold) {
          nearFire = true;
          break;
        }
      }
      const nearTrigger = f >= demoTail - 12;
      const wantH = nearFire ? Math.max(baseHorizon, 14) : nearTrigger ? Math.max(baseHorizon, 10) : baseHorizon;
      const H = Math.min(wantH, effectiveServerFrames - f);

      // Build warm-start horizon from previous step's tail
      const warmGenes: FrameGene[] = [];
      for (let h = 0; h < H; h++) {
        const g =
          h < prevHorizon.length
            ? cloneGene(prevHorizon[h]!)
            : seedGeneFromDemo(
                points,
                f + h,
                frameTickCounts[f + h]!,
                h === 0 ? curState.origin : demoAt(points, (f + h) * 0.1).origin,
                snapAt(f + h),
              );
        if (!allowFirePitchForPoint(snapAt(f + h))) g.firePitchBias = 0;
        warmGenes.push(g);
      }

      // Also build a fresh demo-velocity seed
      const freshGenes: FrameGene[] = [];
      for (let h = 0; h < H; h++) {
        const refOrigin = h === 0 ? curState.origin : demoAt(points, (f + h) * 0.1).origin;
        freshGenes.push(seedGeneFromDemo(points, f + h, frameTickCounts[f + h]!, refOrigin, snapAt(f + h)));
      }

      // Evaluate warm seed, fresh seed, and (if firing on step f -> snapshot f+1) the fire grid in one parallel batch.
      const seedCandidates: FrameGene[][] = [warmGenes, freshGenes];
      const curSnap = snapAt(f);
      if (curSnap?.firing || curSnap?.fireHold) {
        const n0 = frameTickCounts[f]!;
        const baseSeed = warmGenes;
        const fireLens = curSnap.fireHold ? [n0] : [Math.min(n0, 3), n0];
        const pbVals = allowFirePitchForPoint(curSnap) ? [-20, -10, 0, 10, 20, 30] : [0];
        for (const fl of fireLens) {
          const fts = fl >= n0 ? [0] : [0, Math.floor(n0 / 3), Math.floor((2 * n0) / 3)];
          for (const ft of fts) {
            for (const pb of pbVals) {
              const cand = baseSeed.map(cloneGene);
              cand[0]!.fireTick = ft;
              cand[0]!.fireLen = fl;
              cand[0]!.firePitchBias = pb;
              seedCandidates.push(cand);
            }
          }
        }
      }
      const seedEvals = await scoreHorizonBatch(f, seedCandidates);
      let bestGenes = seedCandidates[0]!;
      let bestEval = seedEvals[0]!;
      for (let i = 1; i < seedEvals.length; i++) {
        if (seedEvals[i]!.cost < bestEval.cost) {
          bestGenes = seedCandidates[i]!;
          bestEval = seedEvals[i]!;
        }
      }

      // Stochastic hill-climbing with coarse-to-fine step schedule (batched across `workers` leaf forks).
      const budget = nearFire ? Math.round(itersPerFrame * 1.5) : nearTrigger ? Math.round(itersPerFrame * 1.35) : itersPerFrame;
      const expectAmmoChange = Boolean(curSnap?.firing);
      for (let it = 0; it < budget; ) {
        if (
          bestEval.err0 < 0.35 &&
          bestEval.maxErr < 1.2 &&
          bestEval.hpErr0 === 0 &&
          !(expectExit && f >= demoTail - 2 && !bestEval.exited) &&
          !(expectAmmoChange && bestEval.ammoErr0 !== 0)
        ) {
          break;
        }
        const batchSize = workers > 1 ? Math.min(workers, budget - it) : 1;
        const batch: FrameGene[][] = [];
        for (let b = 0; b < batchSize; b++) {
          const progress = (it + b) / budget;
          const scale = Math.max(0.06, 1 - progress * 0.9);
          const cand = bestGenes.map(cloneGene);
          const numMut = rand() < 0.7 ? 1 : 2;
          for (let m = 0; m < numMut; m++) {
            // Focus mutations on frame 0 and 1, with tail exploration
            const r = rand();
            const h = r < 0.5 ? 0 : r < 0.8 && H > 1 ? 1 : Math.floor(rand() * H);
            const hSnap = snapAt(f + h);
            const prevHSnap = f + h > 0 ? snapAt(f + h - 1) : undefined;
            const nextHSnap = snapAt(f + h + 1);
            const allowFire = Boolean(
              hSnap?.firing || hSnap?.fireHold ||
              prevHSnap?.firing || prevHSnap?.fireHold ||
              nextHSnap?.firing || nextHSnap?.fireHold,
            );
            const preferHoldFire = Boolean(hSnap?.fireHold);
            const allowFirePitch = allowFirePitchForPoint(hSnap);
            cand[h] = mutateFrameGene(cand[h]!, frameTickCounts[f + h]!, rand, scale, allowFire, preferHoldFire, allowFirePitch);
          }
          batch.push(cand);
        }
        const evals = await scoreHorizonBatch(f, batch);
        for (let b = 0; b < evals.length; b++) {
          if (evals[b]!.cost < bestEval.cost) {
            bestGenes = batch[b]!;
            bestEval = evals[b]!;
          }
        }
        it += batchSize;
      }

      const frame0Lines = renderFrame(f, bestGenes[0]!, curState.deltaPitch, curState.deltaYaw);
      committedLines.push(...frame0Lines);
      curState = await session.commit(frame0Lines);
      prevHorizon = bestGenes.slice(1);

      if (opts.verbose && (f % 20 === 0 || f === effectiveServerFrames - 1 || bestEval.err0 > 12)) {
        const target0 = demoAt(points, (f + 1) * 0.1);
        const actualErr = Math.hypot(
          curState.origin.x - target0.origin.x,
          curState.origin.y - target0.origin.y,
          curState.origin.z - target0.origin.z,
        );
        console.log(
          `  [RH ${opts.id}] f=${f + 1}/${effectiveServerFrames} t=${((f + 1) * 0.1).toFixed(1)}s err=${actualErr.toFixed(2)}u hp=${curState.health}${curState.exited ? ' EXITED' : ''}`,
        );
      }
      if (curState.exited) break;
    }

    // Final full verification pass from tick 0
    await session.reset();
    const ver = await session.trial(committedLines);
    const expectedFrames = Math.floor((committedLines.length * cmdMsec) / 100);
    if (!ver.endState.exited && ver.frames.length < expectedFrames) {
      throw new Error(
        `TRIAL verification truncated: got ${ver.frames.length} server frames for ${committedLines.length} cmds (expected ${expectedFrames})`,
      );
    }
    const errs: number[] = [];
    for (let i = 0; i < ver.frames.length; i++) {
      if (i >= demoTail) break;
      const st = ver.frames[i]!;
      if (st.exited && errs.length > 0) break;
      const target = demoAt(points, (i + 1) * 0.1);
      errs.push(
        Math.hypot(st.origin.x - target.origin.x, st.origin.y - target.origin.y, st.origin.z - target.origin.z),
      );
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
        lines: committedLines,
      },
      medianErr3d: pct(0.5),
      p95Err3d: pct(0.95),
      maxErr3d: sorted.at(-1) ?? 0,
      endErr3d: errs.at(-1) ?? 0,
      endHealth: ver.endState.health,
      exited: ver.endState.exited,
    };
  } finally {
    session.close();
  }
}
