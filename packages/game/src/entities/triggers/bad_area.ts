import { Entity, MoveType, Solid, ServerFlags } from '../entity.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry } from '../spawn.js';
import { saveables, bound } from '../../save/saveable.js';

function badAreaTouch(self: Entity, other: Entity | null) {
    if (!other) return;
    if (other.takedamage) {
        // Mark as invalid/dangerous spot for AI
        // In full game this might push AI away or just be used for navigation cost
    }
}

export function registerBadArea(registry: SpawnRegistry): void {
    registry.register('bad_area', (entity, context) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.Trigger;
        entity.touch = badAreaTouch;

        // Auto-remove if lifespan is set (handled by caller logic usually, but here for safety)
        if (entity.nextthink) {
            entity.think = registerBadArea_think(context.entities);
        }
    });
}

// Callbacks entities hold, named so a save can restore them.
const registerBadArea_think = bound('entities/triggers/bad_area:registerBadArea_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => {
                sys.free(self);
            });

saveables('entities/triggers/bad_area', { badAreaTouch });
