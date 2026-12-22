import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeDm2Base64 } from '@quake2ts/shared';
import { demoPointsFromBuffer, followDemo, type DemoPoint } from './demoroute';
import { optimizeDemoUsercmds } from './demo-optimizer';
import { replayInitialStateCommands } from './c-demo-optimizer';
import { resolveMapForDemo } from '../../scripts/demo-to-route';

const BUTTON_JUMP = 8;

function makePoints(overrides: Partial<DemoPoint>[] = []): DemoPoint[] {
  const base: DemoPoint = {
    time: 0,
    origin: { x: 0, y: 0, z: 0 },
    velocity: { x: 300, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    jumping: false,
    ducked: false,
    firing: false,
  };
  return [
    { ...base, time: 0, ...(overrides[0] ?? {}) },
    { ...base, time: 0.2, origin: { x: 60, y: 0, z: 40 }, ...(overrides[1] ?? {}) },
  ];
}

describe('followDemo jump/swim/ladder gating', () => {
  it('releases BUTTON_JUMP in mid-air when not in water or on a ladder so double-jumps can fire', () => {
    const pts = makePoints([
      { origin: { x: 0, y: 0, z: 20 }, velocity: { x: 350, y: 0, z: 220 } },
      { origin: { x: 70, y: 0, z: 64 }, velocity: { x: 350, y: 0, z: 180 } },
    ]);
    const cmd = followDemo(pts, 0, { x: 0, y: 0, z: 0 }, false, { x: 340, y: 0, z: 150 }, false, 8, 0);
    expect(cmd.buttons & BUTTON_JUMP).toBe(0);
    expect(cmd.up).toBe(0);
  });

  it('does not falsely trigger onLadder when vel is omitted', () => {
    const pts = makePoints([
      { origin: { x: 0, y: 0, z: 20 }, velocity: { x: 40, y: 0, z: 200 } },
      { origin: { x: 8, y: 0, z: 60 }, velocity: { x: 40, y: 0, z: 180 } },
    ]);
    const cmd = followDemo(pts, 0, { x: 0, y: 0, z: 0 }, false, undefined, false, 25, 0);
    expect(cmd.buttons & BUTTON_JUMP).toBe(0);
    expect(cmd.up).toBe(0);
  });

  it('emits up=200 when ascending a ladder and up=-200 when descending a ladder', () => {
    const ascPts = makePoints([
      { origin: { x: 0, y: 0, z: 40 }, velocity: { x: 0, y: 0, z: 160 } },
      { origin: { x: 0, y: 0, z: 72 }, velocity: { x: 0, y: 0, z: 160 } },
    ]);
    const asc = followDemo(ascPts, 0, { x: 0, y: 0, z: 20 }, false, { x: 0, y: 0, z: 100 }, false, 8, 0);
    expect(asc.up).toBe(200);
    expect(asc.buttons & BUTTON_JUMP).toBe(BUTTON_JUMP);

    const descPts = makePoints([
      { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: -160 } },
      { origin: { x: 0, y: 0, z: -32 }, velocity: { x: 0, y: 0, z: -160 } },
    ]);
    const desc = followDemo(descPts, 0, { x: 0, y: 0, z: 20 }, false, { x: 0, y: 0, z: -100 }, false, 8, 0);
    expect(desc.up).toBe(-200);
  });
});

const DEMO1_REPLAY = resolve(__dirname, 'demo-routes/trial-q2dq2-demo1.q2rep.json');
const TRIAL_PAK = resolve(__dirname, '../../.paks/baseq2/pak0.pak');

describe.skipIf(!existsSync(DEMO1_REPLAY) || !existsSync(TRIAL_PAK))('optimizeDemoUsercmds', () => {
  it('runs cleanly with small iteration budget (<25) under ruleset v321 @ 125 Hz', () => {
    const existing = JSON.parse(readFileSync(DEMO1_REPLAY, 'utf8')) as { dm2: string };
    const dm2Bytes = decodeDm2Base64(existing.dm2);
    const parsed = demoPointsFromBuffer(
      dm2Bytes.buffer.slice(dm2Bytes.byteOffset, dm2Bytes.byteOffset + dm2Bytes.byteLength) as ArrayBuffer,
    );
    const resolved = resolveMapForDemo('demo1', { gamedir: resolve(__dirname, '../../.paks'), paks: [TRIAL_PAK] })!;
    const route = optimizeDemoUsercmds({
      id: 'smoke-demo1',
      game: 'baseq2',
      map: 'demo1',
      protocol: parsed.protocol,
      mapBytes: resolved.mapBytes,
      points: parsed.points,
      maxTicks: 150,
      god: true,
      clFps: 125,
      ruleset: 'v321',
      initialState: parsed.initialState,
      demo: parsed.demo,
      iterations: 8,
      windowSec: 1.0,
    });
    expect(route.lines.length).toBe(150);
    expect(route.ruleset).toBe('v321');
    expect(route.tickMs).toBe(8);
  });
});

describe('replayInitialStateCommands', () => {
  it('emits @remove before @actor, multi-word @weapon, and @ammo after weapon grants', () => {
    const cmds = replayInitialStateCommands({
      armor: 50,
      armorType: 'combat',
      giveItems: ['shotgun'],
      weaponCmd: 'use super shotgun',
      ammo: { shells: 18 },
      movedBrushes: [{
        model: '*1',
        origin: { x: 0, y: 0, z: 32 },
        angles: { x: 0, y: 90, z: 0 },
        velocity: { x: 0, y: 0, z: 100 },
        angularVelocity: { x: 0, y: 45, z: 0 },
      }],
      removedMonsters: [{ x: 10, y: 20, z: 30 }],
      initialActors: [{
        id: 12,
        origin: { x: 11, y: 21, z: 31 },
        angles: { x: 0, y: 180, z: 0 },
        frame: 7,
        velocity: { x: 1, y: 2, z: 3 },
      }],
      delta_angles: { x: 1, y: 2, z: 0 },
      hand: 2,
      machinegun_shots: 4,
    });
    expect(cmds.indexOf('give super shotgun')).toBeLessThan(cmds.indexOf('@weapon super shotgun'));
    expect(cmds.indexOf('@weapon super shotgun')).toBeLessThan(cmds.indexOf('@ammo shells 18'));
    expect(cmds.indexOf('@remove 10 20 30')).toBeLessThan(cmds.indexOf('@actor 12 11 21 31 0 180 0'));
    expect(cmds).toContain('@armor combat 50');
    expect(cmds).toContain('@brush *1 0 0 32');
    expect(cmds).toContain('@angles *1 0 90 0');
    expect(cmds).toContain('@velocity *1 0 0 100');
    expect(cmds).toContain('@avelocity *1 0 45 0');
    expect(cmds).toContain('@actorframe 12 7');
    expect(cmds).toContain('@actorvelocity 12 1 2 3');
    expect(cmds).toContain('@delta_angles 1 2 0');
    expect(cmds).toContain('@hand 2');
    expect(cmds).toContain('@mgshots 4');
  });

  it('emits @weapon blaster (not use blaster), @maxhealth, @serverflags, @powerarmor after @ammo, powerups, and @removebrush', () => {
    const cmds = replayInitialStateCommands({
      maxHealth: 110,
      serverflags: 3,
      armor: 100,
      armorType: 'body',
      giveItems: ['bandolier', 'ammo pack'],
      ammo: { cells: 60, bullets: 150 },
      powerArmor: 'shield',
      quadSec: 12.5,
      invulnSec: 5,
      enviroSec: 0,
      breatherSec: 8,
      removedBrushes: ['*4', '*9'],
    });
    expect(cmds[0]).toBe('@maxhealth 110');
    expect(cmds[1]).toBe('@serverflags 3');
    expect(cmds).toContain('@weapon blaster');
    expect(cmds).not.toContain('use blaster');
    expect(cmds.indexOf('give bandolier')).toBeLessThan(cmds.indexOf('@ammo bullets 150'));
    expect(cmds.indexOf('give ammo pack')).toBeLessThan(cmds.indexOf('@ammo cells 60'));
    expect(cmds.indexOf('@ammo cells 60')).toBeLessThan(cmds.indexOf('@powerarmor shield 1'));
    expect(cmds).toContain('@quad 12.5');
    expect(cmds).toContain('@invuln 5');
    expect(cmds).not.toContain('@enviro 0');
    expect(cmds).toContain('@breather 8');
    expect(cmds).toContain('@removebrush *4');
    expect(cmds).toContain('@removebrush *9');
  });
});
