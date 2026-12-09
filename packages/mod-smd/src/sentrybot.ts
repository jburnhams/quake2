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
import { normalizeVec3, subtractVec3 } from '@quake2ts/shared';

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

/** SP_monster_sentrybot (smd/m_sentrybot.c) */
export function SP_monster_sentrybot(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    context.free(self);
    return;
  }

  self.classname = 'monster_sentrybot';
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  sys.setModel(self, 'players/walker/tris.md2');
  self.modelindex2 = sys.modelIndex('players/walker/weapon.md2');
  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 30 };
  self.skin = self.style;

  // Precache sounds
  sys.soundIndex('sentrybot/sbpain1.wav');
  sys.soundIndex('sentrybot/sbdeth1.wav');
  sys.soundIndex('sentrybot/sbsght1.wav');
  sys.soundIndex('sentrybot/sbsrch1.wav');
  sys.soundIndex('sentrybot/sbidle1.wav');
  sys.soundIndex('sentrybot/sbstand1.wav');
  sys.soundIndex('sentrybot/sbmove1.wav');
  sys.soundIndex('sentrybot/sbjump1.wav');
  sys.soundIndex((self.spawnflags & 8) ? 'hover/hovatck1.wav' : 'sentrybot/sbatck1.wav');

  if (self.health <= 0) self.health = 150;
  self.health = Math.round(self.health * context.health_multiplier);
  self.max_health = self.health;
  if (!self.gib_health) self.gib_health = -120;
  if (!self.mass) self.mass = 250;
  self.takedamage = true;
  self.viewheight = 18;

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
  runMove = makeMove(0, 8, ai_run, 10, run);
  attackMove = makeMove(0, 6, ai_charge, 0, run, {
    index: 2,
    fn: (ent, s) => {
      if (!ent.enemy) return;
      const start = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z + 18 };
      const target = { x: ent.enemy.origin.x, y: ent.enemy.origin.y, z: ent.enemy.origin.z + ent.enemy.viewheight };
      const dir = normalizeVec3(subtractVec3(target, start));
      monster_fire_blaster(ent, start, dir, 10, 900, 0, 0, s, DamageMod.BLASTER);
    },
  });
  deathMove = makeMove(0, 4, ai_move, 0, dead);

  self.pain = (ent: Entity) => {
    if (sys.timeSeconds >= (ent.pain_debounce_time || 0)) {
      ent.pain_debounce_time = sys.timeSeconds + 3;
      sys.sound(ent, 2, 'sentrybot/sbpain1.wav', 1, 1, 0);
    }
  };
  self.die = (ent, _infl, _att, damage) => {
    if (ent.health <= (ent.gib_health ?? -120)) {
      throwGibs(sys, ent.origin, damage);
      sys.free(ent);
      return;
    }
    if (ent.deadflag === DeadFlag.Dead) return;
    ent.deadflag = DeadFlag.Dead;
    ent.solid = Solid.Not;
    sys.sound(ent, 2, 'sentrybot/sbdeth1.wav', 1, 1, 0);
    ent.monsterinfo.current_move = deathMove;
  };

  self.monsterinfo.stand = stand;
  self.monsterinfo.walk = walk;
  self.monsterinfo.run = run;
  self.monsterinfo.attack = attack;
  self.monsterinfo.sight = (ent) => {
    sys.sound(ent, 2, 'sentrybot/sbsght1.wav', 1, 1, 0);
  };

  walkmonster_start(self, sys);
  stand(self);
}

export function registerSmdMonsters(registry: SpawnRegistry): void {
  registry.register('monster_sentrybot', SP_monster_sentrybot);
}
