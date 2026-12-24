import { Entity, MoveType, Solid, ServerFlags } from '../entity.js';
import { setWarnSink, warnFor } from '../warn.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry } from '../spawn.js';
import { initTrigger } from './common.js';
import { saveable, bound } from '../../save/saveable.js';

const TELEPORT_SPAWNFLAGS = {
  StartOn: 1 << 3,
} as const;

function teleportTouch(
  self: Entity,
  other: Entity | null,
  entities: EntitySystem,
  warn: (message: string) => void,
): void {
  if (!other) {
    return;
  }
  if (self.delay > 0) {
    return;
  }

  const destination = entities.pickTarget(self.target);
  if (!destination) {
    warn('trigger_teleport target not found');
    return;
  }

  const destOrigin = {
    x: destination.origin.x,
    y: destination.origin.y,
    z: destination.origin.z + 10,
  } as const;

  other.origin = { ...destOrigin };
  other.old_origin = { ...destOrigin };
  other.velocity = { x: 0, y: 0, z: 0 };
  other.groundentity = null;
  other.angles = { ...destination.angles };

  // TODO: Teleport effects
  entities.killBox(other);
}

export function registerTriggerTeleport(registry: SpawnRegistry): void {
  registry.register('trigger_teleport', (entity, context) => {
    if (!entity.wait) {
      entity.wait = 0.2;
    }

    initTrigger(entity, context.keyValues, context.entities.ruleset === 'v321');

    if (entity.targetname) {
      entity.use = registerTriggerTeleport_use;
      if ((entity.spawnflags & TELEPORT_SPAWNFLAGS.StartOn) === 0) {
        entity.delay = 1; // 1 means disabled for logic check above
      }
    }

    setWarnSink(context.entities, context.warn);
    entity.touch = teleportTouchFor(context.entities);
  });
}

// Callbacks entities hold, named so a save can restore them.
const registerTriggerTeleport_use = saveable<NonNullable<Entity['use']>>('entities/triggers/teleport:registerTriggerTeleport_use', (self) => {
        self.delay = self.delay > 0 ? 0 : 1;
      });
const teleportTouchFor = bound('entities/triggers/teleport:touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => teleportTouch(self, other, sys, warnFor(sys)));
