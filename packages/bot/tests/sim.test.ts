import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { PowerupId } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { deserializeReplay, serializeReplay } from '@quake2ts/shared';
import { BUTTON_ATTACK, createBotSim, observe, quantizeAngle, ReplayStateStore, replayTape, toUserCommand, type BotSim } from '../src/sim/index.js';

const PAK = resolve(import.meta.dirname, '../../../.paks/baseq2/pak0.pak');

/** Every live entity, for differences an Observation would not show. */
const fingerprint = (host: LocalHost) => {
  const out: unknown[] = [];
  host.map.game.entities.forEachEntity((e) =>
    out.push([e.index, e.classname, e.origin, e.velocity, e.angles, e.health, e.nextthink, e.frame, e.enemy?.index]),
  );
  return JSON.stringify(out);
};

/** Runs, turns, jumps and shoots: the same inputs for the same `from`. */
function drive(sim: BotSim, ticks: number, variant = 0): void {
  for (let n = 0; n < ticks; n++) {
    const i = sim.ticks;
    sim.step(
      {
        angles: sim.look(0, 90 + variant * 45 + 60 * Math.sin(i / 37)),
        forwardmove: 300,
        sidemove: i % 160 < 80 ? 100.4 : -100,
        upmove: i % 90 < 4 ? 200 : 0,
        buttons: i % 50 < 10 ? BUTTON_ATTACK : 0,
      },
      i === 40 ? ['use Blaster'] : [],
    );
  }
}

describe('usercmds', () => {
  it('quantizes to what a usercmd_t holds', () => {
    expect(quantizeAngle(90)).toBe(90);
    expect(quantizeAngle(270)).toBe(-90);
    expect(quantizeAngle(0.001)).toBe(0);
    const cmd = toUserCommand({ forwardmove: 1e9, sidemove: -0.2 }, 25, { x: 0, y: 0, z: 0 }, 0);
    expect(cmd).toMatchObject({ forwardmove: 32767, sidemove: 0, msec: 25, lightlevel: 128 });
    // truncated like ANGLE2SHORT, not rounded
    expect(quantizeAngle(0.004)).toBe(0);
    expect(quantizeAngle(-0.004)).toBe(0);
    expect(quantizeAngle(quantizeAngle(123.456))).toBe(quantizeAngle(123.456));
    expect(() => toUserCommand({ msec: 0 }, 25, { x: 0, y: 0, z: 0 }, 0)).toThrow(RangeError);
  });
});

describe.skipIf(!existsSync(PAK))('BotSim', () => {
  let readFile: (path: string) => Uint8Array | undefined;
  beforeAll(() => {
    const bytes = readFileSync(PAK);
    const pak = PakArchive.fromArrayBuffer('pak0.pak', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    readFile = (path) => (pak.getEntry(path) ? pak.readFile(path) : undefined);
  });
  const create = (cmdMsec?: number) => createBotSim({ readFile, map: 'demo1', cmdMsec });

  it('observes the world at the start of demo1', () => {
    const o = create().observe();
    expect(o.player.health).toBe(100);
    expect(o.player.weapon).toBe('blaster');
    expect(o.monsters.length).toBeGreaterThan(0);
    expect(o.items.length).toBeGreaterThan(0);
    expect(o.movers.length).toBeGreaterThan(0);
    expect(o.level.totalMonsters).toBeGreaterThan(0);
    expect(o.level.totalSecrets).toBeGreaterThan(0);
    expect(o.level.exited).toBe(false);
  });

  it.each([25, 100, 11])('replays a serialized tape exactly (msec %i)', (msec) => {
    const sim = create(msec);
    const start = sim.observe().player.origin;
    drive(sim, Math.round(20_000 / msec));
    const end = sim.observe();
    expect(end.player.origin).not.toEqual(start);
    const host = replayTape(deserializeReplay(serializeReplay(sim.tape())), { readFile });
    expect(observe(host)).toEqual(end);
    expect(fingerprint(host)).toBe(fingerprint(sim.host));
  });

  it('branches from a checkpoint and comes back', () => {
    const sim = create();
    drive(sim, 200);
    const fork = sim.checkpoint();
    const atFork = fingerprint(sim.host);
    drive(sim, 200, 1);
    const a = sim.checkpoint();
    const atA = fingerprint(sim.host);

    sim.restore(fork);
    expect(sim.ticks).toBe(200);
    expect(fingerprint(sim.host)).toBe(atFork);
    drive(sim, 200, 2);
    expect(fingerprint(sim.host)).not.toBe(atA);

    sim.restore(a);
    expect(fingerprint(sim.host)).toBe(atA);
    // forward along the same branch, without a rebuild
    sim.restore(fork);
    const host = sim.host;
    sim.restore(a);
    expect(sim.host).toBe(host);
    expect(fingerprint(sim.host)).toBe(atA);
  });

  it('is unaffected by another sim stepping in between', () => {
    const alone = create();
    drive(alone, 300);
    const expected = fingerprint(alone.host);
    const one = create();
    const other = create();
    for (let i = 0; i < 300; i++) {
      drive(one, 1);
      drive(other, 1, 3);
    }
    expect(fingerprint(one.host)).toBe(expected);
  });

  it('keeps the view bob through a jump while another game is made', () => {
    const view = (sim: BotSim) => JSON.stringify([sim.host.player!.client!.bobtime, sim.host.player!.client!.ps]);
    const run = (sim: BotSim, upmove = 0) => sim.step({ angles: sim.look(0, 90), forwardmove: 300, upmove });
    const jump = (interrupt: () => void) => {
      const sim = create();
      for (let i = 0; i < 40; i++) run(sim);
      for (let i = 0; i < 20 && sim.observe().player.onGround; i++) run(sim, 200);
      expect(sim.observe().player.onGround).toBe(false);
      interrupt();
      const views: string[] = [];
      for (let i = 0; i < 20; i++) {
        run(sim);
        views.push(view(sim));
      }
      return views;
    };
    expect(jump(() => create())).toEqual(jump(() => {}));
  });

  it('keeps its record when a caller tries to edit it', () => {
    const sim = create();
    sim.step({ forwardmove: 100 }, ['use Blaster']);
    const [frame] = sim.checkpoint().frames;
    expect(() => (frame!.cmd.forwardmove = 0)).toThrow(TypeError);
    expect(() => (frame!.commands as string[]).push('god')).toThrow(TypeError);
    expect(() => (sim.checkpoint().frames as unknown[]).pop()).toThrow(TypeError);
    sim.tape().frames[0]!.cmd.forwardmove = 0;
    expect(sim.tape().frames[0]!.cmd.forwardmove).toBe(100);
  });

  it('restores only its own checkpoints, and replays no other command', () => {
    const sim = create();
    const other = create();
    drive(other, 5);
    expect(() => sim.restore(other.checkpoint())).toThrow(/captured it/);
    expect(() => sim.restore({ frames: [] })).toThrow(/captured it/);
    expect(sim.ticks).toBe(0);

    const cmd = toUserCommand({}, 25, { x: 0, y: 0, z: 0 }, 0);
    const store = new ReplayStateStore(() => sim.host);
    const forged = { frames: [{ serverFrame: 0, timestamp: 0, cmd, commands: ['map demo2'] }] };
    expect(() => store.restore({ host: sim.host, frames: [] }, forged)).toThrow(/use <weapon>/);
    expect(sim.host.map.name).toBe('demo1');
  });

  it('names and runs the map bytes it was made with', () => {
    let bytes = new Uint8Array(readFile('maps/demo1.bsp')!);
    const reader = (path: string) => (path === 'maps/demo1.bsp' ? bytes : readFile(path));
    const sim = createBotSim({ readFile: reader, map: 'demo1' });
    const start = sim.checkpoint();
    drive(sim, 5);
    const end = sim.checkpoint();
    const hash = sim.tape().metadata.mapHash;

    // the same reader now serves other bytes: the old sim keeps its own, a new one sees the change
    bytes = new Uint8Array([...bytes, 0]);
    expect(createBotSim({ readFile: reader, map: 'demo1' }).tape().metadata.mapHash).not.toBe(hash);
    bytes = new Uint8Array(4);
    sim.restore(start);
    sim.restore(end);
    drive(sim, 1);
    sim.restore(start);
    expect(sim.tape().metadata.mapHash).toBe(hash);
  });

  it('gives powerup expiries in level seconds', () => {
    const sim = create();
    sim.host.player!.client!.inventory.powerups.set(PowerupId.QuadDamage, 40_000);
    expect(sim.observe().player.powerups).toEqual([[String(PowerupId.QuadDamage), 40]]);
  });

  it('takes no command but "use <weapon>"', () => {
    const sim = create();
    for (const line of ['god', 'give all', 'noclip', 'use Quad Damage']) expect(() => sim.step({}, [line])).toThrow(/use <weapon>/);
    expect(sim.ticks).toBe(0);
  });
});
