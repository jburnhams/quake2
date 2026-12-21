import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import type { UserCommand } from '@quake2ts/shared';
import { AmmoType, WeaponId, WeaponStateEnum, type Entity } from '@quake2ts/game';
import { LocalHost } from '../../src/localHost.js';
import { applyReplayInitialState } from '../../src/replayState.js';

const buf = readFileSync(resolve(__dirname, '../../../../pak.pak'));
const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const readFile = (path: string) => pak.getEntry(path) ? pak.readFile(path) : undefined;

function idle(sequence: number): UserCommand {
  return {
    msec: 8, buttons: 0,
    angles: { x: 0, y: 0, z: 0 },
    forwardmove: 0, sidemove: 0, upmove: 0,
    impulse: 0, lightlevel: 0, sequence,
  };
}

describe('applyReplayInitialState', () => {
  it('restores start versus end state for a stationary rotating brush', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let door: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!door && entity.model && entity.moveinfo) door = entity;
      });
      expect(door).toBeDefined();
      const d = door!;
      d.classname = 'func_door_rotating';
      d.moveinfo!.start_angles = { x: 0, y: 0, z: 90 };
      d.moveinfo!.end_angles = { x: 0, y: 0, z: 0 };
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: { ...d.origin }, angles: { x: 0, y: 0, z: 90 } }] });
      expect(d.moveinfo!.state).toBe(1);
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: { ...d.origin }, angles: { x: 0, y: 0, z: 0 } }] });
      expect(d.moveinfo!.state).toBe(0);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('restores an already-active carried weapon before the first usercmd', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      applyReplayInitialState(host, {
        weaponCmd: 'use machinegun',
        ammo: { bullets: 41 },
      });
      const client = host.player!.client!;
      expect(client.inventory.currentWeapon).toBe(WeaponId.Machinegun);
      expect(client.newWeapon).toBeUndefined();
      expect(client.weaponstate).toBe(WeaponStateEnum.WEAPON_READY);
      expect(client.inventory.ammo.counts[AmmoType.Bullets]).toBe(41);
      const gunindex = client.gunindex;
      expect(gunindex).toBeGreaterThan(0);
      host.stepClientCmd(idle(0));
      expect(client.inventory.currentWeapon).toBe(WeaponId.Machinegun);
      expect(client.gunindex).toBe(gunindex);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('resumes a displaced door on the first v3.21 server frame and stops at end_origin', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let door: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!door && entity.classname === 'func_door' && entity.model && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) door = entity;
      });
      expect(door, 'demo1 needs a func_door fixture').toBeDefined();
      const d = door!;
      d.moveinfo!.speed = 100;
      d.moveinfo!.wait = -1;
      const start = { ...d.origin };
      d.moveinfo!.start_origin = { ...start };
      d.moveinfo!.end_origin = { x: start.x, y: start.y, z: start.z + 122 };
      const previous = host.map.game.entities.currentEntity;

      applyReplayInitialState(host, {
        movedBrushes: [{
          model: d.model!,
          origin: { x: start.x, y: start.y, z: start.z + 10 },
          velocity: { x: 0, y: 0, z: 100 },
        }],
      });
      expect(d.moveinfo!.state).toBe(2);
      expect(d.velocity.z).toBe(100);
      expect(host.map.game.entities.currentEntity).toBe(previous);

      for (let i = 0; i < 13; i++) host.stepClientCmd(idle(i));
      expect(d.origin.z).toBeCloseTo(start.z + 20, 5);
      for (let i = 13; i < 150; i++) host.stepClientCmd(idle(i));
      expect(d.origin.z).toBeCloseTo(start.z + 122, 5);
      expect(d.velocity.z).toBe(0);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('does not attach door callbacks to a non-door moving brush', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let brush: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!brush && entity.model?.startsWith('*') && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) brush = entity;
      });
      expect(brush, 'demo1 needs a moving brush fixture').toBeDefined();
      const plat = brush!;
      const originalThink = plat.think;
      const originalEndfunc = plat.moveinfo!.endfunc;
      const start = { ...plat.moveinfo!.start_origin! };
      const end = { ...plat.moveinfo!.end_origin! };
      plat.classname = 'func_plat';
      plat.moveinfo!.state = 1;
      applyReplayInitialState(host, {
        movedBrushes: [{
          model: plat.model!,
          origin: {
            x: (start.x + end.x) / 2,
            y: (start.y + end.y) / 2,
            z: (start.z + end.z) / 2,
          },
          velocity: { x: 0, y: 0, z: 100 },
        }],
      });
      expect(plat.moveinfo!.state).toBe(1);
      expect(plat.think).toBe(originalThink);
      expect(plat.moveinfo!.endfunc).toBe(originalEndfunc);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('does not treat func_door_secret with velocity as a regular linear door', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let brush: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!brush && entity.model?.startsWith('*') && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) brush = entity;
      });
      expect(brush, 'demo1 needs a moving brush fixture').toBeDefined();
      const secret = brush!;
      const originalThink = secret.think;
      const originalEndfunc = secret.moveinfo!.endfunc;
      const start = { ...secret.moveinfo!.start_origin! };
      const end = { ...secret.moveinfo!.end_origin! };
      secret.classname = 'func_door_secret';
      secret.moveinfo!.state = 1;
      applyReplayInitialState(host, {
        movedBrushes: [{
          model: secret.model!,
          origin: {
            x: (start.x + end.x) / 2,
            y: (start.y + end.y) / 2,
            z: (start.z + end.z) / 2,
          },
          velocity: { x: 0, y: 0, z: 100 },
        }],
      });
      expect(secret.moveinfo!.state).toBe(1);
      expect(secret.think).toBe(originalThink);
      expect(secret.moveinfo!.endfunc).toBe(originalEndfunc);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('matches native endpoint restoration without rounding a displaced door to top', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let door: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!door && entity.classname === 'func_door' && entity.model && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) door = entity;
      });
      const d = door!;
      expect(d).toBeDefined();
      const end = { ...d.moveinfo!.end_origin! };
      const start = { ...d.moveinfo!.start_origin! };

      d.moveinfo!.state = 1;
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: end }] });
      expect(d.moveinfo!.state).toBe(0);

      d.moveinfo!.end_origin = { x: 6.916430947967456e-7, y: end.y - start.y, z: end.z - start.z };
      const displaced = { x: 0, y: d.moveinfo!.end_origin.y, z: d.moveinfo!.end_origin.z };
      d.moveinfo!.state = 1;
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: displaced }] });
      expect(d.moveinfo!.state).toBe(1);

      d.moveinfo!.state = 2;
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: displaced }] });
      expect(d.moveinfo!.state).toBe(2);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('restores continuous rotation without inventing a door destination', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let rotating: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!rotating && entity.model?.startsWith('*')) rotating = entity;
      });
      expect(rotating, 'demo1 needs a brush entity fixture').toBeDefined();
      const brush = rotating!;
      brush.classname = 'func_rotating';
      brush.movedir = { x: 0, y: 1, z: 0 };
      brush.speed = 100;
      const capturedAngles = { x: 0, y: 119.53125, z: 0 };
      expect(() => applyReplayInitialState(host, {
        movedBrushes: [{
          model: brush.model!, origin: { ...brush.origin }, angles: capturedAngles,
          angularVelocity: { x: 0, y: 295.3125, z: 0 },
        }],
      })).not.toThrow();
      expect(brush.angles).toEqual(capturedAngles);
      expect(brush.avelocity).toEqual({ x: 0, y: brush.speed, z: 0 });
      for (let i = 0; i < 13; i++) host.stepClientCmd(idle(i));
      expect(brush.angles.y).toBeCloseTo(129.53125, 4);
      brush.movedir = { x: 0, y: -1, z: 0 };
      applyReplayInitialState(host, { movedBrushes: [{
        model: brush.model!, origin: { ...brush.origin }, angles: capturedAngles,
        angularVelocity: { x: 0, y: -295.3125, z: 0 },
      }] });
      expect(brush.avelocity).toEqual({ x: 0, y: -brush.speed, z: 0 });
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('restores observed actor pose and frame without inventing health, movement tables, or AI goals', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let actor: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!actor && entity.inUse && entity.classname?.startsWith('monster_')) actor = entity;
      });
      expect(actor, 'demo1 needs a monster fixture').toBeDefined();
      const target = actor!;
      const health = target.health;
      const velocity = { ...target.velocity };
      const frame = target.frame;
      const goal = target.goalentity;
      const move = target.monsterinfo?.current_move;
      const pose = { x: target.origin.x + 4, y: target.origin.y - 2, z: target.origin.z + 1 };
      const angles = { x: 0, y: 25.3125, z: 0 };
      applyReplayInitialState(host, {
        initialActors: [{ id: target.index, origin: pose, angles }],
      });
      expect(target.origin).toEqual(pose);
      expect(target.old_origin).toEqual(pose);
      expect(target.angles).toEqual(angles);
      expect(target.health).toBe(health);
      expect(target.velocity).toEqual(velocity);
      expect(target.frame).toBe(frame);
      applyReplayInitialState(host, {
        initialActors: [{ id: target.index, origin: pose, angles, velocity: { x: 22.5, y: 11.25, z: 0 }, frame: 217 }],
      });
      expect(target.velocity).toEqual({ x: 22.5, y: 11.25, z: 0 });
      expect(target.health).toBe(health);
      expect(target.frame).toBe(217);
      expect(target.goalentity).toBe(goal);
      expect(target.monsterinfo?.current_move).toBe(move);
      expect(() => applyReplayInitialState(host, {
        initialActors: [{ id: target.index, origin: pose, velocity: { x: Number.NaN, y: 0, z: 0 } }],
      })).toThrow(/Invalid actor velocity/);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('restores an inherited hand preference', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      const pers = host.player!.client!.pers as { hand?: number };
      applyReplayInitialState(host, { hand: 1 });
      expect(pers.hand).toBe(1);
      applyReplayInitialState(host, { hand: 2 });
      expect(pers.hand).toBe(2);
      applyReplayInitialState(host, { hand: 0 });
      expect(pers.hand).toBe(0);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('restores inherited machinegun firing history within the original counter bounds', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      const client = host.player!.client!;
      applyReplayInitialState(host, { machinegun_shots: 6 });
      expect(client.machinegun_shots).toBe(6);
      applyReplayInitialState(host, { machinegun_shots: 9 });
      expect(client.machinegun_shots).toBe(9);
      expect(() => applyReplayInitialState(host, { machinegun_shots: 10 })).toThrow(/Invalid machinegun_shots/);
      expect(() => applyReplayInitialState(host, { machinegun_shots: -1 })).toThrow(/Invalid machinegun_shots/);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('keeps explicit zero motion on the stationary path and preserves omitted spawn motion', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let door: Entity | undefined;
      let rotor: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!door && entity.classname === 'func_door' && entity.model && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) {
          door = entity;
        } else if (!rotor && entity.model?.startsWith('*') && entity !== door) {
          rotor = entity;
        }
      });
      expect(door).toBeDefined();
      expect(rotor).toBeDefined();

      const d = door!;
      const originalThink = d.think;
      d.moveinfo!.state = 1;
      applyReplayInitialState(host, {
        movedBrushes: [{ model: d.model!, origin: { ...d.moveinfo!.start_origin! }, velocity: { x: 0, y: 0, z: 0 } }],
      });
      expect(d.moveinfo!.state).toBe(1);
      expect(d.velocity).toEqual({ x: 0, y: 0, z: 0 });
      expect(d.think).toBe(originalThink);

      const r = rotor!;
      r.classname = 'func_rotating';
      r.movedir = { x: 0, y: 1, z: 0 };
      r.speed = 100;
      r.avelocity = { x: 0, y: 100, z: 0 };
      // Origin-only brush record preserves spawn-time angular velocity.
      applyReplayInitialState(host, {
        movedBrushes: [{ model: r.model!, origin: { ...r.origin } }],
      });
      expect(r.avelocity).toEqual({ x: 0, y: 100, z: 0 });
      // Explicit zero angular velocity stops the rotor.
      applyReplayInitialState(host, {
        movedBrushes: [{ model: r.model!, origin: { ...r.origin }, angularVelocity: { x: 0, y: 0, z: 0 } }],
      });
      expect(r.avelocity).toEqual({ x: 0, y: 0, z: 0 });
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('starts team slave doors on the same first server frame as their team master', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let slave: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!slave && entity.classname === 'func_door' && entity.teammaster && entity.teammaster !== entity && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) {
          slave = entity;
        }
      });
      expect(slave, 'demo1 needs a teamed func_door').toBeDefined();
      const s = slave!;
      const m = s.teammaster!;
      const mStart = { ...m.origin };
      const sStart = { ...s.origin };
      m.moveinfo!.speed = 100;
      m.moveinfo!.accel = 100;
      m.moveinfo!.decel = 100;
      s.moveinfo!.speed = 100;
      s.moveinfo!.accel = 100;
      s.moveinfo!.decel = 100;
      m.moveinfo!.wait = -1;
      s.moveinfo!.wait = -1;
      m.moveinfo!.start_origin = { ...mStart };
      m.moveinfo!.end_origin = { x: mStart.x, y: mStart.y, z: mStart.z + 100 };
      s.moveinfo!.start_origin = { ...sStart };
      s.moveinfo!.end_origin = { x: sStart.x, y: sStart.y, z: sStart.z + 100 };

      applyReplayInitialState(host, {
        movedBrushes: [
          { model: m.model!, origin: { x: mStart.x, y: mStart.y, z: mStart.z + 10 }, velocity: { x: 0, y: 0, z: 100 } },
          { model: s.model!, origin: { x: sStart.x, y: sStart.y, z: sStart.z + 10 }, velocity: { x: 0, y: 0, z: 100 } },
        ],
      });
      expect(m.velocity.z).toBe(100);
      expect(s.velocity.z).toBe(100);
      for (let i = 0; i < 13; i++) host.stepClientCmd(idle(i));
      expect(m.origin.z - mStart.z).toBeCloseTo(20, 5);
      expect(s.origin.z - sStart.z).toBeCloseTo(20, 5);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('resolves removedMonsters against pre-restore spawn positions before moving initialActors', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      const monsters: Entity[] = [];
      host.map.game.entities.forEachEntity((entity) => {
        if (entity.inUse && entity.classname?.startsWith('monster_')) monsters.push(entity);
      });
      expect(monsters.length).toBeGreaterThanOrEqual(2);
      const cleared = monsters[0]!;
      const survivor = monsters[1]!;
      const clearedSpawn = { ...cleared.origin };

      applyReplayInitialState(host, {
        initialActors: [{ id: survivor.index, origin: clearedSpawn }],
        removedMonsters: [clearedSpawn],
      });
      expect(cleared.inUse).toBe(false);
      expect(survivor.inUse).toBe(true);
      expect(survivor.origin).toEqual(clearedSpawn);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('infers STATE_BOTTOM (1) at end_origin and STATE_TOP (0) at start_origin for func_plat while preserving func_door mapping', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      let plat: Entity | undefined;
      let door: Entity | undefined;
      host.map.game.entities.forEachEntity((entity) => {
        if (!door && entity.classname === 'func_door' && entity.model?.startsWith('*') && entity.moveinfo?.end_origin && entity.moveinfo.start_origin) {
          door = entity;
        } else if (!plat && entity.model?.startsWith('*') && entity.moveinfo?.end_origin && entity.moveinfo.start_origin && entity !== door) {
          plat = entity;
        }
      });
      expect(door, 'demo1 needs a func_door fixture').toBeDefined();
      expect(plat, 'demo1 needs a second moving brush fixture').toBeDefined();

      const p = plat!;
      const pStart = { ...p.moveinfo!.start_origin! };
      const pEnd = { ...p.moveinfo!.end_origin! };
      p.classname = 'func_plat';
      p.moveinfo!.state = 0;
      applyReplayInitialState(host, { movedBrushes: [{ model: p.model!, origin: pEnd }] });
      expect(p.moveinfo!.state).toBe(1);

      p.moveinfo!.state = 1;
      applyReplayInitialState(host, { movedBrushes: [{ model: p.model!, origin: pStart }] });
      expect(p.moveinfo!.state).toBe(0);

      const d = door!;
      const dStart = { ...d.moveinfo!.start_origin! };
      const dEnd = { ...d.moveinfo!.end_origin! };
      d.moveinfo!.state = 1;
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: dEnd }] });
      expect(d.moveinfo!.state).toBe(0);

      d.moveinfo!.state = 0;
      applyReplayInitialState(host, { movedBrushes: [{ model: d.model!, origin: dStart }] });
      expect(d.moveinfo!.state).toBe(1);
    } finally {
      host.map?.game.shutdown();
    }
  });
});
