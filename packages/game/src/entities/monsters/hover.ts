import { flymonster_start } from '../../ai/monsterStart.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  monster_think,
  AIFlags,
  AttackState,
  visible,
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
import { M_ProjectFlashSource, monster_fire_blaster, ThrowGib321, ThrowHead321, GIB_NONE } from './support.js';
import { visible as visible_g_ai } from '../../ai/g_ai.js';
import { MulticastType } from '../../imports.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { EntityEffects } from '../enums.js';
import { fAngleVectors, fnormalized, fsub } from '../../fvec.js';
import { EntitySystem } from '../system.js';
import { normalizeVec3, ServerCommand, subtractVec3, TempEntity, Vec3 } from '@quake2ts/shared';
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
let start_attack_move: MonsterMove;
let attack1_move: MonsterMove;
let attack2_move: MonsterMove;
let end_attack_move: MonsterMove;
let pain_move: MonsterMove;
let death_move: MonsterMove;

function hover_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function hover_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function hover_run(self: Entity): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) {
    self.monsterinfo.current_move = stand_move;
  } else {
    self.monsterinfo.current_move = run_move;
  }
}

function hover_start_attack(self: Entity): void {
  self.monsterinfo.current_move = start_attack_move;
}

function hover_attack(self: Entity, context: EntitySystem): void {
  if (context.ruleset === 'v321') {
    // m_hover.c:482-485
    self.monsterinfo.current_move = attack1_move;
    return;
  }

  let chance = 0.5;
  if (self.mass > 150) chance += 0.1;

  if (context.rng.frandom() > chance) {
    self.monsterinfo.current_move = attack1_move;
    self.monsterinfo.attack_state = AttackState.Straight;
  } else {
    if (context.rng.frandom() <= 0.5) {
      self.monsterinfo.lefty = self.monsterinfo.lefty ? 0 : 1;
    }
    self.monsterinfo.current_move = attack2_move;
    self.monsterinfo.attack_state = AttackState.Sliding;
  }
}

function hover_reattack(self: Entity, context: EntitySystem): void {
  if (context.ruleset === 'v321') {
    // m_hover.c:421-432
    if (self.enemy && self.enemy.health > 0) {
      if (visible_g_ai(self, self.enemy, context, true)) {
        if (context.rng.frandom() <= 0.6) {
          self.monsterinfo.current_move = attack1_move;
          return;
        }
      }
    }
    self.monsterinfo.current_move = end_attack_move;
    return;
  }

  if (self.enemy && self.enemy.health > 0) {
    if (visible(self, self.enemy, context.trace)) {
      if (context.rng.frandom() <= 0.6) {
        if (self.monsterinfo.attack_state === AttackState.Straight) {
          self.monsterinfo.current_move = attack1_move;
          return;
        } else if (self.monsterinfo.attack_state === AttackState.Sliding) {
          self.monsterinfo.current_move = attack2_move;
          return;
        }
      }
    }
  }
  self.monsterinfo.current_move = end_attack_move;
}

function hover_fire_blaster(self: Entity, context: EntitySystem): void {
  if (!self.enemy || !self.enemy.inUse) return;

  if (context.ruleset === 'v321') {
    // m_hover.c:436-455 (FRAME_attak104 = 200)
    const effect = self.frame === 200 ? EntityEffects.HyperBlaster : 0;
    const { forward, right } = fAngleVectors(self.angles);
    const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.HOVER_BLASTER_1], forward, right, context);
    const end: Vec3 = {
      x: self.enemy.origin.x,
      y: self.enemy.origin.y,
      z: Math.fround(self.enemy.origin.z + self.enemy.viewheight),
    };
    const dir = fnormalized(fsub(end, start));
    monster_fire_blaster(self, start, dir, 1, 1000, MZ2.HOVER_BLASTER_1, effect, context);
    return;
  }

  const { forward, right } = fAngleVectors(self.angles);
  const flashIdx = (self.frame & 1) ? MZ2.HOVER_BLASTER_2 : MZ2.HOVER_BLASTER_1;
  const start = M_ProjectFlashSource(self, monster_flash_offset[flashIdx], forward, right, context);

  const end: Vec3 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: self.enemy.origin.z + self.enemy.viewheight,
  };
  const dir = normalizeVec3(subtractVec3(end, start));

  if (self.mass < 200) {
    const effect = (self.frame % 4) ? 0 : EntityEffects.HyperBlaster;
    monster_fire_blaster(self, start, dir, 1, 1000, flashIdx, effect, context);
  } else {
    const daedFlash = (self.frame & 1) ? MZ2.DAEDALUS_BLASTER_2 : MZ2.DAEDALUS_BLASTER;
    const effect = (self.frame % 4) ? 0 : EntityEffects.Blaster;
    monster_fire_blaster(self, start, dir, 1, 1000, daedFlash, effect, context);
  }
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

// Attack (FRAME_attak101..FRAME_attak108 = 197..204)
start_attack_move = {
  firstframe: 197,
  lastframe: 199,
  frames: [
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 1 },
  ],
  endfunc: hover_attack,
};

attack1_move = {
  firstframe: 200,
  lastframe: 202,
  frames: [
    { ai: monster_ai_charge, dist: -10, think: hover_fire_blaster },
    { ai: monster_ai_charge, dist: -10, think: hover_fire_blaster },
    { ai: monster_ai_charge, dist: 0, think: hover_reattack },
  ],
  endfunc: null,
};

attack2_move = {
  firstframe: 200,
  lastframe: 202,
  frames: [
    { ai: monster_ai_charge, dist: 10, think: hover_fire_blaster },
    { ai: monster_ai_charge, dist: 10, think: hover_fire_blaster },
    { ai: monster_ai_charge, dist: 10, think: hover_reattack },
  ],
  endfunc: null,
};

end_attack_move = {
  firstframe: 203,
  lastframe: 204,
  frames: [
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 1 },
  ],
  endfunc: hover_run,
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

// v3.21 m_hover.c:160-222 (FRAME_pain301..309, FRAME_pain201..212, FRAME_pain101..128)
const pain3_move_v321: MonsterMove = {
  firstframe: 153,
  lastframe: 161,
  frames: Array.from({ length: 9 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: hover_run,
};

const pain2_move_v321: MonsterMove = {
  firstframe: 141,
  lastframe: 152,
  frames: Array.from({ length: 12 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: hover_run,
};

const pain1_dists_v321 = [
  0, 0, 2, -8, -4, -6, -4, -3, 1, 0, 0, 0, 3, 1,
  0, 2, 3, 2, 7, 1, 0, 0, 2, 0, 0, 5, 3, 4,
];
const pain1_move_v321: MonsterMove = {
  firstframe: 113,
  lastframe: 140,
  frames: pain1_dists_v321.map((dist) => ({ ai: monster_ai_move, dist })),
  endfunc: hover_run,
};

// v3.21 m_hover.c:521-539 (hover_deadthink / hover_dead)
function hover_deadthink_v321(self: Entity, sys: EntitySystem): void {
  if (!self.groundentity && sys.timeSeconds < (self.timestamp ?? 0)) {
    self.nextthink = Math.round((sys.timeSeconds + MONSTER_TICK) * 1000) / 1000;
    return;
  }
  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
  sys.free(self);
}

function hover_dead_v321(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.think = (e, s) => hover_deadthink_v321(e, s ?? sys);
  self.nextthink = Math.round((sys.timeSeconds + MONSTER_TICK) * 1000) / 1000;
  self.timestamp = Math.round((sys.timeSeconds + 15) * 1000) / 1000;
  sys.linkentity(self);
}

// v3.21 m_hover.c:352-366 (FRAME_death101..111)
const death1_dists_v321 = [0, 0, 0, 0, 0, 0, -10, 3, 5, 4, 7];
const death1_move_v321: MonsterMove = {
  firstframe: 162,
  lastframe: 172,
  frames: death1_dists_v321.map((dist) => ({ ai: monster_ai_move, dist })),
  endfunc: hover_dead_v321,
};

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
  if (sys.ruleset !== 'v321') {
    self.yaw_speed = isDaedalus ? 23 : 18;
  }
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
    if (sys.ruleset === 'v321') {
      // m_hover.c:488-519
      if (self.health < Math.trunc(self.max_health / 2)) {
        self.skin = 1;
      }

      if (sys.timeSeconds < (self.pain_debounce_time ?? 0)) {
        return;
      }

      self.pain_debounce_time = Math.round((sys.timeSeconds + 3) * 1000) / 1000;

      if (sys.skill === 3) {
        return;
      }

      if (damage <= 25) {
        if (sys.rng.frandom() < 0.5) {
          sys.sound?.(self, 2, 'hover/hovpain1.wav', 1, 1, 0);
          self.monsterinfo.current_move = pain3_move_v321;
        } else {
          sys.sound?.(self, 2, 'hover/hovpain2.wav', 1, 1, 0);
          self.monsterinfo.current_move = pain2_move_v321;
        }
      } else {
        sys.sound?.(self, 2, 'hover/hovpain1.wav', 1, 1, 0);
        self.monsterinfo.current_move = pain1_move_v321;
      }
      return;
    }

    if (self.health < (self.max_health / 2)) {
      self.skin |= 1;
      self.monsterinfo.current_move = pain_move;
    } else {
      self.skin &= ~1;
    }
  };

  self.die = (self, inflictor, attacker, damage, point) => {
    if (sys.ruleset === 'v321') {
      // m_hover.c:541-569
      if (self.health <= (self.gib_health ?? -100)) {
        sys.sound?.(self, 2, 'misc/udeath.wav', 1, 1, 0);
        for (let n = 0; n < 2; n++) {
          ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, GIB_NONE, sys);
        }
        for (let n = 0; n < 2; n++) {
          ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_NONE, sys);
        }
        ThrowHead321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_NONE, sys);
        self.deadflag = DeadFlag.Dead;
        return;
      }

      if (self.deadflag === DeadFlag.Dead) {
        return;
      }

      if (sys.rng.frandom() < 0.5) {
        sys.sound?.(self, 2, 'hover/hovdeth1.wav', 1, 1, 0);
      } else {
        sys.sound?.(self, 2, 'hover/hovdeth2.wav', 1, 1, 0);
      }
      self.deadflag = DeadFlag.Dead;
      self.takedamage = true;
      self.monsterinfo.current_move = death1_move_v321;
      return;
    }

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
  self.monsterinfo.attack = hover_start_attack;
  self.monsterinfo.sight = (s) => {
    const snd = s.mass < 225 ? 'hover/hovsght1.wav' : 'daedalus/daedsght1.wav';
    sys.sound(s, 2, snd, 1, 1, 0);
  };
  self.monsterinfo.search = (s) => {
    if (s.mass < 225) {
      sys.sound(s, 2, sys.rng.frandom() < 0.5 ? 'hover/hovsrch1.wav' : 'hover/hovsrch2.wav', 1, 1, 0);
    } else {
      sys.sound(s, 2, sys.rng.frandom() < 0.5 ? 'daedalus/daedsrch1.wav' : 'daedalus/daedsrch2.wav', 1, 1, 0);
    }
  };

  hover_stand(self);
  flymonster_start(self, sys);

  if (isDaedalus) {
    self.skin = 2;
  }

  if (sys.ruleset !== 'v321') {
    self.monsterinfo.fly_thrusters = false;
    self.monsterinfo.fly_acceleration = 20;
    self.monsterinfo.fly_speed = 120;
    self.monsterinfo.fly_min_distance = 150;
    self.monsterinfo.fly_max_distance = 350;
    self.monsterinfo.aiflags |= AIFlags.AlternateFly;
  }
}

export function registerHoverSpawns(registry: SpawnRegistry): void {
  registry.register('monster_hover', SP_monster_hover);
  registry.register('monster_daedalus', SP_monster_hover);
}
