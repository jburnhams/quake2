/**
 * Multiplayer lockstep: players under deathmatch rules on demo1, the same usercmds into the
 * rerelease game and the TS game, compared on everything either shows them, tick by tick. Bots make
 * the usercmds afresh each run (duelroute.ts).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareRuns } from './compare';
import { fightRoutes } from './duelroute';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';
import { runRerelease, runTsGame } from './rgame';

const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');

describe.skipIf(!existsSync(bin) || !existsSync(FULL_PAK_PATH))('the TS game matches the rerelease game in deathmatch', () => {
  // demo1 has nine deathmatch spots: with more players than that the C holds some back, which the port does not
  it.each([
    [2, 120],
    [8, 60],
  ])('runs a fight between %i players as the rerelease does', (count, seconds) => {
    const [route, ...players] = fightRoutes(count, seconds);
    const options = { deathmatch: true, pakPath: FULL_PAK_PATH, route, players };
    const c = runRerelease('demo1', 100_000, options);
    const ts = runTsGame('demo1', 100_000, options);
    expect(c.ticks[0]!.e.filter((e) => e.ps)).toHaveLength(count);
    expect(compareRuns(c, ts).slice(0, 30)).toEqual([]);
  }, 600_000);
});
