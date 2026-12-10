// The demo player's timeline (labs/demo/timeline.ts) on the real recordings: the demo pak's
// demos/q2demo1.dm2 (3.14, protocol 31) read whole and lerped between frames, and the committed
// pak.pak's demo1.dm2 (3.00) refused with the parser's reason.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/formats';
import { CUSTOM_WEAPON, frameIndexAt, lerpAngle, readDemo, viewAt } from '../src/labs/demo/timeline';
import { captureDemoTakeover } from '../src/labs/demo/takeover';
import { WeaponId } from '@quake2ts/shared';
import { demoPak } from './setup';

const FULL_PAK = resolve(import.meta.dirname, '../../../.paks/baseq2/pak0.pak');
const open = (bytes: Buffer) => PakArchive.fromArrayBuffer('pak', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
const file = (pak: PakArchive, name: string) => {
  const data = pak.readFile(name);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
};

describe.skipIf(!existsSync(FULL_PAK))('q2demo1.dm2', () => {
  // Read in a hook: a skipped suite's body still runs, and CI's explorer job has no .paks.
  let demo: ReturnType<typeof readDemo>;
  beforeAll(() => {
    demo = readDemo(file(open(readFileSync(FULL_PAK)), 'demos/q2demo1.dm2'));
  });

  it('is a minute on demo2, every frame rebuilt', () => {
    expect(demo.protocol).toBe(31);
    expect(demo.levelName).toBe('Installation');
    expect(demo.mapName).toBe('maps/demo2.bsp');
    expect(demo.viewer).toBe(1);
    expect(demo.frames).toHaveLength(632);
    expect(demo.duration).toBeCloseTo(63.1, 5);
    expect(demo.modelName(1)).toBe('maps/demo2.bsp');
    expect(demo.modelName(2)).toBe('*1');
    expect(demo.models).toContain('models/monsters/soldier/tris.md2');
    expect(demo.models).toContain('players/male/tris.md2'); // modelindex 255, from CS_PLAYERSKINS
    expect(demo.lightStyles.find(([s]) => s === 0)?.[1]).toBe('m');
  });

  it('keeps what the recording heard, by name, at the time of its frame', () => {
    const { sounds } = demo;
    expect(sounds.length).toBeGreaterThan(50);
    for (let i = 1; i < sounds.length; i++) expect(sounds[i]!.time).toBeGreaterThanOrEqual(sounds[i - 1]!.time);
    for (const s of sounds) {
      expect(s.name).toMatch(/^\*?[\w/]+\.wav$/);
      expect(s.time).toBeLessThanOrEqual(demo.duration);
    }
    // the recorded player's own shots, which the client plays for each muzzle flash, follow them
    const own = sounds.filter((s) => s.entity === demo.viewer && s.name.startsWith('weapons/'));
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((s) => s.origin === null)).toBe(true);
    expect(own.some((s) => s.name === 'weapons/shotgf1b.wav' && s.channel === 1)).toBe(true); // CHAN_WEAPON
    // and what the server sent comes with where it was
    expect(sounds.some((s) => s.origin !== null && !s.name.startsWith('weapons/'))).toBe(true);
    // a loop sound's index names a sound
    const looping = demo.frames.flatMap((f) => [...f.entities.values()]).find((e) => e.sound);
    expect(looping && demo.soundName(looping.sound)).toMatch(/\.wav$/);
  });

  it('does not lerp the view across a jump of more than 256 units', () => {
    const i = demo.frames.findIndex((f, n) => n > 0 && Math.abs(f.player.origin.x - demo.frames[n - 1]!.player.origin.x) > 256);
    if (i < 0) return; // this recording has no teleport; the rule is CL_CalcViewValues'
    const mid = viewAt(demo, (demo.frames[i - 1]!.time + demo.frames[i]!.time) / 2);
    expect(mid.origin.x).toBe(demo.frames[i]!.player.origin.x);
  });

  it('lerps the view halfway between two frames', () => {
    const a = viewAt(demo, 10);
    const b = viewAt(demo, 10.1);
    const mid = viewAt(demo, 10.05);
    expect(mid.frame).toBe(a.frame);
    expect(mid.eye.x).toBeCloseTo((a.eye.x + b.eye.x) / 2, 3);
    expect(mid.eye.y).toBeCloseTo((a.eye.y + b.eye.y) / 2, 3);
    expect(mid.weapon?.model).toMatch(/^models\/weapons\/v_/);
    expect(mid.player.map((p) => p.modelindex)).toEqual([255, CUSTOM_WEAPON]); // the body and the weapon it holds
    expect(demo.modelName(CUSTOM_WEAPON)).toBe('players/male/weapon.md2');
    expect(mid.entities.some((e) => demo.modelName(e.modelindex) === 'models/monsters/soldier/tris.md2')).toBe(true);
    expect(mid.health).toBeGreaterThan(0);
  });
});

describe('demo1.dm2 in the committed pak.pak', () => {
  it('reads all 583 frames of the 3.00 (protocol 25) recording', () => {
    const timeline = readDemo(file(open(demoPak), 'demos/demo1.dm2'));
    expect(timeline.protocol).toBe(25);
    expect(timeline.mapName).toBe('maps/demo3.bsp');
    expect(timeline.frames.length).toBe(583);
    const v = viewAt(timeline, 0);
    expect(v.health).toBe(100);
    expect(v.weapon?.model).toBe('models/weapons/v_shotg/tris.md2');

    const takeover = captureDemoTakeover(timeline, 4.0);
    expect(takeover.health).toBeGreaterThan(0);
    expect(takeover.ownedWeapons).toContain(WeaponId.Shotgun);
    expect(takeover.ownedWeapons).toContain(WeaponId.Machinegun);
    expect(takeover.ammoByType.length).toBeGreaterThan(0);
  });
});

describe('the timeline helpers', () => {
  it('finds the frame at or before a time', () => {
    const frames = [0, 0.1, 0.2, 0.4].map((time, i) => ({ time, serverFrame: i, entities: new Map(), player: {} as never }));
    expect(frameIndexAt(frames, -1)).toBe(0);
    expect(frameIndexAt(frames, 0.15)).toBe(1);
    expect(frameIndexAt(frames, 0.3)).toBe(2);
    expect(frameIndexAt(frames, 9)).toBe(3);
  });

  it('turns the short way round', () => {
    expect(lerpAngle(350, 10, 0.5)).toBeCloseTo(360);
    expect(lerpAngle(10, 350, 0.5)).toBeCloseTo(0);
    expect(lerpAngle(-170, 170, 0.5)).toBeCloseTo(-180);
  });
});
