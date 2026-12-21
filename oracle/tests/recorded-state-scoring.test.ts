import { describe, expect, it } from 'vitest';
import { sampleWindowCost, cameraAngleCost, parseStateLine, healthMismatchCost, observedActorCost, observedSecondaryActorCost, observedHealthConstraintCost, trajectoryLimitationCost, readTrajectoryLimit, seedGeneFromDemo, inheritedReplayLightlevel, renderFrameForCOracle } from './c-demo-optimizer';
import { estimateActorVelocity, extractInitialStateFromDemo, type DemoPoint } from './demoroute';
import { replayInitialStateCommands } from './c-demo-optimizer';

describe('observed health constraint', () => {
  it('rejects every health discrepancy only when strict fitting is requested', () => {
    expect(observedHealthConstraintCost(100, undefined, true)).toBe(0);
    expect(observedHealthConstraintCost(100, 100, true)).toBe(0);
    expect(observedHealthConstraintCost(99, 100, true)).toBe(1e12);
    expect(observedHealthConstraintCost(99, 100)).toBe(0);
    expect(observedHealthConstraintCost(Number.NaN, 100, true)).toBe(1e12);
  });
});

describe('observed replay-start motion', () => {
  it('derives velocity from adjacent recorded positions and a positive interval', () => {
    const first = { origin: { x: 196.125, y: -1163.75, z: -103.875 }, old_origin: { x: 194, y: -1164.75, z: -103.875 } };
    const next = { origin: { x: 198.375, y: -1162.625, z: -103.875 } };
    expect(estimateActorVelocity(first, next, 0.1)).toEqual({ x: 22.5, y: 11.25, z: 0 });
    expect(estimateActorVelocity({ origin: first.old_origin }, first, 0.1)).toEqual({ x: 21.25, y: 10, z: 0 });
    expect(estimateActorVelocity(first, undefined, 0.1)).toBeUndefined();
    expect(estimateActorVelocity(first, next, 0)).toBeUndefined();
  });
});

describe('observed replay-start camera state', () => {
  it('copies the frame-0 delta angles into replay initialization', () => {
    const delta_angles = { x: 41.28662109375, y: -159.0875244140625, z: 0 };
    const demo = {
      frames: [{ player: { velocity: { x: 0, y: 0, z: 0 }, stats: [], gun_index: 0, delta_angles }, entities: new Map() }],
      modelName: () => '',
      imageName: () => '',
    } as unknown as Parameters<typeof extractInitialStateFromDemo>[0];
    const extracted = extractInitialStateFromDemo(demo);
    expect(extracted?.delta_angles).toEqual(delta_angles);
    expect(extracted?.delta_angles).not.toBe(delta_angles);
  });
});

describe('observed replay-start frame', () => {
  it('passes the observed delta angles without overwriting other start metadata', () => {
    expect(replayInitialStateCommands({
      delta_angles: { x: 41.28662109375, y: -159.0875244140625, z: 0 },
      hand: 2,
      machinegun_shots: 0,
    })).toEqual(['@delta_angles 41.28662109375 -159.0875244140625 0', '@hand 2', '@mgshots 0']);
  });

  it('passes the exact animation frame without changing the movement table', () => {
    const commands = replayInitialStateCommands({
      initialActors: [{ id: 453, origin: { x: 196.125, y: -1163.75, z: -103.875 }, frame: 217 }],
    });
    expect(commands).toContain('@actorframe 453 217');
  });
});

describe('inherited usercmd lightlevel', () => {
  it('retains the supplied legal byte when fitting a continuation', () => {
    const resume = { lines: [], startFrame: 32, replay: { frames: [{ cmd: { lightlevel: 6 } }] } };
    expect(inheritedReplayLightlevel(resume)).toBe(6);
    expect(inheritedReplayLightlevel({ lines: [], startFrame: 0 })).toBeUndefined();
  });

  it('only appends a lightlevel when fitted, retaining zero for legacy renders', () => {
    const framePoints = Array.from({ length: 3 }, (_, index) => ({ time:index*0.1, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, ducked: false, onGround: true, jumping: false, firing: false }));
    const gene = { ...seedGeneFromDemo(framePoints, 0, 1, { x: 0, y: 0, z: 0 }), lightlevel: 6 };
    const rendered = renderFrameForCOracle(0, gene, framePoints, 8, [1], [0], 0, 0);
    expect(rendered).toHaveLength(1);
    expect(rendered[0]!.trim().split(/\s+/)).toHaveLength(9);
    expect(rendered[0]!.trim().split(/\s+/)[8]).toBe('6');
  });
});

const target: DemoPoint = {
  time: 0.1,
  origin: { x: 0, y: 0, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  pitch: 0,
  yaw: 0,
  ducked: false,
  onGround: true,
  jumping: false,
  firing: false,
};

// PMF_ON_GROUND is 4; PMF_DUCKED is 1. These flags are from original C and the
// recorded protocol snapshot, not estimated from camera height.
const state = {
  origin: { x: 0, y: 0, z: 0 },
  health: 101,
  grenadeOrigin: undefined,
  weaponState: 0,
  gunFrame: 0,
  handGrenadeActive: false,
  gunIndex: 0,
  onGround: true,
  pmFlags: 4,
};

describe('recorded movement-state cost', () => {
  it.each([false, true])('matches recorded duck state %s, not a closer wrong state', (recordedDucked) => {
    const point = { ...target, ducked: recordedDucked };
    const correct = { ...state, pmFlags: recordedDucked ? 5 : 4 };
    const wrong = { ...correct, pmFlags: correct.pmFlags ^ 1 };
    expect(sampleWindowCost(correct, point)).toBe(0);
    expect(sampleWindowCost(wrong, point)).toBe(1000);
  });

  it('matches visible actor positions without inferring hidden or missing state', () => {
    const actorTarget = { ...target, contactActor: { id: 453, origin: { x: 1, y: -2, z: 3 }, model: 'models/monsters/soldier/tris.md2' } };
    expect(observedActorCost({ ...state, actorRequestId: 453, actor: { id: 453, classname: 'monster_soldier_ss', origin: { x: 11, y: -2, z: 3 }, health: 16 } }, actorTarget)).toBe(100_000);
    expect(observedActorCost({ ...state, actorRequestId: 453 }, actorTarget)).toBe(500_000);
    expect(observedActorCost(state, actorTarget)).toBe(0);
    expect(observedActorCost({ ...state, actorRequestId: 453 }, target)).toBe(0);
    const dying = { ...actorTarget, contactActor: { ...actorTarget.contactActor!, dead: true } };
    expect(observedActorCost({ ...state, actorRequestId: 453, actor: { id: 453, classname: 'monster_soldier_ss', origin: actorTarget.contactActor!.origin, health: 16, dead: false } }, dying)).toBe(1e12);
    expect(observedActorCost({ ...state, actorRequestId: 453, actor: { id: 453, classname: 'monster_soldier_ss', origin: actorTarget.contactActor!.origin, health: 0, dead: true } }, dying)).toBe(0);
    expect(observedActorCost({ ...state, actorRequestId: 453 }, { contactActor: { id: 453, dead: true } })).toBe(0);
    expect(observedActorCost({ ...state, actorRequestId: 453, actor: { id: 453, classname: 'monster_soldier_ss', origin: actorTarget.contactActor!.origin, health: 0, dead: true } }, actorTarget)).toBe(0);
  });

  it('scores an independently observed secondary actor, including the recorded death', () => {
    const state = parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 20 0 0 5 0 0 0 0 0 19 0 197 0 1.2 0 0 0 A499:monster_soldier_ss,11,-2,3,50,0,1,120 B453:monster_soldier_ss,11,-2,3,40,0,1,190');
    expect(state.actor?.id).toBe(499);
    expect(state.secondaryActor?.id).toBe(453);
    expect(state.secondaryActor?.frame).toBe(190);
    const target = { secondaryContactActor: { id: 453, origin: { x: 1, y: -2, z: 3 } } };
    expect(observedSecondaryActorCost(state, target)).toBe(100_000);
    expect(observedActorCost(state, target)).toBe(0);
    expect(observedSecondaryActorCost(parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 20 0 0 5 0 0 0 0 0 19 0 197 0 1.2 0 0 0 A499:monster_soldier_ss,11,-2,3,50,0,1,120'), target)).toBe(0);
    const dying = { secondaryContactActor: { ...target.secondaryContactActor, dead: true } };
    expect(observedSecondaryActorCost(state, dying)).toBe(1e12);
    const dead = parseStateLine('S 1 2 3 4 5 6 1 0 0 100 0 0 0 20 0 0 5 0 0 0 0 0 19 0 197 0 1.2 0 0 0 B453:monster_soldier_ss,1,-2,3,0,2,0,269');
    expect(observedSecondaryActorCost(dead, dying)).toBe(0);
  });

  it('offers bounded player paths only when explicitly requested', () => {
    expect(readTrajectoryLimit(undefined)).toBeUndefined();
    expect(readTrajectoryLimit('32')).toBe(32);
    expect(() => readTrajectoryLimit('-1')).toThrow(/positive finite number/);
    expect(trajectoryLimitationCost({ x: 32, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, undefined)).toBe(0);
    expect(trajectoryLimitationCost({ x: 32, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 32)).toBe(0);
    expect(trajectoryLimitationCost({ x: 32.1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 32)).toBe(1e12);
    expect(() => trajectoryLimitationCost({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, Number.NaN)).toThrow(/Invalid trajectory/);
  });

  it('does not penalize legacy native traces that omit movement flags', () => {
    const { pmFlags: _, ...stateWithoutFlags } = state;
    expect(sampleWindowCost(stateWithoutFlags, { ...target, ducked: true })).toBe(0);
  });

  it('penalizes a recorded jump-held flag mismatch while allowing older traces', () => {
    const jumping = { ...target, onGround: false, jumpHeld: true };
    expect(sampleWindowCost({ ...state, onGround: false, pmFlags: 2 }, jumping)).toBe(0);
    expect(sampleWindowCost({ ...state, onGround: false, pmFlags: 0 }, jumping)).toBe(1000);
    const { pmFlags: _, ...stateWithoutJumpFlag } = state;
    expect(sampleWindowCost({ ...stateWithoutJumpFlag, onGround: false }, jumping)).toBe(0);
  });
});

describe('recorded camera state', () => {
  it('parses appended view angles while preserving older trace rows', () => {
    const row = Array(31).fill('0');
    row[0] = 'F';
    row[7] = '1';
    row[9] = '4';
    row[10] = '101';
    row[29] = '78.125';
    row[30] = '8.442993';
    const current = parseStateLine(row.join(' '));
    expect(current.viewYaw).toBe(78.125);
    expect(current.viewPitch).toBe(8.442993);
    const legacy = parseStateLine(row.slice(0, 29).join(' '));
    expect(legacy.viewYaw).toBeUndefined();
    expect(legacy.viewPitch).toBeUndefined();
    expect(cameraAngleCost(legacy, { pitch: 0, yaw: 0 })).toBe(0);
    const observed = parseStateLine(`${row.join(' ')} A453:monster_soldier_ss,268.797,-1167.974,-103.969,16`);
    expect(observed.actorRequestId).toBe(453);
    expect(observed.actor?.classname).toBe('monster_soldier_ss');
    expect(observed.actor?.origin).toEqual({ x: 268.797, y: -1167.974, z: -103.969 });
    expect(observed.actor?.health).toBe(16);
    const deadActor = parseStateLine(`${row.join(' ')} A453:monster_soldier_ss,268.250,-1130.875,-103.875,0,1`);
    expect(deadActor.actor?.dead).toBe(true);
    const activation = parseStateLine(`${row.join(' ')} A453:monster_soldier_ss,268.250,-1130.875,-103.875,0,0,1,99`);
    expect(activation.actor?.enemyId).toBe(1);
    expect(activation.actor?.frame).toBe(99);
    const absent = parseStateLine(`${row.join(' ')} A453:absent`);
    expect(absent.actorRequestId).toBe(453);
    expect(absent.actor).toBeUndefined();
  });

  it('penalizes the actual fast-turn camera miss without a fixed offset', () => {
    const recorded = { ...target, pitch: 8.442993, yaw: 78.145752 };
    const interpolated = { viewPitch: 8.569336, viewYaw: 74.338989 };
    expect(cameraAngleCost(recorded, recorded)).toBe(0);
    const yawError = 78.145752 - 74.338989;
    const pitchError = 8.569336 - 8.442993;
    expect(cameraAngleCost(interpolated, recorded)).toBeCloseTo(1000 * (yawError * yawError + pitchError * pitchError), 8);
  });
});

describe('recorded health cost', () => {
  it('penalizes different observed health but not missing observations', () => {
    expect(healthMismatchCost(100, 100)).toBe(0);
    expect(healthMismatchCost(100, 99)).toBe(1000);
    expect(healthMismatchCost(98, 100)).toBe(4000);
    expect(healthMismatchCost(92, 100)).toBe(64_000);
    expect(healthMismatchCost(100, undefined)).toBe(0);
  });
});
