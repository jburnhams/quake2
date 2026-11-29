import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEMO1_ROUTE, recordDemo1Route, readRoute } from './route';

describe('the demo1 route the rerelease lockstep replays', () => {
  // WRITE_ROUTE=1 records it again (after a change to the walker or to the TS game's movement)
  it.skipIf(!process.env.WRITE_ROUTE)('records the walk from the start to the exit', () => {
    writeFileSync(DEMO1_ROUTE, `${recordDemo1Route().join('\n')}\n`);
  }, 300_000);

  it('is a whole walk of 25 ms usercmds', () => {
    const route = readRoute();
    expect(route.length).toBeGreaterThan(400);
    expect(route.every((l) => l.split(' ').length === 8 && l.startsWith('25 '))).toBe(true);
  });
});
