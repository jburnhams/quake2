/** Shared by the bot's Node scripts (run with tsx from the repo root, after `pnpm build`). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PakArchive } from '@quake2ts/engine';
import type { BotSim } from '../src/sim/index.js';
import { BUTTON_ATTACK } from '../src/sim/index.js';

export const ROOT = resolve(import.meta.dirname, '../../..');

export function openPak(path = resolve(ROOT, '.paks/baseq2/pak0.pak')) {
  const bytes = readFileSync(path);
  const pak = PakArchive.fromArrayBuffer('pak0.pak', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return (p: string): Uint8Array | undefined => (pak.getEntry(p) ? pak.readFile(p) : undefined);
}

export const withoutMonsters = (raw: string): string =>
  (raw.match(/\{[^{}]*\}/g) ?? []).filter((block) => !block.includes('"monster_')).join('\n');

/** Scripted play: runs, weaves, jumps and shoots. `cmdMsec` is the sim's, to keep the inputs on game time. */
export function drive(sim: BotSim, ticks: number, cmdMsec = 25): void {
  for (let n = 0; n < ticks; n++) {
    const t = (sim.ticks * cmdMsec) / 1000;
    sim.step({
      angles: sim.look(0, 90 + 70 * Math.sin(t)),
      forwardmove: 300,
      sidemove: t % 4 < 2 ? 100 : -100,
      upmove: t % 2.25 < 0.1 ? 200 : 0,
      buttons: t % 1.25 < 0.25 ? BUTTON_ATTACK : 0,
    });
  }
}
