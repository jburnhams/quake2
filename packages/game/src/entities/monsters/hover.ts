import { flymonster_start } from '../../ai/monsterStart.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  monster_think,
  AIFlags,
} from '../../ai/index.js';
import {
  DeadFlag,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  Solid,
  EntityFlags
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { throwGibs } from '../gibs.js';
import { monster_fire_blaster } from './attack.js';
import { normalizeVec3, subtractVec3, Vec3 } from '@quake2ts/shared';
import { DamageMod } from '../../combat/damageMods.js';
import { ItemId } from '../../items/itemlist.js';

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
let stand_move: MonsterMove;
let walk_move: MonsterMove;
let run_move: MonsterMove;
let attack_move: MonsterMove;
let pain_move: MonsterMove;
let death_move: MonsterMove;

function hover_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function hover_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function hover_run(self: Entity): void {
  if (self.enemy && self.enemy.health > 0) {
    self.monsterinfo.current_move = run_move;
  } else {
    self.monsterinfo.current_move = stand_move;
  }
}

function hover_attack(self: Entity): void {
  self.monsterinfo.current_move = attack_move;
}

function hover_fire(self: Entity, context: any): void {
    if (!self.enemy) return;

    // Fire blaster (Daedalus fires blaster2)
    const start: Vec3 = {
        x: self.origin.x,
        y: self.origin.y,
        z: self.origin.z + self.viewheight,
    };
    const forward = normalizeVec3(subtractVec3(self.enemy.origin, start));
    const mod = self.mass >= 225 ? DamageMod.BLASTER2 : DamageMod.BLASTER;

    monster_fire_blaster(self, start, forward, 5, 1000, 0, 0, context, mod);
}

function hover_pain(self: Entity): void {
  self.monsterinfo.current_move = pain_move;
}

function hover_die(self: Entity): void {
  self.monsterinfo.current_move = death_move;
}

function hover_dead(self: Entity): void {
  self.monsterinfo.nextframe = death_move.lastframe;
  self.nextthink = -1;
}

// Frames
// Stand (FRAME_stand01..FRAME_stand30 = 0..29)
const stand_frames: MonsterFrame[] = Array.from({ length: 30 }, () => ({
  ai: monster_ai_stand,
  dist: 0,
}));

stand_move = {
  firstframe: 0,
  lastframe: 29,
  frames: stand_frames,
  endfunc: null,
};

// Walk (FRAME_forwrd01..FRAME_forwrd35 = 30..64)
const walk_frames: MonsterFrame[] = Array.from({ length: 35 }, () => ({
  ai: monster_ai_walk,
  dist: 4,
}));

walk_move = {
  firstframe: 30,
  lastframe: 64,
  frames: walk_frames,
  endfunc: null,
};

// Run (FRAME_forwrd01..FRAME_forwrd35 = 30..64)
const run_frames: MonsterFrame[] = Array.from({ length: 35 }, () => ({
  ai: monster_ai_run,
  dist: 10,
}));

run_move = {
  firstframe: 30,
  lastframe: 64,
  frames: run_frames,
  endfunc: null,
};

// Attack
const attack_frames: MonsterFrame[] = Array.from({ length: 20 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: (i === 10) ? hover_fire : null
}));

attack_move = {
    firstframe: 46,
    lastframe: 65,
    frames: attack_frames,
    endfunc: hover_run
};

// Pain
const pain_frames: MonsterFrame[] = Array.from({ length: 6 }, () => ({
    ai: monster_ai_move,
    dist: 0
}));

pain_move = {
    firstframe: 66,
    lastframe: 71,
    frames: pain_frames,
    endfunc: hover_run
}

// Death
const death_frames: MonsterFrame[] = Array.from({ length: 10 }, () => ({
    ai: monster_ai_move,
    dist: 0
}));

death_move = {
    firstframe: 84,
    lastframe: 93,
    frames: death_frames,
    endfunc: hover_dead
}


export function SP_monster_hover(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const isDaedalus = self.classname === 'monster_daedalus';
  self.classname = isDaedalus ? 'monster_daedalus' : 'monster_hover';
  self.model = 'models/monsters/hover/tris.md2';
  sys.setModel(self, self.model);
  sys.modelIndex('models/monsters/hover/gibs/chest.md2');
  sys.modelIndex('models/monsters/hover/gibs/foot.md2');
  sys.modelIndex('models/monsters/hover/gibs/head.md2');
  sys.modelIndex('models/monsters/hover/gibs/ring.md2');

  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 32 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.health = (isDaedalus ? 450 : 240) * context.health_multiplier;
  self.max_health = self.health;
  self.gib_health = -100;
  self.mass = isDaedalus ? 225 : 150;
  self.yaw_speed = isDaedalus ? 23 : 18;
  self.takedamage = true;
  self.flags |= EntityFlags.Fly;
  self.viewheight = 18;

  if (isDaedalus) {
    if (!('power_armor_type' in context.keyValues)) {
      self.monsterinfo.power_armor_type = ItemId.IT_ITEM_POWER_SCREEN;
    }
    if (!('power_armor_power' in context.keyValues)) {
      self.monsterinfo.power_armor_power = 100;
    }
    self.monsterinfo.engine_sound = sys.soundIndex('daedalus/daedidle1.wav');
    sys.soundIndex('daedalus/daedpain1.wav');
    sys.soundIndex('daedalus/daedpain2.wav');
    sys.soundIndex('daedalus/daeddeth1.wav');
    sys.soundIndex('daedalus/daeddeth2.wav');
    sys.soundIndex('daedalus/daedsght1.wav');
    sys.soundIndex('daedalus/daedsrch1.wav');
    sys.soundIndex('daedalus/daedsrch2.wav');
    sys.soundIndex('tank/tnkatck3.wav');
  } else {
    sys.soundIndex('hover/hovpain1.wav');
    sys.soundIndex('hover/hovpain2.wav');
    sys.soundIndex('hover/hovdeth1.wav');
    sys.soundIndex('hover/hovdeth2.wav');
    sys.soundIndex('hover/hovsght1.wav');
    sys.soundIndex('hover/hovsrch1.wav');
    sys.soundIndex('hover/hovsrch2.wav');
    sys.soundIndex('hover/hovatck1.wav');
    self.monsterinfo.engine_sound = sys.soundIndex('hover/hovidle1.wav');
  }

  self.pain = (self, other, kick, damage) => {
    if (self.health < (self.max_health / 2)) {
      self.skin |= 1;
      self.monsterinfo.current_move = pain_move;
    } else {
      self.skin &= ~1;
    }
  };

  self.die = (self, inflictor, attacker, damage, point) => {
    self.effects = 0;
    self.monsterinfo.power_armor_type = ItemId.IT_NULL;
    self.deadflag = DeadFlag.Dead;
    self.solid = Solid.Not;

    if (self.health < -40) {
        throwGibs(context.entities, self.origin, damage);
        context.entities.free(self);
        return;
    }

    hover_die(self);
  };

  self.monsterinfo.stand = hover_stand;
  self.monsterinfo.walk = hover_walk;
  self.monsterinfo.run = hover_run;
  self.monsterinfo.attack = hover_attack;

  hover_stand(self);
  flymonster_start(self, sys);

  if (isDaedalus) {
    self.skin = 2;
  }

  self.monsterinfo.fly_thrusters = false;
  self.monsterinfo.fly_acceleration = 20;
  self.monsterinfo.fly_speed = 120;
  self.monsterinfo.fly_min_distance = 150;
  self.monsterinfo.fly_max_distance = 350;
  self.monsterinfo.aiflags |= AIFlags.AlternateFly;
}

export function registerHoverSpawns(registry: SpawnRegistry): void {
  registry.register('monster_hover', SP_monster_hover);
  registry.register('monster_daedalus', SP_monster_hover);
}
