import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeDm2Base64 } from '@quake2ts/shared';
import { demoPointsFromBuffer, followDemo, type DemoPoint } from './demoroute';
import { optimizeDemoUsercmds } from './demo-optimizer';
import {
  computeAdaptiveHorizon,
  computeFrameUpMove,
  computeMoverActivationPenalty,
  isRewindStrictlyImproved,
  mutateFrameGene,
  renderFrameLines,
  replayInitialStateCommands,
  scoreTrialFrames,
  seedGeneFromDemo,
  shouldTriggerSpikeRewind,
  worldToRelativeAngle,
  type COracleState,
  type DemoPointWithHints,
  type FrameGene,
} from './c-demo-optimizer';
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

function makeOracleState(overrides: Partial<COracleState> = {}): COracleState {
  return {
    origin: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    onGround: true,
    waterlevel: 0,
    pmFlags: 0,
    health: 100,
    exited: false,
    deltaPitch: 0,
    deltaYaw: 0,
    ammo: 10,
    armor: 0,
    moverDisp: 0,
    gunIndex: 1,
    gunFrame: 0,
    weaponState: 0,
    ...overrides,
  };
}

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('c-demo-optimizer Phase 1 Wave B helpers', () => {
  it('supports tap upMode alternation, seeding, and mutation alongside tightened yawBias clamp', () => {
    expect([0, 1, 2, 3, 4].map((j) => computeFrameUpMove({ upMode: 'tap', jumpStart: 0, jumpEnd: 0 }, j))).toEqual([
      400, 0, 400, 0, 400,
    ]);
    expect([0, 1, 2, 3, 4].map((j) => computeFrameUpMove({ upMode: 'tap', jumpStart: 1, jumpEnd: 0 }, j))).toEqual([
      0, 400, 0, 400, 0,
    ]);

    const basePts: DemoPointWithHints[] = [
      {
        time: 0,
        origin: { x: 0, y: 0, z: 0 },
        velocity: { x: 200, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
      },
      {
        time: 0.1,
        origin: { x: 20, y: 0, z: 30 },
        velocity: { x: 200, y: 0, z: 250 },
        yaw: 0,
        pitch: 0,
        doubleJumpHint: true,
      },
    ];
    expect(seedGeneFromDemo(basePts, 0, 12, basePts[0]!.origin, basePts[1]).upMode).toBe('tap');

    const fastVzPt: DemoPointWithHints = { ...basePts[1]!, doubleJumpHint: false, velocity: { x: 200, y: 0, z: 305 } };
    expect(seedGeneFromDemo([basePts[0]!, fastVzPt], 0, 12, basePts[0]!.origin, fastVzPt).upMode).toBe('tap');

    const jumpPt: DemoPointWithHints = { ...basePts[1]!, doubleJumpHint: false, jumping: true, velocity: { x: 200, y: 0, z: 200 } };
    expect(seedGeneFromDemo([basePts[0]!, jumpPt], 0, 12, basePts[0]!.origin, jumpPt).upMode).toBe('jump');

    const duckTapPt: DemoPointWithHints = { ...basePts[1]!, ducked: true, doubleJumpHint: true };
    expect(seedGeneFromDemo([basePts[0]!, duckTapPt], 0, 12, basePts[0]!.origin, duckTapPt).upMode).toBe('crouch');

    const rand = makeRng(7);
    let sawTap = false;
    let g: FrameGene = seedGeneFromDemo([basePts[0]!, jumpPt], 0, 12, basePts[0]!.origin, jumpPt);
    for (let i = 0; i < 400; i++) {
      g = mutateFrameGene(g, 12, rand, 1, false, false, false);
      expect(Math.abs(g.yawBias)).toBeLessThanOrEqual(15);
      if (g.upMode === 'tap') {
        sawTap = true;
        expect([0, 1]).toContain(g.jumpStart);
      }
    }
    expect(sawTap).toBe(true);
  });

  it('applies fireYawBias only on firing ticks when allowFirePitch is true and emits world A lines cleanly', () => {
    const pts: DemoPointWithHints[] = [
      { time: 0, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, pitch: 10, yaw: 20 },
      {
        time: 0.1,
        origin: { x: 10, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        pitch: 10,
        yaw: 20,
        gunModel: 'models/weapons/v_rocket/tris.md2',
        weaponCmd: 'use rocket launcher',
      },
    ];
    const gene: FrameGene = {
      fwd0: 400,
      side0: 0,
      fwd1: 0,
      side1: -400,
      upMode: 'tap',
      jumpStart: 0,
      jumpEnd: 0,
      yawBias: 5,
      fireTick: 1,
      fireLen: 2,
      firePitchBias: -15,
      fireYawBias: 25,
    };

    const worldLines = renderFrameLines({
      points: pts,
      frameIdx: 0,
      startTick: 0,
      nTicks: 4,
      cmdMsec: 8,
      gene,
      deltaPitch: 12,
      deltaYaw: 30,
      world: true,
      destSnap: pts[1],
    });
    expect(worldLines[0]).toBe('A 8 0 10 25 0 400 0 400 | use rocket launcher');
    expect(worldLines[1]).toBe('A 8 1 -5 50 0 400 0 0');
    expect(worldLines[2]).toBe('A 8 1 -5 50 0 0 -400 400');
    expect(worldLines[3]).toBe('A 8 0 10 25 0 0 -400 0');

    const relLines = renderFrameLines({
      points: pts,
      frameIdx: 0,
      startTick: 0,
      nTicks: 4,
      cmdMsec: 8,
      gene,
      deltaPitch: 12,
      deltaYaw: 30,
      world: false,
      destSnap: pts[1],
    });
    expect(relLines[0]).toBe(
      `8 0 ${worldToRelativeAngle(10, 12)} ${worldToRelativeAngle(25, 30)} 0 400 0 400 | use rocket launcher`,
    );
    expect(relLines[1]).toBe(
      `8 1 ${worldToRelativeAngle(-5, 12)} ${worldToRelativeAngle(50, 30)} 0 400 0 0`,
    );

    // Non-rocket, non-high-pitch hitscan weapon ignores firePitchBias, fireYawBias, AND yawBias while firing.
    const shotgunSnap: DemoPointWithHints = { ...pts[1]!, gunModel: 'models/weapons/v_shotg/tris.md2', weaponCmd: undefined };
    const shotgunLines = renderFrameLines({
      points: pts,
      frameIdx: 0,
      startTick: 0,
      nTicks: 4,
      cmdMsec: 8,
      gene,
      deltaPitch: 0,
      deltaYaw: 0,
      world: true,
      destSnap: shotgunSnap,
    });
    expect(shotgunLines[0]).toBe('A 8 0 10 25 0 400 0 400');
    expect(shotgunLines[1]).toBe('A 8 1 10 20 0 400 0 0');
    expect(shotgunLines[2]).toBe('A 8 1 10 20 0 0 -400 400');
    expect(shotgunLines[3]).toBe('A 8 0 10 25 0 0 -400 0');

    const rand = makeRng(99);
    let mg: FrameGene = { ...gene, firePitchBias: 10, fireYawBias: -20 };
    for (let i = 0; i < 400; i++) {
      mg = mutateFrameGene(mg, 12, rand, 1, true, false, true);
      expect(Math.abs(mg.firePitchBias)).toBeLessThanOrEqual(35);
      expect(Math.abs(mg.fireYawBias)).toBeLessThanOrEqual(35);
    }
    const zeroed = mutateFrameGene(
      { ...gene, firePitchBias: 15, fireYawBias: -15 },
      12,
      () => 0.99,
      1,
      true,
      false,
      false,
    );
    expect(zeroed.firePitchBias).toBe(0);
    expect(zeroed.fireYawBias).toBe(0);
  });

  it('weights dZ at 2.5x, caps dHp at 250 with 0.5*dHp^2, penalizes missed movers, and applies bias penalties', () => {
    const pts: DemoPointWithHints[] = [
      { time: 0, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, health: 100 },
      {
        time: 0.1,
        origin: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        pitch: 0,
        yaw: 0,
        health: 100,
        moverActivated: true,
      },
    ];
    const byDecisec = new Map<number, DemoPointWithHints>([
      [0, pts[0]!],
      [1, pts[1]!],
    ]);
    const zeroGene: FrameGene = {
      fwd0: 0, side0: 0, fwd1: 0, side1: 0,
      upMode: 'none', jumpStart: 0, jumpEnd: 0,
      yawBias: 0, fireTick: -1, fireLen: 0, firePitchBias: 0, fireYawBias: 0,
    };

    const errX = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10 }),
      res: {
        frames: [makeOracleState({ origin: { x: 10, y: 0, z: 0 }, moverDisp: 20 })],
        endState: makeOracleState({ origin: { x: 10, y: 0, z: 0 }, moverDisp: 20 }),
      },
    });
    const errZ = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10 }),
      res: {
        frames: [makeOracleState({ origin: { x: 0, y: 0, z: 10 }, moverDisp: 20 })],
        endState: makeOracleState({ origin: { x: 0, y: 0, z: 10 }, moverDisp: 20 }),
      },
    });
    expect(errX.moverErr0).toBe(0);
    expect(errZ.cost - errX.cost).toBeCloseTo(2.8 * (2.5 - 1) * 100, 6);

    const missedMover = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10 }),
      res: {
        frames: [makeOracleState({ moverDisp: 10.5 })],
        endState: makeOracleState({ moverDisp: 10.5 }),
      },
    });
    expect(missedMover.moverErr0).toBe(1);
    expect(missedMover.cost).toBeCloseTo(500, 6);

    // dHp=10 -> 0.5*100 = 50 (<250), plus unexpected-damage 120; dHp=40 -> capped at 250 (before w=2.8).
    const hp10 = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10, health: 100 }),
      res: {
        frames: [makeOracleState({ moverDisp: 20, health: 90 })],
        endState: makeOracleState({ moverDisp: 20, health: 90 }),
      },
    });
    const hp40 = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10, health: 100 }),
      res: {
        frames: [makeOracleState({ moverDisp: 20, health: 60 })],
        endState: makeOracleState({ moverDisp: 20, health: 60 }),
      },
    });
    expect(hp10.cost).toBeCloseTo(2.8 * 50 + 120, 6);
    expect(hp40.cost).toBeCloseTo(2.8 * 250 + 120, 6);

    // Asymmetric dHp: surplus is cheaper (0.15*dHp^2, capped at 35) and does not trigger unexpected-damage 120 penalty.
    const hpSurplus10 = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10, health: 100 }),
      res: {
        frames: [makeOracleState({ moverDisp: 20, health: 110 })],
        endState: makeOracleState({ moverDisp: 20, health: 110 }),
      },
    });
    const hpSurplus40 = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 10, health: 100 }),
      res: {
        frames: [makeOracleState({ moverDisp: 20, health: 140 })],
        endState: makeOracleState({ moverDisp: 20, health: 140 }),
      },
    });
    expect(hpSurplus10.cost).toBeCloseTo(2.8 * 15, 6);
    expect(hpSurplus40.cost).toBeCloseTo(2.8 * 35, 6);

    const biased = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [{ ...zeroGene, yawBias: 10, firePitchBias: 10, fireYawBias: 10 }],
      curState: makeOracleState({ moverDisp: 10 }),
      res: {
        frames: [makeOracleState({ moverDisp: 20 })],
        endState: makeOracleState({ moverDisp: 20 }),
      },
    });
    expect(biased.cost).toBeCloseTo((0.06 + 0.04 + 0.02) * 100, 6);
  });

  it('computes adaptive horizon thresholds for fire, mover, double-jump, trigger, and rewind boost', () => {
    const empty = () => undefined;
    expect(computeAdaptiveHorizon({ baseHorizon: 5, frameIdx: 0, demoTail: 30, effectiveServerFrames: 30, snapAt: empty }).wantH).toBe(5);
    expect(
      computeAdaptiveHorizon({
        baseHorizon: 5,
        frameIdx: 0,
        demoTail: 30,
        effectiveServerFrames: 30,
        snapAt: (i) => (i === 3 ? { time: 0.4, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, firing: true } : undefined),
      }).wantH,
    ).toBe(14);
    expect(
      computeAdaptiveHorizon({
        baseHorizon: 5,
        frameIdx: 0,
        demoTail: 30,
        effectiveServerFrames: 30,
        snapAt: (i) => (i === 2 ? { time: 0.3, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, moverActivated: true } : undefined),
      }).wantH,
    ).toBe(10);
    expect(
      computeAdaptiveHorizon({
        baseHorizon: 5,
        frameIdx: 0,
        demoTail: 30,
        effectiveServerFrames: 30,
        snapAt: (i) => (i === 2 ? { time: 0.3, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 300 }, pitch: 0, yaw: 0 } : undefined),
      }).wantH,
    ).toBe(10);
    expect(
      computeAdaptiveHorizon({ baseHorizon: 5, frameIdx: 20, demoTail: 30, effectiveServerFrames: 30, snapAt: empty }).wantH,
    ).toBe(10);
    expect(
      computeAdaptiveHorizon({ baseHorizon: 5, frameIdx: 0, demoTail: 30, effectiveServerFrames: 30, snapAt: empty, boosted: true }).wantH,
    ).toBe(12);
  });

  it('scores per-model movingMovers penalties without ambient masking and falls back when undefined', () => {
    const snap: DemoPointWithHints = {
      time: 0.1,
      origin: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0,
      yaw: 0,
      health: 100,
      moverActivated: true,
      activatedMoverModels: ['*126', '*125'],
    };
    // Ambient mover *99 moving increases moverDisp but misses both *126 and *125.
    expect(computeMoverActivationPenalty(snap, 200, 100, new Set(['*99']))).toBe(30000);
    // Matching one of two misses one.
    expect(computeMoverActivationPenalty(snap, 200, 100, new Set(['*99', '*125']))).toBe(15000);
    // Empty Set (column [20] === '-') is authoritative and does not fall back to moverDisp.
    expect(computeMoverActivationPenalty(snap, 200, 100, new Set())).toBe(30000);
    // Rotating mover matched even with zero moverDisp change.
    const rotSnap: DemoPointWithHints = { ...snap, activatedMoverModels: ['*47'] };
    expect(computeMoverActivationPenalty(rotSnap, 100, 100, new Set(['*47']))).toBe(0);
    // Fallback when stMovingMovers is undefined.
    expect(computeMoverActivationPenalty(snap, 100, 100, undefined)).toBe(500);
    expect(computeMoverActivationPenalty(snap, 102, 100, undefined)).toBe(0);

    // Wired through scoreTrialFrames using st.movingMovers.
    const zeroGene: FrameGene = {
      fwd0: 0, side0: 0, fwd1: 0, side1: 0,
      upMode: 'none', jumpStart: 0, jumpEnd: 0,
      yawBias: 0, fireTick: -1, fireLen: 0, firePitchBias: 0, fireYawBias: 0,
    };
    const pts: DemoPointWithHints[] = [
      { ...snap, time: 0, moverActivated: false, activatedMoverModels: undefined },
      snap,
    ];
    const byDecisec = new Map<number, DemoPointWithHints>([[0, pts[0]!], [1, pts[1]!]]);
    const masked = scoreTrialFrames({
      points: pts,
      pointByDecisec: byDecisec,
      demoTail: 5,
      expectExit: false,
      startFrame: 0,
      genes: [zeroGene],
      curState: makeOracleState({ moverDisp: 100, movingMovers: new Set() }),
      res: {
        frames: [makeOracleState({ moverDisp: 150, movingMovers: new Set(['*99']) })],
        endState: makeOracleState({ moverDisp: 150, movingMovers: new Set(['*99']) }),
      },
    });
    expect(masked.moverErr0).toBe(1);
    expect(masked.cost).toBeCloseTo(30000, 6);
  });

  it('round-trips worldToRelativeAngle bit-exact across all 65,536 shorts including negative and boundary angles', () => {
    const angle2short = (x: number) => Math.trunc((x * 65536) / 360) & 0xffff;
    const edgeDeltas = [0, -32768, -1, 1, 12345, 32767];
    for (const ds of edgeDeltas) {
      const deltaDeg = Number((((ds << 16) >> 16) * 360 / 65536).toFixed(4));
      for (let s = -32768; s <= 32767; s++) {
        const worldDeg = Math.fround((s * 360) / 65536 + (s >= 0 ? 0.001 : -0.001));
        const rel = worldToRelativeAngle(worldDeg, deltaDeg);
        const expected = (angle2short(worldDeg) - ds) & 0xffff;
        expect(angle2short(rel)).toBe(expected);
      }
    }
    expect(worldToRelativeAngle(-30, -90)).toBeGreaterThan(59);
    expect(worldToRelativeAngle(-30, -90)).toBeLessThan(61);
  });

  it('guards spike-rewind triggers and accepts only strictly improved attempts', () => {
    const baseTrigger = {
      died: false,
      actualErr: 30,
      prevErr: 10,
      prevPrevErr: 10,
      isEndWithoutExit: false,
      rewindsUsed: 0,
      maxRewinds: 4,
      frame: 20,
      rewindCooldownUntil: 0,
      rewindStart: 2,
      attemptedRewindStarts: new Set<number>(),
      hasActiveRewind: false,
    };
    expect(shouldTriggerSpikeRewind(baseTrigger)).toBe(true);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 28 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 16, prevPrevErr: 16 })).toBe(false);
    // Ramping spike via prevPrevErr < 16
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 20, prevPrevErr: 10, actualErr: 30 })).toBe(true);
    // Ramping spike via actualErr - prevErr > 16 when prevErr < 36
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 20, prevPrevErr: 18, actualErr: 37 })).toBe(true);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 20, prevPrevErr: 18, actualErr: 36 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 35, prevPrevErr: 35, actualErr: 52 })).toBe(true);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 36, prevPrevErr: 36, actualErr: 53 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, prevErr: 16, prevPrevErr: undefined, actualErr: 30 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, died: true })).toBe(true);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, missedMover: true })).toBe(true);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, missedMover: true, rewindCooldownUntil: 21 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, missedMover: true, rewindsUsed: 4 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, missedMover: true, attemptedRewindStarts: new Set([2]) })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, missedMover: true, hasActiveRewind: true })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, actualErr: 0, isEndWithoutExit: true, rewindCooldownUntil: 99 })).toBe(true);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, rewindCooldownUntil: 21 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, rewindsUsed: 4 })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, attemptedRewindStarts: new Set([2]) })).toBe(false);
    expect(shouldTriggerSpikeRewind({ ...baseTrigger, hasActiveRewind: true })).toBe(false);

    const baseCmp = {
      expectExit: true,
      origExited: false,
      newExited: false,
      origDied: false,
      newDied: false,
      origFramesSurvived: 20,
      newFramesSurvived: 20,
      origErr: 30,
      newErr: 30,
    };
    expect(isRewindStrictlyImproved(baseCmp)).toBe(false);
    expect(isRewindStrictlyImproved({ ...baseCmp, newErr: 20 })).toBe(true);
    expect(isRewindStrictlyImproved({ ...baseCmp, newExited: true, newErr: 100 })).toBe(true);
    expect(isRewindStrictlyImproved({ ...baseCmp, expectExit: false, newExited: true, newErr: 0 })).toBe(false);
    expect(isRewindStrictlyImproved({ ...baseCmp, origDied: true, newDied: false, newErr: 100 })).toBe(true);
    expect(isRewindStrictlyImproved({ ...baseCmp, origDied: true, newDied: true, origFramesSurvived: 12, newFramesSurvived: 15 })).toBe(true);
    expect(isRewindStrictlyImproved({ ...baseCmp, origDied: true, newDied: true, origFramesSurvived: 15, newFramesSurvived: 12 })).toBe(false);
    // Window-mean error rejects worse window even if final frame dropped slightly.
    expect(isRewindStrictlyImproved({ ...baseCmp, origErr: 30, newErr: 29, origWindowErr: 10, newWindowErr: 12 })).toBe(false);
    // Window-mean error accepts better window when final frame stayed within +1.0u.
    expect(isRewindStrictlyImproved({ ...baseCmp, origErr: 30, newErr: 31, origWindowErr: 20, newWindowErr: 10 })).toBe(true);
    expect(isRewindStrictlyImproved({ ...baseCmp, origErr: 30, newErr: 31.1, origWindowErr: 20, newWindowErr: 10 })).toBe(false);
    // Mover-miss reduction takes precedence after exit/death checks.
    expect(isRewindStrictlyImproved({ ...baseCmp, origErr: 10, newErr: 50, origMoverMissed: 2, newMoverMissed: 1 })).toBe(true);
    expect(isRewindStrictlyImproved({ ...baseCmp, origErr: 50, newErr: 5, origMoverMissed: 1, newMoverMissed: 2 })).toBe(false);
    expect(isRewindStrictlyImproved({ ...baseCmp, origErr: 30, newErr: 20, origMoverMissed: 1, newMoverMissed: 1 })).toBe(true);
  });

  it('never drops fire during preferHoldFire and applies stronger ammo penalty while firing or holding fire', () => {
    const gene: FrameGene = {
      fwd0: 400, side0: 0, fwd1: 400, side1: 0,
      upMode: 'none', jumpStart: 0, jumpEnd: 0,
      yawBias: 0, fireTick: 0, fireLen: 12, firePitchBias: 0, fireYawBias: 0,
    };
    // Deterministic hit on the final branch (pick >= 0.94, r >= 0.95).
    const holdKept = mutateFrameGene(gene, 12, () => 0.99, 1, true, true, false);
    expect(holdKept.fireTick).toBe(0);
    expect(holdKept.fireLen).toBe(12);

    const rand = makeRng(123);
    let g = { ...gene };
    for (let i = 0; i < 400; i++) {
      g = mutateFrameGene(g, 12, rand, 1, true, true, false);
      expect(g.fireTick).toBeGreaterThanOrEqual(0);
      expect(g.fireLen).toBeGreaterThan(0);
    }

    const basePt: DemoPointWithHints = {
      time: 0,
      origin: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0,
      yaw: 0,
      ammo: 100,
    };
    const zeroGene: FrameGene = { ...gene, fwd0: 0, fwd1: 0, fireTick: -1, fireLen: 0 };
    const scoreAmmo = (snapOverrides: Partial<DemoPointWithHints>, actualAmmo: number) => {
      const pts: DemoPointWithHints[] = [basePt, { ...basePt, time: 0.1, ...snapOverrides }];
      return scoreTrialFrames({
        points: pts,
        pointByDecisec: new Map([[0, pts[0]!], [1, pts[1]!]]),
        demoTail: 5,
        expectExit: false,
        startFrame: 0,
        genes: [zeroGene],
        curState: makeOracleState({ ammo: 100 }),
        res: {
          frames: [makeOracleState({ ammo: actualAmmo })],
          endState: makeOracleState({ ammo: actualAmmo }),
        },
      }).cost;
    };

    // dAmmo = 5: firing/fireHold -> 1.5*25=37.5 (x w=2.8); non-firing -> 0.15*25=3.75 (x w=2.8).
    expect(scoreAmmo({ firing: true }, 95)).toBeCloseTo(2.8 * 37.5, 6);
    expect(scoreAmmo({ fireHold: true }, 95)).toBeCloseTo(2.8 * 37.5, 6);
    expect(scoreAmmo({ firing: false, fireHold: false }, 95)).toBeCloseTo(2.8 * 3.75, 6);
    // dAmmo = 20: firing/fireHold caps at 180 (x w=2.8); non-firing caps at 20 (x w=2.8).
    expect(scoreAmmo({ firing: true }, 80)).toBeCloseTo(2.8 * 180, 6);
    expect(scoreAmmo({ fireHold: true }, 80)).toBeCloseTo(2.8 * 180, 6);
    expect(scoreAmmo({ firing: false, fireHold: false }, 80)).toBeCloseTo(2.8 * 20, 6);
  });
});
