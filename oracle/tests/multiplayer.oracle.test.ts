/**
 * Multiplayer lockstep: two players under deathmatch rules on demo1, the same usercmds into the
 * rerelease game and the TS game, compared on everything either shows them, tick by tick.
 * DUEL_UPDATE=1 makes the moves again (duelroute.ts).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareRuns } from './compare';
import { DUEL_ROUTES, writeDuelRoutes } from './duelroute';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';
import { runRerelease, runTsGame } from './rgame';

const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');

describe.skipIf(!existsSync(bin) || !existsSync(FULL_PAK_PATH))('the TS game matches the rerelease game with two players', () => {
  it('runs a two player deathmatch as the rerelease does', () => {
    if (process.env.DUEL_UPDATE) writeDuelRoutes();
    const options = { deathmatch: true, pakPath: FULL_PAK_PATH, route: DUEL_ROUTES[0], route2: DUEL_ROUTES[1] };
    const c = runRerelease('demo1', 100_000, options);
    const ts = runTsGame('demo1', 100_000, options);
    // there is a second player, and it is a fight
    expect(c.ticks[0]!.e.filter((e) => e.ps)).toHaveLength(2);
    expect(compareRuns(c, ts).slice(0, 30)).toEqual([]);
  }, 600_000);
});
