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

describe('grenade priming', () => {
  it('holds attack through the recorded grenade prime instead of requiring a muzzle flash', () => {
    const held = followDemo(makePoints([{ handGrenadePriming: true }]), 0, { x: 0, y: 0, z: 0 }, false, { x: 300, y: 0, z: 0 }, false, 8, 0);
    expect(held.buttons & 1).toBe(1);
    const released = followDemo(makePoints([{ handGrenadePriming: false }]), 0, { x: 0, y: 0, z: 0 }, false, { x: 300, y: 0, z: 0 }, false, 8, 0);
    expect(released.buttons & 1).toBe(0);
  });
});

describe('replayInitialStateCommands', () => {
  it('restores carried gear before exact ammo and revisit world state', () => {
    expect(replayInitialStateCommands({
      armor: 25,
      armorType: 'combat',
      giveItems: ['grenades'],
      weaponCmd: 'use machinegun',
      ammo: { bullets: 41, grenades: 5 },
      movedBrushes: [{ model: '*27', origin: { x: 0, y: 0, z: 10 } }],
      removedMonsters: [{ x: 12, y: -8, z: 24 }],
    })).toEqual([
      'give combat armor',
      '@armor combat 25',
      'give grenades',
      'give machinegun',
      '@weapon machinegun',
      '@ammo bullets 41',
      '@ammo grenades 5',
      '@brush *27 0 0 10',
      '@remove 12 -8 24',
    ]);
  });

  it('restores orientation before resuming linear and angular brush motion', () => {
    expect(replayInitialStateCommands({
      movedBrushes: [
        {
          model: '*27', origin: { x: 0, y: 0, z: 10 }, angles: { x: 0, y: 0, z: 90 },
          velocity: { x: 0, y: 0, z: 100 },
        },
        {
          model: '*40', origin: { x: 450, y: -958, z: -18 },
          angularVelocity: { x: 50, y: 0, z: 0 },
        },
      ],
    })).toEqual([
      '@brush *27 0 0 10',
      '@angles *27 0 0 90',
      '@velocity *27 0 0 100',
      '@brush *40 450 -958 -18',
      '@avelocity *40 50 0 0',
    ]);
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
