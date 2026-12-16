/**
 * The player move of the 3.20/3.21 ruleset: ClientThink's call to Pmove (p_client.c), run through the
 * exact port of qcommon/pmove.c (`Original.pmove` in @quake2ts/shared, held to the C by
 * oracle/tests/pmove321.oracle.test.ts) instead of the rerelease's p_move.cpp with 3.21 switches
 * (runPmove with `classic321`), which drifted by a unit of 1/8 on the speedrun-style random play
 * the 3.21 fuzzer (oracle/tests/fuzz321.oracle.test.ts) throws at it.
 *
 * What crosses the wire is what the C moves on: origin and velocity in eighths of a unit (shorts,
 * cut toward zero from the entity's floats), the usercmd's angles and the delta_angles in 16-bit
 * angle units. pm_type is 3.21's five values, not the rerelease's seven (noclip is a spectator).
 * Returns what runPmove returns, so the caller does not change.
 */
import { Original, PmType, type PmoveImports, type PmoveState, type Vec3 } from '@quake2ts/shared';

const f = Math.fround;
const short = (x: number) => (x << 16) >> 16;
/** ANGLE2SHORT, then the cast to a short the usercmd and pmove_state hold. */
const angle2short = (deg: number) => short(Math.trunc(f(f(deg * 65536) / 360)) & 65535);

/** The rerelease's pm_type to 3.21's (NoClip is MOVETYPE_NOCLIP's PM_SPECTATOR there). */
function classicType(t: PmType): number {
  switch (t) {
    case PmType.NoClip:
    case PmType.Spectator:
      return Original.PM_SPECTATOR;
    case PmType.Dead:
      return Original.PM_DEAD;
    case PmType.Gib:
      return Original.PM_GIB;
    case PmType.Freeze:
      return Original.PM_FREEZE;
    default:
      return Original.PM_NORMAL;
  }
}

/** pmove_state_t as a string, for ClientThink's "did anything change since the last move" memcmp. */
export function pmoveKey321(s: Original.PmoveState): string {
  return JSON.stringify([s.pm_type, s.origin, s.velocity, s.pm_flags, s.pm_time, s.gravity, s.delta_angles]);
}

/**
 * `(short)(x)` as the C stores pmove_state_t's origin and velocity: the float truncates to an int
 * and the low 16 bits are kept (x86), so a trigger_push's 7220 u/s (57760 in eighths) wraps to
 * -972 u/s and the player is pushed into the floor, as in id's game.
 */
function wrap16(x: number): number {
  return (Math.trunc(f(x)) << 16) >> 16;
}

/** What the player's last pmove left (client.old_pmove), to tell ClientThink the state is unchanged. */
export function pmoveStateOf(state: PmoveState): Original.PmoveState {
  return {
    pm_type: classicType(state.pmType),
    origin: [wrap16(state.origin.x * 8), wrap16(state.origin.y * 8), wrap16(state.origin.z * 8)],
    velocity: [wrap16(state.velocity.x * 8), wrap16(state.velocity.y * 8), wrap16(state.velocity.z * 8)],
    pm_flags: state.pmFlags & 255,
    pm_time: (state.pmTime ?? 0) & 255,
    gravity: state.gravity,
    delta_angles: [angle2short(state.delta_angles.x), angle2short(state.delta_angles.y), angle2short(state.delta_angles.z)],
  };
}

/** Pmove(&pm) for one usercmd. `state.snapInitial` is pm.snapinitial; `wasGround` is whether ent->groundentity was set before the move. */
export function classicPmove(state: PmoveState, imports: PmoveImports, world: unknown, wasGround: boolean): PmoveState {
  const s = pmoveStateOf(state);
  const cmd: Original.UserCmd = {
    msec: state.cmd.msec ?? 0,
    buttons: state.cmd.buttons,
    angles: [angle2short(state.cmd.angles.x), angle2short(state.cmd.angles.y), angle2short(state.cmd.angles.z)],
    forwardmove: state.cmd.forwardmove,
    sidemove: state.cmd.sidemove,
    upmove: state.cmd.upmove,
    impulse: state.cmd.impulse ?? 0,
    lightlevel: state.cmd.lightlevel ?? 0,
  };
  const startZ = state.velocity.z;
  const pm = Original.newPmove<unknown>(s, cmd, {
    trace: (start, mins, maxs, end) => {
      const t = imports.trace({ x: start[0]!, y: start[1]!, z: start[2]! }, { x: end[0]!, y: end[1]!, z: end[2]! }, { x: mins[0]!, y: mins[1]!, z: mins[2]! }, { x: maxs[0]!, y: maxs[1]!, z: maxs[2]! });
      const n = t.planeNormal;
      return {
        allsolid: t.allsolid,
        startsolid: t.startsolid,
        fraction: t.fraction,
        endpos: [t.endpos.x, t.endpos.y, t.endpos.z],
        plane: { normal: n ? [n.x, n.y, n.z] : [0, 0, 0], dist: 0, type: 0, signbits: 0 },
        surface: { flags: t.surfaceFlags ?? 0, value: 0 },
        contents: t.contents ?? 0,
        // the world is an entity in the C: a trace that hit has one
        ent: t.ent ?? (t.fraction < 1 ? world : null),
      };
    },
    pointcontents: (p) => imports.pointcontents({ x: p[0]!, y: p[1]!, z: p[2]! }),
  }, !!state.snapInitial);
  Original.pmove(pm);

  const origin: Vec3 = { x: f(pm.s.origin[0] * 0.125), y: f(pm.s.origin[1] * 0.125), z: f(pm.s.origin[2] * 0.125) };
  const velocity: Vec3 = { x: f(pm.s.velocity[0] * 0.125), y: f(pm.s.velocity[1] * 0.125), z: f(pm.s.velocity[2] * 0.125) };
  const ground = pm.groundentity;
  const touch: { fraction: number; endpos: Vec3; allsolid: boolean; startsolid: boolean; ent: unknown }[] = [];
  for (let i = 0; i < pm.numtouch; i++) {
    const other = pm.touchents[i];
    if (!other || touch.some((t) => t.ent === other)) continue; // each thing once, as ClientThink's loop skips repeats
    touch.push({ fraction: 1, endpos: origin, allsolid: false, startsolid: false, ent: other });
  }
  return {
    ...state,
    pmType: state.pmType,
    pmFlags: pm.s.pm_flags,
    pmTime: pm.s.pm_time,
    origin,
    velocity,
    viewAngles: { x: pm.viewangles[0], y: pm.viewangles[1], z: pm.viewangles[2] },
    viewHeight: pm.viewheight,
    mins: { x: pm.mins[0], y: pm.mins[1], z: pm.mins[2] },
    maxs: { x: pm.maxs[0], y: pm.maxs[1], z: pm.maxs[2] },
    waterlevel: pm.waterlevel as PmoveState['waterlevel'],
    watertype: pm.watertype,
    onGround: ground !== null,
    groundEntity: ground ?? undefined,
    // ClientThink's jump sound: left the ground with the jump held, out of the water
    jumpSound: wasGround && ground === null && cmd.upmove >= 10 && pm.waterlevel === 0,
    // what falling damage reads: the vertical speed lost on landing
    impactDelta: !wasGround && ground !== null ? Math.max(0, f(startZ - velocity.z)) : 0,
    touch,
  };
}
