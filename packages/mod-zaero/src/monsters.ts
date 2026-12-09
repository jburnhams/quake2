import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  DamageMod,
  DeadFlag,
  Entity,
  monster_fire_blaster,
  monster_fire_hit,
  monster_fire_rocket,
  MoveType,
  Solid,
  throwGibs,
  walkmonster_start,
  type EntitySystem,
  type MonsterFrame,
  type MonsterMove,
  type SpawnContext,
  type SpawnRegistry,
} from '@quake2ts/game';
import { normalizeVec3, subtractVec3, type Vec3 } from '@quake2ts/shared';

function makeMove(
  firstframe: number,
  count: number,
  ai: (self: Entity, dist: number, sys: EntitySystem) => void,
  dist: number,
  endfunc: ((self: Entity, sys: EntitySystem) => void) | null,
  thinkAt?: { index: number; fn: (self: Entity, sys: EntitySystem) => void },
): MonsterMove {
  const frames: MonsterFrame[] = Array.from({ length: count }, (_, i) => ({
    ai,
    dist,
    think: thinkAt && i === thinkAt.index ? thinkAt.fn : null,
  }));
  return { firstframe, lastframe: firstframe + count - 1, frames, endfunc };
}

function aimDir(self: Entity): Vec3 {
  const start = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.viewheight };
  const target = self.enemy ? { x: self.enemy.origin.x, y: self.enemy.origin.y, z: self.enemy.origin.z + self.enemy.viewheight } : start;
  return normalizeVec3(subtractVec3(target, start));
}

function registerSimpleWalkMonster(
  self: Entity,
  context: SpawnContext,
  spec: {
    classname: string;
    model: string;
    model2?: string;
    mins: Vec3;
    maxs: Vec3;
    health: number;
    gibHealth: number;
    mass: number;
    yawSpeed?: number;
    attackFn: (ent: Entity, sys: EntitySystem) => void;
    meleeFn?: (ent: Entity, sys: EntitySystem) => void;
  },
): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    context.free(self);
    return;
  }

  self.classname = spec.classname;
  sys.setModel(self, spec.model);
  if (spec.model2) {
    self.modelindex2 = sys.modelIndex(spec.model2);
  }
  self.mins = { ...spec.mins };
  self.maxs = { ...spec.maxs };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.health = Math.round(spec.health * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = spec.gibHealth;
  self.mass = spec.mass;
  self.yaw_speed = spec.yawSpeed ?? 20;
  self.takedamage = true;
  self.viewheight = Math.round((spec.maxs.z - spec.mins.z) * 0.5);

  let standMove: MonsterMove;
  let walkMove: MonsterMove;
  let runMove: MonsterMove;
  let attackMove: MonsterMove;
  let deathMove: MonsterMove;

  const stand = (ent: Entity) => {
    ent.monsterinfo.current_move = standMove;
  };
  const walk = (ent: Entity) => {
    ent.monsterinfo.current_move = walkMove;
  };
  const run = (ent: Entity) => {
    ent.monsterinfo.current_move = ent.enemy && ent.enemy.health > 0 ? runMove : standMove;
  };
  const attack = (ent: Entity) => {
    ent.monsterinfo.current_move = attackMove;
    ent.monsterinfo.nextframe = attackMove.firstframe;
    ent.frame = attackMove.firstframe;
  };
  const dead = (ent: Entity) => {
    ent.deadflag = DeadFlag.Dead;
    ent.solid = Solid.Not;
    ent.nextthink = -1;
  };

  standMove = makeMove(0, 10, ai_stand, 0, stand);
  walkMove = makeMove(0, 8, ai_walk, 6, walk);
  runMove = makeMove(0, 8, ai_run, 12, run);
  attackMove = makeMove(0, 6, ai_charge, 0, run, { index: 3, fn: spec.attackFn });
  deathMove = makeMove(0, 4, ai_move, 0, dead);

  self.pain = () => {};
  self.die = (ent, _infl, _att, damage) => {
    if (ent.health <= spec.gibHealth) {
      throwGibs(sys, ent.origin, damage);
      sys.free(ent);
      return;
    }
    if (ent.deadflag === DeadFlag.Dead) return;
    ent.deadflag = DeadFlag.Dead;
    ent.solid = Solid.Not;
    ent.monsterinfo.current_move = deathMove;
  };

  self.monsterinfo.stand = stand;
  self.monsterinfo.walk = walk;
  self.monsterinfo.run = run;
  self.monsterinfo.attack = attack;
  if (spec.meleeFn) {
    const meleeMove = makeMove(0, 4, ai_charge, 0, run, { index: 2, fn: spec.meleeFn });
    self.monsterinfo.melee = (ent) => {
      ent.monsterinfo.current_move = meleeMove;
    };
  }

  walkmonster_start(self, sys);
  stand(self);
}

/** SP_monster_sentien (zaero/monster/sentien/sentien.c) */
function SP_monster_sentien(self: Entity, context: SpawnContext): void {
  registerSimpleWalkMonster(self, context, {
    classname: 'monster_sentien',
    model: 'models/monsters/sentien/tris.md2',
    mins: { x: -32, y: -32, z: -16 },
    maxs: { x: 32, y: 32, z: 72 },
    health: 900,
    gibHealth: -425,
    mass: 500,
    yawSpeed: 10,
    attackFn: (ent, sys) => {
      if (!ent.enemy) return;
      const start = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 32 };
      monster_fire_blaster(ent, start, aimDir(ent), 15, 1000, 0, 0, sys, DamageMod.BLASTER);
    },
  });
}

/** SP_monster_hound (zaero/monster/hound/hound.c) */
function SP_monster_hound(self: Entity, context: SpawnContext): void {
  registerSimpleWalkMonster(self, context, {
    classname: 'monster_hound',
    model: 'models/monsters/guard/hound/tris.md2',
    mins: { x: -16, y: -16, z: -24 },
    maxs: { x: 16, y: 16, z: 24 },
    health: 175,
    gibHealth: -50,
    mass: 250,
    yawSpeed: 30,
    attackFn: (ent, sys) => {
      if (!ent.enemy) return;
      monster_fire_hit(ent, { x: 80, y: 0, z: 0 }, 15, 100, sys);
    },
    meleeFn: (ent, sys) => {
      monster_fire_hit(ent, { x: 80, y: 0, z: 0 }, 15, 100, sys);
    },
  });
}

/** SP_monster_handler (zaero/monster/handler/handler.c) */
function SP_monster_handler(self: Entity, context: SpawnContext): void {
  registerSimpleWalkMonster(self, context, {
    classname: 'monster_handler',
    model: 'models/monsters/guard/handler/tris.md2',
    model2: 'models/monsters/guard/hound/tris.md2',
    mins: { x: -32, y: -32, z: -24 },
    maxs: { x: 32, y: 32, z: 32 },
    health: 175,
    gibHealth: -50,
    mass: 250,
    attackFn: (ent, sys) => {
      if (!ent.enemy) return;
      const start = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 18 };
      monster_fire_blaster(ent, start, aimDir(ent), 10, 800, 0, 0, sys, DamageMod.BLASTER);
    },
  });
}

/** SP_monster_zboss (zaero/monster/boss/boss.c) */
function SP_monster_zboss(self: Entity, context: SpawnContext): void {
  const skill = context.entities.skill;
  const baseHealth = skill <= 0 ? 3000 : skill === 1 ? 4500 : skill === 2 ? 6000 : 8000;
  registerSimpleWalkMonster(self, context, {
    classname: 'monster_zboss',
    model: 'models/monsters/bossz/mech/tris.md2',
    model2: 'models/monsters/bossz/pilot/tris.md2',
    mins: { x: -32, y: -74, z: -30 },
    maxs: { x: 32, y: 50, z: 74 },
    health: baseHealth,
    gibHealth: -700,
    mass: 1000,
    attackFn: (ent, sys) => {
      if (!ent.enemy) return;
      const start = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 40 };
      monster_fire_rocket(ent, start, aimDir(ent), 50, 650, 0, sys);
    },
  });
}

/** SP_monster_autocannon / SP_monster_autocannon_floor (zaero/acannon.c) */
function spawnAutocannon(self: Entity, context: SpawnContext, onFloor: boolean): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    context.free(self);
    return;
  }

  sys.soundIndex('objects/acannon/ac_idle.wav');
  sys.soundIndex('objects/acannon/ac_act.wav');
  sys.modelIndex('models/objects/rocket/tris.md2');
  sys.modelIndex('models/objects/laser/tris.md2');

  const baseModel = onFloor ? 'models/objects/acannon/base2/tris.md2' : 'models/objects/acannon/base/tris.md2';
  sys.setModel(self, baseModel);
  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.None;
  self.mins = { x: -16, y: -16, z: -16 };
  self.maxs = { x: 16, y: 16, z: 16 };
  self.health = self.health || 100;
  self.max_health = self.health;
  self.takedamage = true;
  self.die = (ent, _infl, _att, damage) => {
    throwGibs(sys, ent.origin, damage);
    sys.free(ent);
  };

  let active = !self.targetname;
  let nextFireTime = 0;

  const autocannonThink = (ent: Entity) => {
    sys.scheduleThink(ent, sys.timeSeconds + 0.1);
    if (!active || ent.health <= 0) return;

    const target = sys.find((candidate) => {
      if (!candidate.client || candidate.health <= 0) return false;
      const dx = candidate.origin.x - ent.origin.x;
      const dy = candidate.origin.y - ent.origin.y;
      const dz = candidate.origin.z - ent.origin.z;
      if (dx * dx + dy * dy + dz * dz > 1024 * 1024) return false;
      const tr = sys.trace(ent.origin, null, null, candidate.origin, ent, 1);
      return tr.fraction === 1 || tr.ent === candidate;
    });

    if (!target) return;
    ent.enemy = target;
    if (sys.timeSeconds >= nextFireTime) {
      nextFireTime = sys.timeSeconds + 0.5;
      const start = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + (onFloor ? 12 : -12) };
      const targetPos = { x: target.origin.x, y: target.origin.y, z: target.origin.z + target.viewheight };
      const dir = normalizeVec3(subtractVec3(targetPos, start));
      sys.sound(ent, 1, 'objects/acannon/ac_act.wav', 1, 1, 0);
      monster_fire_blaster(ent, start, dir, 15, 900, 0, 0, sys, DamageMod.BLASTER);
    }
  };

  self.use = (ent) => {
    active = !active;
    if (active) {
      sys.sound(ent, 2, 'objects/acannon/ac_act.wav', 1, 1, 0);
      sys.scheduleThink(ent, sys.timeSeconds + 0.1);
    }
  };
  self.think = autocannonThink;
  if (active) {
    sys.scheduleThink(self, sys.timeSeconds + 0.1);
  }
  sys.linkentity(self);
}

export function registerZaeroMonsters(registry: SpawnRegistry): void {
  registry.register('monster_sentien', SP_monster_sentien);
  registry.register('monster_hound', SP_monster_hound);
  registry.register('monster_handler', SP_monster_handler);
  registry.register('monster_zboss', SP_monster_zboss);
  registry.register('monster_autocannon', (self, ctx) => spawnAutocannon(self, ctx, false));
  registry.register('monster_autocannon_floor', (self, ctx) => spawnAutocannon(self, ctx, true));
}
