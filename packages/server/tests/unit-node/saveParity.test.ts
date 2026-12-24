import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import type { UserCommand } from '@quake2ts/shared';
import { LocalHost } from '../../src/localHost.js';

type Read = (path: string) => Uint8Array | undefined;

function openPak(path: string): Read {
  const buf = readFileSync(path);
  const pak = PakArchive.fromArrayBuffer(path, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return (name) => (pak.getEntry(name) ? pak.readFile(name) : undefined);
}

const root = resolve(__dirname, '../../../..');
const demo1 = openPak(resolve(root, 'pak.pak'));
/** The whole demo (scripts/fetch-paks.sh), for demo2 and demo3; skipped where it has not been fetched. */
const fullPath = process.env.FULL_PAK_PATH ?? resolve(root, '.paks/baseq2/pak0.pak');
const full = existsSync(fullPath) ? openPak(fullPath) : undefined;

/** Running, strafing, turning, jumping and firing. */
function command(i: number): UserCommand {
  return {
    buttons: i % 40 < 10 ? 1 : 0, angles: { x: 0, y: (i * 3) % 360, z: 0 },
    forwardmove: 300, sidemove: i % 100 < 50 ? 100 : -100, upmove: i % 90 < 5 ? 200 : 0,
    impulse: 0, lightlevel: 0, sequence: i,
  };
}

function play(host: LocalHost, from: number, frames: number): void {
  for (let i = from; i < from + frames; i++) {
    host.map.game.entities.forEachEntity((e) => { if (e.client) e.health = 100; });
    host.frame(command(i));
  }
}

/** Everything a save holds, without the wall clock. */
const state = (host: LocalHost) => JSON.parse(JSON.stringify({ ...host.map.game.createSave(host.map.name, 1, 0), timestamp: 0, checksum: 0 }));

const cases = [
  ['demo1', demo1],
  ['demo2', full],
  ['demo3', full],
] as const;

describe.each(cases)('%s', (map, readFile) => describe.skipIf(!readFile).each(['rerelease', 'v321'] as const)('a loaded %s game plays on as the saved one did', (ruleset) => {
  const start = () => {
    const host = new LocalHost({ readFile: readFile!, seed: 5489, ruleset });
    host.loadMap(map);
    return host;
  };

  it.each([
    ['the same game', 3, false],
    ['the same game, mid-fight', 12, false],
    ['a new game', 3, true],
    ['a new game, mid-fight', 30, true],
  ] as const)('loaded into %s', (_name, seconds, fresh) => {
    let host = start();
    host.map.game.clientCommand(host.player!, ['give', 'all']);
    const before = seconds * (ruleset === 'v321' ? 10 : 40);
    play(host, 0, before);
    const save = JSON.stringify(host.map.game.createSave(map, 1, 0));
    const timing = JSON.stringify(host.snapshotTiming());
    expect([...host.map.game.entities.unsaveable]).toEqual([]);
    play(host, before, 200);
    const expected = state(host);

    if (fresh) host = start();
    host.map.game.loadSave(JSON.parse(save));
    host.restoreTiming(JSON.parse(timing));
    play(host, before, 200);
    expect(state(host)).toEqual(expected);
  }, 120_000);
}));
