/** 3.21 ruleset fixbot: kept as it was before the rerelease port in fixbot.ts. */
import { flymonster_start } from '../../ai/monsterStart.js';
import { addVec3, scaleVec3, subtractVec3, normalizeVec3, vectorToAngles, lengthVec3, Vec3, ZERO_VEC3, copyVec3, vectorToYaw, ServerCommand, TempEntity, MASK_PROJECTILE } from '@quake2ts/shared';
import { MulticastType } from '../../imports.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  monster_think,
  ai_turn,
  AIFlags,
  visible,
  infront,
} from '../../ai/index.js';
import { M_ChangeYaw, M_MoveToGoal, M_walkmove, vectoyaw } from '../../ai/m_move.js';
import { M_ProjectFlashSource } from './support.js';
import { DamageMod } from '../../combat/damageMods.js';
import {
  DeadFlag,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  ServerFlags,
  Solid,
  EntityFlags,
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { throwGibs, GIB_METALLIC } from '../gibs.js';
import { T_Damage, Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { M_CheckBottom } from '../../ai/movement.js';
import { EntitySystem } from '../system.js';
import { createBlasterBolt } from '../projectiles.js';
import { monster_fire_blaster } from './attack.js';
import { fAngleVectors } from '../../fvec.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';

type MutableVec3 = { -readonly [P in keyof Vec3]: Vec3[P] };

const MONSTER_TICK = 0.1;

// Wrappers
function monster_ai_stand(self: Entity, dist: number, context: any): void {
  ai_stand(self, dist, context);
}

function monster_ai_walk(self: Entity, dist: number, context: any): void {
  ai_walk(self, dist, context);
}

function monster_ai_run(self: Entity, dist: number, context: any): void {
  ai_run(self, dist, context);
}

function monster_ai_charge(self: Entity, dist: number, context: any): void {
  ai_charge(self, dist, context);
}

function monster_ai_move(self: Entity, dist: number, context: any): void {
  ai_move(self, dist, context);
}

// Forward declarations
let fixbot_move_stand: MonsterMove;
let fixbot_move_stand2: MonsterMove;
let fixbot_move_roamgoal: MonsterMove;
let fixbot_move_turn: MonsterMove;
let fixbot_move_forward: MonsterMove;
let fixbot_move_walk: MonsterMove;
let fixbot_move_run: MonsterMove;
let fixbot_move_attack2: MonsterMove;
let fixbot_move_laserattack: MonsterMove;
let fixbot_move_weld_start: MonsterMove;
let fixbot_move_weld: MonsterMove;
let fixbot_move_weld_end: MonsterMove;
let fixbot_move_start_attack: MonsterMove;
let fixbot_move_pain3: MonsterMove;
let fixbot_move_painb: MonsterMove;
let fixbot_move_paina: MonsterMove;

const MZ2_HOVER_BLASTER_1 = 1; // Placeholder index

function fixbot_set_fly_parameters(self: Entity, heal: boolean, weld: boolean): void {
    self.monsterinfo.fly_position_time = 0;
    self.monsterinfo.fly_acceleration = 5;
    self.monsterinfo.fly_speed = 110;
    self.monsterinfo.fly_buzzard = false;
    self.monsterinfo.fly_thrusters = false;

    if (heal) {
        self.monsterinfo.fly_min_distance = 100;
        self.monsterinfo.fly_max_distance = 100;
        self.monsterinfo.fly_thrusters = true;
    } else if (weld) {
        self.monsterinfo.fly_min_distance = 24;
        self.monsterinfo.fly_max_distance = 24;
    } else {
        // timid bot
        self.monsterinfo.fly_min_distance = 300;
        self.monsterinfo.fly_max_distance = 500;
    }
}

function fixbot_FindRepairObject(self: Entity, context: EntitySystem): Entity | null {
    const candidates = context.findByRadius(self.origin, 1024);
    for (const ent of candidates) {
        if (ent.classname !== 'object_repair') continue;
        if (ent.health <= 0) continue;
        if (!visible(self, ent, context.trace)) continue;
        return ent;
    }
    return null;
}

function fixbot_FindDeadMonster(self: Entity, context: EntitySystem): Entity | null {
    const radius = 1024;
    const candidates = context.findByRadius(self.origin, radius);
    let best: Entity | null = null;

    for (const ent of candidates) {
        if (ent === self) continue;
        if (!(ent.svflags & ServerFlags.Monster)) continue; // Must be monster
        if (ent.monsterinfo.aiflags & AIFlags.GoodGuy) continue;
        // if (ent.monsterinfo.badMedic...) continue;
        // Check if already has healer?

        if (ent.health > 0) continue; // Must be dead
        if (ent.nextthink && ent.think === context.free) continue; // Should be monster_dead_think but we don't have that easily accessible ref, assuming free means disappearing?
        // Actually dead monsters usually have think = null or specific cleanup.
        // If it's exploding/gibbed, health is very low.
        if (ent.health <= -40) continue; // Gibbed

        if (!visible(self, ent, context.trace)) continue;

        if (!best) {
            best = ent;
            continue;
        }
        if (ent.max_health <= best.max_health) continue; // Pick stronger monster
        best = ent;
    }
    return best;
}

const SPAWNFLAG_FIXBOT_FIXIT = 4;
const SPAWNFLAG_FIXBOT_TAKEOFF = 8;
const SPAWNFLAG_FIXBOT_LANDING = 16;
const SPAWNFLAG_FIXBOT_WORKING = 32;

function bot_goal_check(self: Entity, sys: EntitySystem): void {
    if (!self.owner || !self.owner.inUse || self.owner.goalentity !== self) {
        sys.free(self);
        return;
    }
    self.nextthink = sys.timeSeconds + 0.001;
}

function fixbot_search(self: Entity, context: EntitySystem): boolean {
    if (!self.enemy) {
        const ent = fixbot_FindDeadMonster(self, context);
        if (ent) {
            self.oldenemy = self.enemy;
            self.enemy = ent;
            self.monsterinfo.aiflags |= AIFlags.Medic;
            fixbot_run(self);
            fixbot_set_fly_parameters(self, true, false);
            return true;
        }
    }
    return false;
}

function change_to_roam(self: Entity, context: EntitySystem): void {
    if (fixbot_search(self, context)) return;

    self.monsterinfo.current_move = fixbot_move_roamgoal;

    if (self.spawnflags & SPAWNFLAG_FIXBOT_FIXIT) {
        self.monsterinfo.current_move = fixbot_move_roamgoal;
        self.spawnflags &= ~SPAWNFLAG_FIXBOT_FIXIT;
        self.spawnflags = SPAWNFLAG_FIXBOT_WORKING;
    }
    if (!self.spawnflags) {
        self.monsterinfo.current_move = fixbot_move_stand2;
    }
}

function roam_goal(self: Entity, context: EntitySystem): void {
    const ent = context.spawn();
    ent.classname = 'bot_goal';
    ent.solid = Solid.BoundingBox;
    ent.owner = self;
    ent.think = roam_goal_think(context);
    ent.nextthink = context.timeSeconds + 0.001;
    context.linkentity(ent);

    let oldlen = 0;
    let whichvec: Vec3 = { x: 0, y: 0, z: 0 };

    for (let i = 0; i < 12; i++) {
        const yaw = i < 6 ? self.angles.y + 30 * i : self.angles.y - 30 * (i - 6);
        const { forward } = fAngleVectors({ x: self.angles.x, y: yaw, z: self.angles.z });
        const end: Vec3 = {
            x: self.origin.x + forward.x * 8192,
            y: self.origin.y + forward.y * 8192,
            z: self.origin.z + forward.z * 8192,
        };
        const tr = context.trace(self.origin, null, null, end, self, MASK_PROJECTILE);
        const dx = self.origin.x - tr.endpos.x;
        const dy = self.origin.y - tr.endpos.y;
        const dz = self.origin.z - tr.endpos.z;
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len > oldlen) {
            oldlen = len;
            whichvec = { ...tr.endpos };
        }
    }

    ent.origin = whichvec;
    self.goalentity = self.enemy = ent;
    self.monsterinfo.current_move = fixbot_move_turn;
}

function ai_facing(self: Entity, _dist: number, context: EntitySystem): void {
    if (!self.goalentity) {
        fixbot_stand(self);
        return;
    }
    if (infront(self, self.goalentity)) {
        self.monsterinfo.current_move = fixbot_move_forward;
    } else {
        const v = subtractVec3(self.goalentity.origin, self.origin);
        self.ideal_yaw = vectoyaw(v);
        M_ChangeYaw(self, context);
    }
}

function ai_movetogoal(self: Entity, dist: number, context: EntitySystem): void {
    M_MoveToGoal(self, dist, context);
}

function use_scanner(self: Entity, context: EntitySystem): void {
    const traceFn = (start: Vec3, mins: Vec3 | null, maxs: Vec3 | null, end: Vec3, passent: Entity | null, mask: number) =>
        context.trace(start, mins, maxs, end, passent, mask);
    const candidates = context.findByRadius(self.origin, 1024);
    for (const ent of candidates) {
        if (ent.health >= 100 && ent.classname === 'object_repair' && visible(self, ent, traceFn)) {
            if (self.goalentity && self.goalentity.classname === 'bot_goal') {
                const oldGoal = self.goalentity;
                oldGoal.nextthink = context.timeSeconds + 0.1;
                oldGoal.think = use_scanner_think(context);
            }
            self.goalentity = self.enemy = ent;
            const len = lengthVec3(subtractVec3(self.origin, ent.origin));
            fixbot_set_fly_parameters(self, false, true);
            if (len < 32) {
                self.monsterinfo.current_move = fixbot_move_weld_start;
            }
            return;
        }
    }

    if (!self.goalentity) {
        self.monsterinfo.current_move = fixbot_move_stand;
        return;
    }

    const len = lengthVec3(subtractVec3(self.origin, self.goalentity.origin));
    if (len < 32) {
        if (self.goalentity.classname === 'object_repair') {
            self.monsterinfo.current_move = fixbot_move_weld_start;
        } else {
            const oldGoal = self.goalentity;
            oldGoal.nextthink = context.timeSeconds + 0.1;
            oldGoal.think = use_scanner_think2(context);
            self.goalentity = self.enemy = null;
            self.monsterinfo.current_move = fixbot_move_stand;
        }
        return;
    }

    // bot is stuck: get a new goalentity (m_xatrix_fixbot.cpp:362-383)
    const moved = lengthVec3(subtractVec3(self.origin, self.old_origin));
    if (moved === 0) {
        if (self.goalentity.classname === 'object_repair') {
            self.monsterinfo.current_move = fixbot_move_stand;
        } else {
            const oldGoal = self.goalentity;
            oldGoal.nextthink = context.timeSeconds + 0.1;
            oldGoal.think = use_scanner_think3(context);
            self.goalentity = self.enemy = null;
            self.monsterinfo.current_move = fixbot_move_stand;
        }
    }
}

function fixbot_dead(self: Entity): void {
    self.mins = { x: -16, y: -16, z: -24 };
    self.maxs = { x: 16, y: 16, z: -8 };
    self.movetype = MoveType.Toss;
    // self.svflags |= SVF_DEADMONSTER;
    self.nextthink = -1;
}

function fixbot_die(self: Entity, inflictor: Entity | null, attacker: Entity | null, damage: number, point: Vec3, mod: DamageMod, context: EntitySystem): void {
    context.engine.sound?.(self, 0, 'flyer/flydeth1.wav', 1, 1, 0);
    context.multicast?.(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
    throwGibs(context, self.origin, damage, GIB_METALLIC); // Placeholder for explosion
    self.deadflag = DeadFlag.Dead;
    self.takedamage = false; // Usually dead things don't take damage unless gibbed
    context.free(self); // Explodes, so free?
}

function fixbot_fire_blaster_func(self: Entity, context: EntitySystem): void {
    if (!self.enemy || !self.enemy.inUse) {
        self.monsterinfo.current_move = fixbot_move_run;
        return;
    }

    const vectors = fAngleVectors(self.angles);
    const start = addVec3(self.origin, addVec3(scaleVec3(vectors.forward, 0), addVec3(scaleVec3(vectors.right, 0), scaleVec3(vectors.up, 0)))); // Offset needed
    // M_ProjectFlashSource(self, monster_flash_offset[MZ2_HOVER_BLASTER_1], forward, right, context);

    const end = copyVec3(self.enemy.origin);
    (end as MutableVec3).z += (self.enemy.viewheight || 0);
    const dir = normalizeVec3(subtractVec3(end, start));

    monster_fire_blaster(self, start, dir, 15, 1000, MZ2_HOVER_BLASTER_1, 0, context); // EF_BLASTER
}

function fixbot_fire_laser(self: Entity, context: EntitySystem): void {
    // Repair logic
    if (!self.enemy || !self.enemy.inUse || self.enemy.health <= -40) { // gib_health
        self.monsterinfo.current_move = fixbot_move_stand;
        self.monsterinfo.aiflags &= ~AIFlags.Medic;
        return;
    }

    // Beam effect (monster_fire_dabeam) - NOT IMPLEMENTED in this context usually.
    // We will simulate repair.

    if (self.enemy.health < self.enemy.max_health) {
        self.enemy.health += 5; // Healing rate
        if (self.enemy.health > self.enemy.max_health) self.enemy.health = self.enemy.max_health;
    } else {
        // Resurrect if dead?
        if (self.enemy.deadflag === DeadFlag.Dead) {
             // Resurrect logic (reset flags, health, etc)
             self.enemy.deadflag = DeadFlag.Alive;
             self.enemy.solid = Solid.BoundingBox; // Restore solid
             self.enemy.takedamage = true;
             self.enemy.health = self.enemy.max_health;
             self.enemy.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
             // self.enemy.think = ... (restore think?)
             // This is complex without storing original think.
             // Usually specific monsters have logic to handle resurrection.
             // Or we just heal.
        }

        self.monsterinfo.current_move = fixbot_move_stand;
        self.monsterinfo.aiflags &= ~AIFlags.Medic;
        self.enemy = null;
    }
}

function ai_move2(self: Entity, dist: number, context: EntitySystem): void {
    if (!self.goalentity) {
        fixbot_stand(self);
        return;
    }
    M_walkmove(self, self.angles.y, dist, context);
    const v = subtractVec3(self.goalentity.origin, self.origin);
    self.ideal_yaw = vectoyaw(v);
    M_ChangeYaw(self, context);
}

function fixbot_fire_welder(self: Entity, context: EntitySystem): void {
    if (!self.enemy) return;

    const { forward, right } = fAngleVectors(self.angles);
    const start = M_ProjectFlashSource(self, { x: 24.0, y: Math.fround(-0.8), z: -10.0 }, forward, right, context);

    context.multicast?.(
        self.origin,
        MulticastType.Pvs,
        ServerCommand.temp_entity,
        TempEntity.WELDING_SPARKS,
        10,
        start,
        ZERO_VEC3,
        context.rng.irandomRange(0xe0, 0xe8),
    );

    if (context.rng.frandom() > Math.fround(0.8)) {
        const r = context.rng.frandom();
        if (r < Math.fround(0.33)) context.sound?.(self, 2, 'misc/welder1.wav', 1, 2, 0);
        else if (r < Math.fround(0.66)) context.sound?.(self, 2, 'misc/welder2.wav', 1, 2, 0);
        else context.sound?.(self, 2, 'misc/welder3.wav', 1, 2, 0);
    }
}

function fixbot_pain(self: Entity, other: Entity | null, kick: number, damage: number, context: EntitySystem): void {
    if (context.timeSeconds < (self.pain_debounce_time || 0)) return;

    self.pain_debounce_time = context.timeSeconds + 3;
    context.engine.sound?.(self, 0, 'flyer/flypain1.wav', 1, 1, 0);

    if (damage <= 10) self.monsterinfo.current_move = fixbot_move_pain3;
    else if (damage <= 25) self.monsterinfo.current_move = fixbot_move_painb;
    else self.monsterinfo.current_move = fixbot_move_paina;
}

function fixbot_stand(self: Entity): void {
    self.monsterinfo.current_move = fixbot_move_stand;
}

function fixbot_walk(self: Entity): void {
    self.monsterinfo.current_move = fixbot_move_walk;
}

function fixbot_run(self: Entity): void {
    if (self.monsterinfo.aiflags & AIFlags.StandGround)
        self.monsterinfo.current_move = fixbot_move_stand;
    else
        self.monsterinfo.current_move = fixbot_move_run;
}

function fixbot_start_attack(self: Entity): void {
    self.monsterinfo.current_move = fixbot_move_start_attack;
}

function fixbot_attack(self: Entity): void {
    if (self.monsterinfo.aiflags & AIFlags.Medic) {
        // Laser repair
        self.monsterinfo.current_move = fixbot_move_laserattack;
    } else {
        // Blaster
        self.monsterinfo.current_move = fixbot_move_attack2;
    }
}

function weldstate(self: Entity): void {
    if (self.frame === 197) {
        self.monsterinfo.current_move = fixbot_move_weld;
    } else if (self.goalentity && self.frame === 204) {
        if (self.goalentity.health <= 0) {
            if (self.enemy) self.enemy.owner = null;
            self.monsterinfo.current_move = fixbot_move_weld_end;
        } else {
            self.goalentity.health -= 10;
        }
    } else {
        self.goalentity = self.enemy = null;
        self.monsterinfo.current_move = fixbot_move_stand;
    }
}

// Moves

// STAND (FRAME_ambient_01..FRAME_ambient_19 = 121..139)
const frames_stand: MonsterFrame[] = Array(19).fill({ ai: monster_ai_move, dist: 0 });
frames_stand[18] = { ai: monster_ai_move, dist: 0, think: change_to_roam };
fixbot_move_stand = {
    firstframe: 121, // FRAME_ambient_01
    lastframe: 139,
    frames: frames_stand,
    endfunc: null
};

const frames_stand2: MonsterFrame[] = Array(19).fill({ ai: monster_ai_stand, dist: 0 });
frames_stand2[18] = { ai: monster_ai_stand, dist: 0, think: change_to_roam };
fixbot_move_stand2 = {
    firstframe: 121, // FRAME_ambient_01
    lastframe: 139,
    frames: frames_stand2,
    endfunc: null
};

// ROAM GOAL / TURN / FORWARD (FRAME_freeze_01 = 181)
fixbot_move_roamgoal = {
    firstframe: 181,
    lastframe: 181,
    frames: [{ ai: monster_ai_move, dist: 0, think: roam_goal }],
    endfunc: null
};

fixbot_move_turn = {
    firstframe: 181,
    lastframe: 181,
    frames: [{ ai: ai_facing as any, dist: 0 }],
    endfunc: null
};

fixbot_move_forward = {
    firstframe: 181,
    lastframe: 181,
    frames: [{ ai: ai_movetogoal as any, dist: 5, think: use_scanner }],
    endfunc: null
};

// WALK
const frames_walk: MonsterFrame[] = [
    { ai: monster_ai_walk, dist: 5 }
];
fixbot_move_walk = {
    firstframe: 0,
    lastframe: 0,
    frames: frames_walk,
    endfunc: null
};

// RUN
const frames_run: MonsterFrame[] = [
    { ai: monster_ai_run, dist: 10 }
];
fixbot_move_run = {
    firstframe: 0,
    lastframe: 0,
    frames: frames_run,
    endfunc: null
};

// ATTACK 2 (Blaster)
const frames_attack2: MonsterFrame[] = Array(31).fill({ ai: monster_ai_charge, dist: 0 });
frames_attack2[20] = { ai: monster_ai_charge, dist: 0, think: fixbot_fire_blaster_func }; // Frame 21
fixbot_move_attack2 = {
    firstframe: 121, // FRAME_charging_01
    lastframe: 151,
    frames: frames_attack2,
    endfunc: fixbot_run
};

// LASER ATTACK (Repair)
const frames_laserattack: MonsterFrame[] = Array(6).fill({ ai: monster_ai_charge, dist: 0, think: fixbot_fire_laser });
fixbot_move_laserattack = {
    firstframe: 115, // FRAME_shoot_01
    lastframe: 120,
    frames: frames_laserattack,
    endfunc: null // Loops or handled by AI?
};

// WELD START
const frames_weld_start: MonsterFrame[] = Array(10).fill({ ai: ai_move2, dist: 0 });
frames_weld_start[9] = { ai: ai_move2, dist: 0, think: weldstate };
fixbot_move_weld_start = {
    firstframe: 188, // FRAME_weldstart_01
    lastframe: 197,
    frames: frames_weld_start,
    endfunc: null
};

// WELD
const frames_weld: MonsterFrame[] = Array(7).fill({ ai: ai_move2, dist: 0, think: fixbot_fire_welder });
frames_weld[6] = { ai: ai_move2, dist: 0, think: weldstate };
fixbot_move_weld = {
    firstframe: 198, // FRAME_weldmiddle_01
    lastframe: 204,
    frames: frames_weld,
    endfunc: null
};

// WELD END
const frames_weld_end: MonsterFrame[] = Array(7).fill({ ai: ai_move2, dist: -2 });
frames_weld_end[6] = { ai: ai_move2, dist: -2, think: weldstate };
fixbot_move_weld_end = {
    firstframe: 205, // FRAME_weldend_01
    lastframe: 211,
    frames: frames_weld_end,
    endfunc: null
};

// START ATTACK
const frames_start_attack: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 0 }
];
fixbot_move_start_attack = {
    firstframe: 0,
    lastframe: 0,
    frames: frames_start_attack,
    endfunc: fixbot_attack
};

// PAIN 3
const frames_pain3: MonsterFrame[] = [
    { ai: monster_ai_move, dist: -1 }
];
fixbot_move_pain3 = {
    firstframe: 0,
    lastframe: 0,
    frames: frames_pain3,
    endfunc: fixbot_run
};

// PAIN B
const frames_painb: MonsterFrame[] = Array(8).fill({ ai: monster_ai_move, dist: 0 });
fixbot_move_painb = {
    firstframe: 107, // FRAME_painb_01
    lastframe: 114,
    frames: frames_painb,
    endfunc: fixbot_run
};

// PAIN A
const frames_paina: MonsterFrame[] = Array(6).fill({ ai: monster_ai_move, dist: 0 });
fixbot_move_paina = {
    firstframe: 101, // FRAME_paina_01
    lastframe: 106,
    frames: frames_paina,
    endfunc: fixbot_run
};


export function SP_monster_fixbot321(self: Entity, context: SpawnContext): void {
    const sys = context.entities;
    self.classname = 'monster_fixbot';
    sys.soundIndex('flyer/flypain1.wav');
    sys.soundIndex('flyer/flydeth1.wav');
    sys.soundIndex('misc/welder1.wav');
    sys.soundIndex('misc/welder2.wav');
    sys.soundIndex('misc/welder3.wav');

    self.model = 'models/monsters/fixbot/tris.md2';
    sys.setModel(self, self.model);
    self.mins = { x: -32, y: -32, z: -24 };
    self.maxs = { x: 32, y: 32, z: 24 };
    self.movetype = MoveType.Step; // But flies
    self.solid = Solid.BoundingBox;
    self.health = 150 * context.health_multiplier;
    self.max_health = self.health;
    self.mass = 150;

    self.pain = SP_monster_fixbot321_pain(sys);
    self.die = SP_monster_fixbot321_die(sys);

    self.monsterinfo.stand = fixbot_stand;
    self.monsterinfo.walk = fixbot_walk;
    self.monsterinfo.run = fixbot_run;
    self.monsterinfo.attack = fixbot_start_attack;

    sys.linkentity(self);

    self.monsterinfo.current_move = fixbot_move_stand;
    fixbot_set_fly_parameters(self, false, false);
    self.monsterinfo.aiflags |= AIFlags.AlternateFly;

    flymonster_start(self, sys);
    self.flags |= EntityFlags.Fly;
}


// Callbacks entities hold, named so a save can restore them.
const roam_goal_think = bound('entities/monsters/fixbot321:roam_goal_think', (context: EntitySystem): NonNullable<Entity['think']> => (e) => bot_goal_check(e, context));
const use_scanner_think = bound('entities/monsters/fixbot321:use_scanner_think', (context: EntitySystem): NonNullable<Entity['think']> => (e) => context.free(e));
const use_scanner_think2 = bound('entities/monsters/fixbot321:use_scanner_think2', (context: EntitySystem): NonNullable<Entity['think']> => (e) => context.free(e));
const use_scanner_think3 = bound('entities/monsters/fixbot321:use_scanner_think3', (context: EntitySystem): NonNullable<Entity['think']> => (e) => context.free(e));
const SP_monster_fixbot321_pain = bound('entities/monsters/fixbot321:SP_monster_fixbot321_pain', (sys: EntitySystem): PainCallback => (e, o, k, d) => fixbot_pain(e, o, k, d, sys));
const SP_monster_fixbot321_die = bound('entities/monsters/fixbot321:SP_monster_fixbot321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (e, i, a, d, p, m) => fixbot_die(e, i, a, d, p, m, sys));

saveables('entities/monsters/fixbot321', { monster_ai_stand, monster_ai_walk, monster_ai_run, monster_ai_charge, monster_ai_move, change_to_roam, roam_goal, ai_facing, ai_movetogoal, use_scanner, fixbot_fire_blaster_func, fixbot_fire_laser, ai_move2, fixbot_fire_welder, fixbot_stand, fixbot_walk, fixbot_run, fixbot_start_attack, fixbot_attack, weldstate, fixbot_move_stand, fixbot_move_stand2, fixbot_move_roamgoal, fixbot_move_turn, fixbot_move_forward, fixbot_move_walk, fixbot_move_run, fixbot_move_attack2, fixbot_move_laserattack, fixbot_move_weld_start, fixbot_move_weld, fixbot_move_weld_end, fixbot_move_start_attack, fixbot_move_pain3, fixbot_move_painb, fixbot_move_paina });
