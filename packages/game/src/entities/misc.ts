import type { SpawnRegistry, SpawnFunction } from './spawn.js';
import { MoveType, Solid, ServerFlags, Entity, EntityFlags, CollisionSurface, DeadFlag } from './entity.js';
import { EntitySystem } from './system.js';
import { DamageMod } from '../combat/damageMods.js';
import { ATTN_NORM, closestPointToBox, CollisionPlane, EntityEvent, MASK_MONSTERSOLID, PmFlag, ServerCommand, SoundChannel, TempEntity, Vec3, ZERO_VEC3 } from '@quake2ts/shared';
import { MulticastType } from '../imports.js';
import { AIFlags } from '../ai/constants.js';
import { GIB_HEAD, ThrowGib321, ThrowGibs, ThrowHead321 } from './monsters/support.js';
import { EntityEffects } from './enums.js';
import { T_Damage } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { M_CatagorizePosition, M_WorldEffects, M_droptofloor } from '../ai/monsterStart.js';
import { M_walkmove, vectoyaw } from '../ai/m_move.js';
import { MASK_MONSTERSOLID_321 } from '../ai/m_move321.js';
import { registerMiscViper, registerMiscViperBomb, registerMiscStroggShip, registerMiscBigViper } from './misc/flyers.js';
import { registerMiscViperMissile } from './misc/viperMissile.js';
import { registerMiscSatelliteDish, registerMiscBlackhole, registerMiscEasterTank, registerMiscEasterChick, registerMiscEasterChick2, registerMiscCtfBanners, registerMiscAmb4 } from './misc/decorative.js';
import { registerFuncClock, registerTargetString, registerTargetCharacter, registerMiscFlare, registerMiscHologram, registerMiscFireball, registerInfoLandmark, registerInfoWorldText, registerMiscPlayerMannequin, registerMiscModel } from './misc/more_misc.js';
import { saveables, bound } from '../save/saveable.js';


// ============================================================================
// FUNC OBJECT
// ============================================================================

const SPAWNFLAGS_OBJECT_TRIGGER_SPAWN = 1;
const SPAWNFLAGS_OBJECT_ANIMATED = 2;
const SPAWNFLAGS_OBJECT_ANIMATED_FAST = 4;

function func_object_touch(self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) {
    if (!other || !self.dmg) return;
    if (other === self) return;

    // only squash thing we fall on top of
    if (plane && plane.normal && plane.normal.z < 1.0) {
        return;
    }

    if (!other.takedamage) return;

    // We assume self.dmg is set.
    const damage = self.dmg || 100;
    const point = closestPointToBox(other.origin, self.absmin, self.absmax);

    // Since we don't have direct access to 'context.timeSeconds' here for T_Damage,
    // we use 0 or current time if available on self?
    // Entity doesn't store current time.
    // However, T_Damage uses time for powerup checks (quad/invuln).
    // func_object is not a player, so attacker=self means no quad bonus.
    // So time=0 is safe for damage calculation here.
    const time = 0;

    // We also lack access to multicast for effects, so we pass undefined.

    // Cast other/self to any to bypass strict function covariance check between Entity and Damageable
    // TODO: Fix Entity vs Damageable type hierarchy for callbacks
    T_Damage(other as any, self as any, self as any, {x:0, y:0, z:0}, point, plane?.normal || {x:0, y:0, z:1}, damage, 1, 0, DamageMod.CRUSH, time);
}

export const SP_func_object: SpawnFunction = (entity, context) => {
    const isV321 = context.entities.ruleset === 'v321';

    // Adjust bounds
    entity.mins = {
        x: entity.mins.x + 1,
        y: entity.mins.y + 1,
        z: entity.mins.z + 1
    };
    entity.maxs = {
        x: entity.maxs.x - 1,
        y: entity.maxs.y - 1,
        z: entity.maxs.z - 1
    };

    if (!entity.dmg) entity.dmg = 100;


    if (!(entity.spawnflags & SPAWNFLAGS_OBJECT_TRIGGER_SPAWN)) {
        entity.solid = Solid.Bsp;
        entity.movetype = MoveType.Push;
        entity.think = funcObjectReleaseThink(context.entities);
        // 3.21 g_misc.c: level.time + 2 * FRAMETIME (0.2s); rerelease g_misc.cpp:874: level.time + 20_hz (0.05s).
        context.entities.scheduleThink(entity, context.entities.timeSeconds + (isV321 ? 0.2 : 0.05));
    } else {
        entity.solid = Solid.Not;
        entity.movetype = MoveType.Push;
        entity.use = funcObjectUse(context.entities);
        entity.svflags |= ServerFlags.NoClient;
    }

    if (entity.spawnflags & SPAWNFLAGS_OBJECT_ANIMATED) {
        entity.effects |= EntityEffects.AnimAll;
    }
    if (entity.spawnflags & SPAWNFLAGS_OBJECT_ANIMATED_FAST) {
        entity.effects |= EntityEffects.AnimAllFast;
    }

    entity.clipmask = isV321 ? MASK_MONSTERSOLID_321 : MASK_MONSTERSOLID;
    entity.flags |= (1 << 29); // FL_NO_STANDING

    // linkentity done by system
};

/** SP_object_repair / func_object_repair (xatrix/g_xatrix_func.cpp) */
function objectRepairFx(ent: Entity, sys: EntitySystem): void {
    sys.scheduleThink(ent, sys.timeSeconds + ent.delay);
    if (ent.health <= 100) {
        ent.health += 1;
    } else {
        sys.multicast(
            ent.origin,
            MulticastType.Pvs,
            ServerCommand.temp_entity,
            TempEntity.WELDING_SPARKS,
            10,
            ent.origin,
            ZERO_VEC3,
            sys.rng.irandomRange(0xe0, 0xe8),
        );
    }
}

function objectRepairDead(ent: Entity, sys: EntitySystem): void {
    sys.useTargets(ent, ent);
    ent.think = objectRepairDead_think(sys);
    sys.scheduleThink(ent, sys.timeSeconds + 0.1);
}

function objectRepairSparks(ent: Entity, sys: EntitySystem): void {
    if (ent.health <= 0) {
        ent.think = objectRepairSparks_think(sys);
        sys.scheduleThink(ent, sys.timeSeconds + 0.1);
        return;
    }
    sys.scheduleThink(ent, sys.timeSeconds + ent.delay);
    sys.multicast(
        ent.origin,
        MulticastType.Pvs,
        ServerCommand.temp_entity,
        TempEntity.WELDING_SPARKS,
        10,
        ent.origin,
        ZERO_VEC3,
        sys.rng.irandomRange(0xe0, 0xe8),
    );
}

export const SP_object_repair: SpawnFunction = (ent, context) => {
    const sys = context.entities;
    ent.movetype = MoveType.None;
    ent.solid = Solid.BoundingBox;
    ent.classname = 'object_repair';
    ent.mins = { x: -8, y: -8, z: 8 };
    ent.maxs = { x: 8, y: 8, z: 8 };
    ent.think = SP_object_repair_think(sys);
    sys.scheduleThink(ent, sys.timeSeconds + 1.0);
    ent.health = 100;
    if (!ent.delay) ent.delay = 1.0;
};

// ============================================================================
// GIBS
// ============================================================================

function gib_die(self: Entity, inflictor: Entity | null, attacker: Entity | null, damage: number, point: Vec3, mod: DamageMod) {
    // G_FreeEdict(self); // If using context.free, we need context.
    // We can attach a free helper via closure in spawn function?
    // Or just set think to free.
    // For now, let's assume system handles garbage collection if health <= 0 eventually or think function kills it.
    // Replicating: if (mod == MOD_CRUSH) G_FreeEdict(self);
    // Since we don't have full context here easily without a factory closure, we skip logic for now.
}

/** SP_misc_gib_arm, _leg and _head */
function spawn_gib(entity: Entity, model: string, context: { entities: EntitySystem }) {
    context.entities.setModel(entity, model);
    entity.solid = Solid.Not;
    entity.effects |= EntityEffects.Gib;
    entity.takedamage = true;
    entity.die = gib_die;
    entity.movetype = MoveType.Toss;
    entity.deadflag = DeadFlag.Dead;

    const rng = context.entities.rng;
    if (context.entities.ruleset === 'v321') {
        // 3.21 SP_misc_gib_*: random()*200 on each axis (three rand() draws, which frandomMax would take from the
        // rerelease generator instead), SVF_MONSTER, freed after 30 s
        entity.svflags |= ServerFlags.Monster;
        const x = Math.fround(rng.frandom() * 200);
        const y = Math.fround(rng.frandom() * 200);
        const z = Math.fround(rng.frandom() * 200);
        entity.avelocity = { x, y, z };
        entity.think = gibFree(context.entities);
        context.entities.scheduleThink(entity, context.entities.timeSeconds + 30);
        context.entities.linkentity(entity);
        return;
    }
    const x = rng.frandomMax(200);
    const y = rng.frandomMax(200);
    const z = rng.frandomMax(200);
    entity.avelocity = { x, y, z };

    entity.think = gibFree(context.entities);
    context.entities.scheduleThink(entity, context.entities.timeSeconds + 10);
    context.entities.linkentity(entity);
}

// ============================================================================
// REGISTRATION
// ============================================================================

export function registerMiscSpawns(registry: SpawnRegistry) {
  registry.register('misc_teleporter', (entity, context) => {
    const sys = context.entities;
    const SPAWNFLAG_TELEPORTER_NO_SOUND = 1;
    const SPAWNFLAG_TELEPORTER_N64_EFFECT = 4;

    sys.setModel(entity, 'models/objects/dmspot/tris.md2');
    entity.skin = 1;
    entity.effects = (entity.spawnflags & SPAWNFLAG_TELEPORTER_N64_EFFECT)
      ? 0x00400000 // EF_TELEPORTER2
      : EntityEffects.Teleporter;
    if (!(entity.spawnflags & SPAWNFLAG_TELEPORTER_NO_SOUND)) {
      entity.sound = sys.soundIndex('world/amb10.wav');
    }
    entity.solid = Solid.BoundingBox;
    entity.mins = { x: -32, y: -32, z: -24 };
    entity.maxs = { x: 32, y: 32, z: -16 };
    sys.linkentity(entity);

    if (!entity.target) return;

    const trig = sys.spawn();
    trig.solid = Solid.Trigger;
    trig.target = entity.target;
    trig.owner = entity;
    trig.origin = { ...entity.origin };
    trig.mins = { x: -8, y: -8, z: 8 };
    trig.maxs = { x: 8, y: 8, z: 24 };
    trig.touch = teleporterTouch(sys);
    sys.linkentity(trig);
  });

  registry.register('misc_nuke', (entity, context) => {
    entity.use = registerMiscSpawns_use(context.entities);
  });

  registry.register('misc_teleporter_dest', (entity, context) => {
    const sys = context.entities;
    sys.setModel(entity, 'models/objects/dmspot/tris.md2');
    entity.skin = 0;
    entity.solid = Solid.BoundingBox;
    entity.mins = { x: -32, y: -32, z: -24 };
    entity.maxs = { x: 32, y: 32, z: -16 };
    sys.linkentity(entity);
  });

  // SP_misc_banner: the origin is the bottom of the banner, which waves through 16 frames at 10 Hz.
  registry.register('misc_banner', (entity, context) => {
    const sys = context.entities;
    entity.movetype = MoveType.None;
    entity.solid = Solid.Not;
    entity.modelindex = sys.modelIndex('models/objects/banner/tris.md2');
    entity.frame = sys.rng.irandom(16);
    sys.linkentity(entity);

    entity.think = registerMiscSpawns_think(sys);
    entity.nextthink = sys.timeSeconds + 0.1;
  });

  // g_misc.c SP_misc_deadsoldier: a corpse; shots and dead-monster masks hit it, players walk over it.
  registry.register('misc_deadsoldier', (entity, context) => {
    if (context.entities.deathmatch) {
      // auto-remove for deathmatch
      context.free(entity);
      return;
    }
    entity.movetype = MoveType.None;
    entity.solid = Solid.BoundingBox;
    entity.model = 'models/deadbods/dude/tris.md2';
    entity.modelindex = context.entities.modelIndex(entity.model);
    entity.mins = { x: -16, y: -16, z: 0 };
    // ON_BACK ON_STOMACH BACK_DECAP FETAL_POS SIT_DECAP IMPALED; defaults to frame 0
    const poses = [2, 4, 8, 16, 32];
    const pose = poses.findIndex((flag) => entity.spawnflags & flag);
    entity.frame = pose < 0 ? 0 : pose + 1;
    entity.maxs = { x: 16, y: 16, z: 16 };
    entity.deadflag = DeadFlag.Dead;
    entity.takedamage = true;
    // nb: SVF_MONSTER is here so it bleeds
    entity.svflags |= ServerFlags.Monster | ServerFlags.DeadMonster;
    // misc_deadsoldier_die: enough damage (health below -30) gibs it
    entity.die = registerMiscSpawns_die(context.entities);
    entity.monsterinfo.aiflags |= AIFlags.GoodGuy | AIFlags.DoNotCount;
    context.entities.linkentity(entity);
  });

  registry.register('misc_gib_arm', (entity, context) => {
    spawn_gib(entity, "models/objects/gibs/arm/tris.md2", context);
  });

  registry.register('misc_gib_leg', (entity, context) => {
    spawn_gib(entity, "models/objects/gibs/leg/tris.md2", context);
  });

  registry.register('misc_gib_head', (entity, context) => {
    spawn_gib(entity, "models/objects/gibs/head/tris.md2", context);
  });

  registry.register('func_object', SP_func_object);
  registry.register('func_object_repair', SP_object_repair);
  registerMiscViper(registry);
  registerMiscViperBomb(registry);
  registerMiscViperMissile(registry);
  registerMiscStroggShip(registry);
  registerMiscBigViper(registry);
  registerMiscSatelliteDish(registry);
  registerMiscBlackhole(registry);
  registerMiscEasterTank(registry);
  registerMiscEasterChick(registry);
  registerMiscEasterChick2(registry);
  registerMiscCtfBanners(registry);
  registerMiscAmb4(registry);
  registerFuncClock(registry);
  registerTargetString(registry);
  registerTargetCharacter(registry);
  registerMiscFlare(registry);
  registerMiscHologram(registry);
  registerMiscFireball(registry);
  registerInfoLandmark(registry);
  registerInfoWorldText(registry);
  registerMiscPlayerMannequin(registry);
  registerMiscModel(registry);
}

// Callbacks entities hold, named so a save can restore them.
const objectRepairDead_think = bound('entities/misc:objectRepairDead_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => objectRepairFx(e, sys));
const objectRepairSparks_think = bound('entities/misc:objectRepairSparks_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => objectRepairDead(e, sys));
const SP_object_repair_think = bound('entities/misc:SP_object_repair_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => objectRepairSparks(e, sys));
const registerMiscSpawns_use = bound('entities/misc:registerMiscSpawns_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => {
      sys.forEachEntity((ent) => {
        if (!ent.inUse || !ent.takedamage) return;
        T_Damage(
          ent as unknown as Parameters<typeof T_Damage>[0],
          self as unknown as Parameters<typeof T_Damage>[1],
          (activator ?? self) as unknown as Parameters<typeof T_Damage>[2],
          ZERO_VEC3,
          ent.origin,
          ZERO_VEC3,
          100000,
          0,
          DamageFlags.NO_PROTECTION,
          DamageMod.TELEFRAG,
          sys.timeSeconds,
          undefined,
          undefined,
          sys,
        );
      });
    });
const registerMiscSpawns_think = bound('entities/misc:registerMiscSpawns_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => {
      self.frame = (self.frame + 1) % 16;
      self.nextthink = sys.timeSeconds + 0.1;
    });
const registerMiscSpawns_die = bound('entities/misc:registerMiscSpawns_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, _inflictor, _attacker, damage) => {
      const classic = sys.ruleset === 'v321';
      if (self.health > (classic ? -80 : -30)) return;
      sys.sound(self, SoundChannel.Body, 'misc/udeath.wav', 1, ATTN_NORM, 0);
      if (classic) {
        // 3.21: four ThrowGib calls, then ThrowHead
        for (let n = 0; n < 4; n++) ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, 0, sys);
        ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, 0, sys);
        return;
      }
      ThrowGibs(self, damage, [
        { count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
      ], sys);
    });

saveables('entities/misc', { func_object_touch, SP_func_object, SP_object_repair, gib_die });

// Thinks, named so a save can restore them.
const TELEPORTER_NO_EFFECT = 2;

function funcObjectRelease(self: Entity, sys: EntitySystem): void {
  self.movetype = MoveType.Toss;
  self.touch = sys.ruleset === 'v321' ? funcObjectTouch321(sys) : funcObjectTouchRerelease(sys);
}

const funcObjectTouchRerelease = bound('entities/misc:funcObjectTouchRerelease', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other, plane) => {
  if (!other || !self.dmg || other === self) return;
  // g_misc.cpp:827-837: only squash thing we fall on top of
  if (plane && plane.normal && plane.normal.z < 1.0) return;
  if (!other.takedamage) return;
  if ((other.damage_debounce_time ?? 0) > sys.timeSeconds) return;
  const point = closestPointToBox(other.origin, self.absmin, self.absmax);
  const multicast = typeof sys.multicast === 'function' ? sys.multicast.bind(sys) : undefined;
  T_Damage(
    other as any,
    self as any,
    self as any,
    ZERO_VEC3,
    point,
    plane?.normal || { x: 0, y: 0, z: 1 },
    self.dmg || 100,
    1,
    0,
    DamageMod.CRUSH,
    sys.timeSeconds,
    multicast,
    undefined,
    sys,
  );
  other.damage_debounce_time = Math.round((sys.timeSeconds + 0.1) * 1000) / 1000;
});

const funcObjectReleaseThink = bound('entities/misc:funcObjectReleaseThink', (sys: EntitySystem) => (e: Entity) => funcObjectRelease(e, sys));

const funcObjectUse = bound('entities/misc:funcObjectUse', (sys: EntitySystem): NonNullable<Entity['use']> => (self) => {
  self.solid = Solid.Bsp;
  self.svflags &= ~ServerFlags.NoClient;
  self.use = undefined;
  if (sys.ruleset === 'v321') {
    sys.killBox(self);
    funcObjectRelease(self, sys);
  } else {
    funcObjectRelease(self, sys);
    sys.killBox(self);
  }
});

const gibFree = bound('entities/misc:gibFree', (sys: EntitySystem) => (self: Entity) => sys.free(self));

const teleporterTouch = bound('entities/misc:teleporterTouch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => {
  if (!other || !other.client || !self.target) return;
  const dest = sys.pickTarget(self.target);
  if (!dest) return;
  sys.imports.unlinkentity?.(other);
  const destOrigin = { x: dest.origin.x, y: dest.origin.y, z: dest.origin.z + 10 };
  other.origin = { ...destOrigin };
  other.old_origin = { ...destOrigin };
  other.velocity = { x: 0, y: 0, z: 0 };
  other.client.pm_time = sys.ruleset === 'v321' ? 20 : 160;
  other.client.pm_flags |= PmFlag.TimeTeleport;
  const ev = (self.owner && (self.owner.spawnflags & TELEPORTER_NO_EFFECT))
    ? EntityEvent.OtherTeleport
    : EntityEvent.PlayerTeleport;
  if (self.owner) self.owner.event = ev;
  other.event = ev;
  const cmdAngles = other.client.cmd_angles ?? { x: 0, y: 0, z: 0 };
  other.client.delta_angles = {
    x: dest.angles.x - cmdAngles.x,
    y: dest.angles.y - cmdAngles.y,
    z: dest.angles.z - cmdAngles.z,
  };
  const facing = { x: 0, y: dest.angles.y, z: 0 };
  other.angles = { ...facing };
  if (other.client.ps) other.client.ps.viewangles = { ...facing };
  other.client.v_angle = { ...facing };
  sys.linkentity(other);
});

const funcObjectTouch321 = bound('entities/misc:funcObjectTouch321', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other, plane) => {
  if (!other || other === self) return;
  // g_misc.c: only squash thing we fall on top of
  if (!plane || !plane.normal || plane.normal.z < 1.0) return;
  if (!other.takedamage) return;
  const multicast = typeof sys.multicast === 'function' ? sys.multicast.bind(sys) : undefined;
  T_Damage(
      other as any,
      self as any,
      self as any,
      ZERO_VEC3,
      self.origin,
      ZERO_VEC3,
      self.dmg,
      1,
      0,
      DamageMod.CRUSH,
      sys.timeSeconds,
      multicast,
      undefined,
      sys,
  );
});
