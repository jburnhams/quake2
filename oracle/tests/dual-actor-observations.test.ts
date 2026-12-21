import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoPointsFromBuffer } from './demoroute';
import { retailPakPath } from './oracle';
import { PakArchive } from '@quake2ts/engine';

const pakPath = retailPakPath('baseq2', 'pak0.pak');
const demoArchivePath = '/home/jburnhams/.local/share/quake2/q2dq2/pak0.pak';

describe('independent recorded actor constraints', () => {
  it.skipIf(!existsSync(pakPath) || !existsSync(demoArchivePath))('preserves both real actor observations and the secondary recorded death', () => {
    const bytes = readFileSync(demoArchivePath);
    const pak = PakArchive.fromArrayBuffer(demoArchivePath, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const demo = pak.readFile('demos/run/bunk1.dm2');
    const oldPrimary = process.env.Q2GAME321_TRACE_ACTOR;
    const oldSecondary = process.env.Q2GAME321_TRACE_SECONDARY_ACTOR;
    process.env.Q2GAME321_TRACE_ACTOR = '499';
    process.env.Q2GAME321_TRACE_SECONDARY_ACTOR = '453';
    try {
      const parsed = demoPointsFromBuffer(demo.buffer.slice(demo.byteOffset, demo.byteOffset + demo.byteLength));
      expect(parsed.initialState?.initialActors?.map((actor) => actor.id)).toEqual(expect.arrayContaining([453, 499]));
      expect(new Set(parsed.initialState?.initialActors?.map((actor) => actor.id)).size).toBe(parsed.initialState?.initialActors?.length);
      expect(parsed.points[9]?.contactActor?.id).toBe(499);
      expect(parsed.points[9]?.secondaryContactActor?.id).toBe(453);
      expect(parsed.points[18]?.secondaryContactActor?.dead).toBe(false);
      expect(parsed.points[19]?.secondaryContactActor?.dead).toBe(true);
      expect(new Set(parsed.initialState?.initialActors?.map((actor) => actor.frame)).has(160)).toBe(true);
      expect(new Set(parsed.initialState?.initialActors?.map((actor) => actor.frame)).has(217)).toBe(true);
    } finally {
      if (oldPrimary === undefined) delete process.env.Q2GAME321_TRACE_ACTOR;
      else process.env.Q2GAME321_TRACE_ACTOR = oldPrimary;
      if (oldSecondary === undefined) delete process.env.Q2GAME321_TRACE_SECONDARY_ACTOR;
      else process.env.Q2GAME321_TRACE_SECONDARY_ACTOR = oldSecondary;
    }
  });
});
