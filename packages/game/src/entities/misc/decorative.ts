import { Entity, MoveType, Solid, ServerFlags, EntityEffects } from '../entity.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry, SpawnContext } from '../spawn.js';
import { ATTN_NONE, ATTN_NORM, RenderFx, SoundChannel } from '@quake2ts/shared';
import { bound } from '../../save/saveable.js';
import { roundMs } from '../utils.js';


// ============================================================================
// MISC SATELLITE DISH
// ============================================================================

function misc_satellite_dish_think(self: Entity, context: EntitySystem) {
    self.frame++;
    if (self.frame < 38) {
        self.nextthink = context.timeSeconds + 0.1;
    }
}

function misc_satellite_dish_use(self: Entity, other: Entity | null, activator: Entity | null, context: EntitySystem) {
    self.frame = 0;
    self.think = misc_satellite_dish_use_think(context);
    self.nextthink = context.timeSeconds + 0.1;
}

export function registerMiscSatelliteDish(registry: SpawnRegistry) {
    registry.register('misc_satellite_dish', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.BoundingBox;
        entity.mins = { x: -64, y: -64, z: 0 };
        entity.maxs = { x: 64, y: 64, z: 128 };
        entity.modelindex = context.entities.modelIndex("models/objects/satellite/tris.md2");
        entity.use = registerMiscSatelliteDish_use(context.entities);
        context.entities.linkentity(entity);
    });
}

// ============================================================================
// MISC BLACKHOLE
// ============================================================================

const SPAWNFLAG_BLACKHOLE_AUTO_NOISE = 1;

function misc_blackhole_think(self: Entity, context: EntitySystem) {
    if (self.timestamp <= context.timeSeconds) {
        self.frame++;
        if (self.frame >= 19) self.frame = 0;
        self.timestamp = roundMs(context.timeSeconds + 0.1);
    }

    if (self.spawnflags & SPAWNFLAG_BLACKHOLE_AUTO_NOISE) {
        const dt = context.frameTimeSeconds;
        self.angles = {
            x: Math.fround(self.angles.x + Math.fround(50 * dt)),
            y: Math.fround(self.angles.y + Math.fround(50 * dt)),
            z: self.angles.z
        };
    }

    self.nextthink = roundMs(context.timeSeconds + context.frameTimeSeconds);
}

function misc_blackhole_use(self: Entity, other: Entity | null, activator: Entity | null, context: EntitySystem) {
    context.free(self);
}

export function registerMiscBlackhole(registry: SpawnRegistry) {
    registry.register('misc_blackhole', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.Not;
        entity.mins = { x: -64, y: -64, z: 0 };
        entity.maxs = { x: 64, y: 64, z: 8 };
        entity.modelindex = context.entities.modelIndex("models/objects/black/tris.md2");
        entity.renderfx |= RenderFx.Translucent; // RF_TRANSLUCENT

        entity.use = registerMiscBlackhole_use(context.entities);
        entity.think = registerMiscBlackhole_think(context.entities);
        entity.nextthink = roundMs(context.entities.timeSeconds + 0.05); // 20_hz

        if (entity.spawnflags & SPAWNFLAG_BLACKHOLE_AUTO_NOISE) {
            entity.sound = context.entities.soundIndex('world/blackhole.wav');
            entity.loop_attenuation = ATTN_NORM;
        }

        context.entities.linkentity(entity);
    });
}

// ============================================================================
// MISC EASTER
// ============================================================================

function misc_eastertank_think(self: Entity, context: EntitySystem) {
    self.frame++;
    if (self.frame < 293) {
        self.nextthink = context.timeSeconds + 0.1;
    } else {
        self.frame = 254;
        self.nextthink = context.timeSeconds + 0.1;
    }
}

export function registerMiscEasterTank(registry: SpawnRegistry) {
    registry.register('misc_eastertank', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.BoundingBox;
        entity.mins = { x: -32, y: -32, z: -16 };
        entity.maxs = { x: 32, y: 32, z: 32 };
        entity.modelindex = context.entities.modelIndex("models/monsters/tank/tris.md2");
        entity.frame = 254;
        entity.think = registerMiscEasterTank_think(context.entities);
        entity.nextthink = context.entities.timeSeconds + (context.entities.ruleset === 'v321' ? 0.1 : 0.05);
        context.entities.linkentity(entity);
    });
}

function misc_easterchick_think(self: Entity, context: EntitySystem) {
    self.frame++;
    if (self.frame < 247) {
        self.nextthink = context.timeSeconds + 0.1;
    } else {
        self.frame = 208;
        self.nextthink = context.timeSeconds + 0.1;
    }
}

export function registerMiscEasterChick(registry: SpawnRegistry) {
    registry.register('misc_easterchick', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.BoundingBox;
        entity.mins = { x: -32, y: -32, z: 0 };
        entity.maxs = { x: 32, y: 32, z: 32 };
        entity.modelindex = context.entities.modelIndex("models/monsters/bitch/tris.md2");
        entity.frame = 208;
        entity.think = registerMiscEasterChick_think(context.entities);
        entity.nextthink = context.entities.timeSeconds + (context.entities.ruleset === 'v321' ? 0.1 : 0.05);
        context.entities.linkentity(entity);
    });
}

function misc_easterchick2_think(self: Entity, context: EntitySystem) {
    self.frame++;
    if (self.frame < 287) {
        self.nextthink = context.timeSeconds + 0.1;
    } else {
        self.frame = 248;
        self.nextthink = context.timeSeconds + 0.1;
    }
}

export function registerMiscEasterChick2(registry: SpawnRegistry) {
    registry.register('misc_easterchick2', (entity: Entity, context: SpawnContext) => {
        entity.movetype = MoveType.None;
        entity.solid = Solid.BoundingBox;
        entity.mins = { x: -32, y: -32, z: 0 };
        entity.maxs = { x: 32, y: 32, z: 32 };
        entity.modelindex = context.entities.modelIndex("models/monsters/bitch/tris.md2");
        entity.frame = 248;
        entity.think = registerMiscEasterChick2_think(context.entities);
        entity.nextthink = context.entities.timeSeconds + (context.entities.ruleset === 'v321' ? 0.1 : 0.05); // 20_hz in rerelease
        context.entities.linkentity(entity);
    });
}

// Callbacks entities hold, named so a save can restore them.
const misc_satellite_dish_use_think = bound('entities/misc/decorative:misc_satellite_dish_use_think', (context: EntitySystem): NonNullable<Entity['think']> => (ent) => misc_satellite_dish_think(ent, context));
const registerMiscSatelliteDish_use = bound('entities/misc/decorative:registerMiscSatelliteDish_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other, activator) => misc_satellite_dish_use(self, other, activator ?? null, sys));
const registerMiscBlackhole_use = bound('entities/misc/decorative:registerMiscBlackhole_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other, activator) => misc_blackhole_use(self, other, activator ?? null, sys));
const registerMiscBlackhole_think = bound('entities/misc/decorative:registerMiscBlackhole_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => misc_blackhole_think(self, sys));
const registerMiscEasterTank_think = bound('entities/misc/decorative:registerMiscEasterTank_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => misc_eastertank_think(self, sys));
const registerMiscEasterChick_think = bound('entities/misc/decorative:registerMiscEasterChick_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => misc_easterchick_think(self, sys));
const registerMiscEasterChick2_think = bound('entities/misc/decorative:registerMiscEasterChick2_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => misc_easterchick2_think(self, sys));

// ============================================================================
// MISC CTF BANNERS (rerelease ctf/g_ctf.cpp:2168-2207)
// ============================================================================

const SPAWNFLAG_CTF_BANNER_BLUE = 1;

function misc_ctf_banner_think(self: Entity, context: EntitySystem) {
    self.frame = (self.frame + 1) % 16;
    self.nextthink = roundMs(context.timeSeconds + 0.1);
}

const misc_ctf_banner_think_bound = bound('entities/misc/decorative:misc_ctf_banner_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => misc_ctf_banner_think(self, sys));

function spawnCtfBanner(entity: Entity, context: SpawnContext, model: string) {
    const sys = context.entities;
    entity.movetype = MoveType.None;
    entity.solid = Solid.Not;
    entity.modelindex = sys.modelIndex(model);
    if (entity.spawnflags & SPAWNFLAG_CTF_BANNER_BLUE) entity.skin = 1;
    entity.frame = sys.rng.irandom(16);
    sys.linkentity(entity);
    entity.think = misc_ctf_banner_think_bound(sys);
    entity.nextthink = roundMs(sys.timeSeconds + 0.1);
}

export function registerMiscCtfBanners(registry: SpawnRegistry) {
    registry.register('misc_ctf_banner', (entity: Entity, context: SpawnContext) => {
        spawnCtfBanner(entity, context, 'models/ctf/banner/tris.md2');
    });
    registry.register('misc_ctf_small_banner', (entity: Entity, context: SpawnContext) => {
        spawnCtfBanner(entity, context, 'models/ctf/banner/small.md2');
    });
}

// ============================================================================
// MISC AMB4 (rerelease xatrix/g_xatrix_misc.cpp:120-134)
// ============================================================================

function amb4_think(self: Entity, context: EntitySystem) {
    self.nextthink = roundMs(context.timeSeconds + 2.7);
    context.sound(self, SoundChannel.Voice, 'world/amb4.wav', 1, ATTN_NONE, 0);
}

const amb4_think_bound = bound('entities/misc/decorative:amb4_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => amb4_think(self, sys));

export function registerMiscAmb4(registry: SpawnRegistry) {
    registry.register('misc_amb4', (entity: Entity, context: SpawnContext) => {
        const sys = context.entities;
        entity.think = amb4_think_bound(sys);
        entity.nextthink = roundMs(sys.timeSeconds + 1.0);
        sys.soundIndex('world/amb4.wav');
        sys.linkentity(entity);
    });
}
