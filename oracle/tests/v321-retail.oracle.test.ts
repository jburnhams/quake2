import { execFileSync } from 'node:child_process';
import { existsSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyReplayInitialState, LocalHost } from '@quake2ts/server';
import { PakArchive } from '@quake2ts/engine';
import { ConfigStringIndex, deserializeReplay, PlayerStat } from '@quake2ts/shared';
import { populatePlayerStats } from '../../packages/game/src/entities/playerStats';
import { AIFlags } from '../../packages/game/src/ai/constants';
import { demoMoverDisplacement, replayInitialStateCommands } from './c-demo-optimizer';
import { demoPointsFromBuffer } from './demoroute';
import { extractMap, retailPakPath } from './oracle';

const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(__dirname, '../build/q2game321');

function aiflagsFrom321(flags: number): number {
  // g_local.h uses AI_COMBAT_POINT=0x1000; TypeScript stores its named CombatPoint flag.
  // Do not mask the rest: a different attack flag still fails the gate.
  return (flags & ~0x1000) | (flags & 0x1000 ? AIFlags.CombatPoint : 0);
}

/** g_local.h's v3.21 attack states start at AS_STRAIGHT=1, without rerelease BLIND=4. */
function attackStateFrom321(state: number | undefined): number {
  return state ? state - 1 : 0;
}

/** Original C's hand grenade is `hgrenade`; the TypeScript port names it `hand_grenade`. */
function entityClassFrom321(classname: string): string {
  return classname === 'hand_grenade' ? 'hgrenade' : classname;
}

/** g_monster.c's infinite wait is 100000000; TypeScript keeps it above finite game frames. */
function sameClassicPause(c: number, ts: number): boolean {
  return (c >= 99_000_000 && ts >= c) || Math.abs(c - ts) <= 0.001;
}
const FULL_GAME_CASES = [
  {
    map: 'base2',
    id: 'base2ii',
    route: process.env.Q2DQ2_BASE2II_ROUTE ?? resolve(__dirname, 'demo-routes/trial-q2dq2-base2ii.q2rep.json'),
    pak: retailPakPath('baseq2', 'pak0.pak'),
  },
  {
    map: 'bunk1',
    id: 'bunk1',
    route: process.env.Q2DQ2_BUNK1_ROUTE ?? resolve(__dirname, 'demo-routes/trial-q2dq2-bunk1.q2rep.json'),
    pak: retailPakPath('baseq2', 'pak0.pak'),
  },
] as const;
if (process.env.Q2DQ2_TRACE_CASES) {
  for (const tc of FULL_GAME_CASES) {
    console.error(`[replay-case] id=${tc.id} route=${tc.route} exists=${existsSync(tc.route)} pak=${tc.pak} pakExists=${existsSync(tc.pak)} cwd=${process.cwd()}`);
  }
}

interface CEntity {
  classname: string;
  origin: [number, number, number];
  angles: [number, number, number];
  frame: number;
  skin: number;
  owner: number;
  index: number;
  health: number;
  monster_state?: { flags: number; ideal: number; attack: number; ground: number; move: number; pause: number };
}
interface CMover {
  model: string;
  origin: [number, number, number];
  angles: [number, number, number];
}
interface CFrame {
  frame: number;
  player: {
    origin: [number, number, number];
    velocity: [number, number, number];
    health: number;
    ammo: number;
    armor: number;
    pm_flags: number;
    pm_time: number;
    waterlevel: number;
    ground: number;
    gunindex: number;
    gunmodel: string;
  };
  boxes: CEntity[];
  movers: CMover[];
}

function diff(a: readonly number[], b: { x: number; y: number; z: number }): number {
  return Math.hypot(a[0]! - b.x, a[1]! - b.y, a[2]! - b.z);
}

describe.skipIf(!existsSync(Q2GAME321_BIN))('q2dq2 full retail campaign v3.21 replay parity', () => {
  const q2dqPak = retailPakPath('q2dq2', 'pak0.pak');
  let workDir: string;
  beforeAll(() => { workDir = mkdtempSync(join(tmpdir(), 'q2dq2-retail-')); });
  afterAll(() => { if (workDir) rmSync(workDir, { recursive: true, force: true }); });

  it('normalizes classic one-based attack states without confusing them with rerelease BLIND', () => {
    expect([undefined, 0, 1, 2, 3, 4].map(attackStateFrom321)).toEqual([0, 0, 0, 1, 2, 3]);
  });

  it('normalizes the classic combat-point flag without weakening other AI flags', () => {
    expect(aiflagsFrom321(0x1000)).toBe(AIFlags.CombatPoint);
    expect(aiflagsFrom321(0x1000 | AIFlags.PursuitLastSeen)).toBe(AIFlags.CombatPoint | AIFlags.PursuitLastSeen);
    expect(aiflagsFrom321(AIFlags.Medic)).toBe(AIFlags.Medic);
    expect(aiflagsFrom321(AIFlags.Medic)).not.toBe(0);
  });

  it('compares the classic infinite pause sentinel without demanding its TypeScript representation', () => {
    expect(sameClassicPause(100000000, Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(sameClassicPause(14.9, 14.9)).toBe(true);
    expect(sameClassicPause(14.9, 15.0)).toBe(false);
  });

  it('matches the original hand-grenade entity identity across C and TypeScript', () => {
    expect(entityClassFrom321('hgrenade')).toBe('hgrenade');
    expect(entityClassFrom321('hand_grenade')).toBe('hgrenade');
    expect(entityClassFrom321('grenade')).toBe('grenade');
  });

  it.skipIf(!existsSync(q2dqPak))('captures moving and rotating brush state from base2ii.dm2', () => {
    const buf = readFileSync(q2dqPak);
    const pak = PakArchive.fromArrayBuffer(q2dqPak, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const dm2 = pak.readFile('demos/run/base2ii.dm2');
    const parsed = demoPointsFromBuffer(dm2.buffer.slice(dm2.byteOffset, dm2.byteOffset + dm2.byteLength));
    const brushes = parsed.initialState?.movedBrushes ?? [];
    expect(brushes.find((b) => b.model === '*27')).toMatchObject({
      origin: { x: 0, y: 0, z: 10 },
      velocity: { x: 0, y: 0, z: 100 },
    });
    expect(brushes.find((b) => b.model === '*40')?.angles).toEqual({ x: 0, y: 0, z: 90 });
    const displacement = demoMoverDisplacement(parsed.demo);
    expect(displacement.get(22)).toBe(122);
    expect(displacement.get(34)).toBe(234);
    expect(displacement.get(43)).toBe(224);
  });

  it.skipIf(!existsSync(q2dqPak))('captures both paired moving doors from bunk1.dm2', () => {
    const buf = readFileSync(q2dqPak);
    const pak = PakArchive.fromArrayBuffer(q2dqPak, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const dm2 = pak.readFile('demos/run/bunk1.dm2');
    const parsed = demoPointsFromBuffer(dm2.buffer.slice(dm2.byteOffset, dm2.byteOffset + dm2.byteLength));
    const brushes = new Map((parsed.initialState?.movedBrushes ?? []).map((brush) => [brush.model, brush]));
    expect([...brushes.keys()]).toEqual(['*119', '*120', '*140', '*141', '*34']);
    expect(brushes.get('*34')?.origin).toMatchObject({ x: 44, y: -1016, z: 92 });
    for (const [model, x, y] of [['*119', 20, 0], ['*120', -20, 0], ['*140', 0, 10], ['*141', 0, -10]] as const) {
      expect(brushes.get(model)?.origin).toMatchObject({ x, y });
      expect(Math.abs(brushes.get(model)?.velocity?.x ?? 0) + Math.abs(brushes.get(model)?.velocity?.y ?? 0)).toBe(100);
      expect(brushes.get(model)?.angularVelocity).toBeUndefined();
    }
  });

  it.skipIf(!existsSync(q2dqPak))('captures the recorded grenade prime and release from bunk1.dm2', () => {
    const buf = readFileSync(q2dqPak);
    const pak = PakArchive.fromArrayBuffer(q2dqPak, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const dm2 = pak.readFile('demos/run/bunk1.dm2');
    const parsed = demoPointsFromBuffer(dm2.buffer.slice(dm2.byteOffset, dm2.byteOffset + dm2.byteLength));
    const primed = parsed.points.filter((p) => p.handGrenadePriming);
    expect(primed[0]?.time).toBeCloseTo(4.6);
    expect(primed.at(-1)?.time).toBeCloseTo(7.2);
    expect(parsed.points.find((p) => Math.abs(p.time - 7.3) < 1e-9)?.handGrenadePriming).toBe(false);
    const flight = parsed.points.filter((p) => p.grenadeOrigin);
    expect(flight.length).toBeGreaterThan(0);
    expect(flight[0]?.grenadeOrigin).toEqual({ x: 154.625, y: -346.125, z: 34 });
    expect(flight.at(-1)?.grenadeOrigin).toEqual({ x: 139.625, y: -68.5, z: 0 });
  });

  for (const tc of FULL_GAME_CASES) {
    it.skipIf(!existsSync(tc.pak))('restores base2ii frame-zero inventory and moved brushes in original C', () => {
      const { file: bspPath } = extractMap('maps/base2.bsp', tc.pak);
      const init = {
        velocity: { x: 40.25, y: 0, z: -108.75 },
        health: 38,
        weaponCmd: 'use machinegun',
        giveItems: ['grenades'],
        ammo: { bullets: 41, shells: 10, grenades: 5 },
        movedBrushes: [
          { model: '*27', origin: { x: 0, y: 0, z: 10 }, velocity: { x: 0, y: 0, z: 100 } },
          { model: '*40', origin: { x: 450, y: -958, z: -18 }, angles: { x: 0, y: 0, z: 90 } },
          { model: '*49', origin: { x: 256, y: -800, z: -9 } },
        ],
      };
      const routePath = join(workDir, 'base2ii-init.route');
      const outPath = join(workDir, 'base2ii-init.jsonl');
      const idle = '8 0 0 0 0 0 0 0';
      writeFileSync(routePath, `${idle} | ${replayInitialStateCommands(init).join(' | ')}\n${Array(161).fill(idle).join('\n')}\n`);
      execFileSync(Q2GAME321_BIN, [
        bspPath, 'base2', '162', outPath, `route=${routePath}`, 'skill=2', 'god=0',
        'start=10.375,-800,9.375,0', 'vel=40.25,0,-108.75', 'hp=38',
      ]);
      const frames = readFileSync(outPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as CFrame);
      const firstFrame = frames[0]!;
      const frame = frames.at(-1)!;
      expect(firstFrame.movers.find((m) => m.model === '*27')?.origin).toEqual([0, 0, 20]);
      expect(firstFrame.player.ammo).toBe(41);
      expect(firstFrame.player.gunindex).toBe(frame.player.gunindex);
      expect(frame.player.health).toBe(38);
      expect(frame.player.ammo).toBe(41);
      expect(frame.player.armor).toBe(0);
      for (const brush of init.movedBrushes.filter((b) => b.model !== '*27')) {
        const mover = frame.movers.find((m) => m.model === brush.model);
        expect(mover, brush.model).toBeDefined();
        expect(mover!.origin).toEqual([brush.origin.x, brush.origin.y, brush.origin.z]);
      }
      expect(frame.movers.find((m) => m.model === '*27')?.origin).toEqual([0, 0, 122]);
    });

    it.skipIf(!existsSync(tc.pak))('does not freeze start-state rotating doors when t67 activates', () => {
      const { file: bspPath } = extractMap('maps/base2.bsp', tc.pak);
      const init = {
        movedBrushes: [
          { model: '*27', origin: { x: 0, y: 0, z: 10 }, velocity: { x: 0, y: 0, z: 100 } },
          { model: '*40', origin: { x: 450, y: -958, z: -18 }, angles: { x: 0, y: 0, z: 90 } },
          { model: '*49', origin: { x: 256, y: -800, z: -9 }, angles: { x: 0, y: 0, z: 0 } },
        ],
      };
      const routePath = join(workDir, 'base2ii-trigger.route');
      const outPath = join(workDir, 'base2ii-trigger.jsonl');
      const idle = '8 0 0 0 0 0 0 0';
      writeFileSync(routePath, `${idle} | ${replayInitialStateCommands(init).join(' | ')}\n${Array(25).fill(idle).join('\n')}\n`);
      execFileSync(Q2GAME321_BIN, [
        bspPath, 'base2', '26', outPath, `route=${routePath}`, 'skill=2', 'god=0', 'start=236,-800,10,0',
      ]);
      const last = readFileSync(outPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as CFrame).at(-1)!;
      expect(last.movers.find((m) => m.model === '*53')?.origin).toEqual([0, 0, 10]);
      expect(last.movers.find((m) => m.model === '*40')!.angles[2]).toBeLessThan(90);
    });

    it(`requires the committed ${tc.id} replay input`, () => {
      expect(existsSync(tc.route), `Required replay fixture is missing: ${tc.route}`).toBe(true);
      const replay = deserializeReplay(readFileSync(tc.route, 'utf8'));
      expect(replay.metadata.map).toBe(tc.map);
      expect(replay.frames.length).toBeGreaterThan(0);
    });

    it.skipIf(!existsSync(tc.pak))(
      `matches original C through ${tc.id} on retail ${tc.map}: player, items, monsters, and movers`,
      () => {
        const { file: bspPath, data } = extractMap(`maps/${tc.map}.bsp`, tc.pak);
        const mapBytes = new Uint8Array(data);
        const rep = deserializeReplay(readFileSync(tc.route, 'utf8'));
        const init = rep.metadata.initialState;
        const skill = rep.metadata.skill ?? 2;
        const start = rep.metadata.start!;
        const frames = process.env.Q2DQ2_RETAIL_LIMIT ? rep.frames.slice(0, Number(process.env.Q2DQ2_RETAIL_LIMIT)) : rep.frames;
        const initCmds = replayInitialStateCommands(init);
        const routeLines = frames.map((frame, index) => {
          const c = frame.cmd;
          const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove, ...(c.lightlevel !== undefined ? [c.lightlevel] : [])].join(' ');
          const commands = [...(index === 0 ? initCmds : []), ...(frame.commands ?? [])];
          return commands.length ? `${base} | ${commands.join(' | ')}` : base;
        });
        const routePath = join(workDir, `${tc.id}.route`);
        writeFileSync(routePath, `${routeLines.join('\n')}\n`);
        if (process.env.Q2DQ2_RETAIL_LIMIT) {
          writeFileSync(resolve(__dirname, `../build/${tc.id}-debug.route`), `${routeLines.join('\n')}\n`);
          writeFileSync(resolve(__dirname, `../build/${tc.id}-debug.bsp`), mapBytes);
        }
        const outPath = join(workDir, `${tc.id}.jsonl`);
        const cArgs = [
          bspPath, tc.map, String(frames.length), outPath,
          `route=${routePath}`, `skill=${skill}`, 'god=0',
          `start=${start.origin.x},${start.origin.y},${start.origin.z},${start.yaw}`,
        ];
        if (init?.velocity) cArgs.push(`vel=${init.velocity.x},${init.velocity.y},${init.velocity.z}`);
        if (init?.health && init.health > 0) cArgs.push(`hp=${init.health}`);
        execFileSync(Q2GAME321_BIN, cArgs, process.env.Q2GAME321_DEBUG_EDICT ? { stdio: ['ignore', 'ignore', 'inherit'] } : undefined);
        if (process.env.Q2DQ2_CAPTURE) {
          copyFileSync(routePath, resolve(__dirname, `../build/${tc.id}-debug.route`));
          copyFileSync(outPath, resolve(__dirname, `../build/${tc.id}-capture.jsonl`));
        }
        const cFrames: CFrame[] = readFileSync(outPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as CFrame);

        const host = new LocalHost({
          readFile: (p) => p === `maps/${tc.map}.bsp` ? mapBytes : undefined,
          seed: rep.metadata.seed ?? 5489,
          skill,
          ruleset: 'v321',
        });
        host.loadMap(tc.map);
        const player = host.player!;
        player.origin = { ...start.origin };
        player.old_origin = { ...start.origin };
        player.angles = { x: 0, y: start.yaw, z: 0 };
        host.map.world.link(player);
        if (init) applyReplayInitialState(host, init);

        let accum = 0;
        let replayMs = 0;
        let frameIndex = 0;
        let maxPlayerDiff = 0;
        let maxVelocityDiff = 0;
        let maxBoxDiff = 0;
        let maxMoverDiff = 0;
        let entitiesChecked = 0;
        let moversChecked = 0;
        let firstPlayerDiff = '';
        let firstViewAngleDiff = '';
        let maxViewAngleDiff = 0;
        let firstStateDiff = '';
        let firstAiDiff = '';
        let firstBoxDiff = '';
        let firstMoverDiff = '';

        for (const frame of frames) {
          if (process.env.Q2TS_DEBUG_EDICT
            && Math.floor(replayMs / 100) >= (Number(process.env.Q2TS_DEBUG_FRAME_START) || 0)
            && Math.floor(replayMs / 100) <= (Number(process.env.Q2TS_DEBUG_FRAME_END) || 100)) {
            host.map.game.entities.forEachEntity((entity) => {
              if (entity.index !== Number(process.env.Q2TS_DEBUG_EDICT)) return;
              console.error(`TS entity=${entity.index} tick=${replayMs} origin=${entity.origin.x},${entity.origin.y},${entity.origin.z} frame=${entity.frame} skin=${entity.skin} hp=${entity.health} move=${entity.monsterinfo.current_move?.firstframe} flags=${entity.monsterinfo.aiflags} attack=${entity.monsterinfo.attack_state} ideal=${entity.ideal_yaw} pause=${entity.monsterinfo.pausetime} enemy=${entity.enemy?.index ?? 0} enemyPos=${entity.enemy?.origin.x},${entity.enemy?.origin.y},${entity.enemy?.origin.z} goal=${entity.goalentity?.index ?? 0} goalPos=${entity.goalentity?.origin.x},${entity.goalentity?.origin.y},${entity.goalentity?.origin.z} inUse=${entity.enemy?.inUse ?? false}`);
              console.error('TS_ENTITY_BOUNDS', JSON.stringify({ id: entity.index, inUse: entity.inUse, svflags: entity.svflags, deadflag: entity.deadflag, solid: entity.solid, mins: entity.mins, maxs: entity.maxs, absmin: entity.absmin, absmax: entity.absmax }));
            });
          }
          for (const command of frame.commands ?? []) {
            if (process.env.Q2TS_TRACE_COMMANDS) console.error(`TS_COMMAND time=${replayMs} ${command} before weapon=${player.client?.inventory.currentWeapon} new=${player.client?.newWeapon} ammo=${JSON.stringify(player.client?.inventory.ammo.counts)}`);
            host.command(command);
            if (process.env.Q2TS_TRACE_COMMANDS) console.error(`TS_COMMAND_DONE time=${replayMs} ${command} weapon=${player.client?.inventory.currentWeapon} new=${player.client?.newWeapon} state=${player.client?.weaponstate} gun=${player.client?.gunindex}`);
          }
          host.stepClientCmd(frame.cmd);
          replayMs += frame.cmd.msec;
          accum += frame.cmd.msec;
          while (accum >= 100 && frameIndex < cFrames.length) {
            accum -= 100;
            const c = cFrames[frameIndex]!;
            const d = diff(c.player.origin, player.origin);
            maxPlayerDiff = Math.max(maxPlayerDiff, d);
            maxVelocityDiff = Math.max(maxVelocityDiff, diff(c.player.velocity, player.velocity));
            if (d > 0.001 && !firstPlayerDiff) {
              firstPlayerDiff = `frame ${frameIndex}: C=${c.player.origin} TS=${player.origin.x},${player.origin.y},${player.origin.z}`;
            }
            const tsStats = populatePlayerStats(player, c.time);
            const tsView = player.client?.v_angle;
            if (tsView) {
              const expectedView = [tsView.x, tsView.y, tsView.z];
              const viewDiff = Math.max(...c.player.angles.map((angle, axis) =>
                Math.abs(((angle - expectedView[axis]! + 540) % 360) - 180),
              ));
              maxViewAngleDiff = Math.max(maxViewAngleDiff, viewDiff);
              if (viewDiff > 0.001 && !firstViewAngleDiff) {
                firstViewAngleDiff = `frame ${frameIndex}: C viewangles=${c.player.angles}; TS viewangles=${expectedView}; maxDiff=${viewDiff}`;
              }
            }
            if (process.env.Q2TS_TRACE_WEAPON && c.time >= 3 && c.time <= 5.1) console.error(`TS_WEAPON t=${c.time} weapon=${player.client?.inventory.currentWeapon} new=${player.client?.newWeapon} state=${player.client?.weaponstate} frame=${player.client?.gun_frame} thunk=${player.client?.weapon_thunk} model=${host.configstring(ConfigStringIndex.Models + (player.client?.gunindex ?? 0))}`);
            const stateMismatch = player.health !== c.player.health
              || tsStats[PlayerStat.STAT_AMMO] !== c.player.ammo
              || tsStats[PlayerStat.STAT_ARMOR] !== c.player.armor
              || (player.client?.pm_flags ?? 0) !== c.player.pm_flags
              || (player.client?.pm_time ?? 0) !== c.player.pm_time
              || player.waterlevel !== c.player.waterlevel
              || (player.groundentity ? 1 : 0) !== c.player.ground
              || host.configstring(ConfigStringIndex.Models + (player.client?.gunindex ?? 0)) !== c.player.gunmodel;
            if (stateMismatch && !firstStateDiff) {
              firstStateDiff = `frame ${frameIndex}: C hp=${c.player.health} pm=${c.player.pm_flags}/${c.player.pm_time} water=${c.player.waterlevel} ground=${c.player.ground} ammo=${c.player.ammo} armor=${c.player.armor} gun=${c.player.gunmodel}; TS hp=${player.health} pm=${player.client?.pm_flags}/${player.client?.pm_time} water=${player.waterlevel} ground=${player.groundentity ? 1 : 0} ammo=${tsStats[PlayerStat.STAT_AMMO]} armor=${tsStats[PlayerStat.STAT_ARMOR]} gun=${host.configstring(ConfigStringIndex.Models + (player.client?.gunindex ?? 0))}`;
            }

            const tsBoxes: CEntity[] = [];
            host.map.game.entities.forEachEntity((entity) => {
              if (entity.inUse && entity !== player && entity.solid === 2) {
                tsBoxes.push({ classname: entityClassFrom321(entity.classname), origin: [entity.origin.x, entity.origin.y, entity.origin.z], angles: [entity.angles.x, entity.angles.y, entity.angles.z], frame: entity.frame, skin: entity.skin, owner: entity.owner?.index ?? 0, index: entity.index, health: entity.health,
                ...(entity.classname.startsWith('monster_') ? { monster_state: {
                  flags: entity.monsterinfo.aiflags & 0xffffff,
                  ideal: entity.ideal_yaw,
                  attack: entity.monsterinfo.attack_state ?? 0,
                  ground: entity.groundentity ? 1 : 0,
                  move: entity.monsterinfo.current_move?.firstframe ?? -1,
                  pause: entity.monsterinfo.pausetime ?? 0,
                }} : {}),
              });
              }
            });
            const tsMovers: CMover[] = [];
            host.map.game.entities.forEachEntity((entity) => {
              if (!entity.inUse || !entity.model?.startsWith('*')) return;
              if (Math.abs(entity.origin.x) < 0.01 && Math.abs(entity.origin.y) < 0.01 && Math.abs(entity.origin.z) < 0.01) return;
              tsMovers.push({ model: entity.model, origin: [entity.origin.x, entity.origin.y, entity.origin.z], angles: [entity.angles.x, entity.angles.y, entity.angles.z] });
            });
            if (process.env.Q2DQ2_MOVER_TRACE && frameIndex >= 40 && frameIndex <= 60) {
              const model = process.env.Q2DQ2_MOVER_TRACE;
              const native = c.movers.find((m) => m.model === model);
              let door: any;
              host.map.game.entities.forEachEntity((entity) => {
                if (entity.model === model) door = entity;
              });
              console.error(JSON.stringify({ frame: frameIndex, time: c.time, nativeTime: c.native_time, model, native,
                ts: door ? { origin: door.origin, velocity: door.velocity, state: door.moveinfo?.state,
                  remaining: door.moveinfo?.remaining_distance, speed: door.moveinfo?.speed,
                  nextThink: door.nextthink } : null }));
            }

            if (tsBoxes.length !== c.boxes.length && !firstBoxDiff) {
              firstBoxDiff = `frame ${frameIndex}: box count C=${c.boxes.length} TS=${tsBoxes.length}`;
            }
            for (let i = 0; i < Math.min(tsBoxes.length, c.boxes.length); i++) {
              const ts = tsBoxes[i]!;
              const ce = c.boxes[i]!;
              const boxDiff = diff(ce.origin, { x: ts.origin[0], y: ts.origin[1], z: ts.origin[2] });
              maxBoxDiff = Math.max(maxBoxDiff, boxDiff);
              entitiesChecked++;
              const angleMismatch = ce.angles.some((angle, axis) => Math.abs(angle - ts.angles[axis]!) > 0.001);
              const animationMismatch = ce.classname.startsWith('monster_') && (ce.frame !== ts.frame || ce.skin !== ts.skin || ce.health !== ts.health);
              const ownerMismatch = ce.owner !== ts.owner;
              if (ce.monster_state && ts.monster_state) {
                const ca = ce.monster_state;
                const ta = ts.monster_state;
                const cAttack = attackStateFrom321(ca.attack);
                if (aiflagsFrom321(ca.flags & 0xffffff) !== ta.flags || Math.abs(ca.ideal - ta.ideal) > 0.006 || cAttack !== ta.attack || ca.ground !== ta.ground || ca.move !== ta.move || !sameClassicPause(ca.pause, ta.pause)) {
                  if (!firstAiDiff) firstAiDiff = `frame ${frameIndex} entity ${ce.index}: C flags=${ca.flags & 0xffffff} ideal=${ca.ideal} attack=${ca.attack} ground=${ca.ground} move=${ca.move} pause=${ca.pause}; TS flags=${ta.flags} ideal=${ta.ideal} attack=${ta.attack} ground=${ta.ground} move=${ta.move} pause=${ta.pause}`;
                }
              }
              if ((ce.classname !== ts.classname || boxDiff > 0.01 || angleMismatch || animationMismatch || ownerMismatch) && !firstBoxDiff) {
                firstBoxDiff = `frame ${frameIndex} entity ${ce.index}: C ${ce.classname}=${ce.origin}/${ce.angles}/anim=${ce.frame}:${ce.skin}/owner=${ce.owner}/hp=${ce.health}; TS ${ts.classname}=${ts.origin}/${ts.angles}/anim=${ts.frame}:${ts.skin}/owner=${ts.owner}/hp=${ts.health}`;
              }
            }
            if (tsMovers.length !== c.movers.length && !firstMoverDiff) {
              firstMoverDiff = `frame ${frameIndex}: mover count C=${c.movers.length} TS=${tsMovers.length}`;
            }
            for (let i = 0; i < Math.min(tsMovers.length, c.movers.length); i++) {
              const ts = tsMovers[i]!;
              const cm = c.movers[i]!;
              const moverDiff = diff(cm.origin, { x: ts.origin[0], y: ts.origin[1], z: ts.origin[2] });
              maxMoverDiff = Math.max(maxMoverDiff, moverDiff);
              moversChecked++;
              const angleMismatch = cm.angles.some((angle, axis) => Math.abs(angle - ts.angles[axis]!) > 0.001);
              if ((cm.model !== ts.model || moverDiff > 0.01 || angleMismatch) && !firstMoverDiff) {
                firstMoverDiff = `frame ${frameIndex} mover ${i}: C ${cm.model}=${cm.origin}/${cm.angles}; TS ${ts.model}=${ts.origin}/${ts.angles}`;
              }
            }
            frameIndex++;
          }
        }
        host.map.game.shutdown();

        expect(frameIndex).toBe(cFrames.length);
        const divergences = [firstPlayerDiff, firstViewAngleDiff, firstStateDiff, firstAiDiff, firstBoxDiff, firstMoverDiff].filter(Boolean);
        divergences.sort((a, b) => Number(a.match(/^frame (\d+)/)?.[1] ?? 0) - Number(b.match(/^frame (\d+)/)?.[1] ?? 0));
        expect(divergences).toEqual([]);
        expect(maxPlayerDiff).toBe(0);
        expect(maxViewAngleDiff).toBeLessThan(0.001);
        expect(maxVelocityDiff).toBeLessThan(0.25);
        expect(firstStateDiff).toBe('');
        expect(firstBoxDiff).toBe('');
        expect(maxBoxDiff).toBeLessThan(0.01);
        // Preserve strong minimum coverage for the full replay. An explicitly bounded
        // prefix still requires nonempty coverage, with every captured C state compared.
        expect(entitiesChecked).toBeGreaterThanOrEqual(process.env.Q2DQ2_RETAIL_LIMIT ? 1 : 1000);
        expect(maxMoverDiff).toBeLessThan(0.01);
        expect(moversChecked).toBeGreaterThanOrEqual(process.env.Q2DQ2_RETAIL_LIMIT ? 1 : 100);
      },
      45_000,
    );
  }
});
