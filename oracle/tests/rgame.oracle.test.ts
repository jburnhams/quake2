/**
 * The rerelease game lockstep: the TS game against id's rerelease game (oracle/rerelease, hosted
 * headless with 3.21's collision), the same scripted player on demo1.
 *
 * It is gated in slices, each tightening the comparison as the port of that part lands:
 *
 * 1. spawning: after the map loads, the player begins and one tick runs, every edict has
 *    the same number, class, position, angles, models, frame, skin, solidity, server flags and
 *    size, and every configstring is the same;
 * 2. the player: its movement and view every tick (here, up to the script's first shot); then, on
 *    the map without its monsters (their AI is slice 4, and its random draws would put every random
 *    choice after it out of step), the whole script: its weapon (switching, firing, the bolts it
 *    fires, the noises and trail it leaves), every edict's state and the random draws, tick by tick;
 *    then damage feedback, blends and the HUD; 3. items, doors and triggers; 4. monsters and combat:
 *    the script among demo1's monsters, and the route walked among them until they kill the player;
 * 5. the rest of the monsters: the script on demo2 and demo3 (the full demo pak), and hunt mode, where
 *    every monster is spawned already hunting a god-mode player (the `hackflags` key the C reads), so
 *    each one in a map comes to the player and fights it, on all three maps.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';
import { DEMO1_ROUTE } from './route';
import { runRerelease, runTsGame, type Edict, type Run, type RunOptions } from './rgame';

const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');

/** The script's first shot (phase 3 starts at tick 120): the player's weapon is the second half of slice 2. */
const FIRST_SHOT = 120;

/** The configstrings that differ once the player has begun, the model, sound and image lists among them. */
function configstringDifferences(c: Run, ts: Run): string[] {
  const rows: string[] = [];
  for (const i of [...new Set([...c.configstrings.keys(), ...ts.configstrings.keys()])].sort((a, b) => a - b)) {
    const a = c.configstrings.get(i) ?? '';
    const b = ts.configstrings.get(i) ?? '';
    if (a !== b) rows.push(`${i}: C=${JSON.stringify(a)} TS=${JSON.stringify(b)}`);
  }
  return rows;
}

const near = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= 1 / 128);

/** The differences between two edicts, as "field C=… TS=…". */
function differences(c: Edict, t: Edict): string[] {
  const out: string[] = [];
  const check = (field: string, a: unknown, b: unknown, same: boolean) => {
    if (!same) out.push(`${field} C=${JSON.stringify(a)} TS=${JSON.stringify(b)}`);
  };
  check('classname', c.classname, t.classname, c.classname === t.classname);
  check('origin', c.origin, t.origin, near(c.origin, t.origin));
  check('angles', c.angles, t.angles, near(c.angles, t.angles));
  check('models', c.modelNames, t.modelNames, JSON.stringify(c.modelNames) === JSON.stringify(t.modelNames));
  check('frame', c.frame, t.frame, c.frame === t.frame);
  check('skin', c.skin, t.skin, c.skin === t.skin);
  check('solid', c.solid, t.solid, c.solid === t.solid);
  check('svflags', c.svflags, t.svflags, c.svflags === t.svflags);
  check('mins', c.mins, t.mins, near(c.mins, t.mins));
  check('maxs', c.maxs, t.maxs, near(c.maxs, t.maxs));
  return out;
}

describe.skipIf(!existsSync(bin))('the TS game matches the rerelease game on demo1', () => {
  let c: Run;
  let ts: Run;
  const runs = () => {
    c ??= runRerelease('demo1', FIRST_SHOT);
    ts ??= runTsGame('demo1', FIRST_SHOT);
    return { c, ts };
  };

  it('spawns every edict as the rerelease does (slice 1)', () => {
    const { c, ts } = runs();
    const cEdicts = new Map(c.ticks[0]!.e.map((e) => [e.n, e]));
    const tEdicts = new Map(ts.ticks[0]!.e.map((e) => [e.n, e]));
    const rows: string[] = [];
    for (const n of [...new Set([...cEdicts.keys(), ...tEdicts.keys()])].sort((a, b) => a - b)) {
      if (n === 1) continue; // the player: slice 2's test
      const ce = cEdicts.get(n);
      const te = tEdicts.get(n);
      if (!ce || !te) {
        rows.push(`${n}: only in ${ce ? `C (${ce.classname})` : `TS (${te!.classname})`}`);
        continue;
      }
      for (const d of differences(ce, te)) rows.push(`${n} ${ce.classname}: ${d}`);
    }
    expect(rows).toEqual([]);
    expect(tEdicts.size).toBe(cEdicts.size);
  });

  it('sets the same configstrings, the status bar and the player name and skin among them (slices 1 and 2)', () => {
    const { c, ts } = runs();
    expect(configstringDifferences(c, ts)).toEqual([]);
  });

  it('sets the deathmatch status bar and the rest of the configstrings as the rerelease does', () => {
    expect(configstringDifferences(runRerelease('demo1', 1, { deathmatch: true }), runTsGame('demo1', 1, { deathmatch: true }))).toEqual([]);
  });

  it('moves the player and builds its view as the rerelease does (slice 2: movement and view)', () => {
    const { c, ts } = runs();
    const rows: string[] = [];
    for (let t = 0; t < FIRST_SHOT && rows.length < 20; t++) {
      const ce = c.ticks[t]!.e.find((e) => e.n === 1)!;
      const te = ts.ticks[t]!.e.find((e) => e.n === 1)!;
      const check = (field: string, a: unknown, b: unknown, same: boolean) => {
        if (!same) rows.push(`tick ${t} ${field} C=${JSON.stringify(a)} TS=${JSON.stringify(b)}`);
      };
      for (const d of differences(ce, te)) rows.push(`tick ${t}: ${d}`);
      const cp = ce.ps!;
      const tp = te.ps!;
      for (const k of ['velocity', 'delta', 'viewangles', 'viewoffset', 'kick', 'gunangles', 'gunoffset'] as const) {
        check(k, cp[k], tp[k], near(cp[k] ?? [], tp[k] ?? []));
      }
      for (const k of ['pm_type', 'pm_flags', 'pm_time', 'viewheight'] as const) check(k, cp[k], tp[k], cp[k] === tp[k]);
    }
    expect(rows).toEqual([]);
  });

});

/** The script's length: eight one-second phases, twice, with a weapon change as phase 6 starts. */
const SCRIPT = 640;

/** Every difference between the two games over the whole script, at most 30, each kind once. */
function lockstepDifferences(opts: RunOptions, ticks = SCRIPT, map = 'demo1'): string[] {
  const c = runRerelease(map, ticks, opts);
  const ts = runTsGame(map, ticks, opts);
  if (c.ticks.length !== ts.ticks.length) return [`ticks: C=${c.ticks.length} TS=${ts.ticks.length}`];
  const rows: string[] = [];
  const seen = new Set<string>();
  const add = (key: string, row: string) => {
    if (!seen.has(key) && rows.length < 30) rows.push(row);
    seen.add(key);
  };
  for (let t = 0; t < c.ticks.length; t++) {
    const ct = c.ticks[t]!;
    const tt = ts.ticks[t]!;
    if (ct.rng !== tt.rng) add('rng', `tick ${t}: random draws C=${ct.rng} TS=${tt.rng}`);
    const cm = new Map(ct.e.map((e) => [e.n, e]));
    const tm = new Map(tt.e.map((e) => [e.n, e]));
    for (const n of new Set([...cm.keys(), ...tm.keys()])) {
      const a = cm.get(n);
      const b = tm.get(n);
      if (!a || !b) {
        add(`only${n}`, `tick ${t} ${n}: only in ${a ? `C (${a.classname})` : `TS (${b!.classname})`}`);
        continue;
      }
      const check = (field: string, x: unknown, y: unknown, same: boolean) => {
        if (!same) add(`${a.classname}.${field}`, `tick ${t} ${n} ${a.classname}: ${field} C=${JSON.stringify(x)} TS=${JSON.stringify(y)}`);
      };
      for (const d of differences(a, b)) add(`${a.classname}.${d.split(' ')[0]}`, `tick ${t} ${n} ${a.classname}: ${d}`);
      check('model indexes', a.model, b.model, JSON.stringify(a.model) === JSON.stringify(b.model));
      check('old_origin', a.old_origin, b.old_origin, near(a.old_origin ?? [], b.old_origin ?? []));
      for (const k of ['effects', 'renderfx', 'sound', 'event', 'alpha', 'scale', 'clipmask'] as const) check(k, a[k], b[k], a[k] === b[k]);
      if (!a.ps) continue;
      const cp = a.ps;
      const tp = b.ps!;
      for (const k of ['velocity', 'delta', 'viewangles', 'viewoffset', 'kick', 'gunangles', 'gunoffset', 'blend', 'damage_blend'] as const) {
        check(`ps.${k}`, cp[k], tp[k], near(cp[k] ?? [], tp[k] ?? []));
      }
      for (const k of ['pm_type', 'pm_flags', 'pm_time', 'viewheight', 'gunindex', 'gunframe', 'gunskin', 'gunrate', 'fov', 'rdflags'] as const) {
        check(`ps.${k}`, cp[k], tp[k], cp[k] === tp[k]);
      }
      const cs = cp.stats ?? [];
      const tsStats = tp.stats ?? [];
      for (let i = 0; i < Math.max(cs.length, tsStats.length); i++) {
        check(`ps.stats[${i}]`, cs[i] ?? 0, tsStats[i] ?? 0, (cs[i] ?? 0) === (tsStats[i] ?? 0));
      }
    }
  }
  return rows;
}

describe.skipIf(!existsSync(bin))('the TS game matches the rerelease game on demo1 without monsters', () => {
  it('fires the weapon, runs every edict and fills the HUD stats as the rerelease does, tick by tick (slice 2)', () => {
    expect(lockstepDifferences({ nomonsters: true })).toEqual([]);
  }, 120_000);

  it('takes scripted damage and gives the same pain, kicks, blends and flashes as the rerelease (slice 2: damage feedback)', () => {
    expect(lockstepDifferences({ nomonsters: true, damage: true })).toEqual([]);
  }, 120_000);

  it('walks demo1 from the start to the exit as the rerelease does: doors, the lift button, the lift and the exit trigger (slice 3)', () => {
    expect(lockstepDifferences({ nomonsters: true, route: DEMO1_ROUTE }, 100_000)).toEqual([]);
  }, 300_000);

  it("runs the script among demo1's monsters as the rerelease does: their spawning, animation, sight, chase, attacks and the damage they deal (slice 4)", () => {
    expect(lockstepDifferences({})).toEqual([]);
  }, 120_000);

  it("walks the demo1 route among its monsters as the rerelease does, until they kill the player and on past its death (slice 4)", () => {
    expect(lockstepDifferences({ route: DEMO1_ROUTE }, 100_000)).toEqual([]);
  }, 300_000);
});

/** demo2 and demo3 are only in the full demo pak0.pak (scripts/fetch-paks.sh); the repo's pak has demo1. */
const fullPak = existsSync(FULL_PAK_PATH);

describe.skipIf(!existsSync(bin) || !fullPak)("the TS game matches the rerelease game on demo2 and demo3, among the rest of the demo's monsters", () => {
  for (const map of ['demo2', 'demo3']) {
    it(`sets the same configstrings on ${map} (slice 5)`, () => {
      expect(configstringDifferences(runRerelease(map, 1), runTsGame(map, 1))).toEqual([]);
    }, 120_000);

    it(`runs the script among ${map}'s monsters as the rerelease does (slice 5)`, () => {
      expect(lockstepDifferences({}, SCRIPT, map)).toEqual([]);
    }, 300_000);
  }
});

/** Long enough for every monster in a demo map to wake, come to the player and fight it. */
const HUNT = 1600;

describe.skipIf(!existsSync(bin))('the TS game matches the rerelease game with every monster hunting a god-mode player', () => {
  for (const map of ['demo1', 'demo2', 'demo3']) {
    it.skipIf(map !== 'demo1' && !fullPak)(`runs every monster in ${map} through sight, chase and attack as the rerelease does (slice 5: hunt)`, () => {
      expect(lockstepDifferences({ hunt: true }, HUNT, map)).toEqual([]);
    }, 600_000);
  }
});
