import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { resumeMoverBaseline, COracleSession, replayInitialStateCommands } from './c-demo-optimizer';
import { replayFrameLines, replayResumeFrames, replayResumeFromText, resolveResumeInitialState } from './c-demo-resume';
import { recedingHorizonOptimizeAgainstCOracle, optimizeDemoAgainstCOracle, renderFrameForCOracle } from './c-demo-optimizer';
import { demoPointsFromBuffer } from './demoroute';
import { extractMap, retailPakPath } from './oracle';
import { deserializeReplay, decodeDm2Base64 } from '@quake2ts/shared';

function command(msec: number, commands?: string[]) {
  return { cmd: { msec, buttons: 3, angles: { x: 1, y: 2, z: 3 }, forwardmove: 400, sidemove: -25, upmove: 100 }, commands };
}

describe('original C reconstruction resume', () => {
  // These cases use the author's optional retail installation. A downloaded shareware PAK
  // does not provide the byte-for-byte retail base2/bunk1 map data these tests require.
  const retailBasePak = retailPakPath('baseq2', 'pak0.pak');
  const itWithRetailMaps = it.skipIf(!existsSync(retailBasePak));

  it('serializes lightlevel and observed actor metadata through the actual replay writer', async () => {
    const initialState = {
      hand: 2,
      machinegun_shots: 0,
      initialActors: [{
        id: 453,
        origin: { x: 196.125, y: -1163.75, z: -103.875 },
        angles: { x: 0, y: 25.3125, z: 0 },
        frame: 217,
        velocity: { x: 22.5, y: 11.25, z: 0 },
      }],
    };
    const route = {
      id: 'cli-serialization',
      game: 'baseq2', map: 'bunk1', protocol: 34,
      start: { origin: { x: 827.375, y: -927.25, z: 24.125 }, yaw: 178.9453125, preserveDeltaAngles: true },
      god: false, skill: 2, tickMs: 8, ruleset: 'v321', initialState,
      lines: [
        '8 0 1 2 0 235 9 0 6',
        '8 0 1 2 0 235 9 0', // Legacy eight-field command format remains valid.
      ],
    };
    const { formatQ2RepFile } = await import(pathToFileURL(resolve('scripts/demo-to-route.ts')).href);
    const actual = deserializeReplay(formatQ2RepFile(route, 'cli-serialization', false, new Uint8Array([1, 2, 3])));
    expect(actual.frames.map((frame: { cmd: { lightlevel?: number } }) => frame.cmd.lightlevel)).toEqual([6, 0]);
    expect(actual.metadata.tickMs).toBe(8);
    expect(actual.metadata.ruleset).toBe('v321');
    expect(actual.metadata.initialState).toEqual(initialState);
  });

  it('encodes nonuniform command timing without weakening completed-prefix resume validation', () => {
    const frames = [{ cmd: { ...command(1).cmd, lightlevel: 6 } }, { cmd: { ...command(7).cmd, lightlevel: 6 } }];
    expect(replayFrameLines(frames)).toEqual([
      '1 3 1 2 3 400 -25 100 6',
      '7 3 1 2 3 400 -25 100 6',
    ]);
    expect(() => replayResumeFrames(frames)).toThrow(/not a 100ms C server-frame boundary/);
  });
  it('preserves explicit lightlevel bytes without changing eight-field legacy commands', () => {
    const base = command(96);
    const frames = [
      { cmd: { ...base.cmd, lightlevel: 64 } },
      { cmd: { ...command(4).cmd, lightlevel: 0 } },
    ];
    expect(replayResumeFrames(frames)).toEqual([
      '96 3 1 2 3 400 -25 100 64',
      '4 3 1 2 3 400 -25 100 0',
    ]);
    expect(() => replayResumeFrames(frames)).not.toThrow(/100ms/);
  });

  it('preserves prefix commands and includes them in the final verification', () => {
    const frames = [command(96), command(4, ['use super shotgun']), command(96), command(4)];
    const lines = replayResumeFrames(frames);
    expect(lines).toEqual([
      '96 3 1 2 3 400 -25 100',
      '4 3 1 2 3 400 -25 100 | use super shotgun',
      '96 3 1 2 3 400 -25 100',
      '4 3 1 2 3 400 -25 100',
    ]);
    expect(() => replayResumeFrames([command(50)])).toThrow(/100ms C server-frame boundary/);
    expect(() => replayResumeFrames([command(8)], 4)).toThrow(/outside/);
  });

  it('validates the source format and map before resuming', () => {
    expect(() => replayResumeFromText('# fuzz {"start":"0,0,0,0"}\n25 0 0 0 0 0 0 0\n', 'base2')).toThrow(/missing map/);
    const base2Json = deserializeReplay(readFileSync(new URL('./demo-routes/trial-q2dq2-base2ii.q2rep.json', import.meta.url), 'utf8'));
    expect(() => replayResumeFromText(base2Json, 'bunk1')).toThrow(/base2, not bunk1/);
  });

  it('preserves explicit initialization when resuming', () => {
    const source = deserializeReplay(readFileSync(new URL('./demo-routes/trial-q2dq2-base2ii.q2rep.json', import.meta.url), 'utf8'));
    const initialized = {
      ...source,
      metadata: {
        ...source.metadata,
        initialState: {
          ...source.metadata.initialState,
          hand: 1 as const,
          initialActors: [{ id: 453, origin: { x: 196.125, y: -1163.75, z: -103.875 } }],
        },
      },
    };
    const resumed = replayResumeFromText(initialized, source.metadata.map);
    const chosen = resolveResumeInitialState({ hand: 0 }, resumed);
    expect(chosen).toBe(resumed.replay.metadata.initialState);
    expect(chosen?.hand).toBe(1);
    expect(chosen?.initialActors?.[0]?.origin.y).toBe(-1163.75);
    expect(resolveResumeInitialState({ hand: 0 }, undefined)).toEqual({ hand: 0 });
  });

  it('subtracts mover progress already reached in a resumed prefix', () => {
    expect(resumeMoverBaseline(13941.25, new Map(), 0)).toBe(13941.25);
    expect(resumeMoverBaseline(13941.25, new Map([[0, 0], [22, 122], [34, 234], [43, 224]]), 40)).toBe(13707.25);
  });

  it('uses the existing replay decoder for valid resume fixtures', () => {
    // A regression guard: do not introduce another parser for .q2rep protocol data.
    const repJson = deserializeReplay(readFileSync(new URL('./demo-routes/trial-q2dq2-base2ii.q2rep.json', import.meta.url), 'utf8'));
    const replay = replayResumeFromText(JSON.stringify({ version: 1, metadata: { map: 'base2' }, frames: repJson.frames.slice(0, 25) }), 'base2');
    expect(replay.startFrame).toBe(2);
    expect(replay.lines).toHaveLength(25);
    const aligned = replayResumeFromText(JSON.stringify(repJson), 'base2', 81);
    expect(aligned.startFrame).toBe(80);
    expect(aligned.lines).toEqual(replayResumeFrames(repJson.frames.slice(0, 1000)));
    // This point occurs inside the 8104ms command, not at a 100ms boundary:
    const earlier = replayResumeFromText(repJson, 'base2', 10);
    expect(earlier.lines).toEqual(replayResumeFrames(repJson.frames.slice(0, 125)));
    expect(earlier.startFrame).toBe(10);
    const mixed: typeof repJson = {
      ...repJson,
      frames: repJson.frames.slice(0, 4).map((frame, index) => ({ ...frame, cmd: { ...frame.cmd, msec: [16, 84, 8, 92][index] } })),
    };
    expect(replayResumeFromText(JSON.stringify(mixed), 'base2', 2).lines).toEqual(replayResumeFrames(mixed.frames));
  });

  it('requires the committed optimizer-window replay fixture independently of retail maps', () => {
    const path = new URL('./demo-routes/bunk1-resume-8s.q2rep.json', import.meta.url);
    expect(existsSync(path), 'Required optimizer-window replay fixture is missing').toBe(true);
    const fixture = deserializeReplay(readFileSync(path, 'utf8'));
    expect(fixture.metadata.map).toBe('bunk1');
    expect(fixture.dm2?.data).toBeTruthy();
  });

  itWithRetailMaps('drains every requested trial and carries partial usercmd time across commits', { timeout: 30_000 }, async () => {
    const rep = deserializeReplay(readFileSync(new URL('./demo-routes/trial-q2dq2-base2ii.q2rep.json', import.meta.url), 'utf8'));
    const session = new COracleSession({
      bspPath: extractMap('maps/base2.bsp', retailPakPath('baseq2', 'pak0.pak')).file,
      map: 'base2', start: rep.metadata.start, skill: rep.metadata.skill,
      god: true, nomonsters: true, initialState: rep.metadata.initialState,
    });
    const lines = Array.from({ length: 13 }, () => '8 0 0 0 0 0 0 0');
    try {
      const baseline = (await session.ready()).levelTimeSeconds!;
      const direct = await session.trial(lines);
      if (process.env.Q2GAME321_TRIAL_DEBUG) console.log('trial baseline', baseline, 'direct', direct.frames.map((f) => f.levelTimeSeconds), direct.endState.levelTimeSeconds);
      expect(direct.endState.levelTimeSeconds).toBeCloseTo(baseline + 0.2, 10);
      await session.reset();
      const first = await session.trial(lines.slice(0, 1));
      await session.commit(lines.slice(0, 1));
      const second = await session.trial(lines.slice(1));
      if (process.env.Q2GAME321_TRIAL_DEBUG) console.log('trial split', { first: first.endState.levelTimeSeconds, second: second.endState.levelTimeSeconds, secondFrames: second.frames.map((f) => f.levelTimeSeconds) });
      expect(first.endState.levelTimeSeconds).toBeCloseTo(baseline + 0.1, 10);
      expect(second.endState.origin).toEqual(direct.endState.origin);
      expect(second.endState.velocity).toEqual(direct.endState.velocity);
      expect(second.endState.levelTimeSeconds).toBe(direct.endState.levelTimeSeconds);
      await session.commit(lines.slice(1));
      const drained = await session.trial([]);
      expect(drained.endState.levelTimeSeconds).toBe(direct.endState.levelTimeSeconds);
      // Compare to the actual direct-route executable, not another identically drained trial.
      const work = mkdtempSync(join(tmpdir(), 'q2-trial-route-'));
      const routePath = join(work, 'route.txt');
      const outputPath = join(work, 'frames.jsonl');
      const initCmds = replayInitialStateCommands(rep.metadata.initialState);
      writeFileSync(routePath, lines.map((line, index) => `${line}${index === 0 ? ` | ${initCmds.join(' | ')}` : ''}`).join('\n') + '\n');
      const bspPath = extractMap('maps/base2.bsp', retailPakPath('baseq2', 'pak0.pak')).file;
      const { start, skill, initialState: initial } = rep.metadata;
      const args = [bspPath, 'base2', String(lines.length), outputPath, `route=${routePath}`,
        `skill=${skill}`, 'god=1', 'nomonsters=1', `start=${start.origin.x},${start.origin.y},${start.origin.z},${start.yaw}`];
      if (initial?.velocity) args.push(`vel=${initial.velocity.x},${initial.velocity.y},${initial.velocity.z}`);
      if (initial?.health) args.push(`hp=${initial.health}`);
      execFileSync(resolve(__dirname, '../build/q2game321'), [...args, 'drain_final=1']);
      const fileFrames = readFileSync(outputPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as {
        native_time: number;
        player: { origin: [number, number, number]; velocity: [number, number, number]; health: number };
      });
      expect(fileFrames).toHaveLength(direct.frames.length);
      const last = fileFrames.at(-1)!;
      expect(last.native_time).toBe(direct.endState.levelTimeSeconds);
      expect(last.player.origin).toEqual([direct.endState.origin.x, direct.endState.origin.y, direct.endState.origin.z]);
      expect(last.player.velocity).toEqual([direct.endState.velocity.x, direct.endState.velocity.y, direct.endState.velocity.z]);
      expect(last.player.health).toBe(direct.endState.health);
      // Default direct routes must not manufacture a trailing 4ms frame here.
      const normalOutputPath = join(work, 'frames-default.jsonl');
      const normalArgs = args.map((arg, index) => index === 3 ? normalOutputPath : arg).filter((arg) => arg !== 'drain_final=1');
      execFileSync(resolve(__dirname, '../build/q2game321'), normalArgs);
      const normalFrames = readFileSync(normalOutputPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { native_time: number });
      expect(normalFrames).toHaveLength(1);
      expect(normalFrames[0]!.native_time).toBeCloseTo(baseline + 0.1, 10);
      rmSync(work, { recursive: true, force: true });
    } finally {
      session.close();
    }
  });

  itWithRetailMaps('retains a real prefix through optimization and final original-C verification', async () => {
    const rep = deserializeReplay(readFileSync(new URL('./demo-routes/trial-q2dq2-base2ii.q2rep.json', import.meta.url), 'utf8'));
    const resumeLines = replayResumeFrames(rep.frames.slice(0, 25));
    let points: ReturnType<typeof demoPointsFromBuffer>['points'] | undefined;
    if (rep.dm2?.data) {
      const bytes = decodeDm2Base64(rep.dm2.data);
      points = demoPointsFromBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).points;
    }
    if (!points) throw new Error('base2ii fixture is missing its embedded demo');
    const result = await recedingHorizonOptimizeAgainstCOracle({
      id: 'resume-regression', game: 'baseq2', map: 'base2', protocol: 34,
      bspPath: extractMap('maps/base2.bsp', retailPakPath('baseq2', 'pak0.pak')).file,
      points, maxFrames: 3, clFps: 125, skill: rep.metadata.skill,
      god: false, initialState: rep.metadata.initialState,
      itersPerFrame: 0, horizonFrames: 1,
      resume: { lines: resumeLines, startFrame: 2 },
    });
    expect(result.route.lines.slice(0, resumeLines.length)).toEqual(resumeLines);
    expect(result.route.tickMs).toBe(8);
  });

  itWithRetailMaps('resumes the checkpointed optimizer through the same C session without altering its prefix', async () => {
    const rep = deserializeReplay(readFileSync(new URL('./demo-routes/trial-q2dq2-base2ii.q2rep.json', import.meta.url), 'utf8'));
    const resumeLines = replayResumeFrames(rep.frames.slice(0, 25));
    if (!rep.dm2?.data) throw new Error('base2ii fixture is missing its embedded demo');
    const bytes = decodeDm2Base64(rep.dm2.data);
    const points = demoPointsFromBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).points;
    const result = await optimizeDemoAgainstCOracle({
      id: 'checkpoint-resume-regression', game: 'baseq2', map: 'base2',
      bspPath: extractMap('maps/base2.bsp', retailPakPath('baseq2', 'pak0.pak')).file,
      points, maxTicks: resumeLines.length, clFps: 125, skill: rep.metadata.skill,
      initialState: rep.metadata.initialState, iterations: 0,
      resume: { lines: resumeLines, startFrame: 2 },
    });
    expect(result.route.lines).toEqual(resumeLines);
    await expect(optimizeDemoAgainstCOracle({
      id: 'checkpoint-resume-bad-prefix', game: 'baseq2', map: 'base2',
      bspPath: extractMap('maps/base2.bsp', retailPakPath('baseq2', 'pak0.pak')).file,
      points, maxTicks: resumeLines.length, clFps: 125,
      initialState: rep.metadata.initialState, iterations: 0,
      resume: { lines: resumeLines, startFrame: 80 },
    })).rejects.toThrow(/Resume prefix/);
  });

  itWithRetailMaps('does not repeat an optimized window after accepting it', { timeout: 30_000 }, async () => {
    const path = new URL('./demo-routes/bunk1-resume-8s.q2rep.json', import.meta.url);
    if (!existsSync(path)) throw new Error('Required optimizer-window replay fixture is missing');
    const rep = deserializeReplay(readFileSync(path, 'utf8'));
    if (!rep.dm2?.data) throw new Error('bunk1 fixture is missing its embedded demo');
    const bytes = decodeDm2Base64(rep.dm2.data);
    const points = demoPointsFromBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).points;
    const resumeLines = replayResumeFrames(rep.frames);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let calls: unknown[][] = [];
    try {
      await optimizeDemoAgainstCOracle({
        id: 'window-progress-regression', game: 'baseq2', map: 'bunk1',
        bspPath: extractMap('maps/bunk1.bsp', retailPakPath('baseq2', 'pak0.pak')).file,
        points, maxTicks: 1250, clFps: 125, skill: rep.metadata.skill,
        initialState: rep.metadata.initialState, iterations: 0, maxWindows: 2,
        triggerError: -1, windowSec: 0.4, verbose: true,
        resume: { lines: resumeLines, startFrame: 80 },
      });
    } finally {
      calls = log.mock.calls.map((call) => [...call]);
      log.mockRestore();
    }
    const windows = calls.flatMap((call) => {
      const match = String(call[0]).match(/win#\d+ ([\d.]+)s\.\.([\d.]+)s/);
      return match ? [[Number(match[1]), Number(match[2])]] : [];
    });
    expect(windows).toHaveLength(2);
    expect(windows[1]![0]).toBeGreaterThanOrEqual(windows[0]![1] - 0.11);
    expect(windows[1]![1]).toBeGreaterThan(windows[0]![1]);
  });

  it('parses optional grenade telemetry and preserves legacy oracle rows', async () => {
    const { parseStateLine } = await import('./c-demo-optimizer');
    const idle = parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 50 0 0 0 0');
    expect(idle.grenadeOrigin).toBeUndefined();
    expect(idle.ammo).toBe(50);
    const stopped = parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 50 0 0 0 0 0 0 0 0');
    expect(stopped.grenadeOrigin).toBeUndefined();
    const thrown = parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 50 0 0 0 0 1 140 -80 2 12 1');
    expect(thrown.grenadeOrigin).toEqual({ x: 140, y: -80, z: 2 });
    expect(thrown.activeAmmoIndex).toBe(12);
    expect(thrown.handGrenadeActive).toBe(true);
    expect(thrown.gunIndex).toBeUndefined();
    expect(parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 50 0 0 0 0 1 140 -80 2 12 1 194').gunIndex).toBe(194);
    expect(parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 50 0 0 0 0 1 140 -80 2 12 1 194 1').requiredTargetActivated).toBe(true);
    const clocks = parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 50 0 0 0 0 1 140 -80 2 12 1 194 1 6.4 9.2');
    expect(clocks.levelTimeSeconds).toBe(6.4);
    expect(clocks.grenadeTimerSeconds).toBe(9.2);
    expect(thrown.levelTimeSeconds).toBeUndefined();
    expect(thrown.grenadeTimerSeconds).toBeUndefined();
    expect(thrown.requiredTargetActivated).toBeUndefined();
    expect(idle.handGrenadeActive).toBeUndefined();
  });

  it('preserves recorded grenade priming in receding-horizon generated commands', () => {
    const points = [0, 0.1].map((time, index) => ({
      time, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      pitch: 10, yaw: 90, health: 100, handGrenadePriming: index === 0,
    }));
    const gene = { fwd0: 300, fwd1: 250, side0: 0, side1: 0, upMode: 'none' as const,
      jumpStart: 0, jumpEnd: 0, yawBias: 0, fireTick: -1, fireLen: 0, firePitchBias: 0 };
    const held = renderFrameForCOracle(0, gene, points, 8, [13], [0], 0, 0);
    expect(held).toHaveLength(13);
    expect(held.every((line) => line.split(/\s+/)[1] === '1')).toBe(true);
    const released = renderFrameForCOracle(1, gene, points, 8, [0, 13], [0, 13], 0, 0);
    expect(released.every((line) => line.split(/\s+/)[1] === '0')).toBe(true);
  });

  it('probes priming timing without moving pitch, yaw, or movement inputs', () => {
    const points = [0, 0.1, 0.2, 0.3].map((time, index) => ({
      time, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      pitch: 10, yaw: 90, health: 100, handGrenadePriming: index > 0 && index < 3,
    }));
    const gene = { fwd0: 300, fwd1: 250, side0: -75, side1: 100, upMode: 'none' as const,
      jumpStart: 0, jumpEnd: 0, yawBias: 0, fireTick: -1, fireLen: 0, firePitchBias: 0 };
    const ordinary = renderFrameForCOracle(1, gene, points, 8, [13, 12], [0, 13], 0, 0);
    const led = renderFrameForCOracle(1, { ...gene, grenadePrimeLeadTicks: 7 }, points, 8, [13, 12], [0, 13], 0, 0);
    expect(ordinary[0]!.split(/\s+/)[1]).toBe('1');
    expect(led[0]!.split(/\s+/)[1]).toBe('1');
    const released = renderFrameForCOracle(2, { ...gene, grenadePrimeLeadTicks: 7 }, points, 8, [12], [13, 25], 0, 0);
    expect(released.every((line) => line.split(/\s+/)[1] === '0')).toBe(true);
    for (let i = 0; i < led.length; i++) {
      expect(led[i]!.split(/\s+/).filter((_, index) => index !== 1)).toEqual(ordinary[i]!.split(/\s+/).filter((_, index) => index !== 1));
    }
  });

  it('measures real player contact with the descent button bounds', async () => {
    const { parseContactBounds, playerContactDistance } = await import('./c-demo-optimizer');
    const bounds = parseContactBounds('398,-650,-34,434,-634,2')!;
    expect(parseContactBounds(undefined)).toBeUndefined();
    expect(() => parseContactBounds('bad')).toThrow(/minX,minY,minZ/);
    expect(() => parseContactBounds('434,-634,2,398,-650,-34')).toThrow(/inverted/);
    // The demo reaches this small lip near 6.3 seconds; later walking is not contact.
    expect(playerContactDistance({ x: 404.125, y: -622.75, z: 24.125 }, bounds)).toBe(0);
    expect(playerContactDistance({ x: 391.625, y: -610.625, z: 24.125 }, bounds)).toBeCloseTo(7.375, 9);
    expect(playerContactDistance({ x: 380, y: -620, z: 24 }, bounds)).toBe(2);
  });

  it('separates grenade activation from its later firing burst and does not delay release', () => {
    const points = [0, 0.1, 0.2, 0.3].map((time, index) => ({
      time, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      pitch: 10, yaw: 90, health: 100,
      handGrenadePriming: index === 0 || index === 1,
      ...(index === 1 ? { weaponCmd: 'use grenades' } : {}),
    }));
    const gene = { fwd0: 300, fwd1: 250, side0: -75, side1: 100, upMode: 'none' as const,
      jumpStart: 0, jumpEnd: 0, yawBias: 0, fireTick: -1, fireLen: 0, firePitchBias: 0 };

    expect(renderFrameForCOracle(0, { ...gene, grenadeSwitchLeadTicks: 1 }, points, 8, [13], [0], 0, 0)[0])
      .toContain('| use grenades');
    expect(renderFrameForCOracle(0, gene, points, 8, [13], [0], 0, 0).every((line) => !line.includes('use grenades'))).toBe(true);
    const recorded = renderFrameForCOracle(1, gene, points, 8, [13, 13, 13], [0, 13, 26], 0, 0);
    const moved = renderFrameForCOracle(1, { ...gene, grenadeSwitchLeadTicks: 13 }, points, 8, [13, 13, 13], [0, 13, 26], 0, 0);
    expect(recorded.filter((line) => line.includes('| use grenades'))).toHaveLength(1);
    expect(moved.every((line) => !line.includes('| use grenades'))).toBe(true);
    expect(moved.map((line) => line.split(' | ')[0])).toEqual(recorded.map((line) => line.split(' | ')[0]));

    const shiftedShotgun = renderFrameForCOracle(0, { ...gene, weaponSwitchLeadTicks: 1 }, points.map((point) => ({ ...point, weaponCmd: point.weaponCmd === 'use grenades' ? 'use super shotgun' : undefined })), 8, [13, 13, 13], [0, 13, 26], 0, 0);
    const originalShotgunSlot = renderFrameForCOracle(1, { ...gene, weaponSwitchLeadTicks: 1 }, points.map((point) => ({ ...point, weaponCmd: point.weaponCmd === 'use grenades' ? 'use super shotgun' : undefined })), 8, [13, 13, 13], [0, 13, 26], 0, 0);
    expect(shiftedShotgun[0]).toContain('| use super shotgun');
    expect(originalShotgunSlot.every((line) => !line.includes('| use super shotgun'))).toBe(true);

    const earlier = renderFrameForCOracle(0, { ...gene, grenadePrimeLeadTicks: 1 }, points, 8, [13], [0], 0, 0);
    expect(earlier[0]!.split(/\s+/)[1]).toBe('1');
    const released = renderFrameForCOracle(2, { ...gene, grenadePrimeLeadTicks: 13 }, points, 8, [13, 13], [0, 13], 0, 0);
    expect(released.every((line) => line.split(/\s+/)[1] === '0')).toBe(true);
  });

  it('selects an earlier hold without changing physical inputs or delaying the release', () => {
    const points = [0, 0.1, 0.2].map((time) => ({
      time, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      pitch: 10, yaw: 90, health: 100, handGrenadePriming: time === 0.1,
    }));
    const gene = { fwd0: 300, fwd1: 250, side0: -75, side1: 100, upMode: 'none' as const,
      jumpStart: 0, jumpEnd: 0, yawBias: 0, fireTick: -1, fireLen: 0, firePitchBias: 0 };
    const baseline = renderFrameForCOracle(0, gene, points, 8, [13], [0], 0, 0);
    const led = renderFrameForCOracle(0, { ...gene, grenadePrimeLeadTicks: 1 }, points, 8, [13], [0], 0, 0);
    expect(baseline.every((line) => line.split(/\s+/)[1] === '0')).toBe(true);
    expect(led.some((line) => line.split(/\s+/)[1] === '1')).toBe(true);
    expect(led.some((line) => line.split(/\s+/)[1] === '0')).toBe(true);
    for (let i = 0; i < baseline.length; i++) {
      expect(led[i]!.split(/\s+/).filter((_, index) => index !== 1))
        .toEqual(baseline[i]!.split(/\s+/).filter((_, index) => index !== 1));
    }
    const released = renderFrameForCOracle(1, { ...gene, grenadePrimeLeadTicks: 1 }, points, 8, [13, 13, 13], [0, 13, 26], 0, 0);
    expect(released.at(-1)!.split(/\s+/)[1]).toBe('0');

    const waitForGrenade = renderFrameForCOracle(1, gene, points, 8, [13, 13, 13], [0, 13, 26], 0, 0, { handGrenadeActive: false, weaponState: 2, gunFrame: 61 });
    expect(waitForGrenade.every((line) => line.split(/\s+/)[1] === '0')).toBe(true);
    const activeGrenade = renderFrameForCOracle(1, { ...gene, grenadePrimeLeadTicks: 0 }, points, 8, [13, 13, 13], [0, 13, 26], 0, 0, { handGrenadeActive: true, weaponState: 3, gunFrame: 11 });
    expect(activeGrenade.every((line) => line.split(/\s+/)[1] === '0')).toBe(false);
    expect(activeGrenade.map((line) => line.split(/\s+/).filter((_, index) => index !== 1)))
      .toEqual(waitForGrenade.map((line) => line.split(/\s+/).filter((_, index) => index !== 1)));
  });
});
