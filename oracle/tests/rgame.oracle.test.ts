/**
 * The rerelease game lockstep: the TS game against id's rerelease game (oracle/rerelease, hosted
 * headless with 3.21's collision), the same scripted player on demo1.
 *
 * It is gated in slices, each tightening the comparison as the port of that part lands:
 *
 * 1. spawning: after the map loads, the player begins and one tick runs, every edict has
 *    the same number, class, position, angles, models, frame, skin, solidity, server flags and
 *    size, and every configstring outside the model, sound and image lists is the same;
 * 2. the player: its movement and view every tick (here, up to the script's first shot), then its
 *    weapons, damage feedback, blends and HUD; 3. items, doors and triggers; 4. monsters and combat.
 *
 * What a later slice ports is left out of this one, each with the slice that brings it in:
 * the configstrings the player sets (status bar, name, skin) wait for the second half of slice 2;
 * a monster's animation frame, skin and the steps its first frames take wait for slice 4, as do
 * model and sound indexes (a monster's precaches come in the middle of the lists, so every index
 * after the first monster depends on them; models are compared by name meanwhile).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigStringIndex } from '@quake2ts/shared';
import { BUILD_DIR } from './oracle';
import { runRerelease, runTsGame, type Edict, type Run } from './rgame';

const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');

/** Configstrings slice 2 brings in: the status bar, and the player's name and skin. */
const PLAYER_CONFIGSTRINGS = new Set([ConfigStringIndex.StatusBar, ConfigStringIndex.Players, ConfigStringIndex.General + 2]);

/** The script's first shot (phase 3 starts at tick 120): the player's weapon is the second half of slice 2. */
const FIRST_SHOT = 120;

const near = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= 1 / 128);

/** The differences between two edicts, as "field C=… TS=…", leaving out what a later slice ports. */
function differences(c: Edict, t: Edict): string[] {
  const monster = c.classname.startsWith('monster_');
  const out: string[] = [];
  const check = (field: string, a: unknown, b: unknown, same: boolean) => {
    if (!same) out.push(`${field} C=${JSON.stringify(a)} TS=${JSON.stringify(b)}`);
  };
  check('classname', c.classname, t.classname, c.classname === t.classname);
  if (!monster) check('origin', c.origin, t.origin, near(c.origin, t.origin));
  check('angles', c.angles, t.angles, near(c.angles, t.angles));
  check('models', c.modelNames, t.modelNames, JSON.stringify(c.modelNames) === JSON.stringify(t.modelNames));
  if (!monster) check('frame', c.frame, t.frame, c.frame === t.frame);
  if (!monster) check('skin', c.skin, t.skin, c.skin === t.skin);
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

  it('sets the same configstrings (slice 1)', () => {
    const { c, ts } = runs();
    const rows: string[] = [];
    for (const i of [...new Set([...c.configstrings.keys(), ...ts.configstrings.keys()])].sort((a, b) => a - b)) {
      if (i >= ConfigStringIndex.Models && i < ConfigStringIndex.Lights) continue; // model, sound and image lists
      if (PLAYER_CONFIGSTRINGS.has(i)) continue;
      const a = c.configstrings.get(i) ?? '';
      const b = ts.configstrings.get(i) ?? '';
      if (a !== b) rows.push(`${i}: C=${JSON.stringify(a)} TS=${JSON.stringify(b)}`);
    }
    expect(rows).toEqual([]);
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

  it.todo('fires, takes damage and shows the HUD as the rerelease does (slice 2: weapons, damage feedback, blends, stats)');
});
