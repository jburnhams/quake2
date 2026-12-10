import { describe, expect, it, vi } from 'vitest';
import { PakArchive } from '@quake2ts/formats';
import { LocalHost } from '@quake2ts/server';
import type { GameRuleset, ReplaySession } from '@quake2ts/shared';
import { GameSession } from '../src/play/session';
import { demoPak } from './setup';

// Keep real map loading and the LocalHost; the test never draws frames.
vi.mock('@quake2ts/engine', async (importOriginal) => ({
  ...await importOriginal<typeof import('@quake2ts/engine')>(),
  createRenderer: vi.fn(() => ({ uploadWorld: vi.fn() })),
}));

const pak = PakArchive.fromArrayBuffer('pak.pak', Uint8Array.from(demoPak).buffer);
const files = { readFile: async (path: string) => pak.readFile(path) };

function replay(ruleset?: GameRuleset): ReplaySession {
  return {
    metadata: {
      version: ruleset ? '2.0' : '1.0',
      map: 'demo1',
      date: '2026-01-01T00:00:00Z',
      ...(ruleset ? { ruleset } : {}),
    },
    frames: [],
  };
}

describe('GameSession ruleset', () => {
  it.each([
    { name: 'default live game', ruleset: undefined, input: undefined, expected: 'rerelease' },
    { name: 'classic live game', ruleset: 'v321', input: undefined, expected: 'v321' },
    { name: 'classic replay with a rerelease preference', ruleset: 'rerelease', input: replay('v321'), expected: 'v321' },
    { name: 'legacy replay with a classic preference', ruleset: 'v321', input: replay(), expected: 'rerelease' },
  ] as const)('runs and records the effective ruleset for a $name', async ({ ruleset, input, expected }) => {
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue({} as WebGL2RenderingContext);

    // Read the initialized game's ruleset at the public LocalHost map boundary.
    const loadMap = LocalHost.prototype.loadMap;
    const loaded = vi.spyOn(LocalHost.prototype, 'loadMap');
    let activeHost: LocalHost | undefined;
    loaded.mockImplementation(function (this: LocalHost, ...args: Parameters<typeof loadMap>) {
      activeHost = this;
      return loadMap.apply(this, args);
    });
    try {
      const session = await GameSession.start({ canvas, files, ruleset, replay: input });
      try {
        expect(activeHost?.map.game.entities.ruleset).toBe(expected);
        session.startRecording();
        const recorded = session.stopRecording()!;
        if (expected === 'v321') expect(recorded.metadata.ruleset).toBe('v321');
        else expect(recorded.metadata).not.toHaveProperty('ruleset');
      } finally {
        session.dispose();
      }
    } finally {
      loaded.mockRestore();
      activeHost?.map.game.shutdown();
    }
  });
});
