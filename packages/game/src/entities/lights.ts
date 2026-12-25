// light, from g_misc.cpp. A light is for qrad3, which bakes it into the lightmaps, so in the game
// it is nothing, unless it is targeted: then it has a style of its own (32 to 62, given by qrad3)
// and switching it sets that style's configstring, so every face it lit goes dark or comes back.
import { ConfigStringIndex, DEFAULT_LIGHT_STYLES, FIRST_SWITCHABLE_LIGHT_STYLE, ServerCommand, TempEntity, ZERO_VEC3 } from '@quake2ts/shared';
import type { Entity } from './entity.js';
import type { SpawnContext, SpawnRegistry } from './spawn.js';
import { MoveType, ServerFlags, Solid } from './entity.js';
import { EntityEffects } from './enums.js';
import { MulticastType } from '../imports.js';
import type { EntitySystem } from './system.js';
import { saveables, bound } from '../save/saveable.js';

/*QUAKED light (0 1 0) (-8 -8 -8) (8 8 8) START_OFF ALLOW_IN_DM
Non-displayed light.
Default light value is 300.
Default style is 0.
If targeted, will toggle between on and off.
*/
export const SPAWNFLAG_LIGHT_START_OFF = 1;
export const SPAWNFLAG_LIGHT_ALLOW_IN_DM = 2;

/** A style_on or style_off key: empty is the default, a digit names one of the table's styles. */
function styleString(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  if (value[0]! >= '0' && value[0]! <= '9') return DEFAULT_LIGHT_STYLES.get(parseInt(value, 10))?.pattern ?? '';
  return value;
}

export function SP_light(self: Entity, context: SpawnContext): void {
  self.movetype = MoveType.None;
  self.solid = Solid.Not;

  // no targeted lights in deathmatch, because they cause global messages
  // (the rerelease's shadow lights, which also keep an untargeted light, are not ported)
  if (!self.targetname || (context.entities.deathmatch && !(self.spawnflags & SPAWNFLAG_LIGHT_ALLOW_IN_DM))) {
    context.free(self);
    return;
  }

  if (self.style >= FIRST_SWITCHABLE_LIGHT_STYLE) {
    // gi.get_configstring for a digit: worldspawn has set the table by now, so it is the table.
    const on = styleString(context.keyValues['style_on'], 'm');
    const off = styleString(context.keyValues['style_off'], 'a');
    const { configstring } = context.entities.imports;

    self.style_on = on;
    self.style_off = off;
    self.use = switchableLightUse(context.entities);

    configstring(ConfigStringIndex.Lights + self.style, self.spawnflags & SPAWNFLAG_LIGHT_START_OFF ? off : on);
  }
}

/*QUAKED rotating_light (0 .5 .8) (-8 -8 -8) (8 8 8) START_OFF ALARM
"health"    if set, the light may be killed.
*/
export const SPAWNFLAG_ROTATING_LIGHT_START_OFF = 1;
export const SPAWNFLAG_ROTATING_LIGHT_ALARM = 2;

const CHAN_NO_PHS_ADD_VOICE = 8 | 2;
const ATTN_STATIC = 3;

function rotatingLightAlarm(self: Entity, sys: EntitySystem): void {
  if (self.spawnflags & SPAWNFLAG_ROTATING_LIGHT_START_OFF) {
    self.think = undefined;
    self.nextthink = 0;
  } else {
    sys.sound(self, CHAN_NO_PHS_ADD_VOICE, 'misc/alarm.wav', 1, ATTN_STATIC, 0);
    sys.scheduleThink(self, sys.timeSeconds + 1.0);
  }
}

function rotatingLightKilled(self: Entity, sys: EntitySystem): void {
  sys.multicast(
    self.origin,
    MulticastType.Pvs,
    ServerCommand.temp_entity,
    TempEntity.WELDING_SPARKS,
    30,
    self.origin,
    ZERO_VEC3,
    sys.rng.irandomRange(0xe0, 0xe8),
  );

  self.effects &= ~EntityEffects.SpinningLights;
  self.use = undefined;
  self.think = rotatingLightKilled_think(sys);
  sys.scheduleThink(self, sys.timeSeconds + 0.1);
}

function rotatingLightUse(self: Entity, sys: EntitySystem): void {
  if (self.spawnflags & SPAWNFLAG_ROTATING_LIGHT_START_OFF) {
    self.spawnflags &= ~SPAWNFLAG_ROTATING_LIGHT_START_OFF;
    self.effects |= EntityEffects.SpinningLights;

    if (self.spawnflags & SPAWNFLAG_ROTATING_LIGHT_ALARM) {
      self.think = rotatingLightUse_think(sys);
      sys.scheduleThink(self, sys.timeSeconds + 0.1);
    }
  } else {
    self.spawnflags |= SPAWNFLAG_ROTATING_LIGHT_START_OFF;
    self.effects &= ~EntityEffects.SpinningLights;
  }
}

export function SP_rotating_light(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.Stop;
  self.solid = Solid.BoundingBox;

  sys.setModel(self, 'models/objects/light/tris.md2');
  self.frame = 0;

  self.use = SP_rotating_light_use(sys);

  if (self.spawnflags & SPAWNFLAG_ROTATING_LIGHT_START_OFF) {
    self.effects &= ~EntityEffects.SpinningLights;
  } else {
    self.effects |= EntityEffects.SpinningLights;
  }

  if (!self.speed) {
    self.speed = 32;
  }

  if (!self.health) {
    self.health = 10;
  }
  self.max_health = self.health;
  self.die = SP_rotating_light_die(sys);
  self.takedamage = true;

  if (self.spawnflags & SPAWNFLAG_ROTATING_LIGHT_ALARM) {
    self.moveinfo = {
      ...self.moveinfo,
      sound_start: sys.soundIndex('misc/alarm.wav'),
    } as typeof self.moveinfo;
  }

  sys.linkentity(self);
}

export function registerLightSpawns(registry: SpawnRegistry) {
  registry.register('light', SP_light);
  registry.register('rotating_light', SP_rotating_light);

  registry.register('light_mine1', (entity, context) => {
    entity.movetype = MoveType.None;
    entity.solid = Solid.Not;
    entity.svflags = ServerFlags.DeadMonster;
    entity.modelindex = context.entities.modelIndex('models/objects/minelite/light1/tris.md2');
    context.entities.linkentity(entity);
  });

  registry.register('light_mine2', (entity, context) => {
    entity.movetype = MoveType.None;
    entity.solid = Solid.Not;
    entity.svflags = ServerFlags.DeadMonster;
    entity.modelindex = context.entities.modelIndex('models/objects/minelite/light2/tris.md2');
    context.entities.linkentity(entity);
  });
}

// Callbacks entities hold, named so a save can restore them.
const rotatingLightKilled_think = bound('entities/lights:rotatingLightKilled_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => sys.free(e));
const rotatingLightUse_think = bound('entities/lights:rotatingLightUse_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => rotatingLightAlarm(e, sys));
const SP_rotating_light_use = bound('entities/lights:SP_rotating_light_use', (sys: EntitySystem): NonNullable<Entity['use']> => (ent) => rotatingLightUse(ent, sys));
const SP_rotating_light_die = bound('entities/lights:SP_rotating_light_die', (sys: EntitySystem): NonNullable<Entity['die']> => (ent) => rotatingLightKilled(ent, sys));

saveables('entities/lights', { SP_light, SP_rotating_light });

// Thinks, named so a save can restore them.
const switchableLightUse = bound('entities/lights:switchableLightUse', (sys: EntitySystem): NonNullable<Entity['use']> => (light) => {
  const { configstring } = sys.imports;
  if (light.spawnflags & SPAWNFLAG_LIGHT_START_OFF) {
    configstring(ConfigStringIndex.Lights + light.style, light.style_on!);
    light.spawnflags &= ~SPAWNFLAG_LIGHT_START_OFF;
  } else {
    configstring(ConfigStringIndex.Lights + light.style, light.style_off!);
    light.spawnflags |= SPAWNFLAG_LIGHT_START_OFF;
  }
});
