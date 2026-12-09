import { MASK_MONSTERSOLID, normalizeVec3, RenderFx, subtractVec3, Vec3, ZERO_VEC3 } from '@quake2ts/shared';
import {
    ai_charge,
    ai_run,
    ai_stand,
    AIFlags,
} from '../../ai/index.js';
import { stationarymonster_start } from '../../ai/monsterStart.js';
import { DamageMod } from '../../combat/damageMods.js';
import {
    DeadFlag,
    Entity,
    EntityFlags,
    MonsterFrame,
    MonsterMove,
    MoveType,
    ServerFlags,
    Solid,
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { monster_fire_blaster } from './attack.js';
import { throwGibs, GIB_METALLIC } from '../gibs.js';
import { fAngleVectors } from '../../fvec.js';
import { moveCalc, moveinfo } from '../movers.js';

const MONSTER_TICK = 0.1;

// Wrappers for AI functions
function monster_ai_stand(self: Entity, dist: number, context: any): void {
    ai_stand(self, dist, context);
}

function monster_ai_run(self: Entity, dist: number, context: any): void {
    // Turrets don't move, but they track enemies (rotate)
    ai_run(self, dist, context);
}

function monster_ai_charge(self: Entity, dist: number, context: any): void {
    ai_charge(self, dist, context);
}

// Forward declarations
let stand_move: MonsterMove;
let run_move: MonsterMove;
let attack_move: MonsterMove;
let pain_move: MonsterMove;
let death_move: MonsterMove;

function turret_stand(self: Entity): void {
    self.monsterinfo.current_move = stand_move;
}

function turret_run(self: Entity): void {
    if (self.enemy && self.enemy.health > 0) {
        self.monsterinfo.current_move = run_move;
    } else {
        self.monsterinfo.current_move = stand_move;
    }
}

function turret_fire(self: Entity, context: any): void {
    if (!self.enemy) return;

    // Turret firing logic
    const forward = fAngleVectors(self.angles).forward;
    const start = {
        x: self.origin.x + forward.x * 8,
        y: self.origin.y + forward.y * 8,
        z: self.origin.z + self.viewheight,
    };

    // Aim at enemy
    const enemyDir = normalizeVec3(subtractVec3(self.enemy.origin, start));

    context.engine.sound?.(self, 0, 'turret/fire.wav', 1, 1, 0);

    // Fire blaster
    monster_fire_blaster(self, start, enemyDir, 2, 1000, 1, 0, context);
}

function turret_attack(self: Entity): void {
    self.monsterinfo.current_move = attack_move;
}

function turret_pain(self: Entity): void {
    self.monsterinfo.current_move = pain_move;
}

function turret_die(self: Entity, context: any): void {
    context.engine.sound?.(self, 0, 'turret/death.wav', 1, 1, 0);
    self.monsterinfo.current_move = death_move;
}

// Frames
// Note: Frame indices are relative assumptions as actual MD2 is unavailable.
// We align with typical Quake 2 turret logic (8 attack frames, fire on one).

const stand_frames: MonsterFrame[] = [
    { ai: monster_ai_stand, dist: 0 },
    { ai: monster_ai_stand, dist: 0 },
];

stand_move = {
    firstframe: 0,
    lastframe: 1,
    frames: stand_frames,
    endfunc: null,
};

const run_frames: MonsterFrame[] = Array.from({ length: 1 }, () => ({
    ai: monster_ai_run,
    dist: 0,
}));

run_move = {
    firstframe: 0, // In Q2 turret usually just rotates in idle frame?
    lastframe: 0,
    frames: run_frames,
    endfunc: turret_run,
};

// Attack: 8 frames, fire on 5th (index 4)
const attack_frames: MonsterFrame[] = Array.from({ length: 8 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: (i === 4) ? turret_fire : undefined,
}));

attack_move = {
    firstframe: 1,
    lastframe: 8,
    frames: attack_frames,
    endfunc: turret_run,
};

const pain_frames: MonsterFrame[] = Array.from({ length: 2 }, () => ({
    ai: monster_ai_run,
    dist: 0,
}));

pain_move = {
    firstframe: 9,
    lastframe: 10,
    frames: pain_frames,
    endfunc: turret_run,
};

const death_frames: MonsterFrame[] = Array.from({ length: 4 }, () => ({
    ai: monster_ai_run, // No movement
    dist: 0,
}));

function turret_dead(self: Entity): void {
    self.monsterinfo.nextframe = death_move.lastframe;
    self.nextthink = -1;
    self.deadflag = DeadFlag.Dead;
    self.solid = Solid.Not;
}

death_move = {
    firstframe: 11,
    lastframe: 14,
    frames: death_frames,
    endfunc: turret_dead,
};

const SPAWNFLAG_TURRET_BLASTER = 0x0008;
const SPAWNFLAG_TURRET_WEAPONCHOICE = 0x0008 | 0x0010 | 0x0020 | 0x0040;
const SPAWNFLAG_TURRET_WALL_UNIT = 0x0080;

function turret_wall_spawn(turret: Entity, sys: any): void {
    const ent = sys.spawn();
    ent.origin = { ...turret.origin };
    ent.old_origin = { ...turret.origin };
    ent.angles = { ...turret.angles };

    let angle = Math.trunc(ent.angles.y);
    if (ent.angles.x === 90) angle = -1;
    else if (ent.angles.x === 270) angle = -2;
    switch (angle) {
        case -1:
            ent.mins = { x: -16, y: -16, z: -8 };
            ent.maxs = { x: 16, y: 16, z: 0 };
            break;
        case -2:
            ent.mins = { x: -16, y: -16, z: 0 };
            ent.maxs = { x: 16, y: 16, z: 8 };
            break;
        case 0:
            ent.mins = { x: -8, y: -16, z: -16 };
            ent.maxs = { x: 0, y: 16, z: 16 };
            break;
        case 90:
            ent.mins = { x: -16, y: -8, z: -16 };
            ent.maxs = { x: 16, y: 0, z: 16 };
            break;
        case 180:
            ent.mins = { x: 0, y: -16, z: -16 };
            ent.maxs = { x: 8, y: 16, z: 16 };
            break;
        case 270:
            ent.mins = { x: -16, y: 0, z: -16 };
            ent.maxs = { x: 16, y: 8, z: 16 };
            break;
    }

    ent.movetype = MoveType.Push;
    ent.solid = Solid.Not;
    ent.teammaster = turret;
    turret.flags |= EntityFlags.TeamMaster;
    turret.teammaster = turret;
    turret.teamchain = ent;
    ent.teamchain = null;
    ent.flags |= EntityFlags.TeamSlave;
    ent.owner = turret;
    ent.model = 'models/monsters/turretbase/tris.md2';
    sys.setModel(ent, ent.model);
    sys.linkentity(ent);
}

export function SP_monster_turret(self: Entity, context: SpawnContext): void {
    const sys = context.entities;
    if (sys.deathmatch) {
        context.free(self);
        return;
    }

    sys.soundIndex('turret/moved.wav');
    sys.soundIndex('turret/moving.wav');
    sys.modelIndex('models/objects/debris1/tris.md2');

    self.model = 'models/monsters/turret/tris.md2';
    sys.setModel(self, self.model);
    self.mins = { x: -12, y: -12, z: -12 };
    self.maxs = { x: 12, y: 12, z: 12 };
    self.movetype = MoveType.None;
    self.solid = Solid.BoundingBox;
    self.health = 50 * context.health_multiplier;
    self.gib_health = -100;
    self.mass = 250;
    self.yaw_speed = 10 * sys.skill;
    self.gravity = 0;
    self.viewheight = 0;
    self.flags |= EntityFlags.Mechanical;

    if (!(self.spawnflags & SPAWNFLAG_TURRET_WEAPONCHOICE)) {
        self.spawnflags |= SPAWNFLAG_TURRET_BLASTER;
    }

    const angle = Math.trunc(self.angles.y);
    if (angle === -1) {
        self.angles = { x: 270, y: 0, z: self.angles.z };
        self.origin = { ...self.origin, z: self.origin.z + 2 };
    } else if (angle === -2) {
        self.angles = { x: 90, y: 0, z: self.angles.z };
        self.origin = { ...self.origin, z: self.origin.z - 2 };
    } else if (angle === 0) {
        self.origin = { ...self.origin, x: self.origin.x + 2 };
    } else if (angle === 90) {
        self.origin = { ...self.origin, y: self.origin.y + 2 };
    } else if (angle === 180) {
        self.origin = { ...self.origin, x: self.origin.x - 2 };
    } else if (angle === 270) {
        self.origin = { ...self.origin, y: self.origin.y - 2 };
    }
    self.old_origin = { ...self.origin };

    if (self.spawnflags & 16) {
        sys.soundIndex('infantry/infatck1.wav');
        sys.soundIndex('weapons/chngnu1a.wav');
        self.skin = 1;
    } else if (self.spawnflags & 32) {
        sys.soundIndex('weapons/rockfly.wav');
        sys.modelIndex('models/objects/rocket/tris.md2');
        sys.soundIndex('chick/chkatck2.wav');
        self.skin = 2;
    } else {
        sys.modelIndex('models/objects/laser/tris.md2');
        sys.soundIndex('misc/lasfly.wav');
        sys.soundIndex('soldier/solatck2.wav');
    }

    self.pain = (self, other, kick, damage) => {
        if (self.health <= 0) return;

        // Debounce pain
        if (sys.timeSeconds < self.pain_debounce_time) return;
        self.pain_debounce_time = sys.timeSeconds + 3;

        sys.sound?.(self, 0, 'turret/pain.wav', 1, 1, 0);

        // Play pain animation
        self.monsterinfo.current_move = pain_move;
    };

    self.die = (self, inflictor, attacker, damage, point) => {
        self.takedamage = false; // Stop taking damage while dying unless gibbed

        if (self.health <= -40) {
            self.deadflag = DeadFlag.Dead;
            self.solid = Solid.Not;
            sys.sound?.(self, 0, 'misc/udeath.wav', 1, 1, 0);
            throwGibs(sys, self.origin, damage, GIB_METALLIC);
            sys.free(self);
            return;
        }

        self.deadflag = DeadFlag.Dying;
        self.solid = Solid.Not;
        turret_die(self, sys);
    };

    self.monsterinfo.stand = turret_stand;
    self.monsterinfo.walk = turret_run;
    self.monsterinfo.run = turret_run;
    self.monsterinfo.attack = turret_attack;
    self.monsterinfo.sight = (self, other) => {
        sys.sound?.(self, 0, 'turret/sight.wav', 1, 1, 0);
    };
    self.monsterinfo.aiflags |= AIFlags.ManualSteering | AIFlags.IgnoreShots;

    sys.linkentity(self);

    if (self.spawnflags & SPAWNFLAG_TURRET_WALL_UNIT) {
        if (!self.targetname) {
            context.free(self);
            return;
        }
        const soundMoving = sys.soundIndex('turret/moving.wav');
        self.takedamage = false;
        turret_wall_spawn(self, sys);
        const level = sys.level as { total_monsters?: number } | undefined;
        if (level && !(self.monsterinfo.aiflags & AIFlags.DoNotCount)) {
            level.total_monsters = (level.total_monsters ?? 0) + 1;
        }

        const turretWake = (ent: Entity): void => {
            if (ent.flags & EntityFlags.TeamSlave) {
                ent.sound = 0;
                return;
            }
            ent.monsterinfo.stand = turret_stand;
            ent.monsterinfo.walk = turret_run;
            ent.monsterinfo.run = turret_run;
            ent.monsterinfo.attack = turret_attack;
            ent.monsterinfo.sight = (s) => {
                sys.sound?.(s, 0, 'turret/sight.wav', 1, 1, 0);
            };
            turret_stand(ent);
            ent.takedamage = true;
            ent.movetype = MoveType.None;
            ent.monsterinfo.aiflags |= AIFlags.DoNotCount;
            sys.linkentity(ent);
            stationarymonster_start(ent, sys);
            if (ent.spawnflags & 16) {
                ent.skin = 1;
            } else if (ent.spawnflags & 32) {
                ent.skin = 2;
            }
            ent.monsterinfo.aiflags &= ~AIFlags.DoNotCount;
        };

        self.use = (ent) => {
            ent.movetype = MoveType.Push;
            if (!ent.speed) ent.speed = 15;
            const mi = moveinfo(ent);
            mi.speed = ent.speed;
            mi.accel = ent.speed;
            mi.decel = ent.speed;

            let forward: Vec3 = { x: 0, y: 0, z: 0 };
            if (ent.angles.x === 270) forward = { x: 0, y: 0, z: 1 };
            else if (ent.angles.x === 90) forward = { x: 0, y: 0, z: -1 };
            else if (ent.angles.y === 0) forward = { x: 1, y: 0, z: 0 };
            else if (ent.angles.y === 90) forward = { x: 0, y: 1, z: 0 };
            else if (ent.angles.y === 180) forward = { x: -1, y: 0, z: 0 };
            else if (ent.angles.y === 270) forward = { x: 0, y: -1, z: 0 };

            const endpos: Vec3 = {
                x: ent.origin.x + forward.x * 32,
                y: ent.origin.y + forward.y * 32,
                z: ent.origin.z + forward.z * 32,
            };
            moveCalc(ent, endpos, turretWake, sys);

            const base = ent.teamchain;
            if (base) {
                base.movetype = MoveType.Push;
                base.speed = ent.speed;
                const bmi = moveinfo(base);
                bmi.speed = base.speed;
                bmi.accel = base.speed;
                bmi.decel = base.speed;
                const baseEnd: Vec3 = {
                    x: base.origin.x + forward.x * 32,
                    y: base.origin.y + forward.y * 32,
                    z: base.origin.z + forward.z * 32,
                };
                moveCalc(base, baseEnd, turretWake, sys);
                base.sound = soundMoving;
            }
        };
    } else {
        turret_stand(self);
        stationarymonster_start(self, sys);
    }
}

export function registerTurretSpawns(registry: SpawnRegistry): void {
    registry.register('monster_turret', SP_monster_turret);
}
