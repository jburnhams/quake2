import { Entity, MoveType, Solid, ServerFlags } from '../entity.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry, SpawnContext } from '../spawn.js';
import { scaleVec3 } from '@quake2ts/shared';
import { funcTrainFind, trainUse } from '../train.js';
import { moveinfo } from '../movers.js';
import { bound } from '../../save/saveable.js';

// ============================================================================
// MISC VIPER
// ============================================================================

function miscFlyerUse(self: Entity, activator: Entity | null | undefined, context: EntitySystem): void {
    self.svflags &= ~ServerFlags.NoClient;
    self.use = miscFlyerUse_use(context);
    trainUse(self, activator ?? null, context);
}

export function registerMiscViper(registry: SpawnRegistry) {
    registry.register('misc_viper', (entity: Entity, context: SpawnContext) => {
        const sys = context.entities;
        if (!entity.target) {
            context.warn(`${entity.classname} without a target`);
            context.free(entity);
            return;
        }

        if (!entity.speed) entity.speed = 300;

        entity.movetype = MoveType.Push;
        entity.solid = Solid.Not;
        entity.modelindex = sys.modelIndex('models/ships/viper/tris.md2');
        entity.mins = { x: -16, y: -16, z: 0 };
        entity.maxs = { x: 16, y: 16, z: 32 };

        entity.think = registerMiscViper_think(sys);
        entity.nextthink = sys.timeSeconds + 0.1;
        entity.use = registerMiscViper_use(sys);

        entity.svflags |= ServerFlags.NoClient;
        const mi = moveinfo(entity);
        mi.speed = entity.speed;
        mi.accel = entity.speed;
        mi.decel = entity.speed;

        sys.linkentity(entity);
    });
}

// ============================================================================
// MISC STROGG SHIP
// ============================================================================

export function registerMiscStroggShip(registry: SpawnRegistry) {
    registry.register('misc_strogg_ship', (entity: Entity, context: SpawnContext) => {
        const sys = context.entities;
        if (!entity.target) {
            context.warn(`${entity.classname} without a target`);
            context.free(entity);
            return;
        }

        if (!entity.speed) entity.speed = 300;

        entity.movetype = MoveType.Push;
        entity.solid = Solid.Not;
        entity.modelindex = sys.modelIndex('models/ships/strogg1/tris.md2');
        entity.mins = { x: -16, y: -16, z: 0 };
        entity.maxs = { x: 16, y: 16, z: 32 };

        entity.think = registerMiscStroggShip_think(sys);
        entity.nextthink = sys.timeSeconds + 0.1;
        entity.use = registerMiscStroggShip_use(sys);

        entity.svflags |= ServerFlags.NoClient;
        const mi = moveinfo(entity);
        mi.speed = entity.speed;
        mi.accel = entity.speed;
        mi.decel = entity.speed;

        sys.linkentity(entity);
    });

    registry.register('misc_transport', (entity: Entity, context: SpawnContext) => {
        const sys = context.entities;
        if (!entity.target) {
            context.warn(`${entity.classname} without a target`);
            context.free(entity);
            return;
        }

        if (!entity.speed) entity.speed = 300;

        entity.movetype = MoveType.Push;
        entity.solid = Solid.Not;
        entity.modelindex = sys.modelIndex('models/objects/ship/tris.md2');
        entity.mins = { x: -16, y: -16, z: 0 };
        entity.maxs = { x: 16, y: 16, z: 32 };

        entity.think = registerMiscStroggShip_think2(sys);
        entity.nextthink = sys.timeSeconds + 0.1;
        entity.use = registerMiscStroggShip_use2(sys);

        entity.svflags |= ServerFlags.NoClient;
        const mi = moveinfo(entity);
        mi.speed = entity.speed;
        mi.accel = entity.speed;
        mi.decel = entity.speed;

        if (!(entity.spawnflags & 1)) { // SPAWNFLAG_TRAIN_START_ON
            entity.spawnflags |= 1;
        }

        sys.linkentity(entity);
    });
}

// ============================================================================
// MISC VIPER BOMB
// ============================================================================

function misc_viper_bomb_touch(self: Entity, other: Entity | null, context: EntitySystem) {
    context.useTargets(self, self.activator || null);

    self.origin = { ...self.origin, z: self.absmin.z + 1 };
    // Radius damage
    // T_RadiusDamage...
    // BecomeExplosion2...
    context.free(self); // Placeholder
}

function misc_viper_bomb_prethink(self: Entity, context: EntitySystem) {
    self.groundentity = null;

    // float diff = (self->timestamp - level.time);
    const diff = (self.timestamp - context.timeSeconds);
    const clampDiff = diff < -1.0 ? -1.0 : diff;

    // vec3_t v = self->moveinfo.dir * (1.0f + diff);
    // v[2] = diff;
    // self->s.angles = vectoangles(v);

    self.nextthink = context.timeSeconds + 0.1; // runFrame logic usually handles prethink every frame
}

function misc_viper_bomb_use(self: Entity, other: Entity | null, activator: Entity | null, context: EntitySystem) {
    const viper = context.find((ent) => ent.classname === 'misc_viper');

    if (viper && viper.moveinfo && viper.moveinfo.dir) {
        self.velocity = scaleVec3(viper.moveinfo.dir, viper.moveinfo.speed || 0);
        self.moveinfo = { dir: { ...viper.moveinfo.dir } };
    }

    self.solid = Solid.BoundingBox;
    self.svflags &= ~ServerFlags.NoClient;
    // self.effects |= EF_ROCKET;
    self.use = undefined;
    self.movetype = MoveType.Toss;

    // Prethink simulation via think for now? Or hook into system prethink?
    // entity.ts doesn't have prethink.
    // We'll use think with 0.1 delay or similar.
    self.think = misc_viper_bomb_use_think(context);
    self.nextthink = context.timeSeconds + 0.1;

    self.touch = misc_viper_bomb_use_touch(context);
    self.activator = activator;
    self.timestamp = context.timeSeconds;
}

export function registerMiscViperBomb(registry: SpawnRegistry) {
    registry.register('misc_viper_bomb', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.Not;
        entity.mins = { x: -8, y: -8, z: -8 };
        entity.maxs = { x: 8, y: 8, z: 8 };
        entity.modelindex = context.entities.modelIndex("models/objects/bomb/tris.md2");

        if (!entity.dmg) entity.dmg = 1000;

        entity.use = registerMiscViperBomb_use(context.entities);
        entity.svflags |= ServerFlags.NoClient;

        context.entities.linkentity(entity);
    });
}

// ============================================================================
// MISC BIG VIPER
// ============================================================================

export function registerMiscBigViper(registry: SpawnRegistry) {
    registry.register('misc_bigviper', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.BoundingBox;
        entity.mins = { x: -176, y: -120, z: -24 };
        entity.maxs = { x: 176, y: 120, z: 72 };
        entity.modelindex = context.entities.modelIndex("models/ships/bigviper/tris.md2");
        context.entities.linkentity(entity);
    });
}

// Callbacks entities hold, named so a save can restore them.
const miscFlyerUse_use = bound('entities/misc/flyers:miscFlyerUse_use', (context: EntitySystem): NonNullable<Entity['use']> => (ent, _other, act) => trainUse(ent, act ?? null, context));
const registerMiscViper_think = bound('entities/misc/flyers:registerMiscViper_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => funcTrainFind(self, sys));
const registerMiscViper_use = bound('entities/misc/flyers:registerMiscViper_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => miscFlyerUse(self, activator, sys));
const registerMiscStroggShip_think = bound('entities/misc/flyers:registerMiscStroggShip_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => funcTrainFind(self, sys));
const registerMiscStroggShip_use = bound('entities/misc/flyers:registerMiscStroggShip_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => miscFlyerUse(self, activator, sys));
const registerMiscStroggShip_think2 = bound('entities/misc/flyers:registerMiscStroggShip_think2', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => funcTrainFind(self, sys));
const registerMiscStroggShip_use2 = bound('entities/misc/flyers:registerMiscStroggShip_use2', (sys: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => miscFlyerUse(self, activator, sys));
const misc_viper_bomb_use_think = bound('entities/misc/flyers:misc_viper_bomb_use_think', (context: EntitySystem): NonNullable<Entity['think']> => (ent) => misc_viper_bomb_prethink(ent, context));
const misc_viper_bomb_use_touch = bound('entities/misc/flyers:misc_viper_bomb_use_touch', (context: EntitySystem): NonNullable<Entity['touch']> => (s, o) => misc_viper_bomb_touch(s, o, context));
const registerMiscViperBomb_use = bound('entities/misc/flyers:registerMiscViperBomb_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other, activator) => misc_viper_bomb_use(self, other, activator ?? null, sys));
