/** Drives the 3.21 Pmove (qcommon/pmove.c port) towards a point, to prove a graph edge can be travelled. */
import { Original } from '@quake2ts/shared';
import type { MapCollision, Solid } from './collision.js';
import type { Point } from './entities.js';

const CONTENTS_LAVA_SLIME = 8 | 16;
export const STAND_MINS = { x: -16, y: -16, z: -24 };
export const STAND_MAXS = { x: 16, y: 16, z: 32 };
export const DUCK_MAXS = { x: 16, y: 16, z: 4 };

export interface Body {
  position: [number, number, number];
  onGround: boolean;
  crouched: boolean;
  waterlevel: number;
  watertype: number;
  velocity: [number, number, number];
}

export interface Command {
  yaw: number;
  forward: number;
  up: number;
}

const short = (x: number) => (x << 16) >> 16;

export class Walker {
  private state!: Original.PmoveState;
  body!: Body;

  constructor(private readonly world: MapCollision, private solids: readonly Solid[] = []) {}

  reset(at: Point, velocity: Point = [0, 0, 0], crouched = false, onGround = true, solids: readonly Solid[] = this.solids): this {
    this.solids = solids;
    this.state = {
      pm_type: Original.PM_NORMAL,
      origin: [short(Math.round(at[0] * 8)), short(Math.round(at[1] * 8)), short(Math.round(at[2] * 8))],
      velocity: [short(Math.trunc(velocity[0] * 8)), short(Math.trunc(velocity[1] * 8)), short(Math.trunc(velocity[2] * 8))],
      pm_flags: (crouched ? Original.PMF_DUCKED : 0) | (onGround ? Original.PMF_ON_GROUND : 0),
      pm_time: 0,
      gravity: 800,
      delta_angles: [0, 0, 0],
    };
    this.body = { position: [at[0], at[1], at[2]], velocity: [velocity[0], velocity[1], velocity[2]], onGround, crouched, waterlevel: 0, watertype: 0 };
    return this;
  }

  step(cmd: Command, msec: number): Body {
    const world = this.world;
    const solids = this.solids;
    const pm = Original.newPmove<number>(this.state, {
      msec, buttons: 0, impulse: 0, lightlevel: 0, sidemove: 0,
      angles: [0, short(Math.round((cmd.yaw * 65536) / 360) & 65535), 0],
      forwardmove: cmd.forward, upmove: cmd.up,
    }, {
      trace: (start, mins, maxs, end) => {
        const t = world.trace(
          { x: start[0]!, y: start[1]!, z: start[2]! }, { x: mins[0]!, y: mins[1]!, z: mins[2]! },
          { x: maxs[0]!, y: maxs[1]!, z: maxs[2]! }, { x: end[0]!, y: end[1]!, z: end[2]! }, solids);
        const n = t.planeNormal;
        return {
          allsolid: t.allsolid, startsolid: t.startsolid, fraction: t.fraction,
          endpos: [t.endpos.x, t.endpos.y, t.endpos.z],
          plane: { normal: n ? [n.x, n.y, n.z] : [0, 0, 0], dist: 0, type: 0, signbits: 0 },
          surface: { flags: t.surfaceFlags ?? 0, value: 0 }, contents: t.contents ?? 0,
          // 1-based, as pmove reads a falsy entity as nothing hit (the world is 1)
          ent: t.fraction < 1 || t.startsolid ? (t.entity ?? 0) + 1 : null,
        };
      },
      pointcontents: (p) => world.contents({ x: p[0]!, y: p[1]!, z: p[2]! }),
    });
    Original.pmove(pm);
    this.body = {
      position: [pm.s.origin[0] / 8, pm.s.origin[1] / 8, pm.s.origin[2] / 8],
      velocity: [pm.s.velocity[0] / 8, pm.s.velocity[1] / 8, pm.s.velocity[2] / 8],
      onGround: pm.groundentity !== null,
      crouched: (pm.s.pm_flags & Original.PMF_DUCKED) !== 0,
      waterlevel: pm.waterlevel,
      watertype: pm.watertype,
    };
    return this.body;
  }

  get hurt(): boolean {
    return (this.body.watertype & CONTENTS_LAVA_SLIME) !== 0;
  }
}
