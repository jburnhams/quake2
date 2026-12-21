#!/usr/bin/env tsx
/**
 * Verify a `.q2rep.json` (or `.dm2` converted on-the-fly) by replaying its usercmds on
 * `LocalHost` and comparing the live simulation against the embedded `.dm2` ground truth.
 *
 * Measures both converter fidelity (trajectory, jump/duck, firing, weapons) and engine/port
 * parity (brush movers/doors/lifts, vitals, collision/pmove divergence spikes).
 *
 * Usage:
 *   npx tsx scripts/q2rep-verify.ts <file.q2rep.json|demo.dm2|archive.pak>... [options]
 *
 * Options:
 *   --gamedir <dir>   Quake II data dir for maps (default: $Q2_GAMEDIR or ~/.local/share/quake2)
 *   --pak <path.pak>  Extra .pak archive to search for maps (repeatable)
 *   --map <path.bsp>  Explicit .bsp file override
 *   --ticks <N>       Max 40 Hz ticks when converting raw .dm2 inputs (default: 600; 0 = full)
 *   --all             Alias for --ticks 0
 *   --no-god          Disable godmode when replaying
 *   --verbose         Print top divergence spikes per replay
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalHost, applyReplayInitialState, applyStartPose } from '@quake2ts/server';
import {
  decodeDm2Base64,
  deserializeReplay,
  hashBytesHex,
  type ReplaySession,
} from '@quake2ts/shared';
import { readDemo, type DemoTimeline } from '../apps/explorer/src/labs/demo/timeline';
import { demoPointsFromBuffer, recordDemoUsercmds } from '../oracle/tests/demoroute';
import { optimizeDemoUsercmds } from '../oracle/tests/demo-optimizer';
import { RETAIL_GAMEDIR } from '../oracle/tests/oracle';
import { collectDemoInputs, formatQ2RepFile, resolveMapForDemo } from './demo-to-route';

const PMF_DUCKED = 1;

export interface DivergenceSpike {
  readonly time: number;
  readonly tick: number;
  readonly err3d: number;
  readonly errXy: number;
  readonly errZ: number;
  readonly liveOrigin: { x: number; y: number; z: number };
  readonly dm2Origin: { x: number; y: number; z: number };
  readonly dm2VelZ: number;
  readonly dm2Ducked: boolean;
  readonly liveDucked: boolean;
  readonly note: string;
}

export interface MoverCheckSummary {
  readonly samples: number;
  readonly matched: number;
  readonly maxError: number;
}

export interface Q2RepVerifyReport {
  readonly label: string;
  readonly map: string;
  readonly protocol: number;
  readonly ticks: number;
  readonly samples: number;
  readonly hashMatch: boolean | null;
  readonly medianErrXy: number;
  readonly p95ErrXy: number;
  readonly maxErrXy: number;
  readonly medianErr3d: number;
  readonly p95Err3d: number;
  readonly maxErr3d: number;
  readonly maxErrZ: number;
  readonly medianYawErr: number;
  readonly maxYawErr: number;
  readonly medianPitchErr: number;
  readonly maxPitchErr: number;
  readonly duckMatchPct: number;
  readonly weaponMatchPct: number | null;
  readonly weaponSamples: number;
  readonly movers: MoverCheckSummary;
  readonly exited: boolean;
  readonly dm2ExitsLevel: boolean;
  readonly firstSpike32: DivergenceSpike | null;
  readonly peakSpike: DivergenceSpike | null;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx]!;
}

function angleDiffDeg(a: number, b: number): number {
  let d = ((a - b) % 360 + 540) % 360 - 180;
  if (d < -180) d += 360;
  return Math.abs(d);
}

const VIEWMODEL_NAME_RE = /\/v_([a-z0-9]+)\//i;
function normalizeWeaponTag(model: string | undefined): string | null {
  if (!model) return null;
  const m = VIEWMODEL_NAME_RE.exec(model);
  return m ? m[1]!.toLowerCase() : null;
}

const WEAPON_ID_TO_TAG: Record<string, string> = {
  blaster: 'blast',
  shotgun: 'shotg',
  supershotgun: 'shotg2',
  super_shotgun: 'shotg2',
  machinegun: 'machn',
  chaingun: 'chain',
  grenadelauncher: 'launch',
  grenade_launcher: 'launch',
  grenades: 'handgr',
  hand_grenade: 'handgr',
  rocketlauncher: 'rocket',
  rocket_launcher: 'rocket',
  hyperblaster: 'hyperb',
  railgun: 'rail',
  bfg10k: 'bfg',
  ionripper: 'boomer',
  phalanx: 'shotx',
  etfrifle: 'etfrifle',
  etf_rifle: 'etfrifle',
  plasmabeam: 'beamer',
  plasma_beam: 'beamer',
  proxlauncher: 'plaunch',
  prox_launcher: 'plaunch',
  disruptor: 'dist',
  chainfist: 'chainf',
};

/**
 * Replays `replay` on a fresh `LocalHost` and compares every 10 Hz frame against its embedded `.dm2`.
 */
export function verifyQ2RepAgainstDm2(
  replay: ReplaySession,
  mapBytes: Uint8Array,
  label = replay.metadata.source ?? replay.metadata.map,
  opts?: { forceNoGod?: boolean },
): Q2RepVerifyReport {
  if (!replay.dm2) {
    throw new Error(`Replay "${label}" has no embedded dm2 payload to verify against.`);
  }
  const dm2Bytes = decodeDm2Base64(replay.dm2);
  const dm2Buf = dm2Bytes.buffer.slice(dm2Bytes.byteOffset, dm2Bytes.byteOffset + dm2Bytes.byteLength) as ArrayBuffer;
  const demo: DemoTimeline = readDemo(dm2Buf);

  const actualHash = hashBytesHex(mapBytes);
  const hashMatch = replay.metadata.mapHash ? replay.metadata.mapHash === actualHash : null;

  const mapName = replay.metadata.map;
  const mapPath = `maps/${mapName}.bsp`;
  const host = new LocalHost({
    readFile: (p) => (p === mapPath ? mapBytes : undefined),
    seed: replay.metadata.seed,
    skill: replay.metadata.skill,
    deathmatch: replay.metadata.deathmatch,
    ruleset: replay.metadata.ruleset,
  });
  host.loadMap(mapName);

  const player0 = host.player!;
  if (replay.metadata.start) {
    if (replay.metadata.start.preserveDeltaAngles) {
      player0.origin = { ...replay.metadata.start.origin };
      player0.old_origin = { ...replay.metadata.start.origin };
      player0.angles = { x: 0, y: replay.metadata.start.yaw, z: 0 };
      host.map.world.link(player0);
    } else {
      applyStartPose(host, {
        origin: replay.metadata.start.origin,
        yaw: replay.metadata.start.yaw,
      });
    }
  }
  if (replay.metadata.god && !opts?.forceNoGod) {
    player0.flags |= 0x00000010; // FL_GODMODE
  }
  if (replay.metadata.initialState) {
    applyReplayInitialState(host, replay.metadata.initialState);
  }

  const errXy: number[] = [];
  const err3d: number[] = [];
  const errZ: number[] = [];
  const yawErrs: number[] = [];
  const pitchErrs: number[] = [];
  let duckSamples = 0;
  let duckMatches = 0;
  let weaponSamples = 0;
  let weaponMatches = 0;
  let moverSamples = 0;
  let moverMatches = 0;
  let moverMaxErr = 0;
  let firstSpike32: DivergenceSpike | null = null;
  let peakSpike: DivergenceSpike | null = null;

  // Map brush model name ("*3") -> live entity in LocalHost for mover parity checks.
  // When replaying a retail .dm2 on its shareware counterpart (e.g. base2 -> demo2), 1-2 extra/removed
  // brushes shift inline *N submodel indices, so fall back to nearest-mover matching by origin.
  const dm2MapName = demo.modelName(1)?.replace(/^maps\//i, '').replace(/\.bsp$/i, '').toLowerCase();
  const crossVariantBsp = !!dm2MapName && dm2MapName !== mapName.toLowerCase();
  type LiveMoverEnt = { inUse: boolean; model?: string; origin: { x: number; y: number; z: number } };
  const liveMovers = new Map<string, LiveMoverEnt>();
  const allLiveMovers: LiveMoverEnt[] = [];
  host.map.game.entities.forEachEntity((ent) => {
    if (ent.inUse && ent.model && ent.model.startsWith('*') && !ent.classname?.startsWith('trigger_')) {
      liveMovers.set(ent.model, ent);
      allLiveMovers.push(ent);
    }
  });

  const defaultTickMs = replay.metadata.tickMs ?? 25;
  const dm2Frames = demo.frames;
  const DM2_PM_FREEZE = demo.protocol === 2023 ? 6 : 4;
  // LocalHost/shared uses PmType.Freeze === 6 (packages/shared/src/pmove/constants.ts:77), distinct from wire v3.21 PM_FREEZE === 4.
  const TS_PM_FREEZE = 6;
  let intermissionStartIdx = dm2Frames.length;
  // Detect trailing PM_FREEZE frames and/or trailing >800u single-frame intermission jumps.
  while (intermissionStartIdx > 1 && dm2Frames[intermissionStartIdx - 1]!.player.pm_type === DM2_PM_FREEZE) {
    intermissionStartIdx--;
  }
  for (let i = Math.max(1, dm2Frames.length - 2); i < intermissionStartIdx; i++) {
    const prev = dm2Frames[i - 1]!.player.origin;
    const cur = dm2Frames[i]!.player.origin;
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z) > 800) {
      intermissionStartIdx = i;
      break;
    }
  }
  const dm2ExitsLevel = intermissionStartIdx < dm2Frames.length;
  const dm2FrameByDecisec = new Map<number, (typeof dm2Frames)[number]>();
  for (let i = 0; i < intermissionStartIdx; i++) {
    const fr = dm2Frames[i]!;
    dm2FrameByDecisec.set(Math.round(fr.time * 10), fr);
  }
  let elapsedMs = 0;
  let lastSampledIdx = -1;

  for (let t = 0; t < replay.frames.length; t++) {
    const rf = replay.frames[t]!;
    if (rf.commands) {
      for (const cmd of rf.commands) {
        try {
          host.command(cmd);
        } catch {
          // ignore unknown command
        }
      }
    }
    const msec = rf.cmd.msec || defaultTickMs;
    host.stepClientCmd({ ...rf.cmd, msec });
    elapsedMs += msec;

    // Sample at 10 Hz boundaries (every 100 ms of elapsed client time)
    const time = elapsedMs / 1000;
    const dm2Idx = Math.floor(elapsedMs / 100);
    if (dm2Idx <= lastSampledIdx || dm2Idx < 0) continue;
    const dm2Frame = dm2FrameByDecisec.get(dm2Idx);
    if (!dm2Frame) continue;
    lastSampledIdx = dm2Idx;
    const dm2P = dm2Frame.player;
    const liveP = host.player!;

    const dx = liveP.origin.x - dm2P.origin.x;
    const dy = liveP.origin.y - dm2P.origin.y;
    const dz = liveP.origin.z - dm2P.origin.z;
    const dXy = Math.hypot(dx, dy);
    const d3d = Math.hypot(dx, dy, dz);
    const absDz = Math.abs(dz);

    errXy.push(dXy);
    err3d.push(d3d);
    errZ.push(absDz);
    const liveViewAngles = liveP.client?.ps?.viewangles ?? liveP.client?.v_angle ?? liveP.angles;
    yawErrs.push(angleDiffDeg(liveViewAngles.y, dm2P.viewangles.y));
    pitchErrs.push(angleDiffDeg(liveViewAngles.x, dm2P.viewangles.x));

    // Compare PMF_DUCKED on both sides; viewheight/viewoffset also drop on gibbed players.
    const dm2Ducked = (dm2P.pm_flags & PMF_DUCKED) !== 0;
    const liveDucked = ((liveP.client?.pm_flags ?? 0) & PMF_DUCKED) !== 0;
    duckSamples++;
    if (dm2Ducked === liveDucked) duckMatches++;

    const dm2Gun = dm2P.gun_index > 0 ? normalizeWeaponTag(demo.modelName(dm2P.gun_index)) : null;
    const liveWeaponId = liveP.client?.inventory.currentWeapon;
    const liveGun = liveWeaponId ? (WEAPON_ID_TO_TAG[String(liveWeaponId).toLowerCase()] ?? null) : null;
    if (dm2Gun && liveGun) {
      weaponSamples++;
      if (dm2Gun === liveGun) weaponMatches++;
    }

    // Check moved brush entities (*N) in this .dm2 frame against LocalHost
    for (const ent of dm2Frame.entities.values()) {
      const mname = ent.modelindex > 0 ? demo.modelName(ent.modelindex) : undefined;
      if (!mname || !mname.startsWith('*')) continue;
      const dm2Moved = Math.hypot(ent.origin.x, ent.origin.y, ent.origin.z) > 1;
      let mErr: number;
      if (crossVariantBsp) {
        if (!dm2Moved) continue;
        // Only consider live movers that have also moved and lie within a plausible
        // proximity radius (128u) so retail-only movers are counted as misses without
        // matching unrelated stationary brushes or polluting moverMaxErr.
        mErr = Infinity;
        for (const candidate of allLiveMovers) {
          if (!candidate.inUse || !candidate.model?.startsWith('*')) continue;
          if (Math.hypot(candidate.origin.x, candidate.origin.y, candidate.origin.z) <= 1) continue;
          const d = Math.hypot(
            candidate.origin.x - ent.origin.x,
            candidate.origin.y - ent.origin.y,
            candidate.origin.z - ent.origin.z,
          );
          if (d < mErr) mErr = d;
        }
        moverSamples++;
        if (mErr <= 16) moverMatches++;
        if (mErr <= 128 && mErr > moverMaxErr) moverMaxErr = mErr;
        continue;
      } else {
        // Only score movers that actually moved away from origin in either world
        const liveEnt = liveMovers.get(mname);
        if (!liveEnt || !liveEnt.inUse || !liveEnt.model?.startsWith('*')) continue;
        const liveMoved = Math.hypot(liveEnt.origin.x, liveEnt.origin.y, liveEnt.origin.z) > 1;
        if (!dm2Moved && !liveMoved) continue;
        mErr = Math.hypot(
          liveEnt.origin.x - ent.origin.x,
          liveEnt.origin.y - ent.origin.y,
          liveEnt.origin.z - ent.origin.z,
        );
      }
      moverSamples++;
      if (mErr <= 16) moverMatches++;
      if (mErr > moverMaxErr) moverMaxErr = mErr;
    }

    const makeSpike = (): DivergenceSpike => {
      const reasons: string[] = [];
      if (dm2Ducked !== liveDucked) reasons.push(dm2Ducked ? 'dm2 ducked' : 'live ducked');
      if (absDz > 16) reasons.push(`dZ=${dz > 0 ? '+' : ''}${dz.toFixed(0)}u (dm2 vz=${dm2P.velocity.z.toFixed(0)})`);
      if (dm2Gun && liveGun && dm2Gun !== liveGun) reasons.push(`gun live=${liveGun} dm2=${dm2Gun}`);
      return {
        time,
        tick: t + 1,
        err3d: d3d,
        errXy: dXy,
        errZ: dz,
        liveOrigin: { x: liveP.origin.x, y: liveP.origin.y, z: liveP.origin.z },
        dm2Origin: { x: dm2P.origin.x, y: dm2P.origin.y, z: dm2P.origin.z },
        dm2VelZ: dm2P.velocity.z,
        dm2Ducked,
        liveDucked,
        note: reasons.join(', ') || 'horizontal drift',
      };
    };

    if (!firstSpike32 && d3d > 32) {
      firstSpike32 = makeSpike();
    }
    if (!peakSpike || d3d > peakSpike.err3d) {
      peakSpike = makeSpike();
    }
  }

  const exited =
    host.serverCommands.some((c) => /\b(gamemap|map)\b/i.test(c)) ||
    (host.map.game.entities.level?.intermissiontime ?? 0) > 0 ||
    (host.player?.client?.pm_type === TS_PM_FREEZE && (host.player.health ?? 0) > 0);
  host.map.game.shutdown();

  const sortedXy = [...errXy].sort((a, b) => a - b);
  const sorted3d = [...err3d].sort((a, b) => a - b);
  const sortedZ = [...errZ].sort((a, b) => a - b);
  const sortedYaw = [...yawErrs].sort((a, b) => a - b);
  const sortedPitch = [...pitchErrs].sort((a, b) => a - b);

  return {
    label,
    map: mapName,
    protocol: demo.protocol,
    ticks: replay.frames.length,
    samples: err3d.length,
    hashMatch,
    medianErrXy: percentile(sortedXy, 0.5),
    p95ErrXy: percentile(sortedXy, 0.95),
    maxErrXy: sortedXy.at(-1) ?? 0,
    medianErr3d: percentile(sorted3d, 0.5),
    p95Err3d: percentile(sorted3d, 0.95),
    maxErr3d: sorted3d.at(-1) ?? 0,
    maxErrZ: sortedZ.at(-1) ?? 0,
    medianYawErr: percentile(sortedYaw, 0.5),
    maxYawErr: sortedYaw.at(-1) ?? 0,
    medianPitchErr: percentile(sortedPitch, 0.5),
    maxPitchErr: sortedPitch.at(-1) ?? 0,
    duckMatchPct: duckSamples > 0 ? (duckMatches / duckSamples) * 100 : 100,
    weaponMatchPct: weaponSamples > 0 ? (weaponMatches / weaponSamples) * 100 : null,
    weaponSamples,
    movers: {
      samples: moverSamples,
      matched: moverMatches,
      maxError: moverMaxErr,
    },
    exited,
    dm2ExitsLevel,
    firstSpike32,
    peakSpike,
  };
}

function formatReportLine(r: Q2RepVerifyReport): string {
  const moverStr =
    r.movers.samples > 0
      ? `${Math.round((r.movers.matched / r.movers.samples) * 100)}% (${r.movers.matched}/${r.movers.samples})`
      : 'n/a';
  const exitStr = r.dm2ExitsLevel
    ? `exit=${r.exited ? 'YES' : 'NO'}/dm2=YES`
    : `exit=${r.exited ? 'YES' : 'NO'}`;
  const spikeStr = r.firstSpike32
    ? `t=${r.firstSpike32.time.toFixed(1)}s (${r.firstSpike32.note})`
    : 'none';
  return [
    r.label.padEnd(28),
    `${r.map}(p${r.protocol})`.padEnd(14),
    `med3D=${r.medianErr3d.toFixed(1)}u`.padEnd(13),
    `p95=${r.p95Err3d.toFixed(1)}u`.padEnd(11),
    `max=${r.maxErr3d.toFixed(1)}u`.padEnd(12),
    `maxZ=${r.maxErrZ.toFixed(0)}u`.padEnd(10),
    `yawMax=${r.maxYawErr.toFixed(2)}°`.padEnd(13),
    `pitchMax=${r.maxPitchErr.toFixed(2)}°`.padEnd(15),
    `duck=${r.duckMatchPct.toFixed(0)}%`.padEnd(10),
    `wpn=${r.weaponMatchPct !== null ? `${r.weaponMatchPct.toFixed(0)}%` : 'n/a'}`.padEnd(9),
    `movers=${moverStr}`.padEnd(18),
    exitStr.padEnd(18),
    `>32u: ${spikeStr}`,
  ].join(' ');
}

function main(): void {
  const argv = process.argv.slice(2);
  const inputs: string[] = [];
  let gamedir = RETAIL_GAMEDIR;
  const paks: string[] = [];
  let mapOverride: string | undefined;
  let maxTicks = 600;
  let clFps: number | undefined;
  let ruleset: 'rerelease' | 'v321' | undefined;
  let optimize = false;
  let optIters: number | undefined;
  let noGod = false;
  let verbose = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--gamedir') gamedir = resolve(argv[++i]!);
    else if (a === '--pak') paks.push(resolve(argv[++i]!));
    else if (a === '--map') mapOverride = resolve(argv[++i]!);
    else if (a === '--ticks' || a === '-t') maxTicks = Number(argv[++i]!);
    else if (a === '--fps') clFps = Number(argv[++i]!);
    else if (a === '--ruleset') {
      const val = argv[++i]!;
      if (val !== 'rerelease' && val !== 'v321') {
        throw new Error(`Invalid --ruleset value: ${val} (expected "rerelease" or "v321")`);
      }
      ruleset = val;
    }
    else if (a === '--optimize') optimize = true;
    else if (a === '--opt-iters') optIters = Number(argv[++i]!);
    else if (a === '--all') maxTicks = 0;
    else if (a === '--no-god') noGod = true;
    else if (a === '--verbose' || a === '-v') verbose = true;
    else if (!a.startsWith('-')) inputs.push(resolve(a));
  }

  // Always include the local trial pak as a fallback map source if present
  const trialPak = resolve(fileURLToPath(new URL('../.paks/baseq2/pak0.pak', import.meta.url)));
  if (existsSync(trialPak) && !paks.includes(trialPak)) paks.push(trialPak);

  if (inputs.length === 0) {
    console.error('Usage: npx tsx scripts/q2rep-verify.ts <file.q2rep.json|demo.dm2|archive.pak>... [--ticks N] [--all] [--verbose]');
    process.exit(1);
  }

  const reports: Q2RepVerifyReport[] = [];

  for (const input of inputs) {
    const ext = extname(input).toLowerCase();
    if (ext === '.json' || ext === '.q2rep') {
      const replay = deserializeReplay(readFileSync(input, 'utf8'));
      const resolved = resolveMapForDemo(replay.metadata.map, { gamedir, game: replay.metadata.game, paks, mapOverride });
      if (!resolved) {
        console.error(`SKIP ${basename(input)}: map maps/${replay.metadata.map}.bsp not found`);
        continue;
      }
      reports.push(verifyQ2RepAgainstDm2(replay, resolved.mapBytes, basename(input), { forceNoGod: noGod }));
    } else {
      const demos = collectDemoInputs([input]);
      for (const demo of demos) {
        const dm2Bytes = demo.readBytes();
        const parsed = demoPointsFromBuffer(
          dm2Bytes.buffer.slice(dm2Bytes.byteOffset, dm2Bytes.byteOffset + dm2Bytes.byteLength) as ArrayBuffer,
        );
        const resolved = resolveMapForDemo(parsed.map, { gamedir, paks, mapOverride, fromPak: demo.fromPak });
        if (!resolved) {
          console.error(`SKIP ${demo.source}: map maps/${parsed.map}.bsp not found`);
          continue;
        }
        const recOpts = {
          id: demo.id,
          game: resolved.game,
          map: parsed.map,
          protocol: parsed.protocol,
          mapBytes: resolved.mapBytes,
          points: parsed.points,
          maxTicks: maxTicks > 0 ? maxTicks : undefined,
          god: !noGod,
          clFps,
          ruleset,
          initialState: parsed.initialState,
          demo: parsed.demo,
        };
        const route = optimize
          ? optimizeDemoUsercmds({ ...recOpts, iterations: optIters, verbose })
          : recordDemoUsercmds(recOpts);
        const q2repJson = formatQ2RepFile(route, demo.source, !noGod, resolved.mapBytes, dm2Bytes);
        const replay = deserializeReplay(q2repJson);
        reports.push(verifyQ2RepAgainstDm2(replay, resolved.mapBytes, demo.source, { forceNoGod: noGod }));
      }
    }
  }

  for (const r of reports) {
    console.log(formatReportLine(r));
    if (verbose && r.peakSpike) {
      const p = r.peakSpike;
      console.log(
        `  peak @ t=${p.time.toFixed(2)}s (tick ${p.tick}): err3D=${p.err3d.toFixed(1)}u (xy=${p.errXy.toFixed(1)}u, dZ=${p.errZ.toFixed(1)}u) ` +
          `live=(${p.liveOrigin.x.toFixed(0)},${p.liveOrigin.y.toFixed(0)},${p.liveOrigin.z.toFixed(0)}) ` +
          `dm2=(${p.dm2Origin.x.toFixed(0)},${p.dm2Origin.y.toFixed(0)},${p.dm2Origin.z.toFixed(0)}) [${p.note}]`,
      );
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
