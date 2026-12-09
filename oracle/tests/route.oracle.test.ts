import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEMO1_ROUTE, recordDemo1Route, readRoute, routeCommand } from './route';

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

import { existsSync } from 'node:fs';
import { FULL_PAK_PATH } from './oracle';
import { TsGame } from './rgame';
import { attractLoop, demoAt, followDemo } from './demoroute';

describe.skipIf(!existsSync(FULL_PAK_PATH))('the demo2 attract loop as usercmds', () => {
  it('has the TS player follow the recorded player within 40 units at every 2.5 s of the first 15 seconds', () => {
    const loop = attractLoop();
    const p0 = loop[0]!;
    const game = new TsGame('demo2', { god: true, start: `${Math.round(p0.origin.x)},${Math.round(p0.origin.y)},${Math.round(p0.origin.z)},${Math.round(p0.yaw)}` });
    let worst = 0;
    for (let t = 0; t < 600; t++) {
      const player = game.host.player!;
      const c = followDemo(loop, t * 0.025, player.origin, !!player.groundentity);
      const look = game.host.look(c.pitch, c.yaw);
      const line = [25, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, 0].join(' ');
      game.tick(routeCommand(line, t), []);
      if ((t + 1) % 100 === 0) {
        const d = demoAt(loop, (t + 1) * 0.025);
        const now = game.host.player!.origin;
        worst = Math.max(worst, Math.hypot(now.x - d.origin.x, now.y - d.origin.y));
      }
    }
    expect(worst).toBeLessThan(40);
  }, 120_000);
});
