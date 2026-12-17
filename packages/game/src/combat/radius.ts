/**
 * Splash damage as the rerelease does it: findradius (g_utils.cpp), CanDamage and T_RadiusDamage
 * (g_combat.cpp). Kept apart from damage.ts's older list-taking T_RadiusDamage so the projectiles
 * ported whole from g_weapon.cpp walk the edicts in the C's order, test sight the C's way and hand
 * T_Damage the C's whole-number points.
 */
import { MASK_SOLID, closestPointToBox, type Vec3 } from '@quake2ts/shared';
import { MoveType, Solid, type Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { T_Damage, type Damageable } from './damage.js';
import { DamageFlags } from './damageFlags.js';
import type { DamageMod } from './damageMods.js';
import { fnormalized, fsub } from '../fvec.js';

const f = Math.fround;

/** float vec3_t length (sqrtf of a float sum). */
const flen = (x: number, y: number, z: number) => f(Math.sqrt(f(f(f(x * x) + f(y * y)) + f(z * z))));

/** The middle of an edict: its absolute box's when linked, else its origin. */
function center(ent: Entity, sys: EntitySystem): Vec3 {
  if (!sys.isLinked(ent)) return { ...ent.origin };
  return {
    x: f(f(ent.absmax.x + ent.absmin.x) * 0.5),
    y: f(f(ent.absmax.y + ent.absmin.y) * 0.5),
    z: f(f(ent.absmax.z + ent.absmin.z) * 0.5),
  };
}

/** findradius, all at once: every edict in use, not SOLID_NOT, whose box centre is within `rad` of `org`, in edict order. */
export function findradius(org: Vec3, rad: number, sys: EntitySystem): Entity[] {
  const out: Entity[] = [];
  sys.forEachEntity((e) => {
    if (e.solid === Solid.Not) return;
    const x = f(org.x - f(e.origin.x + f(f(e.mins.x + e.maxs.x) * 0.5)));
    const y = f(org.y - f(e.origin.y + f(f(e.mins.y + e.maxs.y) * 0.5)));
    const z = f(org.z - f(e.origin.z + f(f(e.mins.z + e.maxs.z) * 0.5)));
    if (flen(x, y, z) > rad) return;
    out.push(e);
  });
  return out;
}

/** CanDamage: whether the inflictor sees the target's middle, or a corner 15 units off it (or a brush model's nearest point). */
export function CanDamage(targ: Entity, inflictor: Entity, sys: EntitySystem): boolean {
  if (sys.ruleset === 'v321') {
    // 3.21 g_combat.c: every trace starts at the inflictor's origin and aims at the target's ORIGIN (and corners 15 units off it)
    const o = inflictor.origin;
    const tr = (dest: Vec3) => sys.trace(o, null, null, dest, inflictor, MASK_SOLID);
    if (targ.movetype === MoveType.Push) {
      const dest = { x: f(f(targ.absmin.x + targ.absmax.x) * 0.5), y: f(f(targ.absmin.y + targ.absmax.y) * 0.5), z: f(f(targ.absmin.z + targ.absmax.z) * 0.5) };
      const t = tr(dest);
      return t.fraction === 1 || t.ent === targ;
    }
    if (tr(targ.origin).fraction === 1) return true;
    for (const [dx, dy] of [[15, 15], [15, -15], [-15, 15], [-15, -15]] as const) {
      if (tr({ x: f(targ.origin.x + dx), y: f(targ.origin.y + dy), z: targ.origin.z }).fraction === 1) return true;
    }
    return false;
  }
  const from = center(inflictor, sys);
  const clear = (dest: Vec3) => sys.trace(from, null, null, dest, inflictor, MASK_SOLID).fraction === 1;
  if (targ.solid === Solid.Bsp && clear(closestPointToBox(from, targ.absmin, targ.absmax))) return true;
  const c = center(targ, sys);
  if (clear(c)) return true;
  for (const [dx, dy] of [[15, 15], [15, -15], [-15, 15], [-15, -15]] as const) {
    if (clear({ x: f(c.x + dx), y: f(c.y + dy), z: c.z })) return true;
  }
  return false;
}

/** T_RadiusDamage: damage less half the distance to each edict that can take it and is seen, halved for the attacker. */
export function T_RadiusDamage(
  inflictor: Entity, attacker: Entity | null, damage: number, ignore: Entity | null, radius: number, dflags: number, mod: DamageMod,
  sys: EntitySystem,
): void {
  const classic321 = sys.ruleset === 'v321';
  const from = classic321 ? inflictor.origin : center(inflictor, sys);
  for (const ent of findradius(from, radius, sys)) {
    if (ent === ignore) continue;
    if (!ent.takedamage) continue;
    let v: Vec3;
    if (!classic321 && ent.solid === Solid.Bsp && sys.isLinked(ent)) v = closestPointToBox(from, ent.absmin, ent.absmax);
    else v = {
      x: f(ent.origin.x + f(f(ent.mins.x + ent.maxs.x) * 0.5)),
      y: f(ent.origin.y + f(f(ent.mins.y + ent.maxs.y) * 0.5)),
      z: f(ent.origin.z + f(f(ent.mins.z + ent.maxs.z) * 0.5)),
    };
    let points = f(damage - f(0.5 * flen(f(from.x - v.x), f(from.y - v.y), f(from.z - v.z))));
    if (ent === attacker) points = f(points * 0.5);
    if (points <= 0) continue;
    if (!CanDamage(ent, inflictor, sys)) continue;
    const dir = fnormalized(fsub(ent.origin, from));
    const point = classic321 ? from : closestPointToBox(from, ent.absmin, ent.absmax);
    const pts = Math.trunc(points);
    T_Damage(ent as unknown as Damageable, inflictor as unknown as Damageable, attacker as unknown as Damageable, dir, point, dir, pts, pts,
      dflags | DamageFlags.RADIUS, mod, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  }
}
