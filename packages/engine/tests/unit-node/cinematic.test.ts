import { describe, expect, it } from 'vitest';
import type { Vec3 } from '@quake2ts/shared';
import {
  CinematicDirector,
  DEFAULT_CINEMATIC_CONFIG,
  LIVE_CINEMATIC_CONFIG,
  anglesFromLookAt,
  classifyModelKind,
  createLiveCinematicSource,
  extractSalience,
  generateCandidates,
  projectToNdc,
  type CinematicEntity,
  type CinematicEvent,
  type CinematicFrame,
  type CinematicSource,
  type CinematicWorldQuery,
} from '../../src/cinematic/index.js';

const openWorld: CinematicWorldQuery = {
  traceFraction: () => 1,
  hasLineOfSight: () => true,
  inPVS: () => true,
};

function makeBoxRoomWorld(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): CinematicWorldQuery {
  const inside = (p: Vec3, r = 0) =>
    p.x >= minX + r && p.x <= maxX - r &&
    p.y >= minY + r && p.y <= maxY - r &&
    p.z >= minZ + r && p.z <= maxZ - r;

  const traceFraction = (from: Vec3, to: Vec3, radius = 0): number => {
    if (!inside(from, radius)) return 0;
    let tMax = 1;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const clipAxis = (origin: number, d: number, lo: number, hi: number) => {
      if (d > 1e-6) tMax = Math.min(tMax, (hi - origin) / d);
      else if (d < -1e-6) tMax = Math.min(tMax, (lo - origin) / d);
    };
    clipAxis(from.x, dx, minX + radius, maxX - radius);
    clipAxis(from.y, dy, minY + radius, maxY - radius);
    clipAxis(from.z, dz, minZ + radius, maxZ - radius);
    return Math.max(0, Math.min(1, tMax));
  };

  return {
    traceFraction,
    hasLineOfSight: (from, to) => traceFraction(from, to, 0) >= 0.99,
    inPVS: (a, b) => inside(a) && inside(b),
  };
}

function makeLinearSource(opts: {
  duration?: number;
  playerAt?: (t: number) => Partial<CinematicFrame>;
  entitiesAt?: (t: number) => CinematicEntity[];
  events?: CinematicEvent[];
}): CinematicSource {
  const duration = opts.duration ?? 8;
  const events = opts.events ?? [];
  return {
    duration,
    sampleFrame(time: number): CinematicFrame {
      const t = Math.max(0, Math.min(duration, time));
      const baseOrigin: Vec3 = { x: t * 200, y: 0, z: 24 };
      const override = opts.playerAt?.(t) ?? {};
      const playerOrigin = override.playerOrigin ?? baseOrigin;
      return {
        time: t,
        playerOrigin,
        playerEye: override.playerEye ?? { x: playerOrigin.x, y: playerOrigin.y, z: playerOrigin.z + 22 },
        playerAngles: override.playerAngles ?? { x: 0, y: 0, z: 0 },
        playerVelocity: override.playerVelocity ?? { x: 200, y: 0, z: 0 },
        health: override.health ?? 100,
        armor: override.armor ?? 0,
        entities: override.entities ?? opts.entitiesAt?.(t) ?? [],
      };
    },
    eventsInRange(startTime: number, endTime: number): readonly CinematicEvent[] {
      return events.filter((e) => e.time >= startTime && e.time <= endTime);
    },
  };
}

describe('cinematic camera optimizer', () => {
  it('classifies Quake 2 model paths accurately', () => {
    expect(classifyModelKind('models/monsters/soldier/tris.md2')).toBe('monster');
    expect(classifyModelKind('players/male/tris.md2')).toBe('player');
    expect(classifyModelKind('models/objects/rocket/tris.md2')).toBe('projectile');
    expect(classifyModelKind('models/objects/r_explode/tris.md2')).toBe('projectile');
    expect(classifyModelKind('*12')).toBe('door');
    expect(classifyModelKind('models/items/armor/combat/tris.md2')).toBe('item');
    expect(classifyModelKind(undefined)).toBe('other');
  });

  it('computes Quake angles and NDC projection consistently', () => {
    // Looking east (+X) and level
    const east = anglesFromLookAt({ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 });
    expect(east.yaw).toBeCloseTo(0, 4);
    expect(east.pitch).toBeCloseTo(0, 4);

    // Looking down (-Z) gives positive pitch in Quake convention
    const down = anglesFromLookAt({ x: 0, y: 0, z: 100 }, { x: 100, y: 0, z: 0 });
    expect(down.pitch).toBeCloseTo(45, 3);

    // Center point projects to NDC (0, 0), point behind returns null
    const center = projectToNdc({ x: 0, y: 0, z: 0 }, 0, 0, 90, 16 / 9, { x: 200, y: 0, z: 0 });
    expect(center).not.toBeNull();
    expect(center!.x).toBeCloseTo(0, 5);
    expect(center!.y).toBeCloseTo(0, 5);

    const behind = projectToNdc({ x: 0, y: 0, z: 0 }, 0, 0, 90, 16 / 9, { x: -50, y: 0, z: 0 });
    expect(behind).toBeNull();
  });

  it('extracts future threat salience when upcoming damage is detected', () => {
    const ambushMonster: CinematicEntity = {
      id: 42,
      origin: { x: 260, y: 90, z: 24 },
      kind: 'monster',
      modelName: 'models/monsters/gunner/tris.md2',
    };
    const source = makeLinearSource({
      duration: 5,
      playerAt: (t) => ({
        playerOrigin: { x: 100 + t * 50, y: 0, z: 24 },
        health: t >= 1.0 ? 65 : 100, // Player takes 35 damage at t = 1.0s
      }),
      entitiesAt: () => [ambushMonster],
      events: [
        { kind: 'flash', time: 0.9, entityId: 42, origin: ambushMonster.origin, monster: true },
      ],
    });

    const salience = extractSalience(source, openWorld, 0.2, 3.0);
    expect(salience.length).toBeGreaterThan(0);
    // The ambushing monster should be the top salience point before damage even happens
    expect(salience[0]!.origin.x).toBeCloseTo(ambushMonster.origin.x, 0);
    expect(salience[0]!.weight).toBeGreaterThan(1.0);
  });

  it('keeps generated candidates inside room walls', () => {
    const room = makeBoxRoomWorld(-160, 160, -160, 160, 0, 160);
    const source = makeLinearSource({
      playerAt: () => ({
        playerOrigin: { x: 0, y: 0, z: 24 },
        playerVelocity: { x: 120, y: 0, z: 0 },
      }),
    });
    const frame = source.sampleFrame(0);
    const salience = extractSalience(source, room, 0, 2.0);
    const candidates = generateCandidates(frame, { x: 100, y: 0, z: 24 }, salience, room, DEFAULT_CINEMATIC_CONFIG);

    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      expect(c.origin.x).toBeGreaterThanOrEqual(-160);
      expect(c.origin.x).toBeLessThanOrEqual(160);
      expect(c.origin.y).toBeGreaterThanOrEqual(-160);
      expect(c.origin.y).toBeLessThanOrEqual(160);
      expect(c.origin.z).toBeGreaterThanOrEqual(0);
      expect(c.origin.z).toBeLessThanOrEqual(160);
    }
    expect(candidates[0]!.playerVisible).toBe(true);
  });

  it('plans smooth tracking in open space and cuts cleanly on teleport', () => {
    const source = makeLinearSource({
      duration: 6,
      playerAt: (t) =>
        t < 3.0
          ? { playerOrigin: { x: t * 140, y: 0, z: 24 }, playerVelocity: { x: 140, y: 0, z: 0 } }
          : { playerOrigin: { x: 5000 + (t - 3) * 140, y: 2000, z: 24 }, playerVelocity: { x: 140, y: 0, z: 0 } },
    });

    const director = new CinematicDirector(source, openWorld, {
      horizonSeconds: 3.0,
      keyframeStep: 0.25,
      commitStep: 1.0,
      includeDebug: true,
    });

    const pre = director.poseAt(2.5);
    expect(pre.origin.x).toBeLessThan(1000);
    expect(pre.debug).toBeDefined();
    expect(pre.debug!.plannedPath.length).toBeGreaterThan(1);

    const post = director.poseAt(3.25);
    expect(post.origin.x).toBeGreaterThan(4500);
    expect(post.shotId).not.toBe(pre.shotId);
  });

  it('supports just-ahead-of-time incremental playback and arbitrary scrubbing', () => {
    const source = makeLinearSource({ duration: 10 });
    const director = new CinematicDirector(source, openWorld, {
      horizonSeconds: 3.0,
      keyframeStep: 0.25,
      commitStep: 1.0,
    });

    // At t = 0, should only commit the first chunk, not the whole 10s demo
    const p0 = director.poseAt(0);
    expect(p0.time).toBe(0);
    const committedAfterStart = director.committedCount;
    expect(committedAfterStart).toBeGreaterThanOrEqual(2);
    expect(committedAfterStart).toBeLessThan(20);

    // Scrub far ahead to t = 7.5s
    const p75 = director.poseAt(7.5);
    expect(p75.time).toBe(7.5);
    expect(Math.hypot(p75.origin.x - 1500, p75.origin.y)).toBeLessThan(600);

    // Rewind back to t = 0.1s (cached)
    const p01 = director.poseAt(0.1);
    expect(p01.shotId).toBe(p0.shotId);
  });

  it('works in live-play mode via createLiveCinematicSource and bounds cache growth', () => {
    let now = 0;
    const liveSource = createLiveCinematicSource(() => ({
      time: now,
      playerOrigin: { x: now * 180, y: 0, z: 24 },
      playerEye: { x: now * 180, y: 0, z: 46 },
      playerAngles: { x: 0, y: 0, z: 0 },
      playerVelocity: { x: 180, y: 0, z: 0 },
      health: 100,
      armor: 50,
      entities: [],
    }));

    // sampleFrame preserves the requested timestamp even when <= now.time
    expect(liveSource.sampleFrame(0).time).toBe(0);
    now = 0.5;
    expect(liveSource.sampleFrame(0.25).time).toBe(0.25);

    now = 0;
    const director = new CinematicDirector(liveSource, openWorld, LIVE_CINEMATIC_CONFIG);
    const pose0 = director.poseAt(0);
    now = 1.0;
    const pose1 = director.poseAt(1.0);
    now = 2.0;
    const pose2 = director.poseAt(2.0);

    // Camera should follow the advancing player across steps
    expect(pose2.origin.x).toBeGreaterThan(pose0.origin.x + 100);
    expect(Math.hypot(pose2.origin.x - 360, pose2.origin.y)).toBeLessThan(350);
    expect(pose1.time).toBe(1.0);

    // Advance far into a live session (20s = 100 keyframes) and verify cache pruning bounds memory
    for (let t = 2.2; t <= 20.0; t += 0.2) {
      now = t;
      director.poseAt(t);
    }
    expect(director.committedCount).toBeLessThanOrEqual(70);
  });

  it('detects upcoming damage even after a heal in extractSalience', () => {
    const attacker: CinematicEntity = {
      id: 9,
      origin: { x: 240, y: 60, z: 24 },
      kind: 'monster',
      modelName: 'models/monsters/soldier/tris.md2',
    };
    const withHealThenHit = makeLinearSource({
      duration: 5,
      playerAt: (t) => ({
        playerOrigin: { x: 100, y: 0, z: 24 },
        // Starts at 60 HP, heals to 100 at 0.4s, then gets hit down to 70 at 1.5s
        health: t < 0.35 ? 60 : t < 1.2 ? 100 : 70,
      }),
      entitiesAt: () => [attacker],
    });
    const noHitAfterHeal = makeLinearSource({
      duration: 5,
      playerAt: (t) => ({
        playerOrigin: { x: 100, y: 0, z: 24 },
        health: t < 0.35 ? 60 : 100,
      }),
      entitiesAt: () => [attacker],
    });

    const sHit = extractSalience(withHealThenHit, openWorld, 0, 2.5);
    const sNoHit = extractSalience(noHitAfterHeal, openWorld, 0, 2.5);
    expect(sHit[0]!.weight).toBeGreaterThan(sNoHit[0]!.weight);
  });

  it('respects allowCuts=false during smooth motion and snaps on impossible teleports', () => {
    const smoothSource = makeLinearSource({ duration: 4 });
    const smoothDirector = new CinematicDirector(smoothSource, openWorld, {
      allowCuts: false,
      horizonSeconds: 2.0,
      keyframeStep: 0.25,
    });
    const firstShot = smoothDirector.poseAt(0).shotId;
    for (let t = 0.25; t <= 3.0; t += 0.25) {
      expect(smoothDirector.poseAt(t).shotId).toBe(firstShot);
    }

    // Even with allowCuts=false, a teleport forces a snap rather than leaving camera behind
    const teleportSource = makeLinearSource({
      duration: 4,
      playerAt: (t) =>
        t < 1.5
          ? { playerOrigin: { x: t * 100, y: 0, z: 24 } }
          : { playerOrigin: { x: 4000, y: 0, z: 24 } },
    });
    const teleDirector = new CinematicDirector(teleportSource, openWorld, { allowCuts: false });
    const before = teleDirector.poseAt(1.0);
    const after = teleDirector.poseAt(1.75);
    expect(before.origin.x).toBeLessThan(600);
    expect(after.origin.x).toBeGreaterThan(3500);
  });

  it('pulls mid-segment camera out of walls and re-solves on backward scrub to uncached time', () => {
    const room = makeBoxRoomWorld(-140, 140, -140, 140, 0, 140);
    const source = makeLinearSource({
      duration: 8,
      playerAt: (t) => ({
        playerOrigin: { x: Math.sin(t) * 90, y: Math.cos(t) * 90, z: 24 },
        playerVelocity: { x: Math.cos(t) * 90, y: -Math.sin(t) * 90, z: 0 },
      }),
    });

    const director = new CinematicDirector(source, room, {
      horizonSeconds: 2.0,
      keyframeStep: 0.25,
      commitStep: 0.5,
    });

    // Start late in the demo so early timestamps are uncached
    const late = director.poseAt(6.0);
    expect(late.origin.x).toBeGreaterThanOrEqual(-140);
    expect(late.origin.x).toBeLessThanOrEqual(140);

    // Backward scrub to uncached t = 0.37s (mid-keyframe) must re-solve and stay inside room walls
    const earlyMid = director.poseAt(0.37);
    expect(earlyMid.origin.x).toBeGreaterThanOrEqual(-140);
    expect(earlyMid.origin.x).toBeLessThanOrEqual(140);
    expect(earlyMid.origin.y).toBeGreaterThanOrEqual(-140);
    expect(earlyMid.origin.y).toBeLessThanOrEqual(140);

    // Updating a solver-affecting config field resets the committed cache
    expect(director.committedCount).toBeGreaterThan(0);
    director.updateConfig({ cameraRadius: 10 });
    expect(director.committedCount).toBe(0);
  });
});
