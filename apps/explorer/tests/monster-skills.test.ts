// @vitest-environment node
// Monster skills (game/src/ai/traits.ts): scores from a difficulty, fixed per monster, and what they
// change in the real game.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { TRAIT_NAMES, aimed, pace, parseMonsterSkills, sensesOf, traitsFor } from '@quake2ts/game';
import { LocalHost } from '@quake2ts/server';
import { withoutMonsters } from '../src/play/arena';

const bytes = readFileSync(fileURLToPath(new URL('../../../pak.pak', import.meta.url)));
const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(bytes).buffer);

function soldier(monsterSkills?: string) {
  const bsp = pak.readFile('maps/demo1.bsp');
  const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, monsterSkills });
  host.loadMap('demo1');
  const p = host.player!;
  const guard = host.spawn({ classname: 'monster_soldier', origin: `${p.origin.x + 200} ${p.origin.y} ${p.origin.z}` })!;
  for (let i = 0; i < 8; i++) host.frame();
  return { host, guard, player: p, sys: host.map.game.entities };
}

describe('monster skills', () => {
  it('reads a difficulty, traits by name and variety', () => {
    expect(parseMonsterSkills('veteran')).toMatchObject({ level: 7, traits: {} });
    expect(parseMonsterSkills('rookie,aim:8,variety:0,nonsense:3,speed:99')).toEqual({ level: 2.5, variety: 0, traits: { aim: 8, speed: 10 } });
  });

  it('gives each monster its own scores, the same every time', () => {
    const veteran = parseMonsterSkills('veteran');
    expect(traitsFor(veteran, 12)).toEqual(traitsFor(veteran, 12));
    expect(traitsFor(veteran, 12)).not.toEqual(traitsFor(veteran, 13));
    for (const name of TRAIT_NAMES) expect(Math.abs(traitsFor(veteran, 12)[name] - 7)).toBeLessThanOrEqual(1.5);
  });

  it('leaves monsters as they were when off, and at 5', () => {
    const off = soldier();
    expect(off.guard.monsterinfo.traits).toBeUndefined();
    const five = soldier('regular,variety:0');
    expect(five.guard.health).toBe(off.guard.health);
    expect(sensesOf(five.guard, five.sys)).toEqual(sensesOf(off.guard, off.sys));
    expect(pace(off.guard, 10, off.sys)).toBe(10);
  });

  it('makes elite monsters tougher, sharper and faster than rookies', () => {
    const [rookie, elite] = [soldier('rookie,variety:0'), soldier('elite,variety:0')];
    expect(elite.guard.health).toBeGreaterThan(rookie.guard.health);
    expect(sensesOf(elite.guard, elite.sys).hearingRange).toBeGreaterThan(sensesOf(rookie.guard, rookie.sys).hearingRange);
    const stride = ({ guard, sys, host }: ReturnType<typeof soldier>) => {
      guard.ideal_yaw = guard.angles.y;
      let last = 0;
      for (let i = 0; i < 40; i++) {
        host.frame();
        last = pace(guard, 10, sys);
      }
      return last;
    };
    expect(stride(elite)).toBeGreaterThan(10);
    expect(stride(rookie)).toBeLessThan(10);
  });

  it('has a good shot lead a moving target and a poor one stray', () => {
    const run = (skills: string) => {
      const { guard, player, sys } = soldier(skills);
      guard.enemy = player;
      player.velocity = { x: 0, y: 300, z: 0 };
      // close by the player, so nothing of the level is between
      const start = { x: player.origin.x + 48, y: player.origin.y, z: player.origin.z + player.viewheight * 0.5 };
      return aimed(guard, start, { x: -1, y: 0, z: 0 }, 600, sys);
    };
    expect(run('aim:10,variety:0').y).toBeGreaterThan(0.1);
    const poor = run('aim:0,variety:0');
    expect(poor.x).toBeLessThan(-0.98);
    expect(Math.abs(poor.y) + Math.abs(poor.z)).toBeGreaterThan(0.001);
  });
});
