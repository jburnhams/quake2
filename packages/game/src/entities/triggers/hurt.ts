import { Entity, EntityFlags, Solid, ServerFlags } from '../entity.js';
import { bound } from '../../save/saveable.js';
import { T_Damage, DamageFlags, DamageMod, type Damageable } from '../../combat/index.js';

const ZERO = { x: 0, y: 0, z: 0 };
import { EntitySystem } from '../system.js';
import { SpawnRegistry } from '../spawn.js';
import { initTrigger } from './common.js';

const HURT_SPAWNFLAGS = {
  StartOff: 1 << 0,
  Toggle: 1 << 1,
  Silent: 1 << 2,
  NoProtection: 1 << 3,
  Slow: 1 << 4,
  NoPlayers: 1 << 5,
  NoMonsters: 1 << 6,
  Clip: 1 << 7,
} as const;

const HURT_INTERVAL = 0.1;

/** hurt_touch (g_trigger.cpp). The Clip spawnflag (a gi.clip against the trigger's brush) is not ported. */
function hurtTouch(self: Entity, other: Entity | null, entities: EntitySystem): void {
  if (!other || !other.takedamage) {
    return;
  }
  const isV321 = entities.ruleset === 'v321';
  if (
    !isV321 &&
    !(other.svflags & ServerFlags.Monster) &&
    !(other.flags & EntityFlags.Damageable) &&
    !other.client &&
    other.classname !== 'misc_explobox'
  ) {
    return;
  }
  if (self.spawnflags & HURT_SPAWNFLAGS.NoMonsters && (other.svflags & ServerFlags.Monster)) {
    return;
  }
  if (self.spawnflags & HURT_SPAWNFLAGS.NoPlayers && other.client) {
    return;
  }
  const now = entities.timeSeconds;
  const slow = Boolean(self.spawnflags & HURT_SPAWNFLAGS.Slow);
  if (isV321) {
    const nowF = Math.fround(now);
    if (Math.fround(self.timestamp) > nowF) {
      return;
    }
    self.timestamp = Math.fround(nowF + (slow ? 1 : Math.fround(HURT_INTERVAL)));
  } else {
    if (self.timestamp > now) {
      return;
    }
    self.timestamp = Math.round((now + (slow ? 1 : HURT_INTERVAL)) * 1000) / 1000;
  }

  if (!(self.spawnflags & HURT_SPAWNFLAGS.Silent)) {
    if (self.fly_sound_debounce_time < now) {
      entities.sound(other, 0, 'world/electro.wav', 1, 1, 0); // CHAN_AUTO, ATTN_NORM
      self.fly_sound_debounce_time = Math.round((now + 1) * 1000) / 1000;
    }
  }

  const dflags = self.spawnflags & HURT_SPAWNFLAGS.NoProtection ? DamageFlags.NO_PROTECTION : DamageFlags.NONE;
  T_Damage(
    other as unknown as Damageable,
    self as unknown as Damageable,
    self as unknown as Damageable,
    ZERO,
    other.origin,
    ZERO,
    self.dmg,
    self.dmg,
    dflags,
    DamageMod.TRIGGER_HURT,
    now,
    entities.multicast.bind(entities),
    undefined,
    entities,
  );
}

function toggleSolid(self: Entity): void {
  self.solid = self.solid === Solid.Not ? Solid.Trigger : Solid.Not;
}

export function registerTriggerHurt(registry: SpawnRegistry): void {
  registry.register('trigger_hurt', (entity, context) => {
    initTrigger(entity, context.keyValues, context.entities.ruleset === 'v321');

    entity.noise_index = context.entities.soundIndex('world/electro.wav');
    entity.dmg = entity.dmg || 5;
    const touchHandler = hurtTouchFor(context.entities);
    entity.touch = touchHandler;

    if (entity.spawnflags & HURT_SPAWNFLAGS.StartOff) {
      entity.solid = Solid.Not;
      entity.touch = undefined;
    }

    if (entity.spawnflags & HURT_SPAWNFLAGS.Toggle) {
      entity.use = hurtUse(context.entities);
    }
  });
}

// Thinks, named so a save can restore them.
const hurtTouchFor = bound('entities/triggers/hurt:touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => hurtTouch(self, other, sys));
const hurtUse = bound('entities/triggers/hurt:use', (sys: EntitySystem): NonNullable<Entity['use']> => (self) => {
  toggleSolid(self);
  self.touch = self.solid === Solid.Trigger ? hurtTouchFor(sys) : undefined;
});
