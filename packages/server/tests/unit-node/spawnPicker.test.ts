import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive, parseBsp } from '@quake2ts/engine';
import { CONTENTS_LAVA, CONTENTS_SLIME, CONTENTS_SOLID, MASK_PLAYERSOLID } from '@quake2ts/shared';
import { LocalHost } from '../../src/localHost.js';
import {
  PLAYER_HULL_MAXS,
  PLAYER_HULL_MINS,
  applyStartPose,
  findRandomValidStart,
  findValidStartAtXY,
  formatStartPose,
  parseStartPose,
  validateStartPosition,
} from '../../src/spawnPicker.js';

const buf = readFileSync(resolve(__dirname, '../../../../pak.pak'));
const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const readFile = (path: string) => (pak.getEntry(path) ? pak.readFile(path) : undefined);

describe('spawnPicker', () => {
  describe('parseStartPose & formatStartPose', () => {
    it('parses x,y,z,yaw and x,y,z', () => {
      expect(parseStartPose('10, -20.5, 32, 90')).toEqual({
        origin: { x: 10, y: -20.5, z: 32 },
        yaw: 90,
      });
      expect(parseStartPose('1,2,3')).toEqual({
        origin: { x: 1, y: 2, z: 3 },
        yaw: 0,
      });
    });

    it('rejects malformed strings', () => {
      expect(parseStartPose('')).toBeNull();
      expect(parseStartPose('1,2')).toBeNull();
      expect(parseStartPose('1,NaN,3,0')).toBeNull();
      expect(parseStartPose('random')).toBeNull();
      expect(parseStartPose('1,,3,4')).toBeNull();
      expect(parseStartPose('1,2,,')).toBeNull();
      expect(parseStartPose('1,2,3,4,5')).toBeNull();
      expect(parseStartPose('1,2,3,4,garbage')).toBeNull();
    });

    it('formats with 1-decimal rounding and round-trips cleanly', () => {
      const formatted = formatStartPose({ origin: { x: 12.34, y: -56.78, z: 90.04 }, yaw: 135.26 });
      expect(formatted).toBe('12.3,-56.8,90,135.3');
      expect(parseStartPose(formatted)).toEqual({
        origin: { x: 12.3, y: -56.8, z: 90 },
        yaw: 135.3,
      });
    });
  });

  describe('findRandomValidStart & applyStartPose on demo1', () => {
    it('is deterministic for a given seed and produces diverse valid starts across seeds', () => {
      const host = new LocalHost({ readFile });
      host.command('map demo1');

      const a = findRandomValidStart(host, { seed: 42 });
      const b = findRandomValidStart(host, { seed: 42 });
      expect(a).toEqual(b);

      const distinct = new Set<string>();
      for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const pose = findRandomValidStart(host, { seed });
        distinct.add(formatStartPose(pose));

        // Must pass clearance and hazard validation
        const validated = validateStartPosition(host.map.world, pose.origin, host.player ?? null);
        expect(validated).not.toBeNull();
        const check = host.map.world.trace(
          pose.origin,
          PLAYER_HULL_MINS,
          PLAYER_HULL_MAXS,
          pose.origin,
          host.player ?? null,
          MASK_PLAYERSOLID,
        );
        expect(check.startsolid).toBe(false);
        expect(check.allsolid).toBe(false);
        expect(host.map.world.pointContents(pose.origin) & (CONTENTS_SOLID | CONTENTS_LAVA | CONTENTS_SLIME)).toBe(0);
      }

      expect(distinct.size).toBeGreaterThanOrEqual(4);
      host.map.game.shutdown();
    });

    it('applyStartPose teleports the player cleanly without double-counting yaw', () => {
      const host = new LocalHost({ readFile });
      host.command('map demo1');

      const pose = findRandomValidStart(host, { seed: 1337 });
      applyStartPose(host, pose);

      const player = host.player!;
      expect(player.origin.x).toBeCloseTo(pose.origin.x, 3);
      expect(player.origin.y).toBeCloseTo(pose.origin.y, 3);
      expect(player.origin.z).toBeCloseTo(pose.origin.z, 3);
      expect(player.angles.y).toBeCloseTo(pose.yaw, 3);
      expect(host.map.world.isLinked(player)).toBe(true);

      const startOrigin = { ...player.origin };
      for (let i = 0; i < 10; i++) {
        host.frame({
          msec: 25,
          buttons: 0,
          angles: host.look(0, pose.yaw),
          forwardmove: 200,
          sidemove: 0,
          upmove: 0,
        });
      }
      // Verify view yaw matches pose.yaw (not 2 * pose.yaw)
      const normAngle = (a: number) => ((((a % 360) + 540) % 360) - 180);
      expect(Math.abs(normAngle((player.client?.v_angle.y ?? 0) - pose.yaw))).toBeLessThan(1);
      // Verify forward movement went along pose.yaw
      const dx = player.origin.x - startOrigin.x;
      const dy = player.origin.y - startOrigin.y;
      const rad = (pose.yaw * Math.PI) / 180;
      expect(dx * Math.cos(rad) + dy * Math.sin(rad)).toBeGreaterThan(0);
      host.map.game.shutdown();
    });

    it('rejects a lava floor surface in validateStartPosition', () => {
      const lavaWorld = {
        trace: (start: { x: number; y: number; z: number }) => ({
          fraction: 0.25,
          endpos: { x: start.x, y: start.y, z: 0 },
          startsolid: false,
          allsolid: false,
          contents: CONTENTS_LAVA,
          plane: { normal: { x: 0, y: 0, z: 1 } },
        }),
        pointContents: () => 0,
      };
      expect(validateStartPosition(lavaWorld as never, { x: 0, y: 0, z: 64 })).toBeNull();

      // Even if trace contents is 0, lava at the surface (z = standing.z - 25) must reject
      const thinLavaWorld = {
        trace: (start: { x: number; y: number; z: number }) => ({
          fraction: 0.25,
          endpos: { x: start.x, y: start.y, z: 24 },
          startsolid: false,
          allsolid: false,
          plane: { normal: { x: 0, y: 0, z: 1 } },
        }),
        pointContents: (p: { z: number }) => (p.z <= 0 ? CONTENTS_LAVA : 0),
      };
      expect(validateStartPosition(thinLavaWorld as never, { x: 0, y: 0, z: 64 })).toBeNull();
    });
  });

  describe('findValidStartAtXY on demo1.bsp', () => {
    const raw = pak.readFile('maps/demo1.bsp');
    const bsp = parseBsp(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

    it('snaps a click near info_player_start to a valid floor height', () => {
      const host = new LocalHost({ readFile });
      host.command('map demo1');
      const start = { ...host.player!.origin };
      host.map.game.shutdown();

      const pose = findValidStartAtXY(bsp, start.x, start.y, { preferredZ: start.z });
      expect(pose).not.toBeNull();
      expect(Math.hypot(pose!.origin.x - start.x, pose!.origin.y - start.y)).toBeLessThan(32);
      expect(Math.abs(pose!.origin.z - start.z)).toBeLessThan(32);

      const anyFloor = findValidStartAtXY(bsp, start.x, start.y);
      expect(anyFloor).not.toBeNull();
      expect(Math.hypot(anyFloor!.origin.x - start.x, anyFloor!.origin.y - start.y)).toBeLessThan(32);
    });

    it('returns null when clicking far outside the map', () => {
      expect(findValidStartAtXY(bsp, 99999, 99999)).toBeNull();
    });
  });
});
