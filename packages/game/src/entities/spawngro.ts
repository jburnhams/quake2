/** SpawnGrow (rogue/g_rogue_spawn.cpp): the growing ball and its laser where a monster is about to appear. */
import { RenderFx, type Vec3 } from '@quake2ts/shared';
import { Entity, MoveType, Solid } from './entity.js';
import type { EntitySystem } from './system.js';
import { saveables } from '../save/saveable.js';

const f = Math.fround;
const SPAWNGROW_LIFESPAN_MS = 1000;
const MODELINDEX_WORLD = 1;
/** RF_NO_ORIGIN_LERP */
const RF_NO_ORIGIN_LERP = 1 << 6;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const lerp = (a: number, b: number, t: number) => f(f(a * f(1 - t)) + f(b * t));
const after = (seconds: number, ms: number) => Math.round(seconds * 1000 + ms) / 1000;

function spawngrow_think(self: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds >= self.timestamp) {
    if (self.target_ent) sys.free(self.target_ent);
    sys.free(self);
    return;
  }

  const dt = f(sys.frameTimeSeconds);
  self.angles = {
    x: f(self.angles.x + f(self.avelocity.x * dt)),
    y: f(self.angles.y + f(self.avelocity.y * dt)),
    z: f(self.angles.z + f(self.avelocity.z * dt)),
  };

  const t = f(1 - f(f(sys.timeSeconds - self.teleport_time) / self.wait));
  self.scale = clamp(f(lerp(self.decel, self.accel, t) / 16), f(0.001), 16);
  self.alpha = f(t * t);

  self.nextthink = after(self.nextthink, sys.frameTimeSeconds * 1000);
}

function SpawnGro_laser_pos(ent: Entity, sys: EntitySystem): Vec3 {
  // pick random direction
  const theta = sys.rng.frandomMax(f(2 * Math.PI));
  const phi = f(Math.acos(sys.rng.crandom()));
  const sinPhi = f(Math.sin(phi));
  const d = { x: f(sinPhi * f(Math.cos(theta))), y: f(sinPhi * f(Math.sin(theta))), z: f(Math.cos(phi)) };
  const scale = ent.owner!.scale;
  const step = (o: number, v: number) => f(o + f(f(v * scale) * 9));
  return { x: step(ent.origin.x, d.x), y: step(ent.origin.y, d.y), z: step(ent.origin.z, d.z) };
}

function SpawnGro_laser_think(self: Entity, sys: EntitySystem): void {
  self.old_origin = SpawnGro_laser_pos(self, sys);
  sys.linkentity(self);
  self.nextthink = after(sys.timeSeconds, 1);
}

export function SpawnGrow_Spawn(sys: EntitySystem, startpos: Vec3, start_size: number, end_size: number): void {
  const ent = sys.spawn();
  ent.origin = { ...startpos };

  const ax = sys.rng.irandom(360);
  const ay = sys.rng.irandom(360);
  const az = sys.rng.irandom(360);
  ent.angles = { x: ax, y: ay, z: az };

  const vx = f(sys.rng.frandomRange(280, 360) * 2);
  const vy = f(sys.rng.frandomRange(280, 360) * 2);
  const vz = f(sys.rng.frandomRange(280, 360) * 2);
  ent.avelocity = { x: vx, y: vy, z: vz };

  ent.solid = Solid.Not;
  ent.renderfx |= RenderFx.IrVisible;
  ent.movetype = MoveType.None;
  ent.classname = 'spawngro';

  ent.modelindex = sys.modelIndex('models/items/spawngro3/tris.md2');
  ent.skin = 1;

  ent.accel = start_size;
  ent.decel = end_size;
  ent.think = spawngrow_think;

  ent.scale = clamp(f(start_size / 16), f(0.001), 8);

  ent.teleport_time = sys.timeSeconds;
  ent.wait = SPAWNGROW_LIFESPAN_MS / 1000;
  ent.timestamp = after(sys.timeSeconds, SPAWNGROW_LIFESPAN_MS);

  ent.nextthink = after(sys.timeSeconds, sys.frameTimeSeconds * 1000);
  sys.linkentity(ent);

  // [Paril-KEX]
  const beam = sys.spawn();
  ent.target_ent = beam;
  beam.modelindex = MODELINDEX_WORLD;
  beam.renderfx = RenderFx.Beam | RenderFx.Glow | RF_NO_ORIGIN_LERP;
  beam.frame = 1;
  beam.skin = 0x30303030;
  beam.classname = 'spawngro_beam';
  beam.owner = ent;
  beam.origin = { ...ent.origin };
  beam.think = SpawnGro_laser_think;
  beam.nextthink = after(sys.timeSeconds, 1);
  beam.old_origin = SpawnGro_laser_pos(beam, sys);
  sys.linkentity(beam);
}

saveables('entities/spawngro', { spawngrow_think, SpawnGro_laser_think });
