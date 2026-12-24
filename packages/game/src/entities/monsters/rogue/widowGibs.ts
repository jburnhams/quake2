/**
 * The Black Widows' own gibs and the legs left behind when the first one beams out, ported from
 * m_rogue_widow2.cpp (ThrowWidowGibReal and its callers) and g_rogue_spawn.cpp (Widowlegs).
 */
import { RenderFx, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { DamageMod } from '../../../combat/damageMods.js';
import { fAngleVectors, fadd, fscale } from '../../../fvec.js';
import { MulticastType } from '../../../imports.js';
import { Entity, EntityEffects, EntityFlags, MoveType, Solid } from '../../entity.js';
import type { EntitySystem } from '../../system.js';
import { GIB_METALLIC, GIB_NONE, randomTime, timeAfter } from '../support.js';
import { bound } from '../../../save/saveable.js';

const CHAN_VOICE = 2;
const ATTN_NORM = 1;

const f = Math.fround;

const SM_MEAT = 'models/objects/gibs/sm_meat/tris.md2';
const SM_METAL = 'models/objects/gibs/sm_metal/tris.md2';

/** G_ProjectSource2: point + forward * x + right * y + up * z, in float. */
export function projectSource2(self: Entity, offset: Vec3): Vec3 {
  const { forward, right, up } = fAngleVectors(self.angles);
  return fadd(fadd(fadd(self.origin, fscale(forward, offset.x)), fscale(right, offset.y)), fscale(up, offset.z));
}

function ClipGibVelocity(ent: Entity): void {
  const v = ent.velocity;
  ent.velocity = {
    x: Math.min(300, Math.max(-300, v.x)),
    y: Math.min(300, Math.max(-300, v.y)),
    z: Math.min(500, Math.max(200, v.z)),
  };
}

function widow_gib_touch(self: Entity, sys: EntitySystem): void {
  self.solid = Solid.Not;
  self.touch = undefined;
  self.angles = { x: 0, y: self.angles.y, z: 0 };
  self.avelocity = { x: 0, y: 0, z: 0 };

  if (self.style) sys.sound(self, CHAN_VOICE, 'misc/fhit3.wav', 1, ATTN_NORM, 0);
}

interface WidowGib {
  startpos?: Vec3;
  sized?: boolean;
  hitsound?: number;
  fade?: boolean;
}

/** ThrowWidowGibReal */
export function ThrowWidowGib(self: Entity, gibname: string, damage: number, type: number, o: WidowGib, sys: EntitySystem): void {
  const { startpos, sized = false, hitsound = 0, fade = true } = o;
  const gib = sys.spawn();

  if (startpos) gib.origin = { ...startpos };
  else {
    // the C's `size` is never set, so the spread is drawn and comes to nothing
    const origin = fscale(fadd(self.absmin, self.absmax), 0.5);
    for (let i = 0; i < 3; i++) sys.rng.crandom();
    gib.origin = origin;
  }

  gib.solid = Solid.Not;
  gib.effects |= EntityEffects.Gib;
  gib.flags |= EntityFlags.NoKnockback;
  gib.takedamage = true;
  gib.die = ThrowWidowGib_die(sys);
  gib.renderfx |= RenderFx.IrVisible;
  gib.renderfx &= ~RenderFx.DotShadow;

  gib.think = ThrowWidowGib_think(sys);
  // sized gibs last longer
  const [lo, hi] = fade ? (sized ? [20000, 35000] : [5000, 15000]) : sized ? [60000, 75000] : [25000, 35000];
  gib.nextthink = timeAfter(sys, randomTime(sys, lo!, hi!) * 1000);

  let vscale: number;
  if (!(type & GIB_METALLIC)) {
    gib.movetype = MoveType.Toss;
    vscale = 0.5;
  } else {
    gib.movetype = MoveType.Bounce;
    vscale = 1;
  }

  // WidowVelocityForDamage
  const x = f(damage * sys.rng.crandom());
  const y = f(damage * sys.rng.crandom());
  const z = f(f(damage * sys.rng.crandom()) + 200);
  gib.velocity = fadd(self.velocity, fscale({ x, y, z }, vscale));
  ClipGibVelocity(gib);

  gib.model = gibname;
  gib.modelindex = sys.modelIndex(gibname);

  const spin = (max: number) => ({ x: sys.rng.frandomMax(max), y: sys.rng.frandomMax(max), z: sys.rng.frandomMax(max) });
  if (sized) {
    gib.style = hitsound;
    gib.solid = Solid.BoundingBox;
    gib.avelocity = spin(400);
    const v = gib.velocity;
    gib.velocity = { x: f(v.x * 2), y: f(v.y * 2), z: v.z < 0 ? -v.z : v.z };
    ClipGibVelocity(gib);
    gib.velocity = { ...gib.velocity, z: Math.max(sys.rng.frandomRange(350, 450), gib.velocity.z) };
    gib.gravity = 0.25;
    gib.touch = ThrowWidowGib_touch(sys);
    gib.owner = self;
    if (gibname === 'models/monsters/blackwidow2/gib2/tris.md2') {
      gib.mins = { x: -10, y: -10, z: 0 };
      gib.maxs = { x: 10, y: 10, z: 10 };
    } else {
      gib.mins = { x: -5, y: -5, z: 0 };
      gib.maxs = { x: 5, y: 5, z: 5 };
    }
  } else {
    gib.velocity = { ...gib.velocity, x: f(gib.velocity.x * 2), y: f(gib.velocity.y * 2) };
    gib.avelocity = spin(600);
  }

  sys.linkentity(gib);
}

/** ThrowWidowGibLoc with fade false, as every caller has it. */
export const gibAt = (self: Entity, name: string, damage: number, type: number, startpos: Vec3 | undefined, sys: EntitySystem) =>
  ThrowWidowGib(self, name, damage, type, { startpos, fade: false }, sys);

export function ThrowSmallStuff(self: Entity, point: Vec3, sys: EntitySystem): void {
  for (let n = 0; n < 2; n++) gibAt(self, SM_MEAT, 300, GIB_NONE, point, sys);
  gibAt(self, SM_METAL, 300, GIB_METALLIC, point, sys);
  gibAt(self, SM_METAL, 100, GIB_METALLIC, point, sys);
}

export function ThrowMoreStuff(self: Entity, point: Vec3, sys: EntitySystem): void {
  if (sys.coop) {
    ThrowSmallStuff(self, point, sys);
    return;
  }

  gibAt(self, SM_MEAT, 300, GIB_NONE, point, sys);
  for (let n = 0; n < 2; n++) gibAt(self, SM_METAL, 300, GIB_METALLIC, point, sys);
  for (let n = 0; n < 3; n++) gibAt(self, SM_METAL, 100, GIB_METALLIC, point, sys);
}

export function explosionAt(sys: EntitySystem, origin: Vec3, pos: Vec3, te: TempEntity = TempEntity.EXPLOSION1): void {
  sys.multicast(origin, MulticastType.All, ServerCommand.temp_entity, te, pos);
}

// WidowLeg stuff
const MAX_LEGSFRAME = 23;
const LEG_WAIT_TIME_MS = 1000;

function legGibs(self: Entity, point: Vec3, names: number[], sys: EntitySystem): void {
  for (const n of names) {
    const damage = 80 + Math.trunc(sys.rng.frandomMax(20));
    ThrowWidowGib(self, `models/monsters/blackwidow/gib${n}/tris.md2`, damage, GIB_METALLIC, { startpos: point, sized: true }, sys);
  }
}

function widowlegs_think(self: Entity, sys: EntitySystem): void {
  const again = () => {
    self.nextthink = timeAfter(sys, 100);
  };

  if (self.frame === 17) {
    const point = projectSource2(self, { x: f(11.77), y: f(-7.24), z: f(23.31) });
    explosionAt(sys, point, point);
    ThrowSmallStuff(self, point, sys);
  }

  if (self.frame < MAX_LEGSFRAME) {
    self.frame++;
    again();
    return;
  } else if (self.wait === 0) {
    self.wait = f(Math.round(sys.timeSeconds * 1000 + LEG_WAIT_TIME_MS) / 1000);
  }

  const now = Math.round(sys.timeSeconds * 1000);
  if (now > Math.trunc(f(self.wait * 1000))) {
    let point = projectSource2(self, { x: f(-65.6), y: f(-8.44), z: f(28.59) });
    explosionAt(sys, point, point);
    ThrowSmallStuff(self, point, sys);
    legGibs(self, point, [1, 2], sys);

    point = projectSource2(self, { x: f(-1.04), y: f(-51.18), z: f(7.04) });
    explosionAt(sys, point, point);
    ThrowSmallStuff(self, point, sys);
    legGibs(self, point, [1, 2, 3], sys);

    sys.free(self);
    return;
  }

  if (now > Math.trunc(f(f(self.wait - 0.5) * 1000)) && self.count === 0) {
    self.count = 1;
    let point = projectSource2(self, { x: 31, y: f(-88.7), z: f(10.96) });
    explosionAt(sys, point, point);
    point = projectSource2(self, { x: f(-12.67), y: f(-4.39), z: f(15.68) });
    explosionAt(sys, point, point);
  }
  again();
}

export function Widowlegs_Spawn(startpos: Vec3, angles: Vec3, sys: EntitySystem): void {
  const ent = sys.spawn();
  ent.origin = { ...startpos };
  ent.angles = { ...angles };
  ent.solid = Solid.Not;
  ent.renderfx = RenderFx.IrVisible;
  ent.movetype = MoveType.None;
  ent.classname = 'widowlegs';

  ent.modelindex = sys.modelIndex('models/monsters/legs/tris.md2');
  ent.think = Widowlegs_Spawn_think(sys);

  ent.nextthink = timeAfter(sys, 100);
  sys.linkentity(ent);
}

// Callbacks entities hold, named so a save can restore them.
const ThrowWidowGib_die = bound('entities/monsters/rogue/widowGibs:ThrowWidowGib_die', (sys: EntitySystem): NonNullable<Entity['die']> => (g, _inflictor, _attacker, _damage, _point, mod) => {
    if (mod === DamageMod.CRUSH) sys.free(g);
  });
const ThrowWidowGib_think = bound('entities/monsters/rogue/widowGibs:ThrowWidowGib_think', (sys: EntitySystem): NonNullable<Entity['think']> => (g) => sys.free(g));
const ThrowWidowGib_touch = bound('entities/monsters/rogue/widowGibs:ThrowWidowGib_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (g) => widow_gib_touch(g, sys));
const Widowlegs_Spawn_think = bound('entities/monsters/rogue/widowGibs:Widowlegs_Spawn_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => widowlegs_think(e, sys));
