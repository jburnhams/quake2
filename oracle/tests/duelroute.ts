/**
 * Players' usercmds for the multiplayer lockstep, made by letting deathmatch bots
 * (packages/bot) fight in the TS game. Both games then replay them (RunOptions.route and route2).
 * The bots are only how the moves were made: what is compared is the two games given the same moves.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UserCommand } from '@quake2ts/shared';
import { hashBytesHex } from '@quake2ts/shared';
import { PakArchive } from '@quake2ts/engine';
import type { NavData } from '@quake2ts/game';
import { LocalHost } from '@quake2ts/server';
import { DeathmatchBot } from '../../packages/bot/src/dm/brain';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';

const f = Math.fround;

/** demo1 of the full demo pak: the repository's small pak's demo1 has no deathmatch spots. */
function record(count: number, seconds: number): string[][] {
  const buf = readFileSync(FULL_PAK_PATH);
  const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const bsp = pak.readFile('maps/demo1.bsp');
  const nav = JSON.parse(readFileSync(join(__dirname, '../../apps/explorer/public/nav', `${hashBytesHex(bsp.slice())}.json`), 'utf8')) as NavData;
  const host = new LocalHost({ readFile: (p) => (p === 'maps/demo1.bsp' ? bsp : undefined), deathmatch: true, bots: count - 1, navigation: () => nav });
  host.loadMap('demo1');
  const players = [host.player!, ...host.bots];
  const brains = players.map((p) => new DeathmatchBot(host, p, 'elite'));
  const lines: string[][] = players.map(() => []);
  // the brains give their weapon changes straight to the game: note them for the route
  let commands: string[] = [];
  const game = host.map.game;
  const give = game.clientCommand.bind(game);
  game.clientCommand = (ent, args) => {
    commands.push(args.join(' '));
    give(ent, args);
  };
  const think = (i: number, t: number): UserCommand => {
    commands = [];
    const cmd = { msec: 25, buttons: 0, angles: players[i]!.client!.cmd_angles ?? { x: 0, y: 0, z: 0 }, forwardmove: 0, sidemove: 0, upmove: 0, ...brains[i]!.think(players.filter((_, j) => j !== i), 25) } as UserCommand;
    // dead: press fire now and then, which is how a deathmatch player comes back
    if (players[i]!.health <= 0) Object.assign(cmd, { buttons: t % 20 < 2 ? 1 : 0, forwardmove: 0, sidemove: 0, upmove: 0 });
    const nums = [cmd.msec, cmd.buttons, f(cmd.angles.x), f(cmd.angles.y), f(cmd.angles.z), f(cmd.forwardmove), f(cmd.sidemove), 0];
    // the rerelease jumps by a button, not upmove
    if (cmd.upmove > 0) nums[1] = cmd.buttons | 8;
    lines[i]!.push([nums.join(' '), ...commands].join(' | '));
    return { ...cmd, buttons: nums[1]!, angles: { x: nums[2]!, y: nums[3]!, z: nums[4]! }, forwardmove: nums[5]!, sidemove: nums[6]!, upmove: 0 };
  };
  let t = 0;
  host.botCommand = (bot) => think(players.indexOf(bot), t);
  for (; t < seconds * 40; t++) host.frame(think(0, t));
  return lines;
}

/** Records a fight between `count` bots and writes a route file for each, giving their paths. */
export function fightRoutes(count: number, seconds: number): string[] {
  return record(count, seconds).map((lines, i) => {
    const file = join(BUILD_DIR, `fight-${count}-${i + 1}.txt`);
    writeFileSync(file, `${lines.join('\n')}\n`);
    return file;
  });
}
