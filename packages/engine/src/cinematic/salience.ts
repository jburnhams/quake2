import type {
  CinematicEntity,
  CinematicEntityKind,
  CinematicFrame,
  CinematicSource,
  CinematicVec3,
  CinematicWorldQuery,
  SaliencePoint,
} from './types.js';

const DEG2RAD = Math.PI / 180;
const TELEPORT_DIST = 256;

/** Classify a Quake 2 model path into a cinematic entity category. */
export function classifyModelKind(modelName: string | undefined): CinematicEntityKind {
  if (!modelName) return 'other';
  if (modelName.startsWith('*')) return 'door';
  const lower = modelName.toLowerCase();
  if (lower.includes('models/monsters/')) return 'monster';
  if (lower.startsWith('players/')) return 'player';
  if (
    lower.includes('rocket') ||
    lower.includes('grenade') ||
    lower.includes('laser') ||
    lower.includes('bfg') ||
    lower.includes('flash') ||
    lower.includes('r_explode') ||
    lower.includes('s_explod')
  ) {
    return 'projectile';
  }
  if (lower.includes('models/items/') || lower.includes('models/weapons/g_')) return 'item';
  return 'other';
}

function dist3(a: CinematicVec3, b: CinematicVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function forwardFromAngles(angles: CinematicVec3): CinematicVec3 {
  const cp = Math.cos(angles.x * DEG2RAD);
  return {
    x: cp * Math.cos(angles.y * DEG2RAD),
    y: cp * Math.sin(angles.y * DEG2RAD),
    z: -Math.sin(angles.x * DEG2RAD),
  };
}

function dot3(a: CinematicVec3, b: CinematicVec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Extract weighted points of interest at `time` using both current state and
 * a lookahead window `[time, time + lookaheadSeconds]`.
 */
export function extractSalience(
  source: CinematicSource,
  world: CinematicWorldQuery,
  time: number,
  lookaheadSeconds: number,
  maxPoints = 8,
): SaliencePoint[] {
  const frame0 = source.sampleFrame(time);
  const playerCenter: CinematicVec3 = {
    x: frame0.playerOrigin.x,
    y: frame0.playerOrigin.y,
    z: frame0.playerOrigin.z + 18,
  };
  const aimDir = forwardFromAngles(frame0.playerAngles);
  const raw: SaliencePoint[] = [];

  const horizon = Math.max(0, Math.min(lookaheadSeconds, Math.max(0, source.duration - time)));

  // Sample a handful of future frames to detect upcoming damage, movement destination, and ambushes.
  const futureOffsets = horizon > 0.15 ? [0.4, 0.9, 1.5, 2.2].filter((d) => d <= horizon) : [];
  const futureFrames: { dt: number; frame: CinematicFrame }[] = futureOffsets.map((dt) => ({
    dt,
    frame: source.sampleFrame(time + dt),
  }));

  // 1. Detect upcoming damage (health + armor drop) within the lookahead window.
  let soonestDamageDt = Infinity;
  let maxDamageDrop = 0;
  let prevVital = frame0.health + frame0.armor;
  for (const { dt, frame } of futureFrames) {
    const vital = frame.health + frame.armor;
    const drop = prevVital - vital;
    if (drop > 0) {
      soonestDamageDt = Math.min(soonestDamageDt, dt);
      maxDamageDrop = Math.max(maxDamageDrop, drop);
    }
    prevVital = Math.min(prevVital, vital);
  }

  // 2. Scan discrete events around the playhead (slightly past for lingering explosions, and future for anticipation).
  const events = source.eventsInRange(Math.max(0, time - 0.45), time + Math.min(horizon, 2.2));
  const entityMap0 = new Map<number, CinematicEntity>();
  for (const ent of frame0.entities) entityMap0.set(ent.id, ent);

  let playerFiredRecently = false;
  for (const ev of events) {
    const dt = ev.time - time;
    // Future events get anticipated with a gentle decay; past events decay faster.
    const timeWeight = dt >= 0 ? Math.exp(-dt * 0.75) : Math.exp(dt * 3.0);

    if (ev.kind === 'explosion') {
      const d = dist3(playerCenter, ev.origin);
      if (d < 900) {
        const distWeight = 1 / (1 + d / 300);
        const anticipationBoost = dt > 0 && soonestDamageDt < Infinity ? 1.5 : 1.0;
        raw.push({
          id: `exp:${Math.round(ev.time * 10)}:${Math.round(ev.origin.x)}`,
          origin: ev.origin,
          weight: 2.2 * timeWeight * distWeight * anticipationBoost,
          kind: 'explosion',
          timeDelta: Math.max(0, dt),
        });
      }
    } else if (ev.kind === 'flash') {
      if (!ev.monster) {
        if (Math.abs(dt) < 0.35) playerFiredRecently = true;
      } else {
        const ent = entityMap0.get(ev.entityId);
        const origin = ev.origin ?? ent?.origin;
        if (origin) {
          const d = dist3(playerCenter, origin);
          if (d < 1000) {
            const distWeight = 1 / (1 + d / 320);
            const damageBoost = soonestDamageDt < Infinity ? 1.6 : 1.0;
            raw.push({
              id: `mflash:${ev.entityId}`,
              origin: { x: origin.x, y: origin.y, z: origin.z + 18 },
              weight: 1.9 * timeWeight * distWeight * damageBoost,
              kind: dt > 0.1 ? 'future_threat' : 'threat',
              timeDelta: Math.max(0, dt),
            });
          }
        }
      }
    } else if (ev.kind === 'impact') {
      const d = dist3(playerCenter, ev.origin);
      if (d < 750) {
        const distWeight = 1 / (1 + d / 260);
        raw.push({
          id: `imp:${Math.round(ev.time * 10)}:${Math.round(ev.origin.x)}`,
          origin: ev.origin,
          weight: 0.9 * timeWeight * distWeight,
          kind: 'combat',
          timeDelta: Math.max(0, dt),
        });
      }
    } else if (ev.kind === 'damage') {
      if (dt >= 0) {
        soonestDamageDt = Math.min(soonestDamageDt, dt);
        maxDamageDrop = Math.max(maxDamageDrop, ev.amount);
      }
      if (ev.origin) {
        raw.push({
          id: `dmg:${Math.round(ev.time * 10)}`,
          origin: ev.origin,
          weight: 2.0 * timeWeight,
          kind: dt > 0.05 ? 'future_threat' : 'threat',
          timeDelta: Math.max(0, dt),
        });
      }
    }
  }

  // 3. Evaluate current entities (monsters, enemy players, projectiles).
  for (const ent of frame0.entities) {
    if (ent.kind !== 'monster' && ent.kind !== 'projectile' && ent.kind !== 'player') continue;
    const d = dist3(playerCenter, ent.origin);
    if (d > 900 || d < 8) continue;

    if (world.inPVS && !world.inPVS(playerCenter, ent.origin)) continue;

    const toEnt = {
      x: (ent.origin.x - playerCenter.x) / d,
      y: (ent.origin.y - playerCenter.y) / d,
      z: (ent.origin.z - playerCenter.z) / d,
    };
    const aimAlign = Math.max(0, dot3(aimDir, toEnt));
    const distWeight = 1 / (1 + d / 280);

    if (ent.kind === 'projectile') {
      const threatBoost = soonestDamageDt < Infinity ? 1.5 : 1.0;
      raw.push({
        id: `proj:${ent.id}`,
        origin: ent.origin,
        weight: 1.8 * distWeight * threatBoost,
        kind: 'projectile',
        timeDelta: 0,
      });
    } else {
      // Monster or other player.
      const hasLos = world.hasLineOfSight(playerCenter, {
        x: ent.origin.x,
        y: ent.origin.y,
        z: ent.origin.z + 18,
      });
      if (!hasLos && d > 360) continue;

      const losScale = hasLos ? 1.0 : 0.45;
      const aimBoost = playerFiredRecently && aimAlign > 0.75 ? 1.6 : 1 + 0.5 * aimAlign;
      const damageBoost = soonestDamageDt < Infinity && maxDamageDrop > 0 && hasLos ? 1.45 : 1.0;

      raw.push({
        id: `ent:${ent.id}`,
        origin: { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 18 },
        weight: 1.25 * distWeight * losScale * aimBoost * damageBoost,
        kind: 'threat',
        timeDelta: 0,
      });
    }
  }

  // 4. Look ahead for monsters/projectiles that are about to appear around the next corner.
  if (futureFrames.length > 0) {
    const seenNow = new Set(frame0.entities.map((e) => e.id));
    for (const { dt, frame } of futureFrames) {
      if (dt > 1.6) continue;
      if (dist3(frame0.playerOrigin, frame.playerOrigin) > TELEPORT_DIST * dt * 2.5) break;
      const futurePlayer: CinematicVec3 = {
        x: frame.playerOrigin.x,
        y: frame.playerOrigin.y,
        z: frame.playerOrigin.z + 18,
      };
      for (const ent of frame.entities) {
        if (seenNow.has(ent.id)) continue;
        if (ent.kind !== 'monster' && ent.kind !== 'projectile') continue;
        const d = dist3(futurePlayer, ent.origin);
        if (d > 550) continue;
        seenNow.add(ent.id);
        const distWeight = 1 / (1 + d / 260);
        const timeWeight = Math.exp(-dt * 0.9);
        const damageBoost = soonestDamageDt <= dt + 0.5 ? 1.6 : 1.0;
        raw.push({
          id: `fut:${ent.id}`,
          origin: { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 18 },
          weight: 1.15 * distWeight * timeWeight * damageBoost,
          kind: 'future_threat',
          timeDelta: dt,
        });
      }
    }
  }

  // 5. Mild destination lead point along the player's future path (so camera leads motion).
  const leadSample = futureFrames.find((f) => f.dt >= 0.8 && f.dt <= 1.2) ?? futureFrames[0];
  if (leadSample) {
    const moveDist = dist3(frame0.playerOrigin, leadSample.frame.playerOrigin);
    if (moveDist > 48 && moveDist < TELEPORT_DIST * 2.5) {
      raw.push({
        id: 'dest:lead',
        origin: {
          x: leadSample.frame.playerOrigin.x,
          y: leadSample.frame.playerOrigin.y,
          z: leadSample.frame.playerOrigin.z + 18,
        },
        weight: 0.55,
        kind: 'destination',
        timeDelta: leadSample.dt,
      });
    }
  } else {
    // Live / zero-lookahead fallback: extrapolate velocity 0.6s ahead.
    const speed = Math.hypot(frame0.playerVelocity.x, frame0.playerVelocity.y);
    if (speed > 40) {
      raw.push({
        id: 'dest:vel',
        origin: {
          x: playerCenter.x + frame0.playerVelocity.x * 0.6,
          y: playerCenter.y + frame0.playerVelocity.y * 0.6,
          z: playerCenter.z + frame0.playerVelocity.z * 0.3,
        },
        weight: 0.45,
        kind: 'destination',
        timeDelta: 0.6,
      });
    }
  }

  // 6. Merge nearby POIs (within 48u) keeping the higher-weight representative.
  raw.sort((a, b) => b.weight - a.weight);
  const merged: SaliencePoint[] = [];
  for (const pt of raw) {
    const existing = merged.find((m) => dist3(m.origin, pt.origin) < 48);
    if (existing) {
      // Slightly boost existing weight if corroborated by multiple signals.
      const idx = merged.indexOf(existing);
      merged[idx] = { ...existing, weight: existing.weight + pt.weight * 0.25 };
    } else {
      merged.push(pt);
    }
    if (merged.length >= maxPoints) break;
  }

  merged.sort((a, b) => b.weight - a.weight);
  return merged;
}
