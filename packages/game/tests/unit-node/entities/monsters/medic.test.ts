import { describe, it, expect, vi } from 'vitest';
import { createTestGame } from '@quake2ts/test-utils';
import { ServerCommand, TempEntity } from '@quake2ts/shared';
import { SP_monster_medic, SP_monster_medic_commander } from '../../../../src/entities/monsters/medic.js';
import { AIFlags } from '../../../../src/ai/constants.js';
import { DeadFlag, Entity, ServerFlags, Solid } from '../../../../src/entities/entity.js';
import type { EntitySystem } from '../../../../src/entities/system.js';
import { MulticastType } from '../../../../src/imports.js';

// m_medic.cpp: walk 0, wait 12, run 102, attack3 179, attack33 209, attack37 213, attack42 218

function spawn(classname: 'monster_medic' | 'monster_medic_commander', keyValues: Record<string, string> = {}) {
  const sys = createTestGame().game.entities;
  const self = sys.spawn();
  self.classname = classname;
  const make = classname === 'monster_medic' ? SP_monster_medic : SP_monster_medic_commander;
  make(self, { entities: sys, keyValues, health_multiplier: 1, warn: () => {}, free: (e) => sys.free(e) });
  return { sys, self };
}

function patient(sys: EntitySystem, medic: Entity): Entity {
  const ent = sys.spawn();
  ent.classname = 'monster_soldier';
  ent.svflags = ServerFlags.Monster;
  ent.solid = Solid.BoundingBox;
  ent.deadflag = DeadFlag.Dead;
  ent.health = 0;
  ent.origin = { x: 100, y: 0, z: 0 };
  medic.enemy = ent;
  medic.monsterinfo.aiflags |= AIFlags.Medic;
  return ent;
}

const think = (self: Entity, sys: EntitySystem, frame: number) => {
  const move = self.monsterinfo.current_move!;
  self.frame = frame;
  move.frames[frame - move.firstframe]!.think!(self, sys);
};

describe('monster_medic', () => {
  it('has the rerelease medic’s health, mass and stand move', () => {
    const { self } = spawn('monster_medic');
    expect([self.health, self.mass, self.gib_health, self.skin]).toEqual([300, 400, -130, 0]);
    expect(self.monsterinfo.current_move).toMatchObject({ firstframe: 12, lastframe: 101 });
  });

  it('answers a patient with the cable and draws the beam from the frame’s own offset', () => {
    const { sys, self } = spawn('monster_medic');
    const dead = patient(sys, self);
    self.monsterinfo.attack!(self, sys);
    expect(self.monsterinfo.current_move).toMatchObject({ firstframe: 213, lastframe: 231 });

    const multicast = vi.spyOn(sys, 'multicast');
    think(self, sys, 221);
    // medic_cable_offsets[3], with start pushed 8 units forward
    expect(multicast).toHaveBeenCalledWith(
      self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.MEDIC_CABLE_ATTACK, self,
      { x: expect.closeTo(55.3, 3), y: expect.closeTo(9.3, 3), z: expect.closeTo(14.3, 3) },
      { x: 100, y: 0, z: expect.any(Number) },
    );
    expect(dead.monsterinfo.healer).toBeUndefined();
  });

  it('lets go of a patient that is alive again', () => {
    const { sys, self } = spawn('monster_medic');
    const dead = patient(sys, self);
    self.monsterinfo.attack!(self, sys);
    dead.health = 10;
    dead.monsterinfo.healer = self;
    think(self, sys, 221);
    expect(dead.monsterinfo.healer).toBeUndefined();
    expect(self.monsterinfo.aiflags & AIFlags.Medic).toBe(0);
  });
});

describe('monster_medic_commander', () => {
  it('parses its reinforcements and scales its slots with skill', () => {
    const { sys, self } = spawn('monster_medic_commander', { reinforcements: 'monster_soldier 2; monster_gunner 4', monster_slots: '5' });
    expect([self.health, self.mass, self.skin, self.yaw_speed]).toEqual([600, 600, 2, 40]);
    expect(self.monsterinfo.monster_slots).toBe(5 + Math.floor(5 * (sys.skill / 2)));
    expect(self.monsterinfo.reinforcements?.map((r) => [r.classname, r.strength])).toEqual([['monster_soldier', 2], ['monster_gunner', 4]]);
  });

  it('spawns when checkattack has set AI_BLOCKED, and clears the flag', () => {
    const { sys, self } = spawn('monster_medic_commander');
    const enemy = sys.spawn();
    enemy.health = 100;
    enemy.origin = { x: 500, y: 0, z: 0 };
    self.enemy = enemy;
    self.monsterinfo.aiflags |= AIFlags.Blocked;
    // above the 0.2 the second roll needs to fail, so AI_BLOCKED's move would be overridden by it
    vi.spyOn(sys.rng, 'frandom').mockReturnValue(0.1);
    self.monsterinfo.attack!(self, sys);
    expect(self.monsterinfo.aiflags & AIFlags.Blocked).toBe(0);
    // the C goes on to choose again: the roll is too low to spawn, so the blaster wins
    expect(self.monsterinfo.current_move).toMatchObject({ firstframe: 179 });
  });
});
