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
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReplayInitialState } from '@quake2ts/shared';
import { demoAt, followDemo, type DemoPoint, type DemoTimeline } from './demoroute';
import {
  DEFAULT_GENOME,
  followDemoParameterized,
  mutateGenome,
  type WindowGenome,
} from './demo-optimizer';

const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(dirname(fileURLToPath(import.meta.url)), '../build/q2game321');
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
  ammo: number;
  armor: number;
  moverDisp: number;
  /** Optional added v3.21 oracle telemetry; older stdout rows leave these undefined. */
  gunFrame?: number;
  weaponState?: number;
  /** First player-owned live hand-grenade brush; undefined when no throw is live. */
  grenadeOrigin?: { x: number; y: number; z: number };
  /** Optional C `client->ammo_index`; distinguishes grenades from another weapon's readiness. */
  activeAmmoIndex?: number;
  /** Whether C has actually changed to the hand-grenade view model, not merely requested it. */
  handGrenadeActive?: boolean;
  /** Optional original-C `ps.gunindex` for model/state comparison at snapshot boundaries. */
  gunIndex?: number;
  /** Optional original-C `ps.viewangles` (degrees) for recording-camera comparison. */
  viewYaw?: number;
  viewPitch?: number;
  /** Whether an opted-in target name actually completed a `G_UseTargets` call, never a proximity estimate. */
  requiredTargetActivated?: boolean;
  /** Optional original-C data for the actor selected by Q2GAME321_TRACE_ACTOR. */
  actor?: { id: number; classname: string; origin: { x: number; y: number; z: number }; health: number; dead?: boolean; frame?: number; enemyId?: number };
  /** Optional second independently observed actor, appended without changing the primary actor trace. */
  secondaryActor?: { id: number; classname: string; origin: { x: number; y: number; z: number }; health: number; dead?: boolean; frame?: number; enemyId?: number };
  /** Marker for an opted-in actor lookup, including absence; old rows omit this. */
  /** Called for an optional independent second observed actor. */
  secondaryActorRequestId?: number;
  /** Optional original-C level and fuse clocks; these are observations, never assignments. */
  levelTimeSeconds?: number;
  grenadeTimerSeconds?: number;
}

export interface PlayerContactBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export function parseContactBounds(value: string | undefined): PlayerContactBounds | undefined {
  if (!value) return undefined;
  const parts = value.split(',').map((part) => part.trim());
  if (parts.length !== 6 || parts.some((part) => part === '' || !Number.isFinite(Number(part)))) {
    throw new Error(`Contact bounds require minX,minY,minZ,maxX,maxY,maxZ, got ${value}`);
  }
  const bounds: PlayerContactBounds = {
    min: [Number(parts[0]), Number(parts[1]), Number(parts[2])],
    max: [Number(parts[3]), Number(parts[4]), Number(parts[5])],
  };
  for (let axis = 0; axis < 3; axis++) if (bounds.min[axis]! > bounds.max[axis]!) throw new Error(`Contact bounds are inverted: ${value}`);
  return bounds;
}

/** Distance between the real button AABB and the Quake II player's standing hull. */
export function playerContactDistance(
  origin: { readonly x: number; readonly y: number; readonly z: number },
  bounds: PlayerContactBounds,
): number {
  const playerMin = [origin.x - 16, origin.y - 16, origin.z - 24] as const;
  const playerMax = [origin.x + 16, origin.y + 16, origin.z + 32] as const;
  let squared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const separation = Math.max(0, bounds.min[axis]! - playerMax[axis]!, playerMin[axis]! - bounds.max[axis]!);
    squared += separation * separation;
  }
  return Math.sqrt(squared);
}

export function parseStateLine(line: string): COracleState {
  const p = line.trim().split(/\s+/);
  const actorMarker = p.find((part) => /^A\d+:/.test(part));
  let actorRequestId: number | undefined;
  let actor: COracleState['actor'];
  const secondaryActorMarker = p.find((part) => /^B\d+:/.test(part));
  let secondaryActorRequestId: number | undefined;
  let secondaryActor: COracleState['secondaryActor'];
  if (secondaryActorMarker) {
    const separator = secondaryActorMarker.indexOf(':');
    const id = Number(secondaryActorMarker.slice(1, separator));
    const body = secondaryActorMarker.slice(separator + 1);
    secondaryActorRequestId = id;
    if (body !== 'absent') {
      const fields = body.split(',');
      if ((fields.length !== 8 && fields.length !== 6 && fields.length !== 5) || !fields[0] || fields.slice(1).some((value) => !Number.isFinite(Number(value)))) {
        throw new Error(`Invalid secondary actor telemetry: ${secondaryActorMarker}`);
      }
      secondaryActor = {
        id, classname: fields[0], health: Number(fields[4]),
        origin: { x: Number(fields[1]), y: Number(fields[2]), z: Number(fields[3]) },
        ...(fields.length >= 6 ? { dead: fields[5] !== '0' } : {}),
        ...(fields.length === 8 ? { enemyId: Number(fields[6]), frame: Number(fields[7]) } : {}),
      };
    }
  }
  if (actorMarker) {
    const separator = actorMarker.indexOf(':');
    const id = Number(actorMarker.slice(1, separator));
    const body = actorMarker.slice(separator + 1);
    actorRequestId = id;
    if (body !== 'absent') {
      const fields = body.split(',');
      if ((fields.length !== 5 && fields.length !== 6 && fields.length !== 8) || !fields[0] || fields.slice(1).some((value) => !Number.isFinite(Number(value)))) {
        throw new Error(`Invalid actor telemetry: ${actorMarker}`);
      }
      actor = {
        id, classname: fields[0], health: Number(fields[4]),
        origin: { x: Number(fields[1]), y: Number(fields[2]), z: Number(fields[3]) },
        ...(fields.length === 6 ? { dead: fields[5] !== '0' } : {}),
        ...(fields.length === 8 ? { dead: fields[5] !== '0', enemyId: Number(fields[6]), frame: Number(fields[7]) } : {}),
      };
    }
  }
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
    ...(p[17] !== undefined ? { gunFrame: Number(p[17]), weaponState: Number(p[18]) } : {}),
    ...(p[23] !== undefined ? { activeAmmoIndex: Number(p[23]) } : {}),
    ...(p[24] !== undefined ? { handGrenadeActive: p[24] === '1' } : {}),
    ...(p[25] !== undefined ? { gunIndex: Number(p[25]) } : {}),
    ...(p[26] !== undefined ? { requiredTargetActivated: p[26] === '1' } : {}),
    ...(p[27] !== undefined ? { levelTimeSeconds: Number(p[27]) } : {}),
    ...(p[28] !== undefined ? { grenadeTimerSeconds: Number(p[28]) } : {}),
    ...(p[29] !== undefined ? { viewYaw: Number(p[29]) } : {}),
    ...(p[30] !== undefined ? { viewPitch: Number(p[30]) } : {}),
    ...(p[19] === '1' ? { grenadeOrigin: { x: Number(p[20]), y: Number(p[21]), z: Number(p[22]) } } : {}),
    ...(actorRequestId !== undefined ? { actorRequestId } : {}),
    ...(actor ? { actor } : {}),
    ...(secondaryActorRequestId !== undefined ? { secondaryActorRequestId } : {}),
    ...(secondaryActor ? { secondaryActor } : {}),
  };
}

export function replayInitialStateCommands(state?: ReplayInitialState): string[] {
  if (!state) return [];
  const out: string[] = [];
  if (state.armor && state.armor > 0) {
    const armorType = state.armorType === 'body' ? 'body' : state.armorType === 'combat' ? 'combat' : 'jacket';
    out.push(`give ${armorType} armor`, `@armor ${armorType} ${state.armor}`);
  }
  for (const item of state.giveItems ?? []) out.push(`give ${item}`);
  if (state.weaponCmd) {
    const weaponName = state.weaponCmd.replace(/^use\s+/i, '').trim();
    if (weaponName) out.push(`give ${weaponName}`, `@weapon ${weaponName}`);
  } else if (state.giveItems?.length) {
    out.push('use blaster');
  }
  // Weapon grants add ammo. Restore captured counts afterwards instead of adding the same ammo twice.
  for (const [ammoName, count] of Object.entries(state.ammo ?? {})) {
    if (Number.isFinite(count) && count >= 0) out.push(`@ammo ${ammoName} ${Math.round(count)}`);
  }
  for (const brush of state.movedBrushes ?? []) {
    out.push(`@brush ${brush.model} ${brush.origin.x} ${brush.origin.y} ${brush.origin.z}`);
    if (brush.angles) out.push(`@angles ${brush.model} ${brush.angles.x} ${brush.angles.y} ${brush.angles.z}`);
    if (brush.velocity) out.push(`@velocity ${brush.model} ${brush.velocity.x} ${brush.velocity.y} ${brush.velocity.z}`);
    if (brush.angularVelocity) out.push(`@avelocity ${brush.model} ${brush.angularVelocity.x} ${brush.angularVelocity.y} ${brush.angularVelocity.z}`);
  }
  for (const actor of state.initialActors ?? []) {
    out.push(`@actor ${actor.id} ${actor.origin.x} ${actor.origin.y} ${actor.origin.z}${actor.angles ? ` ${actor.angles.x} ${actor.angles.y} ${actor.angles.z}` : ''}`);
    if (actor.frame !== undefined) out.push(`@actorframe ${actor.id} ${actor.frame}`);
    if (actor.velocity) out.push(`@actorvelocity ${actor.id} ${actor.velocity.x} ${actor.velocity.y} ${actor.velocity.z}`);
  }
  if (state.delta_angles) out.push(`@delta_angles ${state.delta_angles.x} ${state.delta_angles.y} ${state.delta_angles.z}`);
  if (state.hand !== undefined) out.push(`@hand ${state.hand}`);
  if (state.machinegun_shots !== undefined) out.push(`@mgshots ${state.machinegun_shots}`);
  for (const pos of state.removedMonsters ?? []) out.push(`@remove ${pos.x} ${pos.y} ${pos.z}`);
  return out;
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
    onStderr?: (text: string) => void;
    onStdout?: (text: string) => void;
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
      opts.onStderr?.(chunk.toString('utf8'));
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
      opts.onStdout?.(line);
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
    await this.nextLine();
    for (const c of this.initCmds) await this.cmd(c);
    return (await this.trial([])).endState;
  }

  async reset(): Promise<COracleState> {
    this.proc.stdin.write('RESET\n');
    await this.nextLine();
    for (const c of this.initCmds) await this.cmd(c);
    return (await this.trial([])).endState;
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
      if (line.startsWith('F ')) {
        frames.push(parseStateLine(line));
      } else {
        return { frames, endState: parseStateLine(line) };
      }
    }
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
  /** A validated command prefix, ending at a whole 100ms C server-frame boundary. */
  readonly resume?: { readonly lines: readonly string[]; readonly startFrame: number; readonly replay?: { readonly frames: readonly { readonly cmd: { readonly lightlevel?: number } }[] } };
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

function weaponPhaseCost(
  state: Pick<COracleState, 'weaponState' | 'gunFrame' | 'handGrenadeActive' | 'gunIndex'>,
  target: Pick<DemoPoint, 'handGrenadePriming' | 'handGrenadeViewModel' | 'gunFrame' | 'gunIndex'>,
): number {
  if (!target.handGrenadePriming && target.gunFrame === undefined) return 0;
  let penalty = 0;
  if (target.handGrenadePriming) {
    if (state.handGrenadeActive === false) penalty += 250_000;
    if (state.weaponState !== undefined && state.weaponState !== 3) penalty += 250_000;
  }
  if (target.gunFrame !== undefined && (target.handGrenadeViewModel || target.gunIndex !== undefined)) {
    if (target.gunIndex !== undefined && state.gunIndex !== undefined && state.gunIndex !== target.gunIndex) penalty += 500_000;
    if (state.gunFrame !== undefined) {
      const frameError = Math.abs(state.gunFrame - target.gunFrame);
      penalty += Math.min(100_000, 40_000 * frameError * frameError);
    }
  }
  return penalty;
}

export function observedHealthConstraintCost(current: number, expected: number | undefined, strict = false): number {
  // Explicit reconstruction mode only: health is an observable, not a clock or physics knob.
  if (!strict || expected === undefined) return 0;
  return current === expected ? 0 : 1e12;
}

const OBSERVED_PM_STATE_MISMATCH_COST = 1000;

export function healthMismatchCost(current: number, target?: number): number {
  if (target === undefined) return 0;
  const delta = Math.abs(current - target);
  return OBSERVED_PM_STATE_MISMATCH_COST * delta * delta;
}

function observedActorStateCost(actor: COracleState['actor'], expected: NonNullable<DemoPoint['contactActor']>): number {
  if (expected.dead !== undefined && actor && Boolean(actor.dead || actor.health <= 0) !== expected.dead) {
    return 1e12;
  }
  if (!expected.origin) return 0;
  if (!actor) return 500_000;
  const dx = actor.origin.x - expected.origin.x;
  const dy = actor.origin.y - expected.origin.y;
  const dz = actor.origin.z - expected.origin.z;
  return OBSERVED_PM_STATE_MISMATCH_COST * (dx * dx + dy * dy + dz * dz);
}

export function observedActorCost(state: COracleState, target: DemoPoint): number {
  const expected = target.contactActor;
  if (!expected || state.actorRequestId !== expected.id) return 0;
  return observedActorStateCost(state.actor, expected);
}

export function observedSecondaryActorCost(state: COracleState, target: DemoPoint): number {
  const expected = target.secondaryContactActor;
  if (!expected || state.secondaryActorRequestId !== expected.id) return 0;
  return observedActorStateCost(state.secondaryActor, expected);
}

export function cameraAngleCost(state: Partial<Pick<COracleState, 'viewYaw' | 'viewPitch'>>, target: Pick<DemoPoint, 'yaw' | 'pitch'>): number {
  const angleError = (actual: number, expected: number) => Math.abs(((actual - expected + 540) % 360) - 180);
  let error = 0;
  if (state.viewYaw !== undefined) {
    const d = angleError(state.viewYaw, target.yaw);
    error += d * d;
  }
  if (state.viewPitch !== undefined) {
    const d = angleError(state.viewPitch, target.pitch);
    error += d * d;
  }
  return error * OBSERVED_PM_STATE_MISMATCH_COST;
}

export function sampleWindowCost(state: Pick<COracleState, 'origin' | 'health' | 'grenadeOrigin' | 'weaponState' | 'gunFrame' | 'handGrenadeActive' | 'gunIndex' | 'onGround'> & Partial<Pick<COracleState, 'pmFlags'>>, target: DemoPoint): number {
  const xy = Math.hypot(state.origin.x - target.origin.x, state.origin.y - target.origin.y);
  const dz = Math.abs(state.origin.z - target.origin.z);
  // Preserve ordinary movement scoring. Explosive effects also need an explicit
  // target: a near-matching player and a stopped, misplaced grenade is a failure.
  let cost = xy * xy + (target.origin.z > state.origin.z + 12 ? 8 : 4) * dz * dz;
    cost += healthMismatchCost(state.health, target.health);
  if (target.grenadeOrigin) {
    if (!state.grenadeOrigin) {
      cost += 500_000;
    } else {
      const error = Math.hypot(
        state.grenadeOrigin.x - target.grenadeOrigin.x,
        state.grenadeOrigin.y - target.grenadeOrigin.y,
        state.grenadeOrigin.z - target.grenadeOrigin.z,
      );
      cost += Math.min(100_000, 4 * error * error);
    }
  }
  cost += observedActorCost(state, target);
  cost += weaponPhaseCost(state, target);
  // Do not let a legal but spurious jump mask horizontal tracking errors that
  // become much larger later. This is an observable original-C/recorded-DM2
  // constraint, not a rule about what buttons the historical player pressed.
  if (target.onGround !== undefined && state.onGround !== undefined && target.onGround !== state.onGround) {
    cost += OBSERVED_PM_STATE_MISMATCH_COST;
  }

  if (target.jumpHeld !== undefined && state.pmFlags !== undefined && Boolean(state.pmFlags & 2) !== target.jumpHeld) {
    cost += OBSERVED_PM_STATE_MISMATCH_COST;
  }

  if (target.ducked !== undefined && state.pmFlags !== undefined && Boolean(state.pmFlags & 1) !== target.ducked) {
    cost += OBSERVED_PM_STATE_MISMATCH_COST;
  }

  return cost;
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
  const snapshotByDecisecond = new Map<number, DemoPoint>();
  for (const point of points) snapshotByDecisecond.set(Math.round(point.time * 10), point);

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
    const resumeFrame = opts.resume?.startFrame ?? 0;
    if (opts.resume && opts.resume.lines.length > 0) {
      const resumeMs = opts.resume.lines.reduce((sum, line) => sum + Number(line.trim().split(/\s+/, 1)[0]), 0);
      const expectedMs = resumeFrame * 100;
      if (resumeMs !== expectedMs) throw new Error(`Resume prefix is ${resumeMs}ms; expected ${expectedMs}ms for frame ${resumeFrame}`);
    }
    let t = resumeFrame * 100 / cmdMsec;
    if (!Number.isInteger(t) || t < 0 || t > totalTicks) {
      throw new Error(`Resume frame ${resumeFrame} is incompatible with ${totalTicks} commands at ${cmdMsec}ms`);
    }
    if (opts.resume && opts.resume.lines.length !== t) {
      throw new Error(`Resume prefix has ${opts.resume.lines.length} commands; expected ${t}`);
    }
    let state = await session.ready();
    if (opts.resume) state = await session.commit(opts.resume.lines);
    const lines: string[] = [...(opts.resume?.lines ?? [])];
    const rand = mulberry32(1337);
    let lastWeaponFrameIdx = resumeFrame - 1;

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
          const targetTime = (t + 1) * stepSec;
          const target = demoAt(points, targetTime);
          const snap = snapshotByDecisecond.get(Math.round(targetTime * 10));
          let cStep = sampleWindowCost(st, { ...target, health: snap?.health ?? target.health });
          if (st.health <= 0) cStep += 1e7;
          sumCost += cStep;
          samples++;
          finalCost = cStep;
        }
      }
      return { cost: (samples > 0 ? sumCost / samples : 0) + 2 * finalCost, endState: st };
    };

    if (opts.resume && opts.verbose) {
      const expected = demoAt(points, t * stepSec);
      console.log(`  [C-SA ${opts.id}] resume frame=${resumeFrame}, C origin=${state.origin.x.toFixed(3)},${state.origin.y.toFixed(3)},${state.origin.z.toFixed(3)}, demo=${expected.origin.x.toFixed(3)},${expected.origin.y.toFixed(3)},${expected.origin.z.toFixed(3)}`);
    }

    let cooldownUntilTick = 0;
    let windowsOptimized = 0;

    while (t < totalTicks) {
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
          // t is already simulated and verified in C. Rewinding this window to an older
          // checkpoint can place its end at the same failing time, causing an identical
          // search to run repeatedly. Optimize forward from the confirmed boundary.
          const startTick = t;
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
  readonly clFps?: number;
  readonly skill?: number;
  readonly god?: boolean;
  readonly nomonsters?: boolean;
  readonly initialState?: ReplayInitialState;
  readonly demo?: DemoTimeline;
  readonly horizonFrames?: number;
  readonly itersPerFrame?: number;
  readonly verbose?: boolean;
  /** A validated command prefix, ending at a whole 100ms C server-frame boundary. */
  readonly resume?: { readonly lines: readonly string[]; readonly startFrame: number; readonly replay?: { readonly frames: readonly { readonly cmd: { readonly lightlevel?: number } }[] } };
}

export interface FrameGene {
  /** Explicitly fitted legal lightlevel byte; omitted fields still encode as zero. */
  lightlevel?: number;
  fwd0: number;
  side0: number;
  fwd1: number;
  side1: number;
  upMode: 'none' | 'crouch' | 'jump';
  jumpStart: number;
  jumpEnd: number;
  fireTick: number;
  fireLen: number;
  /** Target the recorded camera on this frame's final command instead of interpolating to it. */
  cameraAtEnd?: boolean;
  grenadePrimeLeadTicks?: number;
  /** Shift this snapshot-derived weapon selection earlier by a bounded number of client commands. */
  weaponSwitchLeadTicks?: number;
  /** Switch to the hand grenade a bounded number of client commands before its recorded viewmodel snapshot. */
  grenadeSwitchLeadTicks?: number;
}

export function renderFrameForCOracle(
  frameIdx: number,
  gene: FrameGene,
  points: readonly DemoPoint[],
  cmdMsec: number,
  frameTickCounts: readonly number[],
  frameStartTicks: readonly number[],
  deltaPitch: number,
  deltaYaw: number,
  current?: Pick<COracleState, 'handGrenadeActive' | 'weaponState' | 'gunFrame'>,
): string[] {
  const n = frameTickCounts[frameIdx]!;
  const startTick = frameStartTicks[frameIdx]!;
  const stepSec = cmdMsec / 1000;
  const half = n >> 1;
  const grenadeFirst = points.findIndex((point) => point.handGrenadePriming);
  const grenadeLast = points.findLastIndex((point) => point.handGrenadePriming);
  const awaitingGrenade = frameIdx >= grenadeFirst - 1 && frameIdx <= grenadeLast && current?.handGrenadeActive === false;
  const weaponLead = gene.weaponSwitchLeadTicks ?? gene.grenadeSwitchLeadTicks ?? 0;
  const shiftedWeaponCmd = weaponLead > 0 ? points[frameIdx + weaponLead]?.weaponCmd : undefined;
  const wpnCmd = weaponLead > 0 ? undefined : points[frameIdx]?.weaponCmd;
  const emittedWeaponCmd = shiftedWeaponCmd ?? wpnCmd;
  const out: string[] = [];
  if (process.env.Q2DQ2_TRACE_STEERING && frameIdx >= 128 && frameIdx < 140) {
    console.error(`[steering ${frameIdx}] deltaYaw=${deltaYaw} deltaPitch=${deltaPitch} targetYaw=${demoAt(points, startTick * stepSec).yaw}`);
  }
  for (let j = 0; j < n; j++) {
    const time = (startTick + j) * stepSec;
    const target = demoAt(points, time);
    const grenadePriming = !awaitingGrenade && demoAt(points, time + (gene.grenadePrimeLeadTicks ?? 0) * stepSec).handGrenadePriming === true;
    const firing = grenadePriming || (gene.fireTick >= 0 && j >= gene.fireTick && j < gene.fireTick + gene.fireLen);
    const cameraTarget = gene.cameraAtEnd && j === n - 1 ? demoAt(points, (frameIdx + 1) * 0.1) : target;
    const pitch = clamp(cameraTarget.pitch, -89, 89);
    const yaw = cameraTarget.yaw;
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
    const base = `${cmdMsec} ${buttons} ${lookPitch} ${lookYaw} 0 ${fwd} ${side} ${up}${gene.lightlevel === undefined ? '' : ` ${gene.lightlevel}`}`;
    out.push(j === 0 && emittedWeaponCmd ? `${base} | ${emittedWeaponCmd}` : base);
  }
  return out;
}

const PMF_DUCKED = 1;

/** A bounded rejection term for a trajectory-fitting experiment; no effect without an explicit bound. */
export function trajectoryLimitationCost(
  actual: { x: number; y: number; z: number },
  expected: { x: number; y: number; z: number },
  limit: number | undefined,
): number {
  if (limit === undefined) return 0;
  if (!Number.isFinite(limit) || limit <= 0) throw new Error(`Invalid trajectory error limit ${limit}`);
  const dx = actual.x - expected.x;
  const dy = actual.y - expected.y;
  const dz = actual.z - expected.z;
  return dx * dx + dy * dy + dz * dz > limit * limit ? 1e12 : 0;
}

export function readTrajectoryLimit(raw: string | undefined = process.env.Q2DEMO_MAX_PATH_ERROR): number | undefined {
  if (!raw?.trim()) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Q2DEMO_MAX_PATH_ERROR must be a positive finite number, got ${raw}`);
  return value;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function cloneGene(g: FrameGene): FrameGene {
  return { ...g };
}

export function inheritedReplayLightlevel(resume: RecedingHorizonCOptions['resume']): number | undefined {
  const value = resume?.replay?.frames.at(-1)?.cmd.lightlevel;
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0 || value > 255) throw new Error(`Inherited lightlevel ${value} is not a byte`);
  return value;
}

export function seedGeneFromDemo(
  points: DemoPoint[],
  frameIdx: number,
  nTicks: number,
  curOrigin: { x: number; y: number; z: number },
): FrameGene {
  const t0 = frameIdx * 0.1;
  const p0 = demoAt(points, t0);
  const p1 = demoAt(points, t0 + 0.1);
  const dx = p1.origin.x - curOrigin.x;
  const dy = p1.origin.y - curOrigin.y;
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
  const wantCrouch = Boolean(p0.ducked || p1.ducked);
  const boundaryJumpHeld = Boolean(points[frameIdx]?.jumpHeld || points[frameIdx + 1]?.jumpHeld);
  const wantJump = !wantCrouch && Boolean(p0.jumping || p1.jumping || p1.velocity.z > 160 || boundaryJumpHeld);
  const hasFire = Boolean(points[frameIdx]?.firing);
  return {
    fwd0: fwd,
    side0: side,
    fwd1: fwd,
    side1: side,
    upMode: wantCrouch ? 'crouch' : wantJump ? 'jump' : 'none',
    jumpStart: 0,
    // Preserve the observed latch to the real recorded boundary as a candidate.
    // Native C decides whether the resulting contact matches the recording;
    // the flag is not an assertion about the historical button sequence.
    jumpEnd: wantJump && points[frameIdx + 1]?.jumpHeld ? nTicks : wantJump ? Math.max(2, Math.min(nTicks, 6)) : 0,
    fireTick: hasFire ? 0 : -1,
    fireLen: hasFire ? 3 : 0,
  };
}

function mutateFrameGene(g: FrameGene, nTicks: number, rand: () => number, scale: number, allowFire: boolean): FrameGene {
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
    out.fwd1 = clamp(out.fwd1 + Math.round((rand() * 2 - 1) * Math.max(8, 160 * scale)), -400, 400);
  } else {
    if (rand() < 0.2) {
      out.fireTick = -1;
      out.fireLen = 0;
    } else {
      out.fireTick = Math.floor(rand() * nTicks);
      out.fireLen = 1 + Math.floor(rand() * 4);
    }
  }
  return out;
}

/**
 * Cumulative signed movement of every visible brush in the recording, in the same
 * sum-of-absolute-origin coordinates as COracleState.moverDisp. This captures doors
 * that the player must activate even when a locally close route misses their trigger.
 */
export function demoMoverDisplacement(demo?: DemoTimeline): ReadonlyMap<number, number> {
  const offsets = new Map<number, number>([[0, 0]]);
  if (!demo) return offsets;
  const absOrigin = (origin: { x: number; y: number; z: number }) => Math.abs(origin.x) + Math.abs(origin.y) + Math.abs(origin.z);
  let offset = 0;
  let previous: DemoTimeline['frames'][number] | undefined;
  for (const frame of demo.frames) {
    if (previous) {
      for (const entity of frame.entities.values()) {
        const model = demo.modelName(entity.modelindex);
        if (!model?.startsWith('*')) continue;
        const before = previous.entities.get(entity.number);
        if (before) offset += absOrigin(entity.origin) - absOrigin(before.origin);
      }
    }
    offsets.set(Math.round(frame.time * 10), offset);
    previous = frame;
  }
  return offsets;
}

export function resumeMoverBaseline(currentDisp: number, offsets: ReadonlyMap<number, number>, resumeFrame: number): number {
  for (let frame = resumeFrame; frame >= 0; frame--) {
    const reached = offsets.get(frame);
    if (reached !== undefined) return currentDisp - reached;
  }
  return currentDisp;
}

/**
 * Incremental receding-horizon hill-climber against `q2game321` using `TRIAL` + `COMMIT`
 * copy-on-write `fork()` checkpointing at every 100 ms server frame.
 */
export interface FutureWeaponSwitch {
  readonly command: string;
  /** Lead in the demo's 100ms server-frame indexing, not 125Hz usercmd counts. */
  readonly leadFrames: number;
}

/** Find the next recorded weapon model transition without confusing input and snapshot rates. */
export function findFutureWeaponSwitch(points: readonly DemoPoint[], frame: number): FutureWeaponSwitch | undefined {
  for (let index = frame; index < Math.min(points.length, frame + 7); index++) {
    const command = points[index]?.weaponCmd;
    if (command && command !== 'use grenades') return { command, leadFrames: index - frame };
  }
  return undefined;
}

const readVelocityErrorWeight = (): number => {
  const value = Number(process.env.Q2DEMO_VELOCITY_COST ?? 0.006);
  if (!Number.isFinite(value) || value < 0) throw new Error(`Q2DEMO_VELOCITY_COST must be a non-negative finite number, got: ${process.env.Q2DEMO_VELOCITY_COST}`);
  return value;
};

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
  const trajectoryLimit = readTrajectoryLimit();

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
  const demoTail = Math.max(1, Math.floor(effectiveEndTime / 0.1 + 1e-6));
  const maxServerFrames =
    opts.maxFrames !== undefined ? Math.max(1, Math.min(opts.maxFrames, demoTail)) : demoTail;

  // Precompute exact tick counts per 100 ms server frame at `cmdMsec`
  const frameTickCounts: number[] = [];
  const frameStartTicks: number[] = [];
  let accum = 0;
  let totalTicks = 0;
  for (let f = 0; f < maxServerFrames; f++) {
    frameStartTicks.push(totalTicks);
    const n = Math.ceil((100 - accum) / cmdMsec);
    frameTickCounts.push(n);
    totalTicks += n;
    accum = (accum + n * cmdMsec) % 100;
  }

  const contactBounds = parseContactBounds(process.env.Q2GAME321_CONTACT_BOX);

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
    const resumeFrame = opts.resume?.startFrame ?? 0;
    if (!Number.isInteger(resumeFrame) || resumeFrame < 0 || resumeFrame > maxServerFrames) {
      throw new Error(`Resume frame ${resumeFrame} is outside the ${maxServerFrames}-frame reconstruction`);
    }
    if (opts.resume && opts.resume.lines.length > 0) {
      const expectedCmds = resumeFrame > 0 ? frameStartTicks[resumeFrame]! : 0;
      if (opts.resume.lines.length !== expectedCmds) {
        throw new Error(`Resume prefix has ${opts.resume.lines.length} commands, expected ${expectedCmds} for frame ${resumeFrame}`);
      }
      curState = await session.commit(opts.resume.lines);
    }
    const moverOffsets = demoMoverDisplacement(opts.demo);
    const moverOffsetAt = (frame: number): number => {
      for (let i = frame; i >= 0; i--) {
        const value = moverOffsets.get(i);
        if (value !== undefined) return value;
      }
      return 0;
    };
    const initialMoverDisp = resumeMoverBaseline(curState.moverDisp, moverOffsets, resumeFrame);
    const rand = mulberry32(4242);
    const committedLines: string[] = [...(opts.resume?.lines ?? [])];
    let prevHorizon: FrameGene[] = [];

    const renderFrame = (
      frameIdx: number,
      gene: FrameGene,
      deltaPitch: number,
      deltaYaw: number,
    ): string[] => {
      return renderFrameForCOracle(frameIdx, gene, points, cmdMsec, frameTickCounts, frameStartTicks, deltaPitch, deltaYaw, curState);
    };

    // Map 10 Hz bucket (Math.round(time * 10)) -> DemoPoint for time-aligned stat lookups
    // even if readDemo dropped an invalid frame.
    const pointByDecisec = new Map<number, DemoPoint>();
    for (const pt of points) {
      pointByDecisec.set(Math.round(pt.time * 10), pt);
    }

    const scoreHorizon = async (
      startFrame: number,
      genes: readonly FrameGene[],
    ): Promise<{ cost: number; err0: number; maxErr: number; hpErr0: number; frames: COracleState[]; lines: string[] }> => {
      const lines: string[] = [];
      for (let h = 0; h < genes.length; h++) {
        lines.push(...renderFrame(startFrame + h, genes[h]!, curState.deltaPitch, curState.deltaYaw));
      }
      const res = await session.trial(lines);
      let cost = 0;
      let err0 = 9999;
      let maxErr = 0;
      let hpErr0 = 0;
      for (let h = 0; h < genes.length; h++) {
        const ranFrame = res.frames[h] !== undefined;
        const st = res.frames[h] ?? res.endState;
        const target = demoAt(points, (startFrame + h + 1) * 0.1);
        const snapPt = pointByDecisec.get(startFrame + h + 1);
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
        cost += trajectoryLimitationCost(st.origin, target.origin, trajectoryLimit);
        cost += w * (dPos * dPos + readVelocityErrorWeight() * dVel * dVel);
        if (snapPt?.health !== undefined && snapPt.health > 0) {
          const dHp = Math.abs(st.health - snapPt.health);
          if (h === 0) hpErr0 = dHp;
          cost += w * healthMismatchCost(st.health, snapPt.health);
          cost += observedHealthConstraintCost(st.health, snapPt.health, process.env.Q2DEMO_STRICT_HEALTH === '1');
          const prevSnap = pointByDecisec.get(startFrame + h);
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
        if (snapPt?.ammo !== undefined && snapPt.ammo > 0) {
          const dAmmo = st.ammo - snapPt.ammo;
          cost += w * Math.min(20, 0.15 * dAmmo * dAmmo);
        }
        if (snapPt) {
          cost += w * observedActorCost(st, snapPt);
          cost += w * observedSecondaryActorCost(st, snapPt);
        }
        if (snapPt?.onGround !== undefined && st.onGround !== snapPt.onGround) {
          // Ground state is observed DM2 data, unlike the original usercmd bits.
          cost += w * 1000;
        }
        if (process.env.Q2DEMO_GROUND_DEBUG && startFrame === resumeFrame && h === 0) {
          console.error(JSON.stringify({ frame: startFrame, doom: target, recorded: snapPt, native: st.origin,
            nativeGround: st.onGround, nativeVelocity: st.velocity, candidate: genes[0]?.upMode, cost }));
        }
        if (snapPt.jumpHeld !== undefined && st.pmFlags !== undefined && Boolean(st.pmFlags & PMF_JUMP_HELD) !== snapPt.jumpHeld) {
          cost += w * OBSERVED_PM_STATE_MISMATCH_COST;
        }
        if (Boolean(st.pmFlags & PMF_DUCKED) !== Boolean(target.ducked)) {
          cost += w * OBSERVED_PM_STATE_MISMATCH_COST;
        }
        cost += w * cameraAngleCost(st, target);
        const moverError = Math.abs(st.moverDisp - initialMoverDisp - moverOffsetAt(startFrame + h + 1));
        cost += w * Math.min(25_000, 20 * moverError * moverError);
        if (process.env.Q2GAME321_TRACE_TARGET && st.requiredTargetActivated === true) cost -= w * 100_000;
        if (contactBounds && !st.requiredTargetActivated) {
          const contactDistance = playerContactDistance(st.origin, contactBounds);
          cost += w * Math.min(100_000, 400 * contactDistance * contactDistance);
        }
        if (snapPt?.grenadeOrigin) {
          const actualGrenade = st.grenadeOrigin;
          if (!actualGrenade) {
            cost += 500_000;
          } else {
            const err = Math.hypot(
              actualGrenade.x - snapPt.grenadeOrigin.x,
              actualGrenade.y - snapPt.grenadeOrigin.y,
              actualGrenade.z - snapPt.grenadeOrigin.z,
            );
            cost += w * Math.min(100_000, 4 * err * err);
          }
        }
        if (snapPt?.gunFrame !== undefined || snapPt?.handGrenadePriming) {
          // The exact firing state and actual hand grenade matter; a queued
          // 'use grenades' or another weapon's firing state is not a prime.
          cost += w * weaponPhaseCost(st, snapPt);
        }
        if (st.health <= 0) {
          cost += 1e8;
        }
      }
      return { cost, err0, maxErr, hpErr0, frames: res.frames, lines };
    };

    for (let f = resumeFrame; f < maxServerFrames; f++) {
      const velocityErrorWeight = readVelocityErrorWeight();
      // Expand lookahead near firing frames (barrel boosts) and the final 1.2s approaching level exit
      let nearFire = false;
      for (let k = Math.max(0, f - 1); k < Math.min(maxServerFrames, f + 6); k++) {
        if (points[k]?.firing || points[k]?.handGrenadePriming) {
          nearFire = true;
          break;
        }
      }
      // A thrown grenade can detonate well after its release. Keep that causal effect in the
      // lookahead rather than declaring the prime over once another weapon becomes active.
      let grenadeEffectAhead = false;
      for (let k = f; k < Math.min(maxServerFrames, f + 20); k++) {
        if (points[k]?.grenadeOrigin || points[k]?.handGrenadePriming) {
          grenadeEffectAhead = true;
          break;
        }
      }
      const nearTrigger = f >= maxServerFrames - 12;
      const wantH = nearFire ? Math.max(baseHorizon, grenadeEffectAhead ? Math.min(30, baseHorizon + 10) : 14) : nearTrigger ? Math.max(baseHorizon, 10) : baseHorizon;
      const H = Math.min(wantH, maxServerFrames - f);

      // Build warm-start horizon from previous step's tail
      const warmGenes: FrameGene[] = [];
      for (let h = 0; h < H; h++) {
        if (h < prevHorizon.length) {
          warmGenes.push({ ...cloneGene(prevHorizon[h]!), lightlevel: inheritedReplayLightlevel(opts.resume) });
        } else {
          const refOrigin = h === 0 ? curState.origin : demoAt(points, (f + h) * 0.1).origin;
          warmGenes.push({ ...seedGeneFromDemo(points, f + h, frameTickCounts[f + h]!, refOrigin), lightlevel: inheritedReplayLightlevel(opts.resume) });
        }
      }

      // Also build a fresh demo-velocity seed
      const freshGenes: FrameGene[] = [];
      for (let h = 0; h < H; h++) {
        const refOrigin = h === 0 ? curState.origin : demoAt(points, (f + h) * 0.1).origin;
        freshGenes.push({ ...seedGeneFromDemo(points, f + h, frameTickCounts[f + h]!, refOrigin), lightlevel: inheritedReplayLightlevel(opts.resume) });
      }

      let bestGenes = warmGenes;
      let bestEval = await scoreHorizon(f, bestGenes);
      const freshEval = await scoreHorizon(f, freshGenes);
      if (freshEval.cost < bestEval.cost) {
        bestGenes = freshGenes;
        bestEval = freshEval;
      }

      // Probe a camera-boundary choice only where it can improve the complete observed fit.
      for (const cameraAtEnd of [true, false] as const) {
        if ((bestGenes[0]?.cameraAtEnd ?? false) === cameraAtEnd) continue;
        const cand = bestGenes.map(cloneGene);
        cand[0]!.cameraAtEnd = cameraAtEnd;
        const ev = await scoreHorizon(f, cand);
        if (ev.cost < bestEval.cost) {
          bestGenes = cand;
          bestEval = ev;
        }
      }

      // If firing occurs on frame f, probe legal start times while preserving camera angles.
      if (points[f]?.firing) {
        const n0 = frameTickCounts[f]!;
        for (const ft of [0, Math.floor(n0 / 3), Math.floor((2 * n0) / 3)]) {
          const cand = bestGenes.map(cloneGene);
          cand[0]!.fireTick = ft;
          cand[0]!.fireLen = 3;
          const ev = await scoreHorizon(f, cand);
          if (ev.cost < bestEval.cost) {
            bestGenes = cand;
            bestEval = ev;
          }
        }
      }

      const futureWeapon = findFutureWeaponSwitch(points, f);
      if (futureWeapon) {
        // The visible next weapon follows the previous weapon's drop. Explore
        // bounded request timings without adjusting movement, aim, or fuse physics.
        for (const serverTicks of [0, 1, 2, 3, 4, 5, 6]) {
          const cand = bestGenes.map(cloneGene);
          cand[0]!.weaponSwitchLeadTicks = serverTicks; // `points` and frame indices are 100ms server frames, not client commands.
          const ev = await scoreHorizon(f, cand);
          if (ev.cost < bestEval.cost) {
            bestGenes = cand;
            bestEval = ev;
          }
        }
      }

      if (points[f + 1]?.handGrenadePriming && !points[f]?.handGrenadePriming) {
        // The activation/ready tick and first grenade-frame tick can straddle server boundaries.
        // Lead samples a future snapshot so holding starts earlier; never delay the recorded release.
        for (const lead of [0, 6, 13, 25, 38]) {
          const cand = bestGenes.map(cloneGene);
          cand[0]!.grenadePrimeLeadTicks = lead;
          const ev = await scoreHorizon(f, cand);
          if (ev.cost < bestEval.cost) {
            bestGenes = cand;
            bestEval = ev;
          }
        }
      }

      // Stochastic hill-climbing with coarse-to-fine step schedule
      const budget = nearFire ? Math.round(itersPerFrame * 1.5) : nearTrigger ? Math.round(itersPerFrame * 1.35) : itersPerFrame;
      for (let it = 0; it < budget; it++) {
        if (bestEval.err0 < 0.35 && bestEval.maxErr < 1.2 && bestEval.hpErr0 === 0) break;
        const progress = it / budget;
        const scale = Math.max(0.06, 1 - progress * 0.9);
        const cand = bestGenes.map(cloneGene);
        const numMut = rand() < 0.7 ? 1 : 2;
        for (let m = 0; m < numMut; m++) {
          // Focus mutations on frame 0 and 1, with tail exploration
          const r = rand();
          const h = r < 0.5 ? 0 : r < 0.8 && H > 1 ? 1 : Math.floor(rand() * H);
          const allowFire = Boolean(points[f + h]?.firing || points[f + h - 1]?.firing || points[f + h + 1]?.firing);
          cand[h] = mutateFrameGene(cand[h]!, frameTickCounts[f + h]!, rand, scale, allowFire);
        }
        const ev = await scoreHorizon(f, cand);
        if (ev.cost < bestEval.cost) {
          bestGenes = cand;
          bestEval = ev;
        }
      }

      const frame0Lines = renderFrame(f, bestGenes[0]!, curState.deltaPitch, curState.deltaYaw);
      committedLines.push(...frame0Lines);
      curState = await session.commit(frame0Lines);
      prevHorizon = bestGenes.slice(1);

      if (opts.verbose && (f % 20 === 0 || f === maxServerFrames - 1 || bestEval.err0 > 12)) {
        const target0 = demoAt(points, (f + 1) * 0.1);
        const actualErr = Math.hypot(
          curState.origin.x - target0.origin.x,
          curState.origin.y - target0.origin.y,
          curState.origin.z - target0.origin.z,
        );
        console.log(
          `  [RH ${opts.id}] f=${f + 1}/${maxServerFrames} t=${((f + 1) * 0.1).toFixed(1)}s err=${actualErr.toFixed(2)}u hp=${curState.health}`,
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
      const st = ver.frames[i]!;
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
