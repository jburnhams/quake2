#!/usr/bin/env tsx
/**
 * Multi-process Quake II Done Quick 2 (Q2dQ2) v3.21 campaign parity sweep.
 *
 * Sweeps all 43 gameplay retail Q2dQ2 demos (`base1`..`boss2`) across N worker child processes,
 * running BOTH compiled 1998 C (`oracle/build/q2game321`) and TypeScript
 * (`LocalHost({ ruleset: 'v321', skill: 2 })`) truly in parallel across all CPU cores.
 *
 * Usage:
 *   node ./node_modules/tsx/dist/cli.mjs oracle/scripts/q2dq2-parity-sweep.ts [options]
 *
 * Options:
 *   --threads <N>     Worker process count (default: min(cpus, 16))
 *   --demos <csv>     Comma-separated subset of demo names (default: all 43 gameplay demos)
 *   --max-ticks <N>   Max 125 Hz cmds per demo (0 = full duration, default: 0)
 *   --gamedir <dir>   Quake II data dir (default: $Q2_GAMEDIR or ~/.local/share/quake2)
 *   --pak <path>      Override q2dq2 pak path (default: <gamedir>/q2dq2/pak0.pak)
 *   --json <file>     Write structured JSON report to <file>
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PakArchive } from '@quake2ts/engine';
import { applyReplayInitialState, LocalHost } from '@quake2ts/server';
import { COracleSession, replayInitialStateCommands } from '../tests/c-demo-optimizer';
import { demoPointsFromBuffer, followDemo } from '../tests/demoroute';
import { RETAIL_GAMEDIR } from '../tests/oracle';

const execFileAsync = promisify(execFile);
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), '../..');
const TSX_CLI = resolve(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');
const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(REPO_ROOT, 'oracle/build/q2game321');

export const ALL_Q2DQ2_DEMOS = [
  'base1', 'base2', 'base3', 'base2ii',
  'bunk1', 'ware1', 'bunk1ii', 'ware2',
  'jail1', 'jail2', 'jail3', 'jail5', 'jail3ii', 'jail4', 'jail3iii', 'security',
  'mintro', 'mine1', 'mine2', 'mine3', 'mine2ii', 'mine3ii', 'mine4', 'mine3iii',
  'fact1', 'fact2', 'fact1ii',
  'power1', 'power2', 'biggun',
  'hangar1', 'lab', 'hangar1ii', 'hangar2', 'command', 'strike',
  'city1', 'city2', 'city3', 'city2ii', 'city3ii',
  'boss1', 'boss2',
] as const;

interface SweepResult {
  name: string;
  map: string;
  frames: number;
  dm2Frames: number;
  exited: boolean;
  died: boolean;
  med3D: number;
  p95: number;
  max3D: number;
  firstPlayerDiff: number;
  firstPlayerMsg: string;
  firstMonsterDiff: number;
  firstMonsterMsg: string;
  firstMoverDiff: number;
  firstMoverMsg: string;
  error?: string;
}

interface SweepArgs {
  threads: number;
  demos: string[];
  maxTicks: number;
  gamedir: string;
  pakPath: string;
  jsonOut?: string;
  workerDemos?: string[];
}

function parseArgs(argv: string[]): SweepArgs {
  const gamedir = (() => {
    const idx = argv.indexOf('--gamedir');
    return idx >= 0 && argv[idx + 1] ? resolve(argv[idx + 1]!) : RETAIL_GAMEDIR;
  })();
  const out: SweepArgs = {
    threads: Math.max(1, Math.min(cpus().length, 16)),
    demos: [...ALL_Q2DQ2_DEMOS],
    maxTicks: 0,
    gamedir,
    pakPath: join(gamedir, 'q2dq2/pak0.pak'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--threads') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --threads: ${n}`);
      out.threads = n;
    } else if (a === '--demos') {
      out.demos = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--max-ticks') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) throw new Error(`Invalid --max-ticks: ${n}`);
      out.maxTicks = n;
    } else if (a === '--gamedir') {
      out.gamedir = resolve(argv[++i]!);
    } else if (a === '--pak') {
      out.pakPath = resolve(argv[++i]!);
    } else if (a === '--json') {
      out.jsonOut = resolve(argv[++i]!);
    } else if (a === '--worker') {
      out.workerDemos = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return out;
}

interface CFrameDump {
  player: { origin: [number, number, number]; health: number; pm_flags: number };
  movers?: Array<{ model: string; origin: [number, number, number] }>;
  boxes?: Array<{ classname: string; origin: [number, number, number] }>;
}

async function runOneDemo(
  name: string,
  q2dq2Pak: PakArchive,
  basePak: PakArchive,
  workDir: string,
  mapCache: Map<string, { bspPath: string; bytes: Uint8Array }>,
  maxTicksLimit: number,
): Promise<SweepResult> {
  try {
    const dm2Bytes = q2dq2Pak.readFile(`demos/run/${name}.dm2`);
    const dm2Buf = dm2Bytes.buffer.slice(dm2Bytes.byteOffset, dm2Bytes.byteOffset + dm2Bytes.byteLength) as ArrayBuffer;
    const preParsed = demoPointsFromBuffer(dm2Buf);
    let cached = mapCache.get(preParsed.map);
    if (!cached) {
      const bytes = basePak.readFile(`maps/${preParsed.map}.bsp`);
      const bspPath = join(workDir, `${preParsed.map}.bsp`);
      writeFileSync(bspPath, bytes);
      cached = { bspPath, bytes };
      mapCache.set(preParsed.map, cached);
    }
    const { bspPath, bytes: mapBytes } = cached;
    const parsed = demoPointsFromBuffer(dm2Buf, mapBytes);
    const points = parsed.points;
    const pointByDecisec = new Map<number, (typeof points)[number]>();
    for (const pt of points) {
      pointByDecisec.set(Math.round(pt.time * 10), pt);
    }
    const start = { origin: { ...points[0]!.origin }, yaw: points[0]!.yaw };
    const init = parsed.initialState;
    const cmdMsec = 8;
    const stepSec = cmdMsec / 1000;
    const dm2EndTime = points.at(-1)!.time;
    const dm2Frames = Math.max(1, Math.round(dm2EndTime * 10));
    const durTicks = Math.max(1, Math.floor(dm2EndTime / stepSec));
    const exitExtraTicks = parsed.exitsLevel ? Math.ceil(300 / cmdMsec) : 0;
    const maxTicks = maxTicksLimit > 0 ? Math.min(durTicks + exitExtraTicks, maxTicksLimit) : durTicks + exitExtraTicks;

    // 1. Roll out followDemo 125 Hz usercmds against q2game321
    const session = new COracleSession({
      bspPath,
      map: parsed.map,
      start,
      skill: 2,
      god: false,
      initialState: init,
    });
    const lines: string[] = [];
    let rolloutExited = false;
    let endHealth = 100;
    try {
      let st = await session.ready();
      endHealth = st.health;
      let serverFrameIdx = 0;
      let lastCmdFrameIdx = -1;
      let cmdAccum = 0;
      for (let t = 0; t < maxTicks; t++) {
        const time = t * stepSec;
        const jumpHeld = (st.pmFlags & 2) !== 0;
        const c = followDemo(points, time, st.origin, st.onGround, st.velocity, jumpHeld, cmdMsec, st.waterlevel);
        const lookPitch = Math.fround(c.pitch - st.deltaPitch);
        const lookYaw = Math.fround(c.yaw - st.deltaYaw);
        let extraTail = '';
        if (serverFrameIdx !== lastCmdFrameIdx) {
          lastCmdFrameIdx = serverFrameIdx;
          const nextPt = pointByDecisec.get(serverFrameIdx + 1);
          const cmds = [nextPt?.weaponCmd, ...(nextPt?.extraCmds ?? [])].filter((s): s is string => Boolean(s));
          if (cmds.length > 0) extraTail = cmds.join(' | ');
        }
        const base = `${cmdMsec} ${c.buttons} ${lookPitch} ${lookYaw} 0 ${c.forward} ${c.side} ${c.up}`;
        const line = extraTail ? `${base} | ${extraTail}` : base;
        lines.push(line);
        st = await session.step(line);
        endHealth = st.health;
        cmdAccum += cmdMsec;
        while (cmdAccum >= 100) {
          cmdAccum -= 100;
          serverFrameIdx++;
        }
        if (st.exited) {
          rolloutExited = true;
          break;
        }
        if (st.health <= 0) break;
      }
    } finally {
      session.close();
    }

    // 2. Run batch q2game321 dump with replay initial-state commands prepended on line 0
    const initCmds = replayInitialStateCommands(init);
    const routeLines = lines.map((l, idx) => {
      if (idx !== 0 || initCmds.length === 0) return l;
      const parts = l.split('|');
      const tail = parts.slice(1).map((s) => s.trim()).filter(Boolean);
      return `${parts[0]!.trim()} | ${[...initCmds, ...tail].join(' | ')}`;
    });
    const routePath = join(workDir, `${name}.route`);
    const outPath = join(workDir, `${name}.jsonl`);
    writeFileSync(routePath, `${routeLines.join('\n')}\n`);
    const cArgs = [
      bspPath,
      parsed.map,
      String(routeLines.length),
      outPath,
      `route=${routePath}`,
      'skill=2',
      'god=0',
      `start=${start.origin.x},${start.origin.y},${start.origin.z},${start.yaw}`,
    ];
    if (init?.velocity) cArgs.push(`vel=${init.velocity.x},${init.velocity.y},${init.velocity.z}`);
    if (init?.health && init.health > 0) cArgs.push(`hp=${init.health}`);
    await execFileAsync(Q2GAME321_BIN, cArgs, { maxBuffer: 64 * 1024 * 1024 });
    const rawJsonl = readFileSync(outPath, 'utf8').trim();
    const cFrames: CFrameDump[] = rawJsonl ? rawJsonl.split('\n').map((l) => JSON.parse(l) as CFrameDump) : [];
    const expectedFrames = Math.floor((lines.length * cmdMsec) / 100);
    if (cFrames.length === 0 || (!rolloutExited && cFrames.length < expectedFrames)) {
      throw new Error(
        `Incomplete C dump for ${name}: got ${cFrames.length} server frame(s) for ${lines.length} cmd(s) (expected ${expectedFrames})`,
      );
    }

    // 3. Run LocalHost({ ruleset: 'v321', skill: 2 }) lockstep comparison
    const host = new LocalHost({
      readFile: (p) => (p === `maps/${parsed.map}.bsp` ? mapBytes : undefined),
      skill: 2,
      ruleset: 'v321',
    });
    host.loadMap(parsed.map);
    const p0 = host.player!;
    p0.origin = { ...start.origin };
    p0.old_origin = { ...start.origin };
    p0.angles = { x: 0, y: start.yaw, z: 0 };
    host.map.world.link(p0);
    if (init) applyReplayInitialState(host, init);

    let accum = 0;
    let fi = 0;
    let firstPlayerDiff = -1;
    let firstPlayerMsg = '';
    let firstMonsterDiff = -1;
    let firstMonsterMsg = '';
    let firstMoverDiff = -1;
    let firstMoverMsg = '';
    try {
      for (let i = 0; i < lines.length && fi < cFrames.length; i++) {
        const parts = lines[i]!.split('|');
        for (let k = 1; k < parts.length; k++) {
          const c = parts[k]!.trim();
          if (c) {
            try {
              host.command(c);
            } catch {
              // ignore unknown command
            }
          }
        }
        const n = parts[0]!.trim().split(/\s+/).map(Number);
        host.stepClientCmd({
          msec: n[0]!,
          buttons: n[1]!,
          angles: { x: n[2]!, y: n[3]!, z: n[4]! },
          forwardmove: n[5]!,
          sidemove: n[6]!,
          upmove: n[7]!,
          lightlevel: 0,
          impulse: 0,
          sequence: i,
        } as Parameters<LocalHost['stepClientCmd']>[0]);
        accum += n[0]!;
        while (accum >= 100 && fi < cFrames.length) {
          accum -= 100;
          const cf = cFrames[fi]!;
          const p = host.player!;
          const dPos = Math.hypot(
            p.origin.x - cf.player.origin[0],
            p.origin.y - cf.player.origin[1],
            p.origin.z - cf.player.origin[2],
          );
          if (
            firstPlayerDiff < 0 &&
            (dPos > 0.01 || p.health !== cf.player.health || (p.client?.pm_flags ?? 0) !== cf.player.pm_flags)
          ) {
            firstPlayerDiff = fi + 1;
            firstPlayerMsg = `dPos=${dPos.toFixed(2)} hp=${p.health}/${cf.player.health} pmf=${p.client?.pm_flags ?? 0}/${cf.player.pm_flags}`;
          }
          if (firstMoverDiff < 0) {
            const tsMovers = new Map<string, { x: number; y: number; z: number }>();
            host.map.game.entities.forEachEntity((e) => {
              if (e.inUse && e.model?.startsWith('*')) tsMovers.set(e.model, e.origin);
            });
            const cMoverModels = new Set<string>();
            for (const cm of cf.movers ?? []) {
              cMoverModels.add(cm.model);
              const tm = tsMovers.get(cm.model);
              const md = tm
                ? Math.hypot(tm.x - cm.origin[0], tm.y - cm.origin[1], tm.z - cm.origin[2])
                : 9999;
              if (md > 0.1) {
                firstMoverDiff = fi + 1;
                firstMoverMsg = `${cm.model} d=${md.toFixed(2)}`;
                break;
              }
            }
            if (firstMoverDiff < 0) {
              // Match host321.c's near-zero origin filter so TS-only displaced movers are flagged.
              for (const [model, tm] of tsMovers) {
                if (cMoverModels.has(model)) continue;
                if (Math.abs(tm.x) >= 0.01 || Math.abs(tm.y) >= 0.01 || Math.abs(tm.z) >= 0.01) {
                  firstMoverDiff = fi + 1;
                  firstMoverMsg = `${model} ts-only d=${Math.hypot(tm.x, tm.y, tm.z).toFixed(2)}`;
                  break;
                }
              }
            }
          }
          if (firstMonsterDiff < 0) {
            const cMons = (cf.boxes ?? []).filter((b) => b.classname.startsWith('monster_'));
            const tsMons: Array<{ classname: string; origin: { x: number; y: number; z: number } }> = [];
            host.map.game.entities.forEachEntity((e) => {
              if (e.inUse && e.solid === 2 && e.classname.startsWith('monster_')) tsMons.push(e);
            });
            if (tsMons.length !== cMons.length) {
              firstMonsterDiff = fi + 1;
              firstMonsterMsg = `count=${tsMons.length}/${cMons.length}`;
            } else {
              for (let k = 0; k < cMons.length; k++) {
                const md = Math.hypot(
                  tsMons[k]!.origin.x - cMons[k]!.origin[0],
                  tsMons[k]!.origin.y - cMons[k]!.origin[1],
                  tsMons[k]!.origin.z - cMons[k]!.origin[2],
                );
                if (md > 0.1 || tsMons[k]!.classname !== cMons[k]!.classname) {
                  firstMonsterDiff = fi + 1;
                  firstMonsterMsg = `${cMons[k]!.classname}#${k} d=${md.toFixed(2)}`;
                  break;
                }
              }
            }
          }
          fi++;
        }
      }
    } finally {
      host.map.game.shutdown();
    }

    const err3d: number[] = [];
    for (let i = 0; i < cFrames.length; i++) {
      const targetPt = pointByDecisec.get(i + 1);
      if (!targetPt) continue;
      const cf = cFrames[i]!;
      const target = targetPt.origin;
      err3d.push(
        Math.hypot(
          cf.player.origin[0] - target.x,
          cf.player.origin[1] - target.y,
          cf.player.origin[2] - target.z,
        ),
      );
    }
    const sortedErr = [...err3d].sort((a, b) => a - b);
    const pct = (q: number) => sortedErr[Math.min(sortedErr.length - 1, Math.floor((sortedErr.length - 1) * q))] ?? 0;

    return {
      name,
      map: parsed.map,
      frames: fi,
      dm2Frames,
      exited: rolloutExited,
      died: endHealth <= 0,
      med3D: pct(0.5),
      p95: pct(0.95),
      max3D: sortedErr.at(-1) ?? 0,
      firstPlayerDiff,
      firstPlayerMsg,
      firstMonsterDiff,
      firstMonsterMsg,
      firstMoverDiff,
      firstMoverMsg,
    };
  } catch (err) {
    return {
      name,
      map: '?',
      frames: 0,
      dm2Frames: 0,
      exited: false,
      died: false,
      med3D: 0,
      p95: 0,
      max3D: 0,
      firstPlayerDiff: -1,
      firstPlayerMsg: '',
      firstMonsterDiff: -1,
      firstMonsterMsg: '',
      firstMoverDiff: -1,
      firstMoverMsg: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runWorker(args: SweepArgs): Promise<void> {
  const q2dq2Buf = readFileSync(args.pakPath);
  const q2dq2Pak = PakArchive.fromArrayBuffer(
    args.pakPath,
    q2dq2Buf.buffer.slice(q2dq2Buf.byteOffset, q2dq2Buf.byteOffset + q2dq2Buf.byteLength) as ArrayBuffer,
  );
  const basePakPath = join(args.gamedir, 'baseq2/pak0.pak');
  const baseBuf = readFileSync(basePakPath);
  const basePak = PakArchive.fromArrayBuffer(
    basePakPath,
    baseBuf.buffer.slice(baseBuf.byteOffset, baseBuf.byteOffset + baseBuf.byteLength) as ArrayBuffer,
  );
  const workDir = mkdtempSync(join(tmpdir(), 'q2dq2-sweep-w-'));
  const mapCache = new Map<string, { bspPath: string; bytes: Uint8Array }>();
  try {
    for (const name of args.workerDemos ?? []) {
      const res = await runOneDemo(name, q2dq2Pak, basePak, workDir, mapCache, args.maxTicks);
      process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function spawnWorker(demoList: string[], args: SweepArgs): Promise<SweepResult[]> {
  return new Promise((resolvePromise, rejectPromise) => {
    const childArgs = [
      TSX_CLI,
      SCRIPT_PATH,
      '--worker',
      demoList.join(','),
      '--max-ticks',
      String(args.maxTicks),
      '--gamedir',
      args.gamedir,
      '--pak',
      args.pakPath,
    ];
    const proc = spawn(process.execPath, childArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', rejectPromise);
    proc.on('close', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`Sweep worker failed (code=${code}): ${stderr.trim()}`));
        return;
      }
      const rows = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as SweepResult);
      resolvePromise(rows);
    });
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.workerDemos) {
    await runWorker(args);
    return;
  }

  if (!existsSync(Q2GAME321_BIN)) {
    throw new Error(`q2game321 binary not found at ${Q2GAME321_BIN} (run: sh oracle/v321/build.sh)`);
  }
  const basePakPath = join(args.gamedir, 'baseq2/pak0.pak');
  if (!existsSync(args.pakPath) || !existsSync(basePakPath)) {
    throw new Error(`Missing q2dq2 or baseq2 pak0.pak under ${args.gamedir}`);
  }

  const workerCount = Math.min(args.threads, Math.max(1, args.demos.length));
  const buckets: string[][] = Array.from({ length: workerCount }, () => []);
  args.demos.forEach((d, idx) => buckets[idx % workerCount]!.push(d));

  const t0 = Date.now();
  const workerOutputs = await Promise.all(buckets.filter((b) => b.length > 0).map((b) => spawnWorker(b, args)));
  const byName = new Map<string, SweepResult>();
  for (const batch of workerOutputs) {
    for (const r of batch) byName.set(r.name, r);
  }

  let exactCount = 0;
  let errorCount = 0;
  const ordered: SweepResult[] = [];
  for (const name of args.demos) {
    const r = byName.get(name);
    if (!r) {
      errorCount++;
      console.log(`${name.padEnd(10)} ERROR: missing worker result`);
      continue;
    }
    ordered.push(r);
    if (r.error) {
      errorCount++;
      console.log(`${r.name.padEnd(10)} ERROR: ${r.error}`);
      continue;
    }
    const ok = r.firstPlayerDiff < 0 && r.firstMonsterDiff < 0 && r.firstMoverDiff < 0;
    if (ok) exactCount++;
    const survPct = r.dm2Frames > 0 ? Math.min(100, Math.round((r.frames / r.dm2Frames) * 100)) : 0;
    const stat = r.exited ? 'EXIT' : r.died ? 'DIED' : 'END ';
    console.log(
      `${r.name.padEnd(10)} ${r.map.padEnd(9)} ${String(r.frames).padStart(4)}/${String(r.dm2Frames).padEnd(4)} ` +
        `${String(survPct).padStart(3)}% ${stat} ` +
        `med=${r.med3D.toFixed(1).padStart(6)} p95=${r.p95.toFixed(1).padStart(6)} max=${r.max3D.toFixed(1).padStart(6)} ` +
        (ok
          ? 'EXACT!'
          : `P:${r.firstPlayerDiff < 0 ? 'ok' : `f${r.firstPlayerDiff}(${r.firstPlayerMsg})`} ` +
            `M:${r.firstMonsterDiff < 0 ? 'ok' : `f${r.firstMonsterDiff}(${r.firstMonsterMsg})`} ` +
            `B:${r.firstMoverDiff < 0 ? 'ok' : `f${r.firstMoverDiff}(${r.firstMoverMsg})`}`),
    );
  }
  const okRows = ordered.filter((r) => !r.error);
  const totalDm2S = okRows.reduce((s, r) => s + r.dm2Frames * 0.1, 0);
  const totalSurvS = okRows.reduce((s, r) => s + Math.min(r.frames, r.dm2Frames) * 0.1, 0);
  const exitedCount = okRows.filter((r) => r.exited).length;
  const diedCount = okRows.filter((r) => r.died).length;
  const medOf = (vals: number[]) => {
    const s = [...vals].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const elapsedS = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `\n${exactCount}/${args.demos.length} EXACT (${errorCount} error(s)) in ${elapsedS}s using ${workerCount} thread(s)`,
  );
  if (okRows.length > 0) {
    console.log(
      `dm2 accuracy: survived=${totalSurvS.toFixed(1)}s/${totalDm2S.toFixed(1)}s (${((totalSurvS / Math.max(0.1, totalDm2S)) * 100).toFixed(1)}%) ` +
        `exited=${exitedCount}/${okRows.length} died=${diedCount}/${okRows.length} ` +
        `med(med3D)=${medOf(okRows.map((r) => r.med3D)).toFixed(1)}u ` +
        `med(p95)=${medOf(okRows.map((r) => r.p95)).toFixed(1)}u ` +
        `med(max3D)=${medOf(okRows.map((r) => r.max3D)).toFixed(1)}u`,
    );
  }

  if (args.jsonOut) {
    writeFileSync(
      args.jsonOut,
      JSON.stringify(
        {
          exact: exactCount,
          total: args.demos.length,
          errors: errorCount,
          threads: workerCount,
          maxTicks: args.maxTicks,
          elapsedSeconds: Number(elapsedS),
          results: ordered,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
