// @vitest-environment node
// The viewer's hand on the watching camera: looking round keeps the followed bot in the middle,
// a movement key takes the camera off it, and flying goes where it looks without passing walls.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { MASK_SOLID, angleVectors } from '@quake2ts/shared';
import { LocalHost } from '@quake2ts/server';
import { arenaSpots, withoutMonsters } from '../src/play/arena';
import { Director, lookAt } from '../src/play/director';
import { FreeForAll } from '../src/play/freeForAll';
import { Spectator } from '../src/play/spectator';

const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(readFileSync(fileURLToPath(new URL('../../../pak.pak', import.meta.url)))).buffer);

function watching() {
  const bsp = pak.readFile('maps/demo1.bsp');
  const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, deathmatch: true, bots: 2 });
  host.loadMap('demo1');
  const fight = new FreeForAll(host, 'veteran', arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw), true, () => 0.3);
  host.botCommand = (bot, msec) => fight.command(bot, msec);
  const director = new Director(host, () => fight.bots);
  const camera = new Spectator(host, director);
  const step = (...keys: string[]) => {
    host.frame();
    fight.tick();
    return camera.update(host.timeSeconds, 0.025, new Set(keys));
  };
  return { host, fight, director, camera, step };
}

describe('the watching camera in the viewer’s hands', () => {
  it('looks round the followed bot and stays with it', () => {
    const { fight, director, camera, step } = watching();
    const bot = fight.bots[1]!;
    camera.follow(bot);
    for (let i = 0; i < 40; i++) step();
    camera.look(90, 0);
    const view = step();
    expect(camera.mode).toBe('follow');
    expect(director.subject).toBe(bot);
    const to = lookAt(view.origin, director.focus);
    expect(Math.abs(to.x - view.angles.x)).toBeLessThan(0.01);
    expect(Math.cos(((to.y - view.angles.y) * Math.PI) / 180)).toBeCloseTo(1);
  });

  it('flies where it looks, up too, stops at walls, and goes back to a bot when asked', () => {
    const { host, fight, camera, step } = watching();
    let view = step();
    for (let i = 0; i < 40; i++) view = step();
    const start = { ...view.origin };
    view = step('KeyW');
    expect(camera.mode).toBe('free');
    const { forward } = angleVectors(view.angles);
    const gone = { x: view.origin.x - start.x, y: view.origin.y - start.y, z: view.origin.z - start.z };
    // one step along the view, unless a wall was at its nose
    expect(gone.x * forward.x + gone.y * forward.y + gone.z * forward.z).toBeGreaterThanOrEqual(-0.1);
    // straight up: it climbs, and ten seconds of it end against a ceiling or the sky, not beyond
    camera.look(0, -180);
    for (let i = 0; i < 400; i++) view = step('KeyW');
    for (const angle of [0, 90, 180, 270]) {
      camera.look(angle, 89);
      for (let i = 0; i < 200; i++) {
        const from = view.origin;
        view = step('KeyW', 'ShiftLeft');
        expect(host.map.game.trace(from, null, null, view.origin, null, MASK_SOLID).fraction).toBeGreaterThan(0.99);
      }
    }
    // left alone it stays put
    const held = { ...view.origin };
    expect(step().origin).toEqual(held);
    camera.follow(fight.bots[0]!);
    step();
    expect(camera.mode).toBe('follow');
  }, 600_000);
});
