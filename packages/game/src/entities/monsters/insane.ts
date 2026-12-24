/**
 * misc_insane, from m_insane.c (3.21) and m_insane.cpp (rerelease): the moves and frame functions
 * are shared, and the two differ in the sounds, the running, pain, death and spawn.
 */
import { flymonster_start, stationarymonster_start, walkmonster_start } from '../../ai/monsterStart.js';
import { Entity, MonsterFrame, MonsterMove, MoveType, ServerFlags, Solid, DeadFlag, EntityFlags } from '../entity.js';
import { ai_stand, ai_walk, ai_move, AIFlags } from '../../ai/index.js';
import { GIB_HEAD, M_CheckGib, ThrowGibs, gibOrganic321, monster_dead, monster_footstep as footstep } from './support.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { saveables, bound } from '../../save/saveable.js';
import type { EntitySystem } from '../system.js';
import type { PainCallback } from '../entity.js';

const SPAWNFLAG_INSANE_CRAWL = 4;
const SPAWNFLAG_INSANE_CRUCIFIED = 8;
const SPAWNFLAG_INSANE_STAND_GROUND = 16;
const SPAWNFLAG_INSANE_ALWAYS_STAND = 32;
const SPAWNFLAG_INSANE_QUIET = 64;

// Frames
const FRAME_stand1 = 0;
const FRAME_stand40 = 39;
const FRAME_stand41 = 40;
const FRAME_stand59 = 58;
const FRAME_stand60 = 59;
const FRAME_stand65 = 64;
const FRAME_stand94 = 93;
const FRAME_stand96 = 95;
const FRAME_stand99 = 98;
const FRAME_stand100 = 99;
const FRAME_stand160 = 159;

const FRAME_walk27 = 160;
const FRAME_walk39 = 172;
const FRAME_walk1 = 173;
const FRAME_walk26 = 198;

const FRAME_st_pain2 = 199;
const FRAME_st_pain12 = 209;

const FRAME_st_death2 = 210;
const FRAME_st_death18 = 226;

const FRAME_crawl1 = 227;
const FRAME_crawl9 = 235;

const FRAME_cr_pain2 = 236;
const FRAME_cr_pain10 = 244;

const FRAME_cr_death10 = 245;
const FRAME_cr_death16 = 251;

const FRAME_cross1 = 252;
const FRAME_cross15 = 266;
const FRAME_cross16 = 267;
const FRAME_cross30 = 281;

// Forward declarations
let insane_move_stand_normal: MonsterMove;
let insane_move_stand_insane: MonsterMove;
let insane_move_uptodown: MonsterMove;
let insane_move_downtoup: MonsterMove;
let insane_move_jumpdown: MonsterMove;
let insane_move_down: MonsterMove;
let insane_move_walk_normal: MonsterMove;
let insane_move_run_normal: MonsterMove;
let insane_move_walk_insane: MonsterMove;
let insane_move_run_insane: MonsterMove;
let insane_move_stand_pain: MonsterMove;
let insane_move_stand_death: MonsterMove;
let insane_move_crawl: MonsterMove;
let insane_move_runcrawl: MonsterMove;
let insane_move_crawl_pain: MonsterMove;
let insane_move_crawl_death: MonsterMove;
let insane_move_cross: MonsterMove;
let insane_move_struggle_cross: MonsterMove;

// Sounds
const sound_fist = 'insane/insane11.wav';
const sound_shake = 'insane/insane5.wav';
const sound_moan = 'insane/insane7.wav';
const sound_screams = [
    'insane/insane1.wav',
    'insane/insane2.wav',
    'insane/insane3.wav',
    'insane/insane4.wav',
    'insane/insane6.wav',
    'insane/insane8.wav',
    'insane/insane9.wav',
    'insane/insane10.wav'
];

const CHAN_VOICE = 2;
const ATTN_IDLE = 2;

function voice(self: Entity, name: string, sys: any) {
    sys.sound(self, CHAN_VOICE, name, 1, ATTN_IDLE, 0);
}

function insane_fist(self: Entity, context: any) {
    voice(self, sound_fist, context);
}

// 3.21 has no QUIET spawnflag, and no pause between moans
function insane_shake(self: Entity, context: any) {
    if (context.ruleset !== 'v321' && self.spawnflags & SPAWNFLAG_INSANE_QUIET) return;
    voice(self, sound_shake, context);
}

/** The rerelease moans or screams at most every one to three seconds. */
function insane_paced(self: Entity, context: any, name: () => string) {
    if (self.spawnflags & SPAWNFLAG_INSANE_QUIET) return;
    if ((self.monsterinfo.attack_finished ?? 0) < context.timeSeconds) {
        voice(self, name(), context);
        self.monsterinfo.attack_finished = context.timeSeconds + context.rng.randomTimeRange(1000, 3000) / 1000;
    }
}

function insane_moan(self: Entity, context: any) {
    if (context.ruleset === 'v321') voice(self, sound_moan, context);
    else insane_paced(self, context, () => sound_moan);
}

function insane_scream(self: Entity, context: any) {
    if (context.ruleset === 'v321') voice(self, sound_screams[context.rng.irandomUint32() % sound_screams.length]!, context);
    else insane_paced(self, context, () => sound_screams[context.rng.irandom(sound_screams.length)]!);
}

// only the rerelease's insane has footsteps
function monster_footstep(self: Entity, context: any) {
    if (context.ruleset !== 'v321') footstep(self);
}

// Logic functions
function insane_checkdown(self: Entity, context: any) {
    if (self.spawnflags & SPAWNFLAG_INSANE_ALWAYS_STAND) return;
    if (context.rng.frandom() < 0.3) {
        if (context.rng.frandom() < 0.5) {
            self.monsterinfo.current_move = insane_move_uptodown;
        } else {
            self.monsterinfo.current_move = insane_move_jumpdown;
        }
    }
}

function insane_checkup(self: Entity, context: any) {
    if ((self.spawnflags & SPAWNFLAG_INSANE_CRAWL) && (self.spawnflags & SPAWNFLAG_INSANE_STAND_GROUND)) return;
    if (context.rng.frandom() < 0.5) {
        self.monsterinfo.current_move = insane_move_downtoup;
    }
}

function insane_onground(self: Entity, context: any) {
    self.monsterinfo.current_move = insane_move_down;
}

function insane_cross_func(self: Entity, context: any) {
    if (context.rng.frandom() < 0.8) {
        self.monsterinfo.current_move = insane_move_cross;
    } else {
        self.monsterinfo.current_move = insane_move_struggle_cross;
    }
}

function insane_stand(self: Entity, context: any) {
    if (self.spawnflags & SPAWNFLAG_INSANE_CRUCIFIED) {
        self.monsterinfo.current_move = insane_move_cross;
        self.monsterinfo.aiflags |= AIFlags.StandGround;
    } else if ((self.spawnflags & SPAWNFLAG_INSANE_CRAWL) && (self.spawnflags & SPAWNFLAG_INSANE_STAND_GROUND)) {
        self.monsterinfo.current_move = insane_move_down;
    } else if (context.rng.frandom() < 0.5) {
        self.monsterinfo.current_move = insane_move_stand_normal;
    } else {
        self.monsterinfo.current_move = insane_move_stand_insane;
    }
}

function insane_walk(self: Entity, context: any) {
    if ((self.spawnflags & SPAWNFLAG_INSANE_STAND_GROUND) && self.frame === FRAME_cr_pain10) {
        self.monsterinfo.current_move = insane_move_down;
        return;
    }
    if (self.spawnflags & SPAWNFLAG_INSANE_CRAWL) {
        self.monsterinfo.current_move = insane_move_crawl;
    } else if (context.rng.frandom() <= 0.5) {
        self.monsterinfo.current_move = insane_move_walk_normal;
    } else {
        self.monsterinfo.current_move = insane_move_walk_insane;
    }
}

/** On the floor: crawling, or in the frames from stand99 to stand160. */
function isDown(frame: number): boolean {
    return (frame >= FRAME_crawl1 && frame <= FRAME_crawl9) || (frame >= FRAME_stand99 && frame <= FRAME_stand160);
}

function insane_run(self: Entity, context: any) {
    if ((self.spawnflags & SPAWNFLAG_INSANE_STAND_GROUND) && self.frame === FRAME_cr_pain10) {
        self.monsterinfo.current_move = insane_move_down;
        return;
    }

    // the rerelease also keeps crawling one that was on the ground
    const frame = self.frame;
    const isCrawling = (self.spawnflags & SPAWNFLAG_INSANE_CRAWL) || (context.ruleset !== 'v321' &&
        ((frame >= FRAME_cr_pain2 && frame <= FRAME_cr_pain10) || isDown(frame)));

    if (isCrawling) {
        self.monsterinfo.current_move = insane_move_runcrawl;
    } else if (context.rng.frandom() <= 0.5) {
        self.monsterinfo.current_move = insane_move_run_normal;
    } else {
        self.monsterinfo.current_move = insane_move_run_insane;
    }
}

function insane_dead(self: Entity, context: any) {
    if (self.spawnflags & SPAWNFLAG_INSANE_CRUCIFIED) {
        self.flags |= EntityFlags.Fly;
    } else {
        self.mins = { x: -16, y: -16, z: -24 };
        self.maxs = { x: 16, y: 16, z: -8 };
        self.movetype = MoveType.Toss;
    }
    if (context.ruleset !== 'v321') {
        monster_dead(self, context);
        return;
    }
    self.svflags |= ServerFlags.DeadMonster;
    self.nextthink = 0;
    context.linkentity(self);
}

function m(ai: any, dist: number = 0, think?: (self: Entity, context: any) => void): MonsterFrame {
    return { ai, dist, think };
}

// insane_move_stand_normal
const frames_stand_normal = [
    m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand, 0, insane_checkdown)
];
insane_move_stand_normal = {
    firstframe: FRAME_stand60, lastframe: FRAME_stand65,
    frames: frames_stand_normal,
    endfunc: insane_stand
};

// insane_move_stand_insane
const frames_stand_insane = [
    m(ai_stand, 0, insane_shake),
    m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand), m(ai_stand), m(ai_stand),
    m(ai_stand, 0, insane_checkdown)
];
insane_move_stand_insane = {
    firstframe: FRAME_stand65, lastframe: FRAME_stand94,
    frames: frames_stand_insane,
    endfunc: insane_stand
};

// insane_move_uptodown
const frames_uptodown = [
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move, 0, insane_moan), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move),
    m(ai_move, 2.7), m(ai_move, 4.1), m(ai_move, 6), m(ai_move, 7.6), m(ai_move, 3.6),
    m(ai_move), m(ai_move), m(ai_move, 0, insane_fist), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move, 0, insane_fist), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_uptodown = {
    firstframe: FRAME_stand1, lastframe: FRAME_stand40,
    frames: frames_uptodown,
    endfunc: insane_onground
};

// insane_move_downtoup
const frames_downtoup = [
    m(ai_move, -0.7), m(ai_move, -1.2), m(ai_move, -1.5), m(ai_move, -4.5), m(ai_move, -3.5),
    m(ai_move, -0.2), m(ai_move), m(ai_move, -1.3), m(ai_move, -3), m(ai_move, -2),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move, -3.3), m(ai_move, -1.6),
    m(ai_move, -0.3), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_downtoup = {
    firstframe: FRAME_stand41, lastframe: FRAME_stand59,
    frames: frames_downtoup,
    endfunc: insane_stand
};

// insane_move_jumpdown
const frames_jumpdown = [
    m(ai_move, 0.2), m(ai_move, 11.5), m(ai_move, 5.1), m(ai_move, 7.1), m(ai_move)
];
insane_move_jumpdown = {
    firstframe: FRAME_stand96, lastframe: FRAME_stand100,
    frames: frames_jumpdown,
    endfunc: insane_onground
};

// insane_move_down
const frames_down = [
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move, -1.7), m(ai_move, -1.6), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move, 0, insane_fist), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move, 0, insane_moan), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move, 0.5), m(ai_move), m(ai_move, -0.2, insane_scream), m(ai_move),
    m(ai_move, 0.2), m(ai_move, 0.4), m(ai_move, 0.6), m(ai_move, 0.8), m(ai_move, 0.7),
    m(ai_move, 0, insane_checkup)
];
insane_move_down = {
    firstframe: FRAME_stand100, lastframe: FRAME_stand160,
    frames: frames_down,
    endfunc: insane_onground
};

// insane_move_walk_normal
const frames_walk_normal = [
    m(ai_walk, 0, insane_scream), m(ai_walk, 2.5), m(ai_walk, 3.5), m(ai_walk, 1.7),
    m(ai_walk, 2.3), m(ai_walk, 2.4), m(ai_walk, 2.2, monster_footstep), m(ai_walk, 4.2),
    m(ai_walk, 5.6), m(ai_walk, 3.3), m(ai_walk, 2.4), m(ai_walk, 0.9), m(ai_walk, 0, monster_footstep)
];
insane_move_walk_normal = {
    firstframe: FRAME_walk27, lastframe: FRAME_walk39,
    frames: frames_walk_normal,
    endfunc: insane_walk
};

// insane_move_run_normal - matches m_insane.c:283 and rerelease m_insane.cpp:286 (ai_walk)
insane_move_run_normal = {
    firstframe: FRAME_walk27, lastframe: FRAME_walk39,
    frames: frames_walk_normal,
    endfunc: insane_run
};


// insane_move_walk_insane
const frames_walk_insane = [
    m(ai_walk, 0, insane_scream), m(ai_walk, 3.4), m(ai_walk, 3.6), m(ai_walk, 2.9), m(ai_walk, 2.2),
    m(ai_walk, 2.6, monster_footstep), m(ai_walk), m(ai_walk, 0.7), m(ai_walk, 4.8), m(ai_walk, 5.3),
    m(ai_walk, 1.1), m(ai_walk, 2, monster_footstep), m(ai_walk, 0.5), m(ai_walk), m(ai_walk),
    m(ai_walk, 4.9), m(ai_walk, 6.7), m(ai_walk, 3.8), m(ai_walk, 2, monster_footstep), m(ai_walk, 0.2),
    m(ai_walk), m(ai_walk, 3.4), m(ai_walk, 6.4), m(ai_walk, 5), m(ai_walk, 1.8, monster_footstep), m(ai_walk)
];
insane_move_walk_insane = {
    firstframe: FRAME_walk1, lastframe: FRAME_walk26,
    frames: frames_walk_insane,
    endfunc: insane_walk
};

// insane_move_run_insane - matches m_insane.c:315 and rerelease m_insane.cpp:317 (ai_walk)
insane_move_run_insane = {
    firstframe: FRAME_walk1, lastframe: FRAME_walk26,
    frames: frames_walk_insane,
    endfunc: insane_run
};

// insane_move_stand_pain
const frames_stand_pain = [
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move, 0, monster_footstep),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move, 0, monster_footstep)
];
insane_move_stand_pain = {
    firstframe: FRAME_st_pain2, lastframe: FRAME_st_pain12,
    frames: frames_stand_pain,
    endfunc: insane_run
};

// insane_move_stand_death
const frames_stand_death = [
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move, 0, monster_footstep),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move, 0, monster_footstep),
    m(ai_move), m(ai_move, 0, monster_footstep), m(ai_move), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_stand_death = {
    firstframe: FRAME_st_death2, lastframe: FRAME_st_death18,
    frames: frames_stand_death,
    endfunc: insane_dead
};

// insane_move_crawl
const frames_crawl = [
    m(ai_walk, 0, insane_scream), m(ai_walk, 1.5), m(ai_walk, 2.1), m(ai_walk, 3.6),
    m(ai_walk, 2, monster_footstep), m(ai_walk, 0.9), m(ai_walk, 3), m(ai_walk, 3.4),
    m(ai_walk, 2.4, monster_footstep)
];
insane_move_crawl = {
    firstframe: FRAME_crawl1, lastframe: FRAME_crawl9,
    frames: frames_crawl,
    endfunc: null
};
insane_move_runcrawl = {
    firstframe: FRAME_crawl1, lastframe: FRAME_crawl9,
    frames: frames_crawl,
    endfunc: null
};

// insane_move_crawl_pain
const frames_crawl_pain = [
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_crawl_pain = {
    firstframe: FRAME_cr_pain2, lastframe: FRAME_cr_pain10,
    frames: frames_crawl_pain,
    endfunc: insane_run
};

// insane_move_crawl_death
const frames_crawl_death = [
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_crawl_death = {
    firstframe: FRAME_cr_death10, lastframe: FRAME_cr_death16,
    frames: frames_crawl_death,
    endfunc: insane_dead
};

// insane_move_cross
const frames_cross = [
    m(ai_move, 0, insane_moan), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_cross = {
    firstframe: FRAME_cross1, lastframe: FRAME_cross15,
    frames: frames_cross,
    endfunc: insane_cross_func
};

// insane_move_struggle_cross
const frames_struggle_cross = [
    m(ai_move, 0, insane_scream), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move),
    m(ai_move), m(ai_move), m(ai_move), m(ai_move), m(ai_move)
];
insane_move_struggle_cross = {
    firstframe: FRAME_cross16, lastframe: FRAME_cross30,
    frames: frames_struggle_cross,
    endfunc: insane_cross_func
};


function insane_pain(self: Entity, sys: any) {
    const v321 = sys.ruleset === 'v321';
    if (sys.timeSeconds < self.pain_debounce_time) return;
    self.pain_debounce_time = sys.timeSeconds + 3;

    const r = v321 ? 1 + (sys.rng.irandomUint32() & 1) : 1 + (sys.rng.irandom(2) === 0 ? 1 : 0);
    const l = self.health < 25 ? 25 : self.health < 50 ? 50 : self.health < 75 ? 75 : 100;
    voice(self, `player/male/pain${l}_${r}.wav`, sys);

    if (v321 && sys.skill === 3) return; // no pain anims in nightmare

    // Don't go into pain frames if crucified.
    if (self.spawnflags & SPAWNFLAG_INSANE_CRUCIFIED) {
        self.monsterinfo.current_move = insane_move_struggle_cross;
        return;
    }

    const frame = self.frame;
    const down = isDown(frame) || (!v321 && frame >= FRAME_stand1 && frame <= FRAME_stand40);
    self.monsterinfo.current_move = down ? insane_move_crawl_pain : insane_move_stand_pain;
}

function insane_die(self: Entity, damage: number, mod: number, sys: any) {
    const v321 = sys.ruleset === 'v321';
    if (M_CheckGib(self, mod, sys.ruleset)) {
        if (v321) {
            // 3.21 m_insane.c: the groans of a gibbing here are ATTN_IDLE
            gibOrganic321(self, damage, sys, ATTN_IDLE);
            return;
        }
        voice(self, 'misc/udeath.wav', sys);
        ThrowGibs(self, damage, [
            { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
            { count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' },
            { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
        ], sys);
        self.deadflag = DeadFlag.Dead;
        return;
    }

    if (self.deadflag) return;

    const n = v321 ? sys.rng.irandomUint32() % 4 : sys.rng.irandom(4);
    voice(self, `player/male/death${n + 1}.wav`, sys);

    self.deadflag = DeadFlag.Dead;
    self.takedamage = true;

    if (self.spawnflags & SPAWNFLAG_INSANE_CRUCIFIED) insane_dead(self, sys);
    else self.monsterinfo.current_move = isDown(self.frame) ? insane_move_crawl_death : insane_move_stand_death;
}

export function SP_misc_insane(self: Entity, context: SpawnContext) {
    const sys = context.entities;
    const v321 = sys.ruleset === 'v321';
    if (sys.deathmatch) {
        sys.free(self);
        return;
    }

    sys.soundIndex(sound_fist);
    if (v321 || !(self.spawnflags & SPAWNFLAG_INSANE_QUIET)) {
        sys.soundIndex(sound_shake);
        sys.soundIndex(sound_moan);
        for (const s of sound_screams) {
            sys.soundIndex(s);
        }
    }

    self.movetype = MoveType.Step;
    self.solid = Solid.BoundingBox;
    self.model = 'models/monsters/insane/tris.md2';
    sys.setModel(self, self.model);
    self.mins = { x: -16, y: -16, z: -24 };
    self.maxs = { x: 16, y: 16, z: 32 };

    self.health = 100 * context.health_multiplier;
    self.max_health = self.health;
    self.gib_health = -50;
    self.mass = 300;
    self.takedamage = true;

    self.pain = SP_misc_insane_pain(sys);
    self.die = SP_misc_insane_die(sys);

    const mi = self.monsterinfo;
    mi.stand = insane_stand;
    mi.walk = insane_walk;
    mi.run = insane_run;
    mi.dodge = undefined;
    mi.attack = undefined;
    mi.melee = undefined;
    mi.sight = undefined;
    mi.aiflags |= AIFlags.GoodGuy;

    sys.linkentity(self);

    if (self.spawnflags & SPAWNFLAG_INSANE_STAND_GROUND) {
        mi.aiflags |= AIFlags.StandGround;
    }

    mi.current_move = insane_move_stand_normal;
    mi.scale = 1.0;

    const crucified = !!(self.spawnflags & SPAWNFLAG_INSANE_CRUCIFIED);
    if (v321) {
        if (crucified) {
            self.mins = { x: -16, y: 0, z: 0 };
            self.maxs = { x: 16, y: 8, z: 32 };
            self.flags |= EntityFlags.NoKnockback;
            flymonster_start(self, sys);
        } else {
            walkmonster_start(self, sys);
            self.skin = sys.rng.irandomUint32() % 3;
        }
    } else {
        if (crucified) {
            self.flags |= EntityFlags.NoKnockback;
            stationarymonster_start(self, sys);
        } else {
            walkmonster_start(self, sys);
        }
        self.skin = sys.rng.irandom(3);
    }
}

export function registerInsaneSpawns(registry: SpawnRegistry): void {
    registry.register('misc_insane', SP_misc_insane);
}

// Callbacks entities hold, named so a save can restore them.
const SP_misc_insane_pain = bound('entities/monsters/insane:SP_misc_insane_pain', (sys: EntitySystem): PainCallback => (s: Entity) => insane_pain(s, sys));
const SP_misc_insane_die = bound('entities/monsters/insane:SP_misc_insane_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => insane_die(s, damage, mod, sys));

saveables('entities/monsters/insane', { insane_fist, insane_shake, insane_moan, insane_scream, monster_footstep, insane_checkdown, insane_checkup, insane_onground, insane_cross_func, insane_stand, insane_walk, insane_run, insane_dead, SP_misc_insane, insane_move_stand_normal, insane_move_stand_insane, insane_move_uptodown, insane_move_downtoup, insane_move_jumpdown, insane_move_down, insane_move_walk_normal, insane_move_run_normal, insane_move_walk_insane, insane_move_run_insane, insane_move_stand_pain, insane_move_stand_death, insane_move_crawl, insane_move_runcrawl, insane_move_crawl_pain, insane_move_crawl_death, insane_move_cross, insane_move_struggle_cross });
