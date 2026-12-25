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
    // the same match, not looked round, to compare with
    const still = watching();
    still.camera.follow(still.fight.bots[1]!);
    for (let i = 0; i < 40; i++) still.step();
    const plain = still.step();
    camera.look(90, 0);
    const view = step();
    expect(camera.mode).toBe('follow');
    expect(director.subject).toBe(bot);
    // swung a quarter turn about what it looks at, and still looking at it
    const before = lookAt(plain.origin, still.director.focus);
    expect(Math.sin(((view.angles.y - before.y) * Math.PI) / 180)).toBeGreaterThan(0.99);
    expect(Math.hypot(view.origin.x - plain.origin.x, view.origin.y - plain.origin.y)).toBeGreaterThan(20);
    const to = lookAt(view.origin, director.focus);
    expect(Math.cos(((to.y - view.angles.y) * Math.PI) / 180)).toBeCloseTo(1);
  });

  it('flies where it looks, up too, stops at walls, and goes back to a bot when asked', () => {
    const { host, fight, camera, step } = watching();
    let view = step();
    for (let i = 0; i < 40; i++) view = step();
    const start = { ...view.origin };
    view = step('KeyW');
    expect(camera.mode).toBe('free');
    // one step along the view: it was looking at a bot, so the way ahead is open
    const { forward } = angleVectors(view.angles);
    expect((view.origin.x - start.x) * forward.x + (view.origin.y - start.y) * forward.y + (view.origin.z - start.z) * forward.z).toBeGreaterThan(5);
    const fly = (steps: number) => {
      for (let i = 0; i < steps; i++) {
        const from = view.origin;
        view = step('KeyW');
        expect(host.map.game.trace(from, null, null, view.origin, null, MASK_SOLID).fraction).toBeGreaterThan(0.99);
      }
    };
    // straight up: it climbs, then ends against a ceiling or the sky, not beyond
    camera.look(0, -180);
    expect(step().angles.x).toBe(-89);
    const low = view.origin.z;
    fly(200);
    expect(view.origin.z).toBeGreaterThan(low + 4);
    fly(200);
    // and down again
    camera.look(0, 178);
    expect(step().angles.x).toBe(89);
    const high = view.origin.z;
    fly(200);
    expect(view.origin.z).toBeLessThan(high - 4);
    // level, to each side in turn: somewhere there is room to go, and never through what bounds it
    camera.look(0, -89);
    expect(step().angles.x).toBe(0);
    let farthest = 0;
    for (let side = 0; side < 4; side++) {
      const from = view.origin;
      camera.look(90, 0);
      fly(200);
      farthest = Math.max(farthest, Math.hypot(view.origin.x - from.x, view.origin.y - from.y));
    }
    expect(farthest).toBeGreaterThan(100);
    // left alone it stays put
    const held = { ...view.origin };
    expect(step().origin).toEqual(held);
    camera.follow(fight.bots[0]!);
    step();
    expect(camera.mode).toBe('follow');
  }, 600_000);
});
