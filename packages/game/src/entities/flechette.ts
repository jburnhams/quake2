/**
 * The ETF Rifle's flechette, ported from the rerelease g_rogue_newweap.cpp fire_flechette: a dart
 * that flies straight for 8000/speed seconds, hurts what it meets (armour does not help against it)
 * or leaves a puff on a wall. Like the Ion Ripper's, it is spawned inside the first trace, so a shot
 * at a wall touches at once.
 */
import { fvectoangles } from '../fvec.js';
import {
  CONTENTS_PLAYER,
  MASK_PROJECTILE,
  SURF_SKY,
  ServerCommand,
  TempEntity,
  vectorToAngles,
  type CollisionPlane,
  type Vec3,
} from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { MulticastType } from '../imports.js';
import { Entity, MoveType, ServerFlags, Solid, type CollisionSurface } from './entity.js';
import { EntityFlags } from './enums.js';
import type { EntitySystem } from './system.js';
import { bound } from '../save/saveable.js';

const f = Math.fround;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const at = (now: number, t: number) => Math.round((now + t) * 1000) / 1000;

/** flechette_touch: the damage (kick is carried in dmg_radius), or the wall's puff. */
function flechette_touch(self: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined, sys: EntitySystem): void {
  if (other === self.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(self);
    return;
  }
  // (the C asks `self->client`, which a dart never has: no noise is made)
  if (other?.takedamage) {
    T_Damage(other as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.velocity, self.origin,
      plane?.normal ?? ZERO, self.dmg, Math.trunc(self.dmg_radius), DamageFlags.NO_REG_ARMOR, DamageMod.ETF_RIFLE, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  } else {
    sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.FLECHETTE, self.origin, plane?.normal ?? ZERO);
  }
  sys.free(self);
}

/** fire_flechette. */
export function fire_flechette(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, kick: number, sys: EntitySystem): Entity {
  const flechette = sys.spawn();
  flechette.origin = { ...start };
  flechette.old_origin = { ...start };
  flechette.angles = fvectoangles(dir);
  flechette.velocity = { x: f(dir.x * speed), y: f(dir.y * speed), z: f(dir.z * speed) };
  flechette.svflags |= ServerFlags.Projectile;
  flechette.movetype = MoveType.FlyMissile;
  flechette.clipmask = MASK_PROJECTILE;
  flechette.flags |= EntityFlags.Dodge;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) flechette.clipmask &= ~CONTENTS_PLAYER;
  flechette.solid = Solid.BoundingBox;
  flechette.renderfx = 8; // RF_FULLBRIGHT
  flechette.modelindex = sys.modelIndex('models/proj/flechette/tris.md2');
  flechette.owner = self;
  flechette.touch = fire_flechette_touch(sys);
  // gtime_t::from_sec(8000.f / speed): whole milliseconds
  flechette.think = fire_flechette_think(sys);
  sys.scheduleThink(flechette, at(sys.timeSeconds, Math.trunc(f(f(8000 / speed) * 1000)) / 1000));
  flechette.dmg = damage;
  flechette.dmg_radius = f(kick);
  sys.linkentity(flechette);

  const tr = sys.trace(self.origin, null, null, flechette.origin, flechette, flechette.clipmask);
  if (tr.fraction < 1) {
    const n = tr.plane?.normal ?? ZERO;
    flechette.origin = { x: f(tr.endpos.x + n.x), y: f(tr.endpos.y + n.y), z: f(tr.endpos.z + n.z) };
    flechette.touch!(flechette, (tr.ent as Entity | null) ?? null, tr.plane ?? null, tr.surfaceFlags ? { name: '', flags: tr.surfaceFlags, value: 0 } : null);
  }
  return flechette;
}

// Callbacks entities hold, named so a save can restore them.
const fire_flechette_touch = bound('entities/flechette:fire_flechette_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, surf) => flechette_touch(e, other, plane, surf, sys));
const fire_flechette_think = bound('entities/flechette:fire_flechette_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => sys.free(e));
