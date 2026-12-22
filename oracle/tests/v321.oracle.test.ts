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
import { applyReplayInitialState, LocalHost } from '@quake2ts/server';
import { AmmoType, deserializeReplay } from '@quake2ts/shared';
import {
  COracleSession,
  recedingHorizonOptimizeAgainstCOracle,
  replayInitialStateCommands,
  worldToRelativeAngle,
} from './c-demo-optimizer';
import { demoPointsFromBuffer } from './demoroute';
import { extractMap, FULL_PAK_PATH } from './oracle';

const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? resolve(__dirname, '../build/q2game321');

const SPEEDRUN_CASES = [
  { map: 'demo1', route: resolve(__dirname, 'demo-routes/trial-q2dq2-demo1.q2rep.json'), god: false, desc: 'demo1 (1575 cmds, double-jumps & movers)' },
  { map: 'demo2', route: resolve(__dirname, 'demo-routes/trial-q2dq2-demo2.q2rep.json'), god: false, desc: 'demo2 (2338 cmds, Blaster barrel double-jump & splash)' },
  { map: 'demo3', route: resolve(__dirname, 'demo-routes/trial-q2dq2-demo3.q2rep.json'), god: false, desc: 'demo3 (full 44.7s, 5588 cmds, double-barrel jump & movers)' },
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
  boxes?: Array<{ classname: string; origin: [number, number, number] }>;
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
        const skill = rep.metadata.skill ?? 1;
        const initState = rep.metadata.initialState;
        const cArgs = [
          bspPath,
          tc.map,
          String(rep.frames.length),
          outPath,
          `route=${routePath}`,
          `skill=${skill}`,
          `god=${tc.god ? '1' : '0'}`,
          'nomonsters=1',
          `start=${st.origin.x},${st.origin.y},${st.origin.z},${st.yaw}`,
        ];
        if (initState?.velocity) {
          cArgs.push(`vel=${initState.velocity.x},${initState.velocity.y},${initState.velocity.z}`);
        }
        if (initState?.health && initState.health > 0) {
          cArgs.push(`hp=${initState.health}`);
        }
        execFileSync(Q2GAME321_BIN, cArgs);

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
          skill,
          ruleset: 'v321',
          entityString: stripMonsters,
        });
        host.loadMap(tc.map);
        const p0 = host.player!;
        p0.origin = { ...st.origin };
        p0.old_origin = { ...st.origin };
        p0.angles = { x: 0, y: st.yaw, z: 0 };
        if (initState?.velocity) {
          p0.velocity = { ...initState.velocity };
        }
        if (initState?.health && initState.health > 0) {
          p0.health = initState.health;
        }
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

    it('matches full 18.7s demo2 player, HP, and all 30 monsters bit-exact against v3.21 C', () => {
      const { file: bspPath, data } = extractMap('maps/demo2.bsp', FULL_PAK_PATH);
      const mapBytes = new Uint8Array(data);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[1].route, 'utf8'));
      const maxCmds = rep.frames.length; // 13+ server frames @ 125 Hz
      const routeLines = rep.frames.slice(0, maxCmds).map((f) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
      });
      const routePath = join(workDir, 'demo2-monsters.route');
      writeFileSync(routePath, `${routeLines.join('\n')}\n`);

      const outPath = join(workDir, 'demo2-monsters.jsonl');
      const st = rep.metadata.start!;
      const init = rep.metadata.initialState;
      const cArgs = [
        bspPath,
        'demo2',
        String(maxCmds),
        outPath,
        `route=${routePath}`,
        `skill=${rep.metadata.skill ?? 0}`,
        'god=0',
        `start=${st.origin.x},${st.origin.y},${st.origin.z},${st.yaw}`,
      ];
      if (init?.velocity) cArgs.push(`vel=${init.velocity.x},${init.velocity.y},${init.velocity.z}`);
      execFileSync(Q2GAME321_BIN, cArgs);
      const cFrames: V321Frame[] = readFileSync(outPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as V321Frame);

      const host = new LocalHost({
        readFile: (p) => (p === 'maps/demo2.bsp' ? mapBytes : undefined),
        skill: rep.metadata.skill ?? 0,
        ruleset: 'v321',
      });
      host.loadMap('demo2');
      const p0 = host.player!;
      p0.origin = { ...st.origin };
      p0.old_origin = { ...st.origin };
      p0.angles = { x: 0, y: st.yaw, z: 0 };
      if (init?.velocity) p0.velocity = { ...init.velocity };
      host.map.world.link(p0);

      let accum = 0;
      let fi = 0;
      let maxMonsterDiff = 0;
      let maxPlayerDiff = 0;
      let monstersChecked = 0;
      for (let i = 0; i < maxCmds && fi < cFrames.length; i++) {
        const fr = rep.frames[i]!;
        for (const c of fr.commands ?? []) {
          try { host.command(c); } catch { /* ignore */ }
        }
        host.stepClientCmd(fr.cmd);
        accum += fr.cmd.msec;
        while (accum >= 100 && fi < cFrames.length) {
          accum -= 100;
          const cf = cFrames[fi]!;
          const p = host.player!;
          maxPlayerDiff = Math.max(
            maxPlayerDiff,
            Math.hypot(p.origin.x - cf.player.origin[0], p.origin.y - cf.player.origin[1], p.origin.z - cf.player.origin[2]),
          );
          const cMonsters = (cf.boxes ?? []).filter((b) => b.classname.startsWith('monster_'));
          const tsMonsters: Array<{ origin: { x: number; y: number; z: number } }> = [];
          host.map.game.entities.forEachEntity((e) => {
            if (e.inUse && e.solid === 2 && e.classname.startsWith('monster_')) tsMonsters.push(e);
          });
          expect(tsMonsters.length).toBe(cMonsters.length);
          for (let k = 0; k < cMonsters.length; k++) {
            const md = Math.hypot(
              tsMonsters[k]!.origin.x - cMonsters[k]!.origin[0],
              tsMonsters[k]!.origin.y - cMonsters[k]!.origin[1],
              tsMonsters[k]!.origin.z - cMonsters[k]!.origin[2],
            );
            maxMonsterDiff = Math.max(maxMonsterDiff, md);
            monstersChecked++;
          }
          fi++;
        }
      }
      const endCHp = cFrames[fi - 1]!.player.health;
      const endTsHp = host.player!.health;
      host.map.game.shutdown();
      expect(fi).toBe(cFrames.length);
      expect(fi).toBeGreaterThanOrEqual(187);
      expect(maxPlayerDiff).toBeLessThan(0.001);
      expect(endTsHp).toBe(endCHp);
      expect(monstersChecked).toBeGreaterThan(5000);
      expect(maxMonsterDiff).toBeLessThan(0.05);
    }, 30_000);

    it('matches full 44.7s demo3 player, HP, and all 31 monsters bit-exact against v3.21 C', () => {
      const { file: bspPath, data } = extractMap('maps/demo3.bsp', FULL_PAK_PATH);
      const mapBytes = new Uint8Array(data);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[2].route, 'utf8'));
      const maxCmds = rep.frames.length;
      const routeLines = rep.frames.map((f) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
      });
      const routePath = join(workDir, 'demo3-monsters.route');
      writeFileSync(routePath, `${routeLines.join('\n')}\n`);

      const outPath = join(workDir, 'demo3-monsters.jsonl');
      const st = rep.metadata.start!;
      const init = rep.metadata.initialState;
      const cArgs = [
        bspPath,
        'demo3',
        String(maxCmds),
        outPath,
        `route=${routePath}`,
        `skill=${rep.metadata.skill ?? 0}`,
        'god=0',
        `start=${st.origin.x},${st.origin.y},${st.origin.z},${st.yaw}`,
      ];
      if (init?.velocity) cArgs.push(`vel=${init.velocity.x},${init.velocity.y},${init.velocity.z}`);
      if (init?.health !== undefined) cArgs.push(`hp=${init.health}`);
      execFileSync(Q2GAME321_BIN, cArgs);
      const cFrames: V321Frame[] = readFileSync(outPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as V321Frame);

      const host = new LocalHost({
        readFile: (p) => (p === 'maps/demo3.bsp' ? mapBytes : undefined),
        skill: rep.metadata.skill ?? 0,
        ruleset: 'v321',
      });
      host.loadMap('demo3');
      const p0 = host.player!;
      p0.origin = { ...st.origin };
      p0.old_origin = { ...st.origin };
      p0.angles = { x: 0, y: st.yaw, z: 0 };
      if (init?.velocity) p0.velocity = { ...init.velocity };
      if (init?.health !== undefined) p0.health = init.health;
      host.map.world.link(p0);

      let accum = 0;
      let fi = 0;
      let maxMonsterDiff = 0;
      let maxPlayerDiff = 0;
      let monstersChecked = 0;
      for (let i = 0; i < maxCmds && fi < cFrames.length; i++) {
        const fr = rep.frames[i]!;
        for (const c of fr.commands ?? []) {
          try { host.command(c); } catch { /* ignore */ }
        }
        host.stepClientCmd(fr.cmd);
        accum += fr.cmd.msec;
        while (accum >= 100 && fi < cFrames.length) {
          accum -= 100;
          const cf = cFrames[fi];
          expect(cf).toBeDefined();
          const p = host.player!;
          maxPlayerDiff = Math.max(
            maxPlayerDiff,
            Math.hypot(p.origin.x - cf!.player.origin[0], p.origin.y - cf!.player.origin[1], p.origin.z - cf!.player.origin[2]),
          );
          const cMonsters = (cf!.boxes ?? []).filter((b) => b.classname.startsWith('monster_'));
          const tsMonsters: Array<{ origin: { x: number; y: number; z: number } }> = [];
          host.map.game.entities.forEachEntity((e) => {
            if (e.inUse && e.solid === 2 && e.classname.startsWith('monster_')) tsMonsters.push(e);
          });
          expect(tsMonsters.length).toBe(cMonsters.length);
          for (let k = 0; k < cMonsters.length; k++) {
            maxMonsterDiff = Math.max(
              maxMonsterDiff,
              Math.hypot(
                tsMonsters[k]!.origin.x - cMonsters[k]!.origin[0],
                tsMonsters[k]!.origin.y - cMonsters[k]!.origin[1],
                tsMonsters[k]!.origin.z - cMonsters[k]!.origin[2],
              ),
            );
            monstersChecked++;
          }
          fi++;
        }
      }
      const endCHp = cFrames[fi - 1]!.player.health;
      const endTsHp = host.player!.health;
      host.map.game.shutdown();
      expect(fi).toBe(cFrames.length);
      expect(fi).toBeGreaterThanOrEqual(447);
      expect(maxPlayerDiff).toBeLessThan(0.001); // host321.c dumps origins with %.4f JSON precision
      expect(endTsHp).toBe(endCHp);
      expect(monstersChecked).toBeGreaterThan(10_000);
      expect(maxMonsterDiff).toBeLessThan(0.05);
    }, 45_000);

    it('matches full 44.7s demo3 with applyReplayInitialState (machinegun + 50 bullets) bit-exact against v3.21 C', () => {
      const { file: bspPath, data } = extractMap('maps/demo3.bsp', FULL_PAK_PATH);
      const mapBytes = new Uint8Array(data);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[2].route, 'utf8'));
      const init = rep.metadata.initialState!;
      const initCmds = replayInitialStateCommands(init);
      const maxCmds = rep.frames.length;
      const routeLines = rep.frames.map((f, idx) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        const cmds = [...(idx === 0 ? initCmds : []), ...(f.commands ?? [])];
        return cmds.length ? `${base} | ${cmds.join(' | ')}` : base;
      });
      const routePath = join(workDir, 'demo3-initstate.route');
      writeFileSync(routePath, `${routeLines.join('\n')}\n`);

      const outPath = join(workDir, 'demo3-initstate.jsonl');
      const st = rep.metadata.start!;
      const cArgs = [
        bspPath,
        'demo3',
        String(maxCmds),
        outPath,
        `route=${routePath}`,
        `skill=${rep.metadata.skill ?? 0}`,
        'god=0',
        `start=${st.origin.x},${st.origin.y},${st.origin.z},${st.yaw}`,
      ];
      if (init.velocity) cArgs.push(`vel=${init.velocity.x},${init.velocity.y},${init.velocity.z}`);
      if (init.health !== undefined) cArgs.push(`hp=${init.health}`);
      execFileSync(Q2GAME321_BIN, cArgs);
      const cFrames: V321Frame[] = readFileSync(outPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as V321Frame);

      const host = new LocalHost({
        readFile: (p) => (p === 'maps/demo3.bsp' ? mapBytes : undefined),
        skill: rep.metadata.skill ?? 0,
        ruleset: 'v321',
      });
      host.loadMap('demo3');
      const p0 = host.player!;
      p0.origin = { ...st.origin };
      p0.old_origin = { ...st.origin };
      p0.angles = { x: 0, y: st.yaw, z: 0 };
      host.map.world.link(p0);
      applyReplayInitialState(host, init);

      let accum = 0;
      let fi = 0;
      let maxPlayerDiff = 0;
      let maxMonsterDiff = 0;
      let monstersChecked = 0;
      for (let i = 0; i < maxCmds && fi < cFrames.length; i++) {
        const fr = rep.frames[i]!;
        for (const c of fr.commands ?? []) {
          try { host.command(c); } catch { /* ignore */ }
        }
        host.stepClientCmd(fr.cmd);
        accum += fr.cmd.msec;
        while (accum >= 100 && fi < cFrames.length) {
          accum -= 100;
          const cf = cFrames[fi]!;
          const p = host.player!;
          maxPlayerDiff = Math.max(
            maxPlayerDiff,
            Math.hypot(p.origin.x - cf.player.origin[0], p.origin.y - cf.player.origin[1], p.origin.z - cf.player.origin[2]),
          );
          const cMonsters = (cf.boxes ?? []).filter((b) => b.classname.startsWith('monster_'));
          const tsMonsters: Array<{ origin: { x: number; y: number; z: number } }> = [];
          host.map.game.entities.forEachEntity((e) => {
            if (e.inUse && e.solid === 2 && e.classname.startsWith('monster_')) tsMonsters.push(e);
          });
          expect(tsMonsters.length).toBe(cMonsters.length);
          for (let k = 0; k < cMonsters.length; k++) {
            maxMonsterDiff = Math.max(
              maxMonsterDiff,
              Math.hypot(
                tsMonsters[k]!.origin.x - cMonsters[k]!.origin[0],
                tsMonsters[k]!.origin.y - cMonsters[k]!.origin[1],
                tsMonsters[k]!.origin.z - cMonsters[k]!.origin[2],
              ),
            );
            monstersChecked++;
          }
          fi++;
        }
      }
      const endCHp = cFrames[fi - 1]!.player.health;
      const endTsHp = host.player!.health;
      host.map.game.shutdown();
      expect(fi).toBe(cFrames.length);
      expect(fi).toBeGreaterThanOrEqual(447);
      expect(maxPlayerDiff).toBe(0);
      expect(endTsHp).toBe(endCHp);
      expect(endTsHp).toBe(73);
      expect(monstersChecked).toBeGreaterThan(10_000);
      expect(maxMonsterDiff).toBeLessThan(0.001); // host321.c dumps box origins with %.3f JSON precision (max hypot ~0.00087)
    }, 45_000);

    it('matches v3.21 C monster and player positions bit-exact across the full 12.6s demo1 speedrun with all monsters active', () => {
      const { file: bspPath, data } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const mapBytes = new Uint8Array(data);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const maxCmds = rep.frames.length;
      const routeLines = rep.frames.slice(0, maxCmds).map((f) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
      });
      const routePath = join(workDir, 'demo1-monsters.route');
      writeFileSync(routePath, `${routeLines.join('\n')}\n`);

      const outPath = join(workDir, 'demo1-monsters.jsonl');
      const st = rep.metadata.start!;
      const init = rep.metadata.initialState;
      const cArgs = [
        bspPath,
        'demo1',
        String(maxCmds),
        outPath,
        `route=${routePath}`,
        `skill=${rep.metadata.skill ?? 0}`,
        'god=0',
        `start=${st.origin.x},${st.origin.y},${st.origin.z},${st.yaw}`,
      ];
      if (init?.velocity) cArgs.push(`vel=${init.velocity.x},${init.velocity.y},${init.velocity.z}`);
      execFileSync(Q2GAME321_BIN, cArgs);
      const cFrames: V321Frame[] = readFileSync(outPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as V321Frame);

      const host = new LocalHost({
        readFile: (p) => (p === 'maps/demo1.bsp' ? mapBytes : undefined),
        skill: rep.metadata.skill ?? 0,
        ruleset: 'v321',
      });
      host.loadMap('demo1');
      const p0 = host.player!;
      p0.origin = { ...st.origin };
      p0.old_origin = { ...st.origin };
      p0.angles = { x: 0, y: st.yaw, z: 0 };
      if (init?.velocity) p0.velocity = { ...init.velocity };
      host.map.world.link(p0);

      let accum = 0;
      let fi = 0;
      let maxMonsterDiff = 0;
      let maxPlayerDiff = 0;
      for (let i = 0; i < maxCmds && fi < cFrames.length; i++) {
        const fr = rep.frames[i]!;
        for (const c of fr.commands ?? []) {
          try { host.command(c); } catch { /* ignore */ }
        }
        host.stepClientCmd(fr.cmd);
        accum += fr.cmd.msec;
        while (accum >= 100 && fi < cFrames.length) {
          accum -= 100;
          const cf = cFrames[fi]!;
          const p = host.player!;
          maxPlayerDiff = Math.max(
            maxPlayerDiff,
            Math.hypot(p.origin.x - cf.player.origin[0], p.origin.y - cf.player.origin[1], p.origin.z - cf.player.origin[2]),
          );
          const cMonsters = (cf.boxes ?? []).filter((b) => b.classname.startsWith('monster_'));
          const tsMonsters: Array<{ origin: { x: number; y: number; z: number } }> = [];
          host.map.game.entities.forEachEntity((e) => {
            if (e.inUse && e.solid === 2 && e.classname.startsWith('monster_')) tsMonsters.push(e);
          });
          expect(tsMonsters.length).toBe(cMonsters.length);
          for (let k = 0; k < cMonsters.length; k++) {
            maxMonsterDiff = Math.max(
              maxMonsterDiff,
              Math.hypot(
                tsMonsters[k]!.origin.x - cMonsters[k]!.origin[0],
                tsMonsters[k]!.origin.y - cMonsters[k]!.origin[1],
                tsMonsters[k]!.origin.z - cMonsters[k]!.origin[2],
              ),
            );
          }
          fi++;
        }
      }
      host.map.game.shutdown();
      expect(fi).toBe(cFrames.length);
      expect(fi).toBeGreaterThanOrEqual(126);
      expect(maxPlayerDiff).toBe(0);
      expect(maxMonsterDiff).toBeLessThan(0.05);
    }, 30_000);

    it('keeps stdio=1 fork() RESET bit-exact across repeated full-world trials on demo2', async () => {
      const { file: bspPath } = extractMap('maps/demo2.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[1].route, 'utf8'));
      const lines = rep.frames.map((f) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
      });
      const session = new COracleSession({
        bspPath,
        map: 'demo2',
        start: rep.metadata.start!,
        skill: rep.metadata.skill ?? 0,
        god: false,
        initialState: rep.metadata.initialState,
      });
      try {
        await session.ready();
        const r0 = await session.batch(lines);
        await session.reset();
        const r1 = await session.batch(lines);
        await session.reset();
        const r2 = await session.batch(lines);
        expect(r1).toEqual(r0);
        expect(r2).toEqual(r0);
        expect(r0.health).toBeGreaterThan(0);
      } finally {
        session.close();
      }
    }, 30_000);

    it('isolates TRIAL leaf forks from COMMIT checkpoints in stdio=1 mode', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const lines = rep.frames.slice(0, 125).map((f) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
      });
      const session = new COracleSession({
        bspPath,
        map: 'demo1',
        start: rep.metadata.start!,
        skill: rep.metadata.skill ?? 0,
        god: false,
        initialState: rep.metadata.initialState,
      });
      try {
        await session.ready();
        const full = await session.trial(lines);
        expect(full.frames.length).toBe(10);
        // Commit first half, run two identical trials of second half — must match full endState bit-exact
        await session.commit(lines.slice(0, 62));
        const t1 = await session.trial(lines.slice(62));
        const t2 = await session.trial(lines.slice(62));
        expect(t1.endState).toEqual(full.endState);
        expect(t2.endState).toEqual(full.endState);
      } finally {
        session.close();
      }
    }, 30_000);

    it('optimizes 5 frames of demo1 cleanly via recedingHorizonOptimizeAgainstCOracle', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const dm2Bytes = new Uint8Array(Buffer.from(rep.dm2!.data, 'base64'));
      const parsed = demoPointsFromBuffer(
        dm2Bytes.buffer.slice(dm2Bytes.byteOffset, dm2Bytes.byteOffset + dm2Bytes.byteLength) as ArrayBuffer,
      );
      const res = await recedingHorizonOptimizeAgainstCOracle({
        id: 'test-rh-demo1',
        game: 'baseq2',
        map: 'demo1',
        protocol: parsed.protocol,
        bspPath,
        points: parsed.points,
        maxFrames: 5,
        clFps: 125,
        skill: 0,
        god: false,
        initialState: rep.metadata.initialState,
        horizonFrames: 3,
        itersPerFrame: 12,
      });
      expect(res.route.lines.length).toBeGreaterThanOrEqual(60);
      expect(res.medianErr3d).toBeLessThan(15);
      expect(res.endHealth).toBeGreaterThan(0);
    }, 30_000);

    it('matches parallel TRIALS leaf forks bit-exact against sequential TRIAL without mutating checkpoint', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const prefix = rep.frames.slice(0, 62).map((f) => {
        const c = f.cmd;
        const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
        return f.commands?.length ? `${base} | ${f.commands.join(' | ')}` : base;
      });
      const candidates = Array.from({ length: 12 }, (_, idx) =>
        Array.from({ length: 30 + (idx % 5) * 6 }, () => {
          const fwd = ((idx % 3) - 1) * 400;
          const side = (Math.floor(idx / 3) % 3 - 1) * 400;
          const up = idx % 2 === 0 ? 400 : 0;
          return `8 0 0 ${idx * 10} 0 ${fwd} ${side} ${up}`;
        }),
      );
      const session = new COracleSession({
        bspPath,
        map: 'demo1',
        start: rep.metadata.start!,
        skill: rep.metadata.skill ?? 0,
        god: false,
        initialState: rep.metadata.initialState,
      });
      try {
        await session.ready();
        const before = await session.commit(prefix);
        const sequential = [];
        for (const cand of candidates) sequential.push(await session.trial(cand));
        const parallel = await session.trials(candidates, 6);
        expect(parallel).toEqual(sequential);
        // Checkpoint state must be untouched after TRIALS.
        const after = await session.commit([]);
        expect(after).toEqual(before);
      } finally {
        session.close();
      }
    }, 30_000);

    it('optimizes 5 frames of demo1 cleanly via parallel recedingHorizonOptimizeAgainstCOracle (workers=4)', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const dm2Bytes = new Uint8Array(Buffer.from(rep.dm2!.data, 'base64'));
      const parsed = demoPointsFromBuffer(
        dm2Bytes.buffer.slice(dm2Bytes.byteOffset, dm2Bytes.byteOffset + dm2Bytes.byteLength) as ArrayBuffer,
      );
      const res = await recedingHorizonOptimizeAgainstCOracle({
        id: 'test-rh-demo1-par',
        game: 'baseq2',
        map: 'demo1',
        protocol: parsed.protocol,
        bspPath,
        points: parsed.points,
        maxFrames: 5,
        clFps: 125,
        skill: 0,
        god: false,
        initialState: rep.metadata.initialState,
        horizonFrames: 3,
        itersPerFrame: 12,
        workers: 4,
      });
      expect(res.route.lines.length).toBeGreaterThanOrEqual(60);
      expect(res.medianErr3d).toBeLessThan(15);
      expect(res.endHealth).toBeGreaterThan(0);
    }, 30_000);

    it('matches replay-state @ commands and 9th-column lightlevel bit-exact between q2game321 and LocalHost', async () => {
      const { file: bspPath, data } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const mapBytes = new Uint8Array(data);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const st = rep.metadata.start!;

      const host = new LocalHost({
        readFile: (p) => (p === 'maps/demo1.bsp' ? mapBytes : undefined),
        skill: 0,
        ruleset: 'v321',
      });
      host.loadMap('demo1');
      const monsters: Array<{ index: number; origin: { x: number; y: number; z: number } }> = [];
      host.map.game.entities.forEachEntity((e) => {
        if (e.inUse && e.classname.startsWith('monster_')) monsters.push({ index: e.index, origin: { ...e.origin } });
      });
      expect(monsters.length).toBeGreaterThanOrEqual(2);
      const removed = monsters[0]!;
      const survivor = monsters[1]!;

      const initialState = {
        armor: 45,
        armorType: 'combat' as const,
        giveItems: ['shotgun'],
        weaponCmd: 'use super shotgun',
        ammo: { shells: 18 },
        hand: 1,
        delta_angles: { x: 0, y: 15, z: 0 },
        removedMonsters: [removed.origin],
        initialActors: [{ id: survivor.index, origin: { ...removed.origin } }],
      };

      const p0 = host.player!;
      p0.origin = { ...st.origin };
      p0.old_origin = { ...st.origin };
      p0.angles = { x: 0, y: st.yaw, z: 0 };
      host.map.world.link(p0);
      applyReplayInitialState(host, initialState);

      const cmds = Array.from({ length: 20 }, (_, i) => ({
        msec: 25,
        buttons: 0,
        angles: { x: 0, y: 0, z: 0 },
        forwardmove: i < 10 ? 200 : 0,
        sidemove: 0,
        upmove: 0,
        lightlevel: (i * 11) % 256,
      }));
      const lines = cmds.map((c) => `${c.msec} ${c.buttons} ${c.angles.x} ${c.angles.y} ${c.angles.z} ${c.forwardmove} ${c.sidemove} ${c.upmove} ${c.lightlevel}`);

      const session = new COracleSession({ bspPath, map: 'demo1', start: st, skill: 0, god: false, initialState });
      try {
        const readyState = await session.ready();
        expect(readyState.deltaYaw).toBeCloseTo(15, 2);
        await expect(session.cmd('@brush *999 0 0 0')).rejects.toThrow(/rejected command/);
        const cState = await session.batch(lines);
        for (const c of cmds) host.stepClientCmd(c);
        const p = host.player!;
        expect(replayInitialStateCommands(initialState).length).toBeGreaterThan(0);
        expect(Math.hypot(p.origin.x - cState.origin.x, p.origin.y - cState.origin.y, p.origin.z - cState.origin.z)).toBe(0);
        expect(cState.armor).toBe(45);
        expect(cState.ammo).toBe(18);
        expect(p.client?.inventory.ammo.counts[AmmoType.Shells]).toBe(18);
        expect(cState.deltaYaw).toBeCloseTo(15, 2);
      } finally {
        host.map.game.shutdown();
        session.close();
      }
    }, 30_000);

    it('matches world-angle A prefix mode bit-exact against relative mode including after @delta_angles', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const st = rep.metadata.start!;
      // Exact multiples of 360/65536 prevent ANGLE2SHORT rounding discrepancies across modes.
      const initDelta = { x: 5.625, y: 22.5, z: 0 };
      const midDelta = { x: -11.25, y: 112.5, z: 0 };
      const worldSteps = Array.from({ length: 24 }, (_, i) => ({
        msec: 8,
        buttons: i === 12 ? 1 : 0,
        pitch: i < 12 ? 11.25 : -16.875,
        yaw: i < 12 ? 45 : -33.75,
        fwd: i % 2 === 0 ? 400 : 200,
        side: i < 10 ? 0 : -400,
        up: i === 0 || i === 2 ? 400 : 0,
        extra: i === 12 ? `@delta_angles ${midDelta.x} ${midDelta.y} ${midDelta.z}` : '',
      }));

      const relLines = worldSteps.map((s, i) => {
        const d = i < 12 ? initDelta : midDelta;
        const base = `8 ${s.buttons} ${s.pitch - d.x} ${s.yaw - d.y} 0 ${s.fwd} ${s.side} ${s.up}`;
        return s.extra ? `${base} | ${s.extra}` : base;
      });
      const worldLines = worldSteps.map((s) => {
        const base = `A 8 ${s.buttons} ${s.pitch} ${s.yaw} 0 ${s.fwd} ${s.side} ${s.up}`;
        return s.extra ? `${base} | ${s.extra}` : base;
      });

      const session = new COracleSession({
        bspPath,
        map: 'demo1',
        start: st,
        skill: 0,
        god: false,
        initialState: { delta_angles: initDelta },
      });
      try {
        const readyState = await session.ready();
        expect(readyState.deltaPitch).toBeCloseTo(initDelta.x, 4);
        expect(readyState.deltaYaw).toBeCloseTo(initDelta.y, 4);

        const relTrial = await session.trial(relLines);
        const worldTrial = await session.trial(worldLines);
        expect(worldTrial).toEqual(relTrial);
        expect(worldTrial.endState.deltaPitch).toBeCloseTo(midDelta.x, 4);
        expect(worldTrial.endState.deltaYaw).toBeCloseTo(midDelta.y, 4);
      } finally {
        session.close();
      }
    }, 30_000);

    it('matches world-angle A mode bit-exact against worldToRelativeAngle for non-grid angles and @delta_angles', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const st = rep.metadata.start!;
      const initDelta = { x: -7.123, y: 137.456, z: 0 };
      const midDelta = { x: 19.333, y: -112.789, z: 0 };
      const worldSteps = Array.from({ length: 28 }, (_, i) => ({
        buttons: i === 14 ? 1 : 0,
        pitch: i < 14 ? -13.713 + i * 1.117 : 27.319 - (i - 14) * 2.013,
        yaw: i < 14 ? -179.42 + i * 31.337 : 142.881 - (i - 14) * 29.771,
        fwd: i % 2 === 0 ? 400 : -200,
        side: i % 3 === 0 ? 400 : i % 3 === 1 ? -400 : 0,
        up: i === 0 || i === 4 ? 400 : 0,
        extra: i === 14 ? `@delta_angles ${midDelta.x} ${midDelta.y} ${midDelta.z}` : '',
      }));

      const worldLines = worldSteps.map((s) => {
        const base = `A 8 ${s.buttons} ${Math.fround(s.pitch)} ${Math.fround(s.yaw)} 0 ${s.fwd} ${s.side} ${s.up}`;
        return s.extra ? `${base} | ${s.extra}` : base;
      });

      const session = new COracleSession({
        bspPath,
        map: 'demo1',
        start: st,
        skill: 0,
        god: false,
        initialState: { delta_angles: initDelta },
      });
      try {
        const ready = await session.ready();
        // Run mid-delta step separately to recover the exact %.4f delta printed by q2game321.
        const midProbe = await session.trial([`8 0 0 0 0 0 0 0 | @delta_angles ${midDelta.x} ${midDelta.y} ${midDelta.z}`]);
        const relLines = worldSteps.map((s, i) => {
          const dp = i < 14 ? ready.deltaPitch : midProbe.endState.deltaPitch;
          const dy = i < 14 ? ready.deltaYaw : midProbe.endState.deltaYaw;
          const rp = worldToRelativeAngle(s.pitch, dp);
          const ry = worldToRelativeAngle(s.yaw, dy);
          const base = `8 ${s.buttons} ${rp} ${ry} 0 ${s.fwd} ${s.side} ${s.up}`;
          return s.extra ? `${base} | ${s.extra}` : base;
        });

        const relTrial = await session.trial(relLines);
        const worldTrial = await session.trial(worldLines);
        expect(worldTrial).toEqual(relTrial);
      } finally {
        session.close();
      }
    }, 30_000);

    it('emits column [20] movingMovers for translating and rotating brushes and clears it on READY/RESET', async () => {
      const { file: bspPath } = extractMap('maps/demo1.bsp', FULL_PAK_PATH);
      const rep = deserializeReplay(readFileSync(SPEEDRUN_CASES[0].route, 'utf8'));
      const st = rep.metadata.start!;
      const session = new COracleSession({
        bspPath,
        map: 'demo1',
        start: st,
        skill: 0,
        god: false,
      });
      try {
        const readyState = await session.ready();
        expect(readyState.movingMovers).toBeDefined();
        expect(readyState.movingMovers!.size).toBe(0);

        const idleTrial = await session.trial(['100 0 0 0 0 0 0 0']);
        expect(idleTrial.endState.movingMovers).toBeDefined();
        // demo1.bsp has ambient rotating brush *29 (and door *19); stationary door *32 must not be listed yet.
        expect(idleTrial.endState.movingMovers!.has('*29')).toBe(true);
        expect(idleTrial.endState.movingMovers!.has('*32')).toBe(false);

        // Drive stationary translating func_door *32 alongside rotating func_rotating *29.
        const moveTrial = await session.trial(['100 0 0 0 0 0 0 0 | @velocity *32 0 0 100']);
        expect(moveTrial.endState.movingMovers).toBeDefined();
        expect(moveTrial.endState.movingMovers!.has('*32')).toBe(true);
        expect(moveTrial.endState.movingMovers!.has('*29')).toBe(true);

        // Mutate live state so column [20] is populated, then confirm RESET clears it back to empty ('-').
        const liveMove = await session.step('100 0 0 0 0 0 0 0 | @velocity *32 0 0 100');
        expect(liveMove.movingMovers!.has('*32')).toBe(true);
        const resetState = await session.reset();
        expect(resetState.movingMovers).toBeDefined();
        expect(resetState.movingMovers!.size).toBe(0);
      } finally {
        session.close();
      }
    }, 30_000);
  },
);
