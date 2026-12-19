import {
  type CollisionModel,
  type Vec3,
  MASK_SOLID,
  inPVS,
  traceBox,
} from '@quake2ts/shared';

/** Plain 3D vector compatible with `Vec3`, `MutableVec3`, and `{ x, y, z }` literals. */
export interface CinematicVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** High-level classification of an entity for cinematic framing and salience. */
export type CinematicEntityKind =
  | 'monster'
  | 'player'
  | 'projectile'
  | 'door'
  | 'item'
  | 'other';

/** Entity snapshot at a single moment in time. */
export interface CinematicEntity {
  readonly id: number;
  readonly origin: CinematicVec3;
  readonly angles?: CinematicVec3;
  readonly velocity?: CinematicVec3;
  readonly kind: CinematicEntityKind;
  readonly modelName?: string;
  readonly frame?: number;
}

/** Discrete action event (muzzle flash, explosion, impact, damage, teleport). */
export type CinematicEvent =
  | {
      readonly kind: 'flash';
      readonly time: number;
      readonly entityId: number;
      readonly origin?: CinematicVec3;
      readonly monster: boolean;
      readonly weapon?: number;
    }
  | {
      readonly kind: 'explosion';
      readonly time: number;
      readonly origin: CinematicVec3;
      readonly radius?: number;
    }
  | {
      readonly kind: 'impact';
      readonly time: number;
      readonly origin: CinematicVec3;
      readonly target?: CinematicVec3;
    }
  | {
      readonly kind: 'damage';
      readonly time: number;
      readonly amount: number;
      readonly origin?: CinematicVec3;
    }
  | {
      readonly kind: 'teleport';
      readonly time: number;
      readonly origin: CinematicVec3;
    };

/** World & player snapshot at one timestamp. */
export interface CinematicFrame {
  readonly time: number;
  readonly playerOrigin: CinematicVec3;
  readonly playerEye: CinematicVec3;
  /** Quake angles in degrees: x = pitch (positive down), y = yaw, z = roll. */
  readonly playerAngles: CinematicVec3;
  readonly playerVelocity: CinematicVec3;
  readonly health: number;
  readonly armor: number;
  readonly entities: readonly CinematicEntity[];
}

/**
 * Data source for the cinematic director.
 *
 * Works identically for demo playback (full future lookahead over `[t, t + H]`)
 * and live play (short kinematic extrapolation or zero lookahead).
 */
export interface CinematicSource {
  /** Total duration in seconds (`Infinity` for live play). */
  readonly duration: number;
  /** Sample the world state at `time` seconds. */
  sampleFrame(time: number): CinematicFrame;
  /** Return discrete action events with `startTime <= event.time <= endTime`. */
  eventsInRange(startTime: number, endTime: number): readonly CinematicEvent[];
}

/** Geometry & visibility queries against the level's BSP collision model. */
export interface CinematicWorldQuery {
  /**
   * Sweep a small camera box of half-extent `radius` from `from` to `to`.
   * Returns fraction `0..1` before hitting solid world geometry.
   */
  traceFraction(from: CinematicVec3, to: CinematicVec3, radius?: number): number;
  /** True if there is an unobstructed line of sight between `from` and `to`. */
  hasLineOfSight(from: CinematicVec3, to: CinematicVec3): boolean;
  /** Optional fast BSP PVS check between two world points. */
  inPVS?(a: CinematicVec3, b: CinematicVec3): boolean;
}

/** A weighted point of interest extracted from current and future frames/events. */
export interface SaliencePoint {
  readonly id: string;
  readonly origin: CinematicVec3;
  readonly weight: number;
  readonly kind:
    | 'threat'
    | 'projectile'
    | 'explosion'
    | 'combat'
    | 'future_threat'
    | 'destination'
    | 'world';
  /** Seconds ahead of the current timestamp (`0` for present, `> 0` for anticipated future). */
  readonly timeDelta: number;
}

/** Strategy that generated a candidate camera viewpoint. */
export type CandidateKind =
  | 'chase'
  | 'three_quarter'
  | 'two_shot'
  | 'lead_in'
  | 'vantage'
  | 'hold';

/** A candidate camera pose at a single keyframe. */
export interface CameraCandidate {
  readonly origin: CinematicVec3;
  readonly lookAt: CinematicVec3;
  readonly yaw: number;
  readonly pitch: number;
  readonly kind: CandidateKind;
  /** Unary desirability score (higher is better). */
  readonly score: number;
  readonly playerVisible: boolean;
  readonly visiblePoiCount: number;
}

/** Planned future waypoint for debug visualization. */
export interface CinematicPathPoint {
  readonly time: number;
  readonly origin: CinematicVec3;
  readonly lookAt: CinematicVec3;
  readonly isCut: boolean;
  readonly kind: CandidateKind;
}

/** Optional debug snapshot for visualizing the optimizer's decisions in 3D. */
export interface CinematicDebugFrame {
  readonly salience: readonly SaliencePoint[];
  readonly candidates: readonly CameraCandidate[];
  readonly plannedPath: readonly CinematicPathPoint[];
  readonly chosenIndex: number;
  readonly shotId: number;
  readonly shotAge: number;
}

/** Evaluated cinematic camera pose at an arbitrary playback timestamp. */
export interface CinematicPose {
  readonly time: number;
  readonly origin: CinematicVec3;
  readonly yaw: number;
  readonly pitch: number;
  readonly lookAt: CinematicVec3;
  readonly shotId: number;
  readonly isCut: boolean;
  readonly kind: CandidateKind;
  readonly debug?: CinematicDebugFrame;
}

/** Tuning parameters for the receding-horizon cinematic director. */
export interface CinematicConfig {
  /** Lookahead window in seconds (e.g. 4.0 for demos, 0.6 for live play). */
  readonly horizonSeconds: number;
  /** Spacing between optimization keyframes in seconds (e.g. 0.25 s = 4 Hz). */
  readonly keyframeStep: number;
  /** How many seconds of each solved horizon to commit before sliding the window. */
  readonly commitStep: number;
  /** Minimum time (seconds) to hold a shot before cutting, unless forced by teleport/occlusion. */
  readonly minShotDuration: number;
  /** Penalty for making a cinematic cut instead of a smooth camera move. */
  readonly cutPenalty: number;
  /** Horizontal/vertical FOV assumption in degrees (matches Quake 2's 90° default). */
  readonly fovDegrees: number;
  /** Viewport aspect ratio (width / height) used for NDC framing scores. */
  readonly aspectRatio: number;
  /** Half-extent of the camera collision box in world units. */
  readonly cameraRadius: number;
  /** Preferred minimum distance from camera to player (world units). */
  readonly idealDistanceMin: number;
  /** Preferred maximum distance from camera to player (world units). */
  readonly idealDistanceMax: number;
  /** Max smooth dolly speed (units/s); faster transitions require a cut. */
  readonly maxTrackSpeed: number;
  /** Whether deliberate cinematic cuts are allowed. */
  readonly allowCuts: boolean;
  /** Whether to populate `pose.debug` with salience POIs, candidates, and future path. */
  readonly includeDebug: boolean;
}

export const DEFAULT_CINEMATIC_CONFIG: CinematicConfig = {
  horizonSeconds: 4.0,
  keyframeStep: 0.25,
  commitStep: 1.0,
  minShotDuration: 1.75,
  cutPenalty: 2.2,
  fovDegrees: 90,
  aspectRatio: 16 / 9,
  cameraRadius: 6,
  idealDistanceMin: 95,
  idealDistanceMax: 240,
  maxTrackSpeed: 720,
  allowCuts: true,
  includeDebug: false,
};

/** Preset tuned for live gameplay where future frames must be extrapolated. */
export const LIVE_CINEMATIC_CONFIG: CinematicConfig = {
  ...DEFAULT_CINEMATIC_CONFIG,
  horizonSeconds: 0.6,
  keyframeStep: 0.2,
  commitStep: 0.2,
  minShotDuration: 2.0,
  cutPenalty: 3.0,
};

const ZERO_VEC: Vec3 = { x: 0, y: 0, z: 0 };
const toVec3 = (v: CinematicVec3): Vec3 => ({ x: v.x, y: v.y, z: v.z });

/**
 * Create a `CinematicWorldQuery` backed by a Quake 2 BSP `CollisionModel`.
 */
export function createBspWorldQuery(model: CollisionModel): CinematicWorldQuery {
  return {
    traceFraction(from: CinematicVec3, to: CinematicVec3, radius = 6): number {
      const mins: Vec3 = { x: -radius, y: -radius, z: -radius };
      const maxs: Vec3 = { x: radius, y: radius, z: radius };
      const res = traceBox({
        model,
        start: toVec3(from),
        end: toVec3(to),
        mins,
        maxs,
        contentMask: MASK_SOLID,
      });
      if (res.startsolid || res.allsolid) return 0;
      return res.fraction;
    },
    hasLineOfSight(from: CinematicVec3, to: CinematicVec3): boolean {
      const res = traceBox({
        model,
        start: toVec3(from),
        end: toVec3(to),
        mins: ZERO_VEC,
        maxs: ZERO_VEC,
        contentMask: MASK_SOLID,
      });
      return !res.startsolid && res.fraction >= 0.99;
    },
    inPVS(a: CinematicVec3, b: CinematicVec3): boolean {
      return inPVS(toVec3(a), toVec3(b), model);
    },
  };
}
