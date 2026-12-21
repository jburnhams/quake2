import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '../../src/localHost.js';
import { applyReplayInitialState } from '../../src/replayState.js';
import { applyStartPose } from '../../src/spawnPicker.js';

const bytes = readFileSync(resolve(__dirname, '../../../../pak.pak'));
const pak = PakArchive.fromArrayBuffer('pak.pak', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const readFile = (path: string) => pak.getEntry(path) ? pak.readFile(path) : undefined;

describe('replay camera delta angles', () => {
  it('restores observed delta angles without changing player health', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      const client = host.player!.client!;
      const health = host.player!.health;
      const delta = { x: 41.28662109375, y: -159.0875244140625, z: 0 };
      applyReplayInitialState(host, { delta_angles: delta });
      expect(client.delta_angles).toEqual(delta);
      expect(host.player!.health).toBe(health);
      applyReplayInitialState(host, {});
      expect(client.delta_angles).toEqual(delta);
    } finally {
      host.map?.game.shutdown();
    }
  });

  it('preserves supplied angles when requested and retains normal pose-yaw defaults', () => {
    const host = new LocalHost({ readFile, seed: 5489, ruleset: 'v321' });
    try {
      host.loadMap('demo1');
      const player = host.player!;
      const client = player.client!;
      const delta = { x: 41.28662109375, y: -159.0875244140625, z: 0 };
      client.delta_angles = { ...delta };
      applyStartPose(host, { origin: { ...player.origin }, yaw: 20, preserveDeltaAngles: true });
      expect(client.delta_angles).toEqual(delta);
      applyStartPose(host, { origin: { ...player.origin }, yaw: 20 });
      expect(client.delta_angles.y).toBe(20 - (client.cmd_angles?.y ?? 0));
    } finally {
      host.map?.game.shutdown();
    }
  });
});
