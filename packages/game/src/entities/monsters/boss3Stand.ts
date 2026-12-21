/**
 * `monster_boss3_stand` (ported from `.id-source/full/game/m_boss3.c`) and
 * `monster_commander_body` (ported from `.id-source/full/game/g_misc.c:1140-1190`).
 */
import { ATTN_NORM, RenderFx, ServerCommand, SoundChannel, TempEntity } from '@quake2ts/shared';
import { MulticastType } from '../../imports.js';
import { Entity, EntityFlags, MoveType, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';

/** m_boss32.h */
const FRAME_stand201 = 414;
const FRAME_stand260 = 473;
const FRAMETIME = 0.1;

function roundTime(time: number): number {
  return Math.round(time * 1000) / 1000;
}

export function Use_Boss3(
  ent: Entity,
  _other: Entity | null,
  _activator: Entity | null,
  sys: EntitySystem,
): void {
  sys.multicast(
    ent.origin,
    MulticastType.Pvs,
    ServerCommand.temp_entity,
    TempEntity.BOSSTPORT,
    ent.origin,
  );
  sys.free(ent);
}

export function Think_Boss3Stand(ent: Entity, sys: EntitySystem): void {
  if (ent.frame === FRAME_stand260) {
    ent.frame = FRAME_stand201;
  } else {
    ent.frame += 1;
  }
  ent.nextthink = roundTime(sys.timeSeconds + FRAMETIME);
}

export function SP_monster_boss3_stand(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    sys.free(self);
    return;
  }

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/boss3/rider/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.frame = FRAME_stand201;

  sys.soundIndex('misc/bigtele.wav');

  self.mins = { x: -32, y: -32, z: 0 };
  self.maxs = { x: 32, y: 32, z: 90 };

  self.use = (s, other, activator) => Use_Boss3(s, other, activator ?? null, sys);
  self.think = (s, sSys) => Think_Boss3Stand(s, sSys ?? sys);
  self.nextthink = roundTime(sys.timeSeconds + FRAMETIME);
  sys.linkentity(self);
}

export function commander_body_think(self: Entity, sys: EntitySystem): void {
  self.frame += 1;
  if (self.frame < 24) {
    self.nextthink = roundTime(sys.timeSeconds + FRAMETIME);
  } else {
    self.nextthink = 0;
  }

  if (self.frame === 22) {
    sys.sound(self, SoundChannel.Body, 'tank/thud.wav', 1, ATTN_NORM, 0);
  }
}

export function commander_body_use(
  self: Entity,
  _other: Entity | null,
  _activator: Entity | null,
  sys: EntitySystem,
): void {
  self.think = (s, sSys) => commander_body_think(s, sSys ?? sys);
  self.nextthink = roundTime(sys.timeSeconds + FRAMETIME);
  sys.sound(self, SoundChannel.Body, 'tank/pain.wav', 1, ATTN_NORM, 0);
}

export function commander_body_drop(self: Entity): void {
  self.movetype = MoveType.Toss;
  self.origin = { ...self.origin, z: self.origin.z + 2 };
}

export function SP_monster_commander_body(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.None;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/commandr/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -32, y: -32, z: 0 };
  self.maxs = { x: 32, y: 32, z: 48 };
  self.use = (s, other, activator) => commander_body_use(s, other, activator ?? null, sys);
  self.takedamage = true;
  self.flags = EntityFlags.GodMode;
  self.renderfx |= RenderFx.FrameLerp;
  sys.linkentity(self);

  sys.soundIndex('tank/thud.wav');
  sys.soundIndex('tank/pain.wav');

  self.think = (s) => commander_body_drop(s);
  self.nextthink = roundTime(sys.timeSeconds + 5 * FRAMETIME);
}

export function registerBoss3PropSpawns(registry: SpawnRegistry): void {
  registry.register('monster_boss3_stand', SP_monster_boss3_stand);
  registry.register('monster_commander_body', SP_monster_commander_body);
}
