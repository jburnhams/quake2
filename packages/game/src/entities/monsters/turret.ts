import { angleMod, CONTENTS_LAVA, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_SLIME, CONTENTS_SOLID, CONTENTS_WINDOW, lengthVec3, MASK_MONSTERSOLID, MASK_PROJECTILE, MASK_SOLID, normalizeVec3, RenderFx, subtractVec3, Vec3, vectorToAngles, ZERO_VEC3 } from '@quake2ts/shared';
import {
    ai_charge,
    ai_run,
    ai_stand,
    AIFlags,
    AttackState,
    visible,
} from '../../ai/index.js';
import { PredictAim } from '../../ai/rogue.js';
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
import { monster_fire_blaster, monster_fire_rocket } from './attack.js';
import { monster_muzzleflash } from './support.js';
import { throwGibs, GIB_METALLIC } from '../gibs.js';
import { fAngleVectors, fvectoangles } from '../../fvec.js';
import { moveCalc, moveinfo } from '../movers.js';
import { ItemId } from '../../items/itemlist.js';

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

const FRAME_stand01 = 0;
const FRAME_stand02 = 1;
const FRAME_active01 = 2;
const FRAME_run01 = 8;
const FRAME_run02 = 9;
const FRAME_pow01 = 10;
const FRAME_pow04 = 13;
const SPAWNFLAG_TURRET_NO_LASERSIGHT = 1 << 18;

// Forward declarations
let stand_move: MonsterMove;
let ready_gun_move: MonsterMove;
let run_move: MonsterMove;
let attack_move: MonsterMove;
let attack_blind_move: MonsterMove;
let pain_move: MonsterMove;
let death_move: MonsterMove;

function turret_free_lasersight(self: Entity, sys?: any): void {
    if (self.target_ent && sys) {
        sys.free(self.target_ent);
        self.target_ent = null;
    }
}

function turret_stand(self: Entity, sys?: any): void {
    self.monsterinfo.current_move = stand_move;
    turret_free_lasersight(self, sys);
}

function turret_ready_gun(self: Entity, sys?: any): void {
    if (self.monsterinfo.current_move !== ready_gun_move) {
        self.monsterinfo.current_move = ready_gun_move;
        if (sys) {
            self.monsterinfo.weapon_sound = sys.soundIndex('turret/moving.wav');
        }
    }
}

function turret_aim(self: Entity, sys: any): void {
    if (!self.enemy || !self.enemy.inUse) return;
    if (self.frame < FRAME_active01) {
        turret_ready_gun(self, sys);
        return;
    }
    if (self.frame < FRAME_run01) return;

    let end: Vec3;
    if (self.monsterinfo.current_move === attack_blind_move && self.monsterinfo.blind_fire_target) {
        const bft = self.monsterinfo.blind_fire_target;
        end = {
            x: bft.x,
            y: bft.y,
            z: bft.z + (self.enemy.origin.z < bft.z ? self.enemy.viewheight + 10 : self.enemy.mins.z - 10),
        };
    } else {
        end = {
            x: self.enemy.origin.x,
            y: self.enemy.origin.y,
            z: self.enemy.origin.z + (self.enemy.client ? self.enemy.viewheight : 0),
        };
    }
    const dir = subtractVec3(end, self.origin);
    const ang = fvectoangles(dir);

    let idealPitch = ang.x;
    let idealYaw = ang.y;
    const offset = (self as { offset?: Vec3 }).offset;
    const orientation = Math.trunc(offset ? offset.y : 0);

    switch (orientation) {
        case -1:
            if (idealPitch < -90) idealPitch += 360;
            if (idealPitch > -5) idealPitch = -5;
            break;
        case -2:
            if (idealPitch > -90) idealPitch -= 360;
            if (idealPitch < -355) idealPitch = -355;
            else if (idealPitch > -185) idealPitch = -185;
            break;
        case 0:
            if (idealPitch < -180) idealPitch += 360;
            if (idealPitch > 85) idealPitch = 85;
            else if (idealPitch < -85) idealPitch = -85;
            if (idealYaw > 180) idealYaw -= 360;
            if (idealYaw > 85) idealYaw = 85;
            else if (idealYaw < -85) idealYaw = -85;
            break;
        case 90:
            if (idealPitch < -180) idealPitch += 360;
            if (idealPitch > 85) idealPitch = 85;
            else if (idealPitch < -85) idealPitch = -85;
            if (idealYaw > 270) idealYaw -= 360;
            if (idealYaw > 175) idealYaw = 175;
            else if (idealYaw < 5) idealYaw = 5;
            break;
        case 180:
            if (idealPitch < -180) idealPitch += 360;
            if (idealPitch > 85) idealPitch = 85;
            else if (idealPitch < -85) idealPitch = -85;
            if (idealYaw > 265) idealYaw = 265;
            else if (idealYaw < 95) idealYaw = 95;
            break;
        case 270:
            if (idealPitch < -180) idealPitch += 360;
            if (idealPitch > 85) idealPitch = 85;
            else if (idealPitch < -85) idealPitch = -85;
            if (idealYaw < 90) idealYaw += 360;
            if (idealYaw > 355) idealYaw = 355;
            else if (idealYaw < 185) idealYaw = 185;
            break;
    }

    const tickDiv = sys.currentDeltaSeconds > 0 ? Math.round(0.1 / sys.currentDeltaSeconds) : 4;
    const speed = Math.fround(self.yaw_speed / (tickDiv || 1));

    let pitch = Math.fround(self.angles.x);
    if (idealPitch !== pitch) {
        let move = Math.fround(idealPitch - pitch);
        while (move >= 360) move = Math.fround(move - 360);
        if (move >= 90) move = Math.fround(move - 360);
        while (move <= -360) move = Math.fround(move + 360);
        if (move <= -90) move = Math.fround(move + 360);
        if (move > speed) move = speed;
        else if (move < -speed) move = -speed;
        pitch = Math.fround(angleMod(Math.fround(pitch + move)));
    }

    let yaw = Math.fround(self.angles.y);
    if (idealYaw !== yaw) {
        let move = Math.fround(idealYaw - yaw);
        if (move >= 180) move = Math.fround(move - 360);
        if (move <= -180) move = Math.fround(move + 360);
        if (move > speed) move = speed;
        else if (move < -speed) move = -speed;
        yaw = Math.fround(angleMod(Math.fround(yaw + move)));
    }
    self.angles = { x: pitch, y: yaw, z: self.angles.z };

    if (self.spawnflags & SPAWNFLAG_TURRET_NO_LASERSIGHT) return;

    if (!self.target_ent) {
        const sight = sys.spawn();
        sight.modelindex = 1; // MODELINDEX_WORLD
        sight.renderfx = RenderFx.Beam;
        sight.frame = 1;
        sight.skin = 0xf0f0f0f0 | 0;
        sight.classname = 'turret_lasersight';
        sight.origin = { ...self.origin };
        self.target_ent = sight;
    }

    const f = Math.fround;
    let { forward } = fAngleVectors(self.angles);
    let traceEnd: Vec3 = {
        x: f(self.origin.x + f(forward.x * 8192)),
        y: f(self.origin.y + f(forward.y * 8192)),
        z: f(self.origin.z + f(forward.z * 8192)),
    };
    let tr = sys.trace(self.origin, null, null, traceEnd, self, MASK_SOLID);

    const traceFn = (s: Vec3, mn: Vec3 | null, mx: Vec3 | null, e: Vec3, p: Entity | null, m: number) =>
        sys.trace(s, mn, mx, e, p, m);
    const visOpts = { timeSeconds: sys.timeSeconds, random: () => sys.rng.frandom() };
    const scanRange = visible(self, self.enemy, traceFn, visOpts) ? 12 : 64;
    const tSec = f(sys.timeSeconds);
    const num = self.index;
    const jittered: Vec3 = {
        x: f(tr.endpos.x + f(f(Math.sin(f(tSec + num))) * scanRange)),
        y: f(tr.endpos.y + f(f(Math.cos(f(f(tSec - num) * 3))) * scanRange)),
        z: f(tr.endpos.z + f(f(Math.sin(f(f(tSec - num) * f(2.5)))) * scanRange)),
    };
    const dx = f(jittered.x - self.origin.x);
    const dy = f(jittered.y - self.origin.y);
    const dz = f(jittered.z - self.origin.z);
    const len = f(Math.sqrt(f(f(dx * dx) + f(dy * dy) + f(dz * dz))));
    const invLen = len > 0 ? f(1 / len) : 0;
    forward = { x: f(dx * invLen), y: f(dy * invLen), z: f(dz * invLen) };
    traceEnd = {
        x: f(self.origin.x + f(forward.x * 8192)),
        y: f(self.origin.y + f(forward.y * 8192)),
        z: f(self.origin.z + f(forward.z * 8192)),
    };
    tr = sys.trace(self.origin, null, null, traceEnd, self, MASK_SOLID);
    const sightEnt = self.target_ent!;
    sightEnt.old_origin = { ...tr.endpos };
    sys.linkentity(sightEnt);
}

function turret_run(self: Entity, sys?: any): void {
    if (self.frame < FRAME_run01) {
        turret_ready_gun(self, sys);
    } else {
        self.monsterinfo.high_tick_rate = true;
        self.monsterinfo.current_move = run_move;
        if (self.monsterinfo.weapon_sound) {
            self.monsterinfo.weapon_sound = 0;
            sys?.sound?.(self, 1, 'turret/moved.wav', 1, 1, 0);
        }
    }
}

const MZ2_TURRET_BLASTER = 143;
const MZ2_TURRET_ROCKET = 144;
const EF_BLASTER = 0x00000008;
const TURRET_BLASTER_DAMAGE = 8;

function turret_fire_blind(self: Entity, context: any): void {
    turret_aim(self, context);
    if (!self.enemy || !self.enemy.inUse) return;
    const bft = self.monsterinfo.blind_fire_target;
    if (!bft) return;

    const dirToTarget = normalizeVec3(subtractVec3(bft, self.origin));
    const { forward } = fAngleVectors(self.angles);
    const chance = dirToTarget.x * forward.x + dirToTarget.y * forward.y + dirToTarget.z * forward.z;
    if (chance < Math.fround(0.98)) return;

    const rocketSpeed = (self.spawnflags & 32) ? 650 : (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) ? 800 : 0;
    const start: Vec3 = { ...self.origin };
    const end: Vec3 = {
        x: bft.x,
        y: bft.y,
        z: bft.z + (self.enemy.origin.z < bft.z ? self.enemy.viewheight + 10 : self.enemy.mins.z - 10),
    };
    const dir = normalizeVec3(subtractVec3(end, start));

    if (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) {
        monster_fire_blaster(self, start, dir, TURRET_BLASTER_DAMAGE, rocketSpeed, MZ2_TURRET_BLASTER, EF_BLASTER, context);
        monster_muzzleflash(self, start, MZ2_TURRET_BLASTER, context);
    } else if (self.spawnflags & 32) {
        monster_fire_rocket(self, start, dir, 40, rocketSpeed, MZ2_TURRET_ROCKET, context);
        monster_muzzleflash(self, start, MZ2_TURRET_ROCKET, context);
    }
}

function turret_fire(self: Entity, context: any): void {
    turret_aim(self, context);
    if (!self.enemy || !self.enemy.inUse) return;

    const endBase = (self.monsterinfo.aiflags & AIFlags.LostSight) && self.monsterinfo.blind_fire_target
        ? self.monsterinfo.blind_fire_target
        : self.enemy.origin;
    const dirCheck = normalizeVec3(subtractVec3(endBase, self.origin));
    const { forward } = fAngleVectors(self.angles);
    const dot = dirCheck.x * forward.x + dirCheck.y * forward.y + dirCheck.z * forward.z;
    if (dot < Math.fround(0.98)) return;

    context.rng?.frandom();

    const rocketSpeed = (self.spawnflags & 32) ? 650 : (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) ? 800 : 0;
    const start: Vec3 = { ...self.origin };
    const end: Vec3 = {
        x: endBase.x,
        y: endBase.y,
        z: endBase.z + (!(self.monsterinfo.aiflags & AIFlags.LostSight) ? (self.enemy.client ? self.enemy.viewheight : 22) : 0),
    };
    let rawDir = subtractVec3(end, start);
    const dist = lengthVec3(rawDir);
    if (!(self.monsterinfo.aiflags & AIFlags.LostSight) && !(self.spawnflags & 16)) {
        const skill = context.skill ?? 1;
        if (context.rng && context.rng.frandom() < Math.fround(skill / 5)) {
            const leadOffset =
                Math.fround((context.rng.frandom() * (3 - skill)) / 3) -
                Math.fround(context.rng.frandom() * (0.05 * (3 - skill)));
            const predicted = PredictAim(context, self, self.enemy, start, rocketSpeed, true, leadOffset);
            rawDir = predicted.aimdir;
        }
    }
    const enemyDir = normalizeVec3(rawDir);

    if (context.trace) {
        const tr = context.trace(start, null, null, end, self, MASK_PROJECTILE);
        if (tr.ent && tr.ent !== self.enemy && tr.ent !== context.world) {
            return;
        }
        if ((self.spawnflags & 32) && dist * tr.fraction <= 72) {
            return;
        }
    }

    if (self.spawnflags & 32) {
        monster_fire_rocket(self, start, enemyDir, 40, rocketSpeed, MZ2_TURRET_ROCKET, context);
        if (context.multicast) {
            monster_muzzleflash(self, start, MZ2_TURRET_ROCKET, context);
        }
    } else {
        monster_fire_blaster(self, start, enemyDir, TURRET_BLASTER_DAMAGE, rocketSpeed, MZ2_TURRET_BLASTER, EF_BLASTER, context);
        if (context.multicast) {
            monster_muzzleflash(self, start, MZ2_TURRET_BLASTER, context);
        }
    }
}

function turret_attack(self: Entity, sys?: any): void {
    if (self.frame < FRAME_run01) {
        turret_ready_gun(self, sys);
    } else if (self.monsterinfo.attack_state !== AttackState.Blind) {
        self.monsterinfo.current_move = attack_move;
    } else {
        const delay = self.monsterinfo.blind_fire_delay ?? 0;
        let chance: number;
        if (delay < 1.0) chance = 1.0;
        else if (delay < 7.5) chance = 0.4;
        else chance = 0.1;

        const r = sys ? sys.rng.frandom() : 0;
        if (sys) {
            self.monsterinfo.blind_fire_delay = delay + sys.rng.randomTimeRange(3400, 7400) / 1000;
        }
        const bft = self.monsterinfo.blind_fire_target;
        if (!bft || (bft.x === 0 && bft.y === 0 && bft.z === 0)) return;
        if (r > Math.fround(chance)) return;
        self.monsterinfo.current_move = attack_blind_move;
    }
}

const TURRET_CHECKATTACK_MASK =
    CONTENTS_SOLID | CONTENTS_PLAYER | CONTENTS_MONSTER | CONTENTS_SLIME | CONTENTS_LAVA | CONTENTS_WINDOW;

function turret_checkattack(self: Entity, sys: any): boolean {
    if (!self.enemy || !self.enemy.inUse) return false;
    const traceFn = (s: Vec3, mn: Vec3 | null, mx: Vec3 | null, e: Vec3, p: Entity | null, m: number) =>
        sys.trace(s, mn, mx, e, p, m);
    const visOpts = { timeSeconds: sys.timeSeconds, random: () => sys.rng.frandom() };

    if (self.enemy.health > 0) {
        const spot1: Vec3 = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.viewheight };
        const spot2: Vec3 = { x: self.enemy.origin.x, y: self.enemy.origin.y, z: self.enemy.origin.z + self.enemy.viewheight };
        const tr = sys.trace(spot1, null, null, spot2, self, TURRET_CHECKATTACK_MASK);
        if (tr.ent !== self.enemy && !(tr.ent && (tr.ent.svflags & ServerFlags.Player))) {
            if (self.enemy.solid !== Solid.Not || tr.fraction < 1.0) {
                if (!(tr.ent && (tr.ent.svflags & ServerFlags.Monster)) && !visible(self, self.enemy, traceFn, visOpts)) {
                    const bfd = self.monsterinfo.blind_fire_delay ?? 0;
                    if (self.monsterinfo.blindfire && bfd <= 10.0) {
                        if (sys.timeSeconds < (self.monsterinfo.attack_finished ?? 0)) return false;
                        if (sys.timeSeconds < (self.monsterinfo.trail_time ?? 0) + bfd) return false;
                        const bft = self.monsterinfo.blind_fire_target;
                        if (!bft) return false;
                        const btr = sys.trace(spot1, null, null, bft, self, CONTENTS_MONSTER | CONTENTS_PLAYER);
                        if (btr.allsolid || btr.startsolid || (btr.fraction < 1.0 && btr.ent !== self.enemy && !(btr.ent && (btr.ent.svflags & ServerFlags.Player)))) {
                            return false;
                        }
                        self.monsterinfo.attack_state = AttackState.Blind;
                        self.monsterinfo.attack_finished = sys.timeSeconds + sys.rng.randomTimeRange(500, 2500) / 1000;
                        return true;
                    }
                }
                return false;
            }
        }
    }

    if (sys.timeSeconds < (self.monsterinfo.attack_finished ?? 0)) {
        return false;
    }

    let chance: number;
    let nexttime: number;
    const skill = sys.skill ?? 1;
    if (self.spawnflags & 32) {
        chance = 0.10;
        nexttime = 1.8 - 0.2 * skill;
    } else if (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) {
        chance = 0.35;
        nexttime = 1.2 - 0.2 * skill;
    } else {
        chance = 0.50;
        nexttime = 0.8 - 0.1 * skill;
    }

    if (skill === 0) chance *= 0.5;
    else if (skill > 1) chance *= 2;

    if ((sys.rng.frandom() < Math.fround(chance) && visible(self, self.enemy, traceFn, visOpts)) || self.enemy.solid === Solid.Not) {
        self.monsterinfo.attack_state = AttackState.Missile;
        self.monsterinfo.attack_finished = sys.timeSeconds + nexttime;
        return true;
    }

    return false;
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
    firstframe: FRAME_stand01,
    lastframe: FRAME_stand02,
    frames: stand_frames,
    endfunc: null,
};

const ready_gun_frames: MonsterFrame[] = Array.from({ length: 7 }, () => ({
    ai: monster_ai_stand,
    dist: 0,
}));

ready_gun_move = {
    firstframe: FRAME_active01,
    lastframe: FRAME_run01,
    frames: ready_gun_frames,
    endfunc: turret_run,
};

const run_frames: MonsterFrame[] = [
    { ai: monster_ai_run, dist: 0, think: turret_aim },
    { ai: monster_ai_run, dist: 0, think: turret_aim },
];

run_move = {
    firstframe: FRAME_run01,
    lastframe: FRAME_run02,
    frames: run_frames,
    endfunc: turret_run,
};

const attack_frames: MonsterFrame[] = [
    { ai: monster_ai_run, dist: 0, think: turret_fire },
    { ai: monster_ai_run, dist: 0, think: turret_aim },
    { ai: monster_ai_run, dist: 0, think: turret_aim },
    { ai: monster_ai_run, dist: 0, think: turret_aim },
];

attack_move = {
    firstframe: FRAME_pow01,
    lastframe: FRAME_pow04,
    frames: attack_frames,
    endfunc: turret_run,
};

const attack_blind_frames: MonsterFrame[] = [
    { ai: monster_ai_run, dist: 0, think: turret_aim },
    { ai: monster_ai_run, dist: 0, think: turret_aim },
    { ai: monster_ai_run, dist: 0, think: turret_aim },
    { ai: monster_ai_run, dist: 0, think: turret_fire_blind },
];

attack_blind_move = {
    firstframe: FRAME_pow01,
    lastframe: FRAME_pow04,
    frames: attack_blind_frames,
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
    self.monsterinfo.armor_type = ItemId.IT_ARMOR_COMBAT;
    self.monsterinfo.armor_power = 50;
    self.gravity = 0;
    self.viewheight = 0;
    self.flags |= EntityFlags.Mechanical;

    if (!(self.spawnflags & SPAWNFLAG_TURRET_WEAPONCHOICE)) {
        self.spawnflags |= SPAWNFLAG_TURRET_BLASTER;
    }

    (self as { offset?: Vec3 }).offset = { ...self.angles };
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

    self.pain = () => {};

    self.die = (self, inflictor, attacker, damage, point) => {
        turret_free_lasersight(self, sys);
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
    self.monsterinfo.checkattack = turret_checkattack;
    self.monsterinfo.sight = () => {};
    self.monsterinfo.aiflags |= AIFlags.ManualSteering | AIFlags.IgnoreShots;
    if (self.spawnflags & (32 | SPAWNFLAG_TURRET_BLASTER)) {
        self.monsterinfo.blindfire = true;
    }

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
