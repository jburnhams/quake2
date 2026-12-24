import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Entity } from '@quake2ts/game';
import { createBotSim, observe, ReplayStateStore, replayTape, type BotSim, type Observation } from '../src/sim/index.js';
import { drive as scripted, openPak, ROOT } from '../scripts/common.js';

const PAK = resolve(ROOT, '.paks/baseq2/pak0.pak');

/** Any value as comparable JSON: entities by index, functions by their code, keys sorted. */
function canon(value: unknown, depth = 0): unknown {
  if (typeof value === 'function') return `fn:${value.name}:${String(value)}`;
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : Number.isFinite(value) ? value : String(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 0 && value.constructor?.name === 'Entity') return `entity:${(value as Entity).index}`;
  if (depth > 12) throw new Error('too deep');
  if (value instanceof Map) return ['map', ...[...value].map((v) => canon(v, depth + 1))];
  if (value instanceof Set) return ['set', ...[...value].map((v) => canon(v, depth + 1))];
  if (Array.isArray(value)) return value.map((v) => canon(v, depth + 1));
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canon((value as Record<string, unknown>)[key], depth + 1)])
      .filter(([, v]) => v !== undefined),
  );
}

/** Everything in the running game that a later frame could read. */
function world(sim: BotSim) {
  const { host } = sim;
  const { game } = host.map;
  const sys = game.entities;
  const entities: unknown[] = [];
  // every slot ever used, freed ones too
  for (let i = 0; i < sys.numEdicts; i++) entities.push(canon(sys.getByIndex(i)));
  const awareness = sys.targetAwareness;
  return {
    entities,
    // a load writes these out as false or null where the game had not set them yet
    level: canon(Object.fromEntries(Object.entries(sys.level).filter(([, v]) => v !== false && v !== null && v !== 0)), 1),
    time: [sys.timeSeconds, sys.frameTimeSeconds, sys.numEdicts, game.time],
    awareness: canon([awareness.timeSeconds, awareness.frameNumber, awareness.sightEntity, awareness.sightEntityFrame, awareness.soundEntity, awareness.soundEntityFrame, awareness.sound2Entity, awareness.sound2EntityFrame, awareness.sightClient], 1),
    modules: game.createSave(host.map.name, 1, 0).entities.modules,
    rng: game.random.getState(),
    timing: host.snapshotTiming(),
    order: host.snapshotOrder(),
  };
}

/** Observations along a branch, so a difference shows where it starts and not only at the end. */
function branch(sim: BotSim, ticks: number, variant: number, unkillable = true): Observation[] {
  const seen: Observation[] = [];
  for (let n = 0; n < ticks; n++) {
    const i = sim.ticks;
    // unkillable, so a long run stays a fight; not on the tape, so not where a replay is compared
    if (unkillable) sim.host.player!.health = 100;
    sim.step(
      {
        angles: sim.look(0, variant * 70 + 100 * Math.sin(i / (53 + variant))),
        forwardmove: i % 400 < 330 ? 300 : -300,
        sidemove: i % 160 < 80 ? 100 : -100,
        upmove: i % 90 < 4 ? 200 : 0,
        buttons: i % 50 < 30 ? 1 : 0,
      },
      i % 500 === 40 ? ['use Blaster'] : [],
    );
    if (n % 10 === 9) seen.push(sim.observe());
  }
  return seen;
}

describe.skipIf(!existsSync(PAK))('snapshot restore', () => {
  let readFile: ReturnType<typeof openPak>;
  beforeAll(() => {
    readFile = openPak(PAK);
  });

  it.each([
    ['demo1', 25, 2400],
    ['demo1', 100, 600],
    ['demo1', 11, 2000],
    ['demo2', 25, 1600],
    ['demo3', 25, 1600],
  ] as const)('%s at %i ms plays on as the uninterrupted run did', (map, cmdMsec, warmup) => {
    const create = () => createBotSim({ readFile, map, cmdMsec });
    const reference = create();
    branch(reference, warmup, 0);
    const forkWorld = world(reference);
    const a = branch(reference, 600, 1);
    const worldA = world(reference);
    // the run has monsters fighting, or it proves little
    expect(a.some((o) => o.monsters.some((m) => m.hunting))).toBe(true);

    const sim = create();
    branch(sim, warmup, 0);
    const fork = sim.checkpoint();
    const host = sim.host;
    // taking a checkpoint changes nothing
    expect(world(sim)).toEqual(forkWorld);
    expect(branch(sim, 600, 1)).toEqual(a);
    expect(world(sim)).toEqual(worldA);
    const atA = sim.checkpoint();

    sim.restore(fork);
    expect(sim.host).toBe(host);
    expect(world(sim)).toEqual(forkWorld);
    const b = branch(sim, 600, 2);
    const worldB = world(sim);
    expect(b).not.toEqual(a);
    const atB = sim.checkpoint();

    sim.restore(fork);
    expect(branch(sim, 600, 1)).toEqual(a);
    expect(world(sim)).toEqual(worldA);

    // newer, older, newer, each played on from
    sim.restore(atB);
    expect(world(sim)).toEqual(worldB);
    const onB = branch(sim, 200, 1);
    sim.restore(atA);
    expect(world(sim)).toEqual(worldA);
    sim.restore(fork);
    sim.restore(atB);
    // another sim made and stepped in between
    branch(create(), 100, 3);
    expect(branch(sim, 200, 1)).toEqual(onB);

    // the tape is the branch's own, and a fresh sim plays it to the same world
    sim.restore(fork);
    branch(sim, 100, 2);
    expect(sim.tape().frames).toHaveLength(warmup + 100);
    expect(sim.tape().frames.slice(0, warmup)).toEqual(reference.tape().frames.slice(0, warmup));
  }, 600_000);

  it('replays instead where a save could not name a behaviour', () => {
    const sim = createBotSim({ readFile, map: 'demo1' });
    scripted(sim, 100);
    // a closure nobody registered, as the Zaero and SMD mod monsters have
    sim.host.player!.use = () => {};
    const fork = sim.checkpoint();
    const host = sim.host;
    const at = observe(host);
    scripted(sim, 50);
    sim.restore(fork);
    expect(sim.host).not.toBe(host);
    expect(sim.observe()).toEqual(at);
  });

  it('replays the tape of a restored run', () => {
    const sim = createBotSim({ readFile, map: 'demo1' });
    scripted(sim, 300);
    const fork = sim.checkpoint();
    scripted(sim, 200);
    sim.restore(fork);
    scripted(sim, 100);
    const host = replayTape(sim.tape(), { readFile });
    expect(observe(host)).toEqual(sim.observe());
  });

  it('matches the replay store after a long branch', () => {
    const run = (stateStore?: Parameters<typeof createBotSim>[0]['stateStore']) => {
      const sim = createBotSim({ readFile, map: 'demo1', stateStore });
      branch(sim, 800, 0, false);
      const fork = sim.checkpoint();
      branch(sim, 800, 1, false);
      sim.restore(fork);
      branch(sim, 400, 2, false);
      return world(sim);
    };
    expect(run()).toEqual(run((fresh) => new ReplayStateStore(fresh)));
  }, 120_000);
});
