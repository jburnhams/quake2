import {
  classifyModelKind,
  type CinematicEntity,
  type CinematicEvent,
  type CinematicFrame,
  type CinematicPose,
  type CinematicSource,
} from '@quake2ts/engine';
import type { LineColour, Lines } from '../LabScene';
import type { Vec } from '../orbit';
import { frameIndexAt, viewAt, type DemoTimeline } from './timeline';

const EXPLOSION_TENTS = new Set([5, 6, 7, 8, 17, 18]); // TE_EXPLOSION1/2, TE_ROCKET/GRENADE_EXPLOSION(_WATER)
const IMPACT_TENTS = new Set([0, 2, 3, 12, 13, 14]); // TE_GUNSHOT, TE_BLASTER, TE_RAILTRAIL, SCREEN/SHIELD/BULLET_SPARKS

/** Adapt a decoded `DemoTimeline` to the engine's `CinematicSource` interface. */
export function createDemoCinematicSource(demo: DemoTimeline): CinematicSource {
  // Pre-convert demo visual events once so range queries are O(log N) binary searches.
  const events: CinematicEvent[] = [];
  for (const ev of demo.events) {
    if (ev.kind === 'flash') {
      events.push({
        kind: 'flash',
        time: ev.time,
        entityId: ev.entity,
        monster: ev.monster,
        weapon: ev.weapon,
      });
    } else if (EXPLOSION_TENTS.has(ev.type)) {
      events.push({
        kind: 'explosion',
        time: ev.time,
        origin: ev.pos,
      });
    } else if (IMPACT_TENTS.has(ev.type)) {
      events.push({
        kind: 'impact',
        time: ev.time,
        origin: ev.pos,
        ...(ev.pos2 ? { target: ev.pos2 } : {}),
      });
    }
  }

  return {
    duration: demo.duration,
    sampleFrame(time: number): CinematicFrame {
      const clamped = Math.max(0, Math.min(demo.duration, time));
      const v = viewAt(demo, clamped);
      const frameIdx = frameIndexAt(demo.frames, clamped);
      const currFrame = demo.frames[frameIdx]!;
      const nextFrame = demo.frames[Math.min(frameIdx + 1, demo.frames.length - 1)]!;
      const span = nextFrame.time - currFrame.time;
      const lerp = span > 0 ? Math.max(0, Math.min(1, (clamped - currFrame.time) / span)) : 0;

      const entities: CinematicEntity[] = [];
      for (const [id, ent] of nextFrame.entities) {
        if (id === demo.viewer || !ent.modelindex) continue;
        const prev = currFrame.entities.get(id);
        const blend =
          prev &&
          prev.modelindex === ent.modelindex &&
          Math.hypot(ent.origin.x - prev.origin.x, ent.origin.y - prev.origin.y, ent.origin.z - prev.origin.z) <= 512;
        const origin = blend
          ? {
              x: prev.origin.x + (ent.origin.x - prev.origin.x) * lerp,
              y: prev.origin.y + (ent.origin.y - prev.origin.y) * lerp,
              z: prev.origin.z + (ent.origin.z - prev.origin.z) * lerp,
            }
          : ent.origin;
        const modelName = demo.modelName(ent.modelindex);
        entities.push({
          id,
          origin,
          angles: ent.angles,
          kind: classifyModelKind(modelName),
          modelName,
          frame: ent.frame,
        });
      }

      return {
        time: clamped,
        playerOrigin: v.origin,
        playerEye: v.eye,
        playerAngles: v.angles,
        playerVelocity: nextFrame.player.velocity,
        health: v.health,
        armor: v.armor,
        entities,
      };
    },
    eventsInRange(startTime: number, endTime: number): readonly CinematicEvent[] {
      if (events.length === 0 || endTime < startTime) return [];
      // Binary search first event with time >= startTime.
      let lo = 0;
      let hi = events.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (events[mid]!.time < startTime) lo = mid + 1;
        else hi = mid;
      }
      const out: CinematicEvent[] = [];
      for (let i = lo; i < events.length; i++) {
        const ev = events[i]!;
        if (ev.time > endTime) break;
        out.push(ev);
      }
      return out;
    },
  };
}

const RED_FUTURE: LineColour = { r: 1, g: 0.25, b: 0.22, a: 1 };
const CORAL_THREAT: LineColour = { r: 1, g: 0.55, b: 0.18, a: 0.95 };
const GREEN_DEST: LineColour = { r: 0.3, g: 0.92, b: 0.55, a: 0.85 };
const CYAN_PATH: LineColour = { r: 0.3, g: 0.85, b: 1, a: 0.95 };
const MAGENTA_CUT: LineColour = { r: 1, g: 0.28, b: 0.85, a: 1 };
const CANDIDATE_OK: LineColour = { r: 0.72, g: 0.78, b: 0.86, a: 0.55 };
const CANDIDATE_OCCLUDED: LineColour = { r: 0.55, g: 0.3, b: 0.3, a: 0.35 };
const WHITE_LOOK: LineColour = { r: 1, g: 1, b: 1, a: 0.9 };

function drawSmallBox(lines: Lines, center: Vec, half: number, colour: LineColour): void {
  lines.box(
    { x: center.x - half, y: center.y - half, z: center.z - half },
    { x: center.x + half, y: center.y + half, z: center.z + half },
    colour,
  );
}

/**
 * Draw the cinematic director's debug overlay:
 * - Salience POIs (red = future threat / explosion, coral = active threat, green = destination lead)
 * - Candidate camera positions at the current keyframe
 * - Planned future camera path (cyan) with cut markers (magenta)
 * - Current look-at target (white crosshair)
 */
export function drawCinematicDebug(lines: Lines, pose: CinematicPose, playerOrigin: Vec): void {
  const debug = pose.debug;
  if (!debug) return;

  const playerCenter: Vec = { x: playerOrigin.x, y: playerOrigin.y, z: playerOrigin.z + 18 };

  // 1. Salience POIs + tether lines to player.
  for (const poi of debug.salience) {
    const colour =
      poi.kind === 'future_threat' || poi.kind === 'explosion'
        ? RED_FUTURE
        : poi.kind === 'destination'
          ? GREEN_DEST
          : CORAL_THREAT;
    const size = Math.max(8, Math.min(26, 8 + poi.weight * 7));
    drawSmallBox(lines, poi.origin, size, colour);
    lines.line(playerCenter, poi.origin, colour);
  }

  // 2. Candidate viewpoints at the current keyframe.
  for (let i = 0; i < debug.candidates.length; i++) {
    const cand = debug.candidates[i]!;
    if (i === debug.chosenIndex) continue;
    drawSmallBox(lines, cand.origin, 5, cand.playerVisible ? CANDIDATE_OK : CANDIDATE_OCCLUDED);
  }

  // 3. Planned future camera trajectory + cut markers.
  for (let i = 0; i < debug.plannedPath.length; i++) {
    const wp = debug.plannedPath[i]!;
    if (wp.isCut) {
      drawSmallBox(lines, wp.origin, 10, MAGENTA_CUT);
    } else if (i > 0) {
      lines.line(debug.plannedPath[i - 1]!.origin, wp.origin, CYAN_PATH);
      drawSmallBox(lines, wp.origin, 4, CYAN_PATH);
    }
  }

  // 4. Look-at target crosshair.
  const t = pose.lookAt;
  const r = 10;
  lines.line({ x: t.x - r, y: t.y, z: t.z }, { x: t.x + r, y: t.y, z: t.z }, WHITE_LOOK);
  lines.line({ x: t.x, y: t.y - r, z: t.z }, { x: t.x, y: t.y + r, z: t.z }, WHITE_LOOK);
  lines.line({ x: t.x, y: t.y, z: t.z - r }, { x: t.x, y: t.y, z: t.z + r }, WHITE_LOOK);
}
