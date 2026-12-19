import { TELEPORT_DIST, anglesFromLookAt, dist3, generateCandidates } from './candidates.js';
import { extractSalience } from './salience.js';
import {
  type CameraCandidate,
  type CinematicConfig,
  type CinematicDebugFrame,
  type CinematicEvent,
  type CinematicFrame,
  type CinematicPathPoint,
  type CinematicPose,
  type CinematicSource,
  type CinematicVec3,
  type CinematicWorldQuery,
  DEFAULT_CINEMATIC_CONFIG,
  type SaliencePoint,
} from './types.js';

/** Maximum committed keyframes retained behind the playhead during unbounded live sessions. */
const LIVE_CACHE_HISTORY_KEYFRAMES = 60;

interface SolvedKeyframe {
  readonly index: number;
  readonly time: number;
  readonly chosen: CameraCandidate;
  readonly chosenIndex: number;
  readonly isCut: boolean;
  readonly shotId: number;
  readonly shotStartTime: number;
  readonly salience: readonly SaliencePoint[];
  readonly candidates: readonly CameraCandidate[];
}

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  let d = (toDeg - fromDeg) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function lerpVec(a: CinematicVec3, b: CinematicVec3, t: number): CinematicVec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/** Catmull-Rom spline interpolation for smooth camera motion within a continuous shot. */
function catmullRomVec(p0: CinematicVec3, p1: CinematicVec3, p2: CinematicVec3, p3: CinematicVec3, t: number): CinematicVec3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const evalAxis = (v0: number, v1: number, v2: number, v3: number) =>
    0.5 *
    (2 * v1 +
      (-v0 + v2) * t +
      (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
      (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
  return {
    x: evalAxis(p0.x, p1.x, p2.x, p3.x),
    y: evalAxis(p0.y, p1.y, p2.y, p3.y),
    z: evalAxis(p0.z, p1.z, p2.z, p3.z),
  };
}

/**
 * Receding-horizon cinematic camera director.
 *
 * Optimizes camera placement and cuts over a sliding lookahead window `[t, t + H]`,
 * committing segments just ahead of the playhead and caching them for instant scrubbing.
 */
export class CinematicDirector {
  private readonly source: CinematicSource;
  private readonly world: CinematicWorldQuery;
  private config: CinematicConfig;

  private readonly committed = new Map<number, SolvedKeyframe>();
  private preview: SolvedKeyframe[] = [];
  private highestCommitted = -1;
  private nextShotId = 1;

  constructor(
    source: CinematicSource,
    world: CinematicWorldQuery,
    config: Partial<CinematicConfig> = {},
  ) {
    this.source = source;
    this.world = world;
    this.config = { ...DEFAULT_CINEMATIC_CONFIG, ...config };
  }

  /** Update config at runtime (resets cached trajectory if any solver-affecting field changes). */
  updateConfig(patch: Partial<CinematicConfig>): void {
    const prev = this.config;
    const next: CinematicConfig = { ...prev, ...patch };
    const needsReset = (Object.keys(patch) as (keyof CinematicConfig)[]).some(
      (key) => key !== 'includeDebug' && next[key] !== prev[key],
    );
    this.config = next;
    if (needsReset) this.reset();
  }

  /** Clear cached trajectory (e.g. when loading a new demo or changing solver weights). */
  reset(): void {
    this.committed.clear();
    this.preview = [];
    this.highestCommitted = -1;
    this.nextShotId = 1;
  }

  /** Number of keyframes currently committed in cache. */
  get committedCount(): number {
    return this.committed.size;
  }

  /**
   * Evaluate the cinematic camera pose at `time` seconds.
   * Runs the receding-horizon solver just ahead of `time` as needed.
   */
  poseAt(time: number): CinematicPose {
    const clampedTime = Math.max(0, Math.min(time, this.source.duration));
    const step = this.config.keyframeStep;
    const k = Math.floor(clampedTime / step);
    const maxK = Number.isFinite(this.source.duration)
      ? Math.max(0, Math.ceil(this.source.duration / step))
      : k + 2;
    const nextK = Math.min(k + 1, maxK);

    this.ensureCommittedThrough(nextK, k);

    const curr = this.committed.get(k);
    const next = this.committed.get(nextK) ?? curr;
    if (!curr || !next) {
      const f = this.source.sampleFrame(clampedTime);
      return {
        time: clampedTime,
        origin: f.playerEye,
        yaw: f.playerAngles.y,
        pitch: f.playerAngles.x,
        lookAt: f.playerOrigin,
        shotId: 0,
        isCut: false,
        kind: 'chase',
      };
    }

    const span = next.time - curr.time;
    const frac = span > 1e-6 ? Math.max(0, Math.min(1, (clampedTime - curr.time) / span)) : 0;

    let origin: CinematicVec3;
    let lookAt: CinematicVec3;
    let yaw: number;
    let pitch: number;
    let isCut = false;
    let activeKf = curr;

    if (next.isCut && next.index !== curr.index) {
      // Never interpolate across a cut: hold the outgoing shot cleanly until the cut boundary,
      // OR switch early at the exact frame the player teleports / exits the outgoing shot's LOS.
      const liveFrame = this.source.sampleFrame(clampedTime);
      const livePlayer: CinematicVec3 = {
        x: liveFrame.playerOrigin.x,
        y: liveFrame.playerOrigin.y,
        z: liveFrame.playerOrigin.z + 18,
      };
      const currDist = dist3(curr.chosen.origin, livePlayer);
      const nextDist = dist3(next.chosen.origin, livePlayer);
      const currSees =
        currDist < 650 &&
        (this.world.hasLineOfSight(curr.chosen.origin, livePlayer) ||
          this.world.hasLineOfSight(curr.chosen.origin, liveFrame.playerEye));
      const nextSees =
        nextDist < 650 &&
        (this.world.hasLineOfSight(next.chosen.origin, livePlayer) ||
          this.world.hasLineOfSight(next.chosen.origin, liveFrame.playerEye));

      const switchEarly =
        (!currSees && nextSees) || (currDist > TELEPORT_DIST * 2 && nextDist < currDist * 0.5);

      if (frac >= 0.999 || switchEarly) {
        activeKf = next;
        isCut = true;
      }
      origin = activeKf.chosen.origin;
      // Keep the held/cut camera aimed smoothly at the live player rather than frozen on the old keyframe.
      const aimed = anglesFromLookAt(origin, lerpVec(activeKf.chosen.lookAt, livePlayer, 0.35));
      lookAt = lerpVec(activeKf.chosen.lookAt, livePlayer, 0.35);
      yaw = aimed.yaw;
      pitch = aimed.pitch;
    } else if (next.index === curr.index || frac <= 1e-6) {
      origin = curr.chosen.origin;
      lookAt = curr.chosen.lookAt;
      yaw = curr.chosen.yaw;
      pitch = curr.chosen.pitch;
      isCut = curr.isCut && frac < 0.05;
    } else {
      // Smooth within-shot interpolation (Catmull-Rom when neighboring keyframes share the same shot).
      const prevSame = this.committed.get(k - 1);
      const nextSame = this.committed.get(nextK + 1);
      const p0 =
        prevSame && prevSame.shotId === curr.shotId && !curr.isCut
          ? prevSame.chosen.origin
          : curr.chosen.origin;
      const p3 =
        nextSame && nextSame.shotId === next.shotId && !nextSame.isCut
          ? nextSame.chosen.origin
          : next.chosen.origin;

      const rawOrigin = catmullRomVec(p0, curr.chosen.origin, next.chosen.origin, p3, frac);
      const rawLookAt = lerpVec(curr.chosen.lookAt, next.chosen.lookAt, frac);

      // Final wall-safety guard against mid-segment corner clipping.
      const liveFrame = this.source.sampleFrame(clampedTime);
      const playerCenter: CinematicVec3 = {
        x: liveFrame.playerOrigin.x,
        y: liveFrame.playerOrigin.y,
        z: liveFrame.playerOrigin.z + 18,
      };
      const safeFrac = this.world.traceFraction(playerCenter, rawOrigin, this.config.cameraRadius);
      if (safeFrac < 0.98) {
        const pull = Math.max(0, safeFrac - 0.03);
        origin = lerpVec(playerCenter, rawOrigin, pull);
      } else {
        origin = rawOrigin;
      }

      lookAt = rawLookAt;
      const aimed = anglesFromLookAt(origin, lookAt);
      yaw = aimed.yaw;
      pitch = aimed.pitch;
    }

    let debug: CinematicDebugFrame | undefined;
    if (this.config.includeDebug) {
      const plannedPath: CinematicPathPoint[] = [];
      const horizonSteps = Math.max(2, Math.round(this.config.horizonSeconds / step));
      for (let idx = k; idx <= k + horizonSteps; idx++) {
        const kf = this.committed.get(idx) ?? this.preview.find((p) => p.index === idx);
        if (!kf) break;
        plannedPath.push({
          time: kf.time,
          origin: kf.chosen.origin,
          lookAt: kf.chosen.lookAt,
          isCut: kf.isCut,
          kind: kf.chosen.kind,
        });
      }
      debug = {
        salience: activeKf.salience,
        candidates: activeKf.candidates,
        plannedPath,
        chosenIndex: activeKf.chosenIndex,
        shotId: activeKf.shotId,
        shotAge: Math.max(0, clampedTime - activeKf.shotStartTime),
      };
    }

    return {
      time: clampedTime,
      origin,
      yaw,
      pitch,
      lookAt,
      shotId: activeKf.shotId,
      isCut,
      kind: activeKf.chosen.kind,
      debug,
    };
  }

  /**
   * Ensure keyframes `[currentIdx .. targetIdx]` are solved and committed.
   * Advances incrementally ahead of the playhead; resets cleanly on large scrubs.
   */
  private ensureCommittedThrough(targetIdx: number, currentIdx: number): void {
    const step = this.config.keyframeStep;
    const horizonSteps = Math.max(2, Math.round(this.config.horizonSeconds / step));
    const commitSteps = Math.max(1, Math.round(this.config.commitStep / step));
    const maxIdx = Number.isFinite(this.source.duration)
      ? Math.max(0, Math.ceil(this.source.duration / step))
      : targetIdx + horizonSteps;

    // If both currentIdx and targetIdx are already cached, ensure we also have a preview ahead when debug is on.
    if (this.committed.has(currentIdx) && this.committed.has(targetIdx)) {
      if (this.config.includeDebug && this.highestCommitted < targetIdx + 1 && targetIdx < maxIdx) {
        const start = this.highestCommitted + 1;
        this.solveAndCommitWindow(start, Math.min(maxIdx, start + horizonSteps), commitSteps);
      }
      return;
    }

    // Large scrub far from the solved frontier: solve a fresh window starting at `currentIdx`.
    const jumpDistance = Math.abs(currentIdx - this.highestCommitted);
    if (this.highestCommitted < 0 || !this.committed.has(currentIdx - 1) && jumpDistance > horizonSteps * 2) {
      const start = Math.max(0, currentIdx);
      const end = Math.min(maxIdx, start + horizonSteps);
      this.solveAndCommitWindow(start, end, Math.max(commitSteps, targetIdx - start + 1));
      return;
    }

    // Incremental just-ahead-of-time advance from the frontier.
    let guard = 0;
    while (!this.committed.has(targetIdx) && guard++ < 16) {
      const start = this.committed.has(currentIdx)
        ? Math.max(currentIdx + 1, this.highestCommitted + 1)
        : Math.max(0, currentIdx);
      if (start > maxIdx) break;
      const end = Math.min(maxIdx, start + horizonSteps);
      this.solveAndCommitWindow(start, end, commitSteps);
    }

    // In unbounded live sessions, prune committed keyframes well behind the playhead.
    if (!Number.isFinite(this.source.duration)) {
      const cutoff = currentIdx - LIVE_CACHE_HISTORY_KEYFRAMES;
      if (cutoff > 0) {
        for (const key of this.committed.keys()) {
          if (key < cutoff) this.committed.delete(key);
        }
      }
    }
  }

  /**
   * Run Viterbi dynamic programming over `[startIdx .. endIdx]` and commit the first `commitSteps`
   * keyframes, keeping the rest as lookahead preview.
   */
  private solveAndCommitWindow(startIdx: number, endIdx: number, commitSteps: number): void {
    const step = this.config.keyframeStep;
    const count = endIdx - startIdx + 1;
    if (count <= 0) return;

    const prevCommitted = this.committed.get(startIdx - 1) ?? null;

    // 1. Sample frames, extract salience, and generate BSP-valid candidates for each node.
    const frames: CinematicFrame[] = [];
    const saliences: SaliencePoint[][] = [];
    const candidateLists: CameraCandidate[][] = [];
    const teleportedFlags: boolean[] = [];

    for (let i = 0; i < count; i++) {
      const idx = startIdx + i;
      const t = Math.min(idx * step, this.source.duration);
      const frame = this.source.sampleFrame(t);
      frames.push(frame);

      const prevFrame =
        i > 0
          ? frames[i - 1]!
          : prevCommitted
            ? this.source.sampleFrame(prevCommitted.time)
            : null;
      const teleported = prevFrame
        ? dist3(prevFrame.playerOrigin, frame.playerOrigin) > TELEPORT_DIST
        : false;
      teleportedFlags.push(teleported);

      const salience = extractSalience(this.source, this.world, t, this.config.horizonSeconds);
      saliences.push(salience);

      // Look ahead ~1.1s for anticipatory lead-in candidates.
      const leadTime = Math.min(t + 1.1, this.source.duration);
      const futureOrigin =
        leadTime - t > 0.2 ? this.source.sampleFrame(leadTime).playerOrigin : null;

      // Seed static 'hold' candidates from predecessor / previous layer's top vantages.
      const holdOrigins: CinematicVec3[] = [];
      if (i === 0 && prevCommitted && !teleported) {
        holdOrigins.push(prevCommitted.chosen.origin);
      } else if (i > 0 && !teleported) {
        const prevCands = candidateLists[i - 1]!;
        for (let c = 0; c < Math.min(3, prevCands.length); c++) {
          holdOrigins.push(prevCands[c]!.origin);
        }
      }

      const cands = generateCandidates(
        frame,
        futureOrigin,
        salience,
        this.world,
        this.config,
        holdOrigins,
      );
      candidateLists.push(cands);
    }

    // 2. Forward Viterbi pass.
    interface DpNode {
      score: number;
      prevCandIdx: number;
      isCut: boolean;
      shotStartTime: number;
    }

    const dp: DpNode[][] = [];

    for (let i = 0; i < count; i++) {
      const idx = startIdx + i;
      const t = Math.min(idx * step, this.source.duration);
      const cands = candidateLists[i]!;
      const layer: DpNode[] = [];

      if (i === 0) {
        for (let j = 0; j < cands.length; j++) {
          const cand = cands[j]!;
          if (!prevCommitted) {
            layer.push({
              score: cand.score,
              prevCandIdx: -1,
              isCut: false,
              shotStartTime: t,
            });
          } else {
            const shotAge = Math.max(0, t - prevCommitted.shotStartTime);
            const tr = this.scoreTransition(
              prevCommitted.chosen,
              cand,
              step,
              teleportedFlags[0]!,
              shotAge,
            );
            layer.push({
              score: cand.score + tr.score,
              prevCandIdx: -1,
              isCut: tr.isCut,
              shotStartTime: tr.isCut ? t : prevCommitted.shotStartTime,
            });
          }
        }
      } else {
        const prevLayer = dp[i - 1]!;
        const prevCands = candidateLists[i - 1]!;
        const teleported = teleportedFlags[i]!;

        for (let j = 0; j < cands.length; j++) {
          const nextCand = cands[j]!;
          let bestScore = -Infinity;
          let bestPrev = 0;
          let bestIsCut = false;
          let bestShotStart = t;

          for (let p = 0; p < prevCands.length; p++) {
            const prevNode = prevLayer[p]!;
            const prevCand = prevCands[p]!;
            const shotAge = Math.max(0, t - prevNode.shotStartTime);
            const tr = this.scoreTransition(prevCand, nextCand, step, teleported, shotAge);
            const total = prevNode.score + tr.score + nextCand.score;

            if (total > bestScore) {
              bestScore = total;
              bestPrev = p;
              bestIsCut = tr.isCut;
              bestShotStart = tr.isCut ? t : prevNode.shotStartTime;
            }
          }

          layer.push({
            score: bestScore,
            prevCandIdx: bestPrev,
            isCut: bestIsCut,
            shotStartTime: bestShotStart,
          });
        }
      }

      dp.push(layer);
    }

    // 3. Backtrack best path from the end of the horizon.
    const lastLayer = dp[count - 1]!;
    let bestLast = 0;
    for (let j = 1; j < lastLayer.length; j++) {
      if (lastLayer[j]!.score > lastLayer[bestLast]!.score) bestLast = j;
    }

    const chosenIndices = new Array<number>(count);
    const isCutFlags = new Array<boolean>(count);
    const shotStartTimes = new Array<number>(count);

    let cursor = bestLast;
    for (let i = count - 1; i >= 0; i--) {
      const node = dp[i]![cursor]!;
      chosenIndices[i] = cursor;
      isCutFlags[i] = node.isCut;
      shotStartTimes[i] = node.shotStartTime;
      cursor = node.prevCandIdx;
    }

    // 4. Assign shot IDs and commit the leading segment; store the rest as lookahead preview.
    let currentShotId = prevCommitted ? prevCommitted.shotId : this.nextShotId++;
    const actualCommitCount =
      endIdx >= Math.ceil(this.source.duration / step) ? count : Math.min(count, commitSteps);

    const newPreview: SolvedKeyframe[] = [];

    for (let i = 0; i < count; i++) {
      const idx = startIdx + i;
      const t = Math.min(idx * step, this.source.duration);
      if (isCutFlags[i]!) {
        currentShotId = this.nextShotId++;
      }
      const chosenIdx = chosenIndices[i]!;
      const solved: SolvedKeyframe = {
        index: idx,
        time: t,
        chosen: candidateLists[i]![chosenIdx]!,
        chosenIndex: chosenIdx,
        isCut: isCutFlags[i]!,
        shotId: currentShotId,
        shotStartTime: shotStartTimes[i]!,
        salience: saliences[i]!,
        candidates: candidateLists[i]!,
      };

      if (i < actualCommitCount) {
        this.committed.set(idx, solved);
        if (idx > this.highestCommitted) this.highestCommitted = idx;
      } else {
        newPreview.push(solved);
      }
    }

    this.preview = newPreview;
  }

  /** Score transitioning from `prev` to `next` over `dt` seconds, choosing smooth vs. cut. */
  private scoreTransition(
    prev: CameraCandidate,
    next: CameraCandidate,
    dt: number,
    teleported: boolean,
    shotAge: number,
  ): { score: number; isCut: boolean } {
    const dist = dist3(prev.origin, next.origin);
    const speed = dist / Math.max(0.05, dt);
    const dYaw = Math.abs(shortestAngleDelta(prev.yaw, next.yaw));
    const dPitch = Math.abs(next.pitch - prev.pitch);
    const angSpeed = (dYaw + dPitch) / Math.max(0.05, dt);

    // Check whether a continuous (non-cut) dolly move is geometrically unobstructed.
    const canSmooth =
      !teleported &&
      speed <= this.config.maxTrackSpeed &&
      (dist < 4 || this.world.traceFraction(prev.origin, next.origin, this.config.cameraRadius) >= 0.96);

    let smoothScore = -Infinity;
    if (canSmooth) {
      // Static hold gets a subtle stability bonus; moving pays gentle speed & pan cost.
      const holdBonus = dist < 4 ? 0.35 : 0;
      const moveCost = 0.0038 * speed + 0.0055 * angSpeed;
      smoothScore = holdBonus - moveCost;
    }

    if (!this.config.allowCuts) {
      // Even when cuts are disabled, fall back to a high-cost snap if smooth is impossible (e.g. teleport).
      return canSmooth
        ? { score: smoothScore, isCut: false }
        : { score: -8.0, isCut: true };
    }

    // Evaluate a deliberate cinematic cut.
    let cutCost = this.config.cutPenalty;
    if (teleported) {
      cutCost = 0;
    } else if (!prev.playerVisible && next.playerVisible) {
      // Escaping total occlusion is encouraged.
      cutCost *= 0.45;
    } else if (shotAge < this.config.minShotDuration) {
      // Strongly discourage rapid back-to-back cuts.
      const deficit = 1 - shotAge / Math.max(0.1, this.config.minShotDuration);
      cutCost += 4.5 * deficit;
    }

    // Avoid "jump cuts" where the camera teleports only a tiny distance (< 50u) — cuts should feel intentional.
    if (!teleported && dist < 55) {
      cutCost += 2.5;
    }

    const cutScore = -cutCost;

    if (smoothScore >= cutScore) {
      return { score: smoothScore, isCut: false };
    }
    return { score: cutScore, isCut: true };
  }
}

/**
 * Create a `CinematicSource` for live gameplay by kinematically extrapolating
 * player and projectile motion up to 1.0 s into the future (clamped at 1.0 s).
 */
export function createLiveCinematicSource(
  getCurrentFrame: () => CinematicFrame,
  getRecentEvents?: (startTime: number, endTime: number) => readonly CinematicEvent[],
): CinematicSource {
  return {
    duration: Infinity,
    sampleFrame(time: number): CinematicFrame {
      const now = getCurrentFrame();
      const dt = Math.max(0, Math.min(1.0, time - now.time));
      if (dt < 1e-4) {
        return now.time === time ? now : { ...now, time };
      }

      const playerOrigin: CinematicVec3 = {
        x: now.playerOrigin.x + now.playerVelocity.x * dt,
        y: now.playerOrigin.y + now.playerVelocity.y * dt,
        z: now.playerOrigin.z + now.playerVelocity.z * dt * 0.5,
      };
      const eyeOffsetZ = now.playerEye.z - now.playerOrigin.z;
      const entities = now.entities.map((ent) => {
        if (!ent.velocity || ent.kind !== 'projectile') return ent;
        return {
          ...ent,
          origin: {
            x: ent.origin.x + ent.velocity.x * dt,
            y: ent.origin.y + ent.velocity.y * dt,
            z: ent.origin.z + ent.velocity.z * dt,
          },
        };
      });

      return {
        ...now,
        time,
        playerOrigin,
        playerEye: { x: playerOrigin.x, y: playerOrigin.y, z: playerOrigin.z + eyeOffsetZ },
        entities,
      };
    },
    eventsInRange(startTime: number, endTime: number): readonly CinematicEvent[] {
      return getRecentEvents ? getRecentEvents(startTime, endTime) : [];
    },
  };
}
