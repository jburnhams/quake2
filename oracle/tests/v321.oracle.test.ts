/**
 * Differential lockstep tests comparing our TypeScript `LocalHost({ ruleset: 'v321' })`
 * directly against Quake II v3.21 C (`oracle/build/q2game321`, compiled from
 * `.id-source/full/game/*.c` — with a build-time copy of `g_items.c` fixing the 1998
 * static-after-extern declaration for `*_armor_index` — plus `qcommon/pmove.c` and `cmodel.c`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalHost } from '@quake2ts/server';
import { deserializeReplay } from '@quake2ts/shared';
import { extractMap, FULL_PAK_PATH } from './oracle';

const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(__dirname, '../build/q2game321');

const SPEEDRUN_CASES = [
  { map: 'demo1', route: resolve(__dirname, 'demo-routes/trial-q2dq2-demo1.q2rep.json'), god: false, desc: 'demo1 (1575 cmds, double-jumps & movers)' },
  { map: 'demo2', route: resolve(__dirname, 'demo-routes/trial-q2dq2-demo2.q2rep.json'), god: false, desc: 'demo2 (2337 cmds, Blaster barrel double-jump & 55 HP splash)' },
  { map: 'demo3', route: resolve(__dirname, 'demo-routes/trial-q2dq2-demo3.q2rep.json'), god: false, desc: 'demo3 (1875 cmds, 125 Hz strafe-jumping & movers)' },
] as const;

interface V321Frame {
  frame: number;
  time: number;
  player: {
    origin: [number, number, number];
    velocity: [number, number, number];
    angles: [number, number, number];
    health: number;
    pm_flags: number;
    pm_time: number;
    waterlevel: number;
    ground: number;
    gunindex: number;
  };
  movers: Array<{ model: string; origin: [number, number, number] }>;
  te: Array<{ type: number; pos: [number, number, number] }>;
}

const stripMonsters = (raw: string): string => raw.replace(/\{[^}]*"monster_[^}]*\}/g, '');

describe.skipIf(!existsSync(Q2GAME321_BIN) || !existsSync(FULL_PAK_PATH))(
  'Quake II v3.21 C game oracle lockstep (q2game321)',
  () => {
    let workDir: string;

    beforeAll(() => {
      workDir = mkdtempSync(join(tmpdir(), 'q2game321-'));
    });

    afterAll(() => {
      if (workDir) rmSync(workDir, { recursive: true, force: true });
    });

    for (const tc of SPEEDRUN_CASES) {
      it(`matches v3.21 C with 0.000u position error and exact state flags on ${tc.desc}`, () => {
        const { file: bspPath, data } = extractMap(`maps/${tc.map}.bsp`, FULL_PAK_PATH);
        const mapBytes = new Uint8Array(data);

        const rep = deserializeReplay(readFileSync(tc.route, 'utf8'));
        const routeLines = rep.frames.map((f) => {
          const c = f.cmd;
          const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
          return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
        });
        const routePath = join(workDir, `${tc.map}.route`);
        writeFileSync(routePath, `${routeLines.join('\n')}\n`);

        const outPath = join(workDir, `${tc.map}.jsonl`);
        const st = rep.metadata.start!;
        execFileSync(Q2GAME321_BIN, [
          bspPath,
          tc.map,
          String(rep.frames.length),
          outPath,
          `route=${routePath}`,
          `god=${tc.god ? '1' : '0'}`,
          'nomonsters=1',
          `start=${st.origin.x},${st.origin.y},${st.origin.z},${st.yaw}`,
        ]);

        const cFrames: V321Frame[] = readFileSync(outPath, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as V321Frame);
        const expectedFrames = Math.floor(
          rep.frames.reduce((sum, f) => sum + f.cmd.msec, 0) / 100,
        );
        expect(cFrames.length).toBe(expectedFrames);

        const host = new LocalHost({
          readFile: (p) => (p === `maps/${tc.map}.bsp` ? mapBytes : undefined),
          seed: 5489,
          ruleset: 'v321',
          entityString: stripMonsters,
        });
        host.loadMap(tc.map);
        const p0 = host.player!;
        p0.origin = { ...st.origin };
        p0.old_origin = { ...st.origin };
        p0.angles = { x: 0, y: st.yaw, z: 0 };
        if (tc.god) p0.flags |= 0x10;
        host.map.world.link(p0);

        let accum = 0;
        let fi = 0;
        let maxPosDiff = 0;
        let maxVelDiff = 0;
        let pmFlagMismatches = 0;
        let pmTimeMismatches = 0;
        let waterlevelMismatches = 0;
        let groundMismatches = 0;
        let healthMismatches = 0;

        for (let i = 0; i < rep.frames.length; i++) {
          const fr = rep.frames[i]!;
          for (const c of fr.commands ?? []) {
            try { host.command(c); } catch { /* ignore */ }
          }
          host.stepClientCmd(fr.cmd);
          accum += fr.cmd.msec;
          while (accum >= 100) {
            accum -= 100;
            const cf = cFrames[fi];
            expect(cf, `missing C frame ${fi}`).toBeDefined();
            const p = host.player!;
            const dPos = Math.hypot(
              p.origin.x - cf!.player.origin[0],
              p.origin.y - cf!.player.origin[1],
              p.origin.z - cf!.player.origin[2],
            );
            const dVel = Math.hypot(
              p.velocity.x - cf!.player.velocity[0],
              p.velocity.y - cf!.player.velocity[1],
              p.velocity.z - cf!.player.velocity[2],
            );
            expect(Number.isFinite(dPos), `non-finite pos diff at frame ${fi}`).toBe(true);
            expect(Number.isFinite(dVel), `non-finite vel diff at frame ${fi}`).toBe(true);
            maxPosDiff = Math.max(maxPosDiff, dPos);
            maxVelDiff = Math.max(maxVelDiff, dVel);
            if ((p.client?.pm_flags ?? 0) !== cf!.player.pm_flags) pmFlagMismatches++;
            if ((p.client?.pm_time ?? 0) !== cf!.player.pm_time) pmTimeMismatches++;
            if (p.waterlevel !== cf!.player.waterlevel) waterlevelMismatches++;
            if ((p.groundentity ? 1 : 0) !== cf!.player.ground) groundMismatches++;
            if (p.health !== cf!.player.health) healthMismatches++;
            fi++;
          }
        }

        host.map.game.shutdown();
        expect(fi).toBe(expectedFrames);
        expect(maxPosDiff).toBe(0);
        // Within 1/8th-unit fixed-point velocity quantization per axis (sqrt(0.125^2 * 3) = 0.217).
        expect(maxVelDiff).toBeLessThan(0.25);
        expect(pmFlagMismatches).toBe(0);
        expect(pmTimeMismatches).toBe(0);
        expect(waterlevelMismatches).toBe(0);
        expect(groundMismatches).toBe(0);
        expect(healthMismatches).toBe(0);
      }, 30_000);
    }
  },
);
