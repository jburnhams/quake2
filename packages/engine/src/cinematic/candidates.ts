import type {
  CameraCandidate,
  CandidateKind,
  CinematicConfig,
  CinematicFrame,
  CinematicVec3,
  CinematicWorldQuery,
  SaliencePoint,
} from './types.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function dist3(a: CinematicVec3, b: CinematicVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Quake 2 angles (pitch, yaw) in degrees to look from `eye` toward `target`. */
export function anglesFromLookAt(eye: CinematicVec3, target: CinematicVec3): { yaw: number; pitch: number } {
  const dx = target.x - eye.x;
  const dy = target.y - eye.y;
  const dz = target.z - eye.z;
  const horiz = Math.hypot(dx, dy);
  const yaw = Math.atan2(dy, dx) * RAD2DEG;
  const pitch = Math.max(-85, Math.min(85, Math.atan2(-dz, Math.max(1e-4, horiz)) * RAD2DEG));
  return { yaw, pitch };
}

/**
 * Project a world point into camera NDC (`x, y` in `[-1, 1]` inside frustum).
 * Returns `null` if the point is behind the camera.
 */
export function projectToNdc(
  eye: CinematicVec3,
  yawDeg: number,
  pitchDeg: number,
  fovDeg: number,
  aspect: number,
  point: CinematicVec3,
): { x: number; y: number; depth: number } | null {
  const cp = Math.cos(pitchDeg * DEG2RAD);
  const sp = Math.sin(pitchDeg * DEG2RAD);
  const cy = Math.cos(yawDeg * DEG2RAD);
  const sy = Math.sin(yawDeg * DEG2RAD);

  // Quake camera basis: forward = (cp*cy, cp*sy, -sp), right = (sy, -cy, 0), up = (sp*cy, sp*sy, cp)
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = -sp;
  const rx = sy;
  const ry = -cy;
  const rz = 0;
  const ux = sp * cy;
  const uy = sp * sy;
  const uz = cp;

  const dx = point.x - eye.x;
  const dy = point.y - eye.y;
  const dz = point.z - eye.z;

  const depth = dx * fx + dy * fy + dz * fz;
  if (depth <= 1) return null;

  const right = dx * rx + dy * ry + dz * rz;
  const up = dx * ux + dy * uy + dz * uz;

  // Quake 2 `fov` is horizontal FOV (at 4:3) or vertical in WebGL Camera; treat fovDeg as horizontal FOV.
  const tanHalfH = Math.tan((fovDeg * 0.5) * DEG2RAD);
  const tanHalfV = tanHalfH / Math.max(0.5, aspect);

  return {
    x: right / (depth * tanHalfH),
    y: up / (depth * tanHalfV),
    depth,
  };
}

/** Place a camera along `from -> desired`, stopping safely short of solid geometry. */
function clipCameraPos(
  from: CinematicVec3,
  desired: CinematicVec3,
  world: CinematicWorldQuery,
  radius: number,
): CinematicVec3 {
  const frac = world.traceFraction(from, desired, radius);
  const safe = Math.max(0, frac - 0.04);
  return {
    x: from.x + (desired.x - from.x) * safe,
    y: from.y + (desired.y - from.y) * safe,
    z: from.z + (desired.z - from.z) * safe,
  };
}

/** Compute an optimal look-at point blending the player with visible salient action. */
function computeLookAt(
  eye: CinematicVec3,
  playerCenter: CinematicVec3,
  salience: readonly SaliencePoint[],
  world: CinematicWorldQuery,
  config: CinematicConfig,
): CinematicVec3 {
  let sx = playerCenter.x * 2.4;
  let sy = playerCenter.y * 2.4;
  let sz = playerCenter.z * 2.4;
  let totalW = 2.4;

  const camToPlayerDist = dist3(eye, playerCenter);
  const maxPoiShift = Math.max(40, camToPlayerDist * 0.65);

  for (const poi of salience) {
    if (poi.weight < 0.25) continue;
    const dPlayer = dist3(playerCenter, poi.origin);
    if (dPlayer > 700 || dPlayer < 12) continue;
    if (world.inPVS && !world.inPVS(eye, poi.origin)) continue;
    if (!world.hasLineOfSight(eye, poi.origin)) continue;

    // Limit how far a distant POI can pull the look-at point away from the player.
    const pull = Math.min(1, maxPoiShift / Math.max(1, dPlayer));
    const pulled: CinematicVec3 = {
      x: playerCenter.x + (poi.origin.x - playerCenter.x) * pull,
      y: playerCenter.y + (poi.origin.y - playerCenter.y) * pull,
      z: playerCenter.z + (poi.origin.z - playerCenter.z) * pull,
    };
    const w = Math.min(1.4, poi.weight * 0.75);
    sx += pulled.x * w;
    sy += pulled.y * w;
    sz += pulled.z * w;
    totalW += w;
  }

  const candidateLook: CinematicVec3 = { x: sx / totalW, y: sy / totalW, z: sz / totalW };

  // Verify the player stays inside a comfortable NDC box; if not, blend back toward playerCenter.
  const { yaw, pitch } = anglesFromLookAt(eye, candidateLook);
  const ndc = projectToNdc(eye, yaw, pitch, config.fovDegrees, config.aspectRatio, playerCenter);
  if (!ndc || Math.abs(ndc.x) > 0.55 || Math.abs(ndc.y) > 0.55) {
    return {
      x: playerCenter.x * 0.75 + candidateLook.x * 0.25,
      y: playerCenter.y * 0.75 + candidateLook.y * 0.25,
      z: playerCenter.z * 0.75 + candidateLook.z * 0.25,
    };
  }
  return candidateLook;
}

/** Score a candidate camera position for player visibility, action framing, and composition. */
export function evaluateCandidate(
  origin: CinematicVec3,
  kind: CandidateKind,
  frame: CinematicFrame,
  salience: readonly SaliencePoint[],
  world: CinematicWorldQuery,
  config: CinematicConfig,
): CameraCandidate {
  const playerCenter: CinematicVec3 = {
    x: frame.playerOrigin.x,
    y: frame.playerOrigin.y,
    z: frame.playerOrigin.z + 18,
  };

  const lookAt = computeLookAt(origin, playerCenter, salience, world, config);
  const { yaw, pitch } = anglesFromLookAt(origin, lookAt);

  const dist = dist3(origin, playerCenter);
  const pvsOk = !world.inPVS || world.inPVS(origin, playerCenter);
  const losPlayer =
    pvsOk &&
    (world.hasLineOfSight(origin, playerCenter) || world.hasLineOfSight(origin, frame.playerEye));

  let score = 0;

  // 1. Player visibility (highest priority).
  if (losPlayer) {
    score += 4.5;
  } else if (pvsOk) {
    score -= 6.0;
  } else {
    score -= 10.0;
  }

  // 2. Distance comfort band.
  if (dist < 42) {
    score -= 3.5 * (1 - dist / 42);
  } else if (dist < config.idealDistanceMin) {
    const t = (dist - 42) / Math.max(1, config.idealDistanceMin - 42);
    score += 1.2 * t;
  } else if (dist <= config.idealDistanceMax) {
    score += 1.5;
  } else {
    const over = (dist - config.idealDistanceMax) / 220;
    score += Math.max(-2.5, 1.5 - over * 1.4);
  }

  // 3. Player framing in NDC.
  const playerNdc = projectToNdc(origin, yaw, pitch, config.fovDegrees, config.aspectRatio, playerCenter);
  if (!playerNdc) {
    score -= 5.0;
  } else {
    const radial = Math.hypot(playerNdc.x, playerNdc.y);
    if (Math.abs(playerNdc.x) <= 0.65 && Math.abs(playerNdc.y) <= 0.65) {
      // Slight preference for rule-of-thirds / central framing.
      score += 1.2 - 0.5 * radial;
    } else if (Math.abs(playerNdc.x) <= 0.95 && Math.abs(playerNdc.y) <= 0.95) {
      score -= 1.0;
    } else {
      score -= 4.0;
    }
  }

  // 4. Action / POI coverage & horizontal separation from the player.
  let visiblePoiCount = 0;
  for (const poi of salience) {
    if (world.inPVS && !world.inPVS(origin, poi.origin)) continue;
    const ndc = projectToNdc(origin, yaw, pitch, config.fovDegrees, config.aspectRatio, poi.origin);
    if (!ndc || Math.abs(ndc.x) > 0.92 || Math.abs(ndc.y) > 0.88) continue;
    if (!world.hasLineOfSight(origin, poi.origin)) continue;

    visiblePoiCount++;
    const inSafe = Math.abs(ndc.x) <= 0.75 && Math.abs(ndc.y) <= 0.75 ? 1.0 : 0.55;
    // Reward horizontal separation so player and threat don't overlap in silhouette.
    const sep = playerNdc ? Math.min(1, Math.abs(ndc.x - playerNdc.x) / 0.35) : 0.5;
    score += poi.weight * inSafe * (0.65 + 0.55 * sep);
  }

  // 5. Composition: gentle downward angle feels cinematic; avoid extreme pitch.
  if (pitch >= 6 && pitch <= 30) {
    score += 0.45;
  } else if (Math.abs(pitch) > 52) {
    score -= (Math.abs(pitch) - 52) * 0.08;
  }

  // Slight bonus for seeing the player's front or side rather than dead-center back,
  // especially during lead-in or two-shot angles.
  const playerYawRad = frame.playerAngles.y * DEG2RAD;
  const pFwdX = Math.cos(playerYawRad);
  const pFwdY = Math.sin(playerYawRad);
  const toCamX = (origin.x - playerCenter.x) / Math.max(1, dist);
  const toCamY = (origin.y - playerCenter.y) / Math.max(1, dist);
  const frontness = pFwdX * toCamX + pFwdY * toCamY; // +1 in front, -1 behind
  if (frontness > -0.3) {
    score += 0.35 * (frontness + 0.3);
  }

  // Small headroom clearance check so camera doesn't scrape ceilings.
  const headroom = world.traceFraction(
    origin,
    { x: origin.x, y: origin.y, z: origin.z + 20 },
    config.cameraRadius,
  );
  if (headroom < 0.4) score -= 0.4;

  return {
    origin,
    lookAt,
    yaw,
    pitch,
    kind,
    score,
    playerVisible: losPlayer,
    visiblePoiCount,
  };
}

/**
 * Generate a diverse set of BSP-valid candidate camera viewpoints for a single keyframe.
 */
export function generateCandidates(
  frame: CinematicFrame,
  futurePlayerOrigin: CinematicVec3 | null,
  salience: readonly SaliencePoint[],
  world: CinematicWorldQuery,
  config: CinematicConfig,
  holdOrigins: readonly CinematicVec3[] = [],
): CameraCandidate[] {
  const playerCenter: CinematicVec3 = {
    x: frame.playerOrigin.x,
    y: frame.playerOrigin.y,
    z: frame.playerOrigin.z + 18,
  };

  // Base heading: use horizontal velocity if moving, else player yaw.
  const speed = Math.hypot(frame.playerVelocity.x, frame.playerVelocity.y);
  const baseYaw =
    speed > 35
      ? Math.atan2(frame.playerVelocity.y, frame.playerVelocity.x)
      : frame.playerAngles.y * DEG2RAD;

  const rawPoints: { origin: CinematicVec3; kind: CandidateKind }[] = [];
  const radius = config.cameraRadius;

  // 1. Hold static camera candidates (from previous shot/vantage) so a good room angle stays steady.
  for (const held of holdOrigins) {
    if (dist3(held, playerCenter) <= 680) {
      rawPoints.push({ origin: held, kind: 'hold' });
    }
  }

  // 2. Chase & 3/4 tracking ring around the player.
  const trackingSpecs: readonly { angleOffsetDeg: number; dist: number; z: number; kind: CandidateKind }[] = [
    { angleOffsetDeg: 180, dist: 140, z: 42, kind: 'chase' },
    { angleOffsetDeg: 145, dist: 155, z: 48, kind: 'three_quarter' },
    { angleOffsetDeg: -145, dist: 155, z: 48, kind: 'three_quarter' },
    { angleOffsetDeg: 110, dist: 185, z: 54, kind: 'three_quarter' },
    { angleOffsetDeg: -110, dist: 185, z: 54, kind: 'three_quarter' },
    { angleOffsetDeg: 155, dist: 225, z: 68, kind: 'three_quarter' },
    { angleOffsetDeg: -155, dist: 225, z: 68, kind: 'three_quarter' },
  ];
  for (const spec of trackingSpecs) {
    const a = baseYaw + spec.angleOffsetDeg * DEG2RAD;
    const desired: CinematicVec3 = {
      x: playerCenter.x + Math.cos(a) * spec.dist,
      y: playerCenter.y + Math.sin(a) * spec.dist,
      z: playerCenter.z + spec.z,
    };
    rawPoints.push({ origin: clipCameraPos(playerCenter, desired, world, radius), kind: spec.kind });
  }

  // 3. Two-shot action framing perpendicular to (player -> top combat/threat POI).
  const topThreat = salience.find(
    (s) => s.kind !== 'destination' && dist3(playerCenter, s.origin) > 40,
  );
  if (topThreat) {
    const dx = topThreat.origin.x - playerCenter.x;
    const dy = topThreat.origin.y - playerCenter.y;
    const d = Math.hypot(dx, dy);
    if (d > 1) {
      const ux = dx / d;
      const uy = dy / d;
      // Mid-anchor biased toward player so player stays prominent.
      const anchor: CinematicVec3 = {
        x: playerCenter.x + dx * 0.25,
        y: playerCenter.y + dy * 0.25,
        z: playerCenter.z + 24,
      };
      const perpDist = Math.min(230, Math.max(125, d * 0.55));
      for (const sign of [-1, 1]) {
        // Perpendicular + slightly behind player for over-the-shoulder two-shot.
        const px = -uy * sign;
        const py = ux * sign;
        const desired1: CinematicVec3 = {
          x: anchor.x + px * perpDist - ux * 55,
          y: anchor.y + py * perpDist - uy * 55,
          z: anchor.z + 44,
        };
        rawPoints.push({ origin: clipCameraPos(playerCenter, desired1, world, radius), kind: 'two_shot' });
      }
    }
  }

  // 4. Anticipatory lead-in along the player's future trajectory (watching them approach/round a corner).
  if (futurePlayerOrigin) {
    const moveDist = dist3(frame.playerOrigin, futurePlayerOrigin);
    if (moveDist > 64 && moveDist < 512) {
      const dx = futurePlayerOrigin.x - frame.playerOrigin.x;
      const dy = futurePlayerOrigin.y - frame.playerOrigin.y;
      const h = Math.max(1, Math.hypot(dx, dy));
      const px = -dy / h;
      const py = dx / h;
      const futureCenter: CinematicVec3 = {
        x: futurePlayerOrigin.x,
        y: futurePlayerOrigin.y,
        z: futurePlayerOrigin.z + 24,
      };
      for (const sign of [-1, 1]) {
        const desired: CinematicVec3 = {
          x: futureCenter.x + px * sign * 85 + (dx / h) * 45,
          y: futureCenter.y + py * sign * 85 + (dy / h) * 45,
          z: futureCenter.z + 48,
        };
        // Trace from futureCenter so the camera is guaranteed inside the destination room.
        rawPoints.push({ origin: clipCameraPos(futureCenter, desired, world, radius), kind: 'lead_in' });
      }
    }
  }

  // 5. High room/corner vantages ("director cam" perches).
  for (let i = 0; i < 6; i++) {
    const a = baseYaw + (i * Math.PI) / 3 + 0.35;
    const desired: CinematicVec3 = {
      x: playerCenter.x + Math.cos(a) * 290,
      y: playerCenter.y + Math.sin(a) * 290,
      z: playerCenter.z + 115,
    };
    const pos = clipCameraPos(playerCenter, desired, world, radius);
    if (dist3(pos, playerCenter) >= 80) {
      rawPoints.push({ origin: pos, kind: 'vantage' });
    }
  }

  // Deduplicate nearby positions (keeping static 'hold' candidates first).
  const deduped: { origin: CinematicVec3; kind: CandidateKind }[] = [];
  for (const pt of rawPoints) {
    if (pt.kind !== 'hold' && deduped.some((d) => dist3(d.origin, pt.origin) < 26)) continue;
    deduped.push(pt);
  }

  const evaluated = deduped.map((pt) =>
    evaluateCandidate(pt.origin, pt.kind, frame, salience, world, config),
  );

  // Always keep a safe fallback if somehow empty.
  if (evaluated.length === 0) {
    const fallback = clipCameraPos(
      playerCenter,
      {
        x: playerCenter.x - Math.cos(baseYaw) * 110,
        y: playerCenter.y - Math.sin(baseYaw) * 110,
        z: playerCenter.z + 32,
      },
      world,
      radius,
    );
    evaluated.push(evaluateCandidate(fallback, 'chase', frame, salience, world, config));
  }

  // Keep top candidates (plus always preserve any 'hold' candidate so smooth/static continuity is available).
  evaluated.sort((a, b) => b.score - a.score);
  const maxKeep = 20;
  const kept: CameraCandidate[] = [];
  for (const c of evaluated) {
    if (kept.length < maxKeep || c.kind === 'hold') kept.push(c);
  }
  return kept;
}
