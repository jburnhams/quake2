import { Entity, Solid } from '../entity.js';
import type { SpawnRegistry } from '../spawn.js';
import { bound } from '../../save/saveable.js';
import { ATTN_NORM, ATTN_STATIC, ATTN_NONE } from '@quake2ts/shared';

const SPEAKER_SPAWNFLAGS = {
  LoopedOn: 1 << 0,
  LoopedOff: 1 << 1,
  Reliable: 1 << 2,
} as const;

function targetSpeakerUse(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
  let noiseIndex = self.noise_index;
  const channel = 2; // CHAN_VOICE
  const entities = context.entities;

  if (self.spawnflags & 3) { // Looped
    if (self.spawnflags & SPEAKER_SPAWNFLAGS.LoopedOn) {
      self.spawnflags &= ~SPEAKER_SPAWNFLAGS.LoopedOn;
      self.spawnflags |= SPEAKER_SPAWNFLAGS.LoopedOff;
      self.sound = 0;
    } else {
      self.spawnflags &= ~SPEAKER_SPAWNFLAGS.LoopedOff;
      self.spawnflags |= SPEAKER_SPAWNFLAGS.LoopedOn;
      self.sound = noiseIndex;
    }
  } else { // Normal one-shot
    if (noiseIndex) {
        if (self.message) {
            entities.sound(self, channel, self.message, self.volume, self.attenuation, 0);
        }
    }
  }
}

export function registerTargetSpeaker(registry: SpawnRegistry) {
  registry.register('target_speaker', (entity, context) => {
    const noise = context.keyValues.noise;
    if (noise) {
        entity.message = noise;
        entity.noise_index = 1; // Mark as having a sound
    }

    // Parse attenuation - prioritizing keyvalue, then flags, then default
    const attenuationKey = context.keyValues.attenuation;
    if (attenuationKey) {
        entity.attenuation = Number.parseFloat(attenuationKey);
    } else if (entity.spawnflags & 1) {
        entity.attenuation = ATTN_STATIC;
    } else if (entity.spawnflags & 2) {
        entity.attenuation = ATTN_NONE;
    } else {
        entity.attenuation = ATTN_NORM;
    }

    if (context.keyValues.volume) {
        entity.volume = Number.parseFloat(context.keyValues.volume);
    } else {
        entity.volume = 1.0;
    }

    if (entity.spawnflags & SPEAKER_SPAWNFLAGS.LoopedOn) {
        entity.sound = entity.noise_index;
    }

    entity.use = speakerUse(context.entities);
    entity.solid = Solid.Not;
  });
}

const speakerUse = bound('entities/target/speaker:use', (entities): NonNullable<Entity['use']> => (self, other, activator) => targetSpeakerUse(self, other, activator ?? null, { entities }));
