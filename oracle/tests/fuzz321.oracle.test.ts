/**
 * The game fuzzer against id's ORIGINAL Quake II v3.21 game (oracle/v321, q2game321): the same seeded
 * random inputs as fuzz.ts (made by playing the TS game, so they walk over items, jump, shoot and
 * take console commands), replayed through the 3.21 game at its 10 Hz server frame and through the TS
 * game with `ruleset: 'v321'`, compared every server frame on what host321.c dumps: the player's
 * origin, velocity, angles, health, pm_flags, pm_time, waterlevel and ground, and every mover's origin.
 *
 * Slice 1: no monsters, player in god mode (no deaths), no `!hurt` host commands (host321.c has none).
 * Env: FUZZ321_CASES (default 3), FUZZ321_SEED (default 15000), FUZZ321_TICKS (default 800),
 *      FUZZ321_MAPS (comma list, default demo1,rand), FUZZ321_STRICT=1 to fail on any difference.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalHost } from '@quake2ts/server';
import { generateCase } from './fuzz';
import { arenaBsp, arenaFile, isArena } from './arena';
import { BUILD_DIR, FULL_PAK_PATH, extractMap } from './oracle';
import { withoutMonsters } from './rgame';
import { routeCommand, routeCommands } from './route';

const BIN = process.env.Q2GAME321_BIN ?? resolve(__dirname, '../build/q2game321');
const CASES = Number(process.env.FUZZ321_CASES ?? 3);
const SEED = Number(process.env.FUZZ321_SEED ?? 15000);
const TICKS = Number(process.env.FUZZ321_TICKS ?? 800);
const MAPS = (process.env.FUZZ321_MAPS ?? 'demo1,rand').split(',');
const MONSTERS = process.env.FUZZ321_MONSTERS === '1';
const OUT = process.env.FUZZ321_OUT ?? join(BUILD_DIR, 'fuzz321');

interface CFrame {
  frame: number;
  player: { origin: number[]; velocity: number[]; angles: number[]; health: number; pm_flags: number; pm_time: number; waterlevel: number; ground: number };
  movers: { model: string; origin: number[] }[];
  boxes?: { classname: string; origin: number[] }[];
}

/** The difference between two angles in degrees, wrapped. The C dump holds the view pitch; the entity's pitch is a third of it. */
const angleDiff = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

/** The first box-solid entity (a barrel) the C game has where the TS game has none, or null. */
function boxMismatch(host: LocalHost, boxes: { classname: string; origin: number[] }[]): string | null {
  const ts: { classname: string; origin: { x: number; y: number; z: number } }[] = [];
  host.map.game.entities.forEachEntity((e) => {
    if (e.inUse && e !== host.player && e.solid === 2 && e.classname) ts.push({ classname: e.classname, origin: e.origin });
  });
  for (const b of boxes) {
    if (b.classname !== 'misc_explobox' && b.classname !== 'misc_insane' && !b.classname.startsWith('monster_')) continue; // (projectiles live a frame or two apart in the two games)
    const near = ts
      .filter((e) => e.classname === b.classname)
      .map((e) => Math.hypot(e.origin.x - b.origin[0]!, e.origin.y - b.origin[1]!, e.origin.z - b.origin[2]!))
      .sort((x, y) => x - y)[0];
    if (near === undefined || near > 0.05) return `${b.classname} at ${b.origin.join(',')} in C, nearest in TS ${near === undefined ? 'none' : near.toFixed(3) + ' away'}`;
  }
  return null;
}

describe.skipIf(!existsSync(BIN) || !existsSync(FULL_PAK_PATH))('fuzz vs Quake II v3.21 (q2game321)', () => {
  it('replays seeded random play and reports every difference', () => {
    mkdirSync(OUT, { recursive: true });
    const rows: string[] = [];
    for (let k = 0; k < CASES; k++) {
      const seed = SEED + k;
      const fc = generateCase(seed, { maps: MAPS, ticks: TICKS });
      // the commands the 3.21 host knows: client commands, not the host's own
      const lines = fc.lines.map((l) => l.split('|').filter((p, i) => i === 0 || !p.trim().startsWith('!')).join('|').trimEnd());
      const route = join(OUT, `s${seed}.txt`);
      writeFileSync(route, lines.join('\n') + '\n');
      const mapBytes = isArena(fc.map) ? arenaBsp(fc.map) : new Uint8Array(extractMap(`maps/${fc.map}.bsp`, FULL_PAK_PATH).data);
      const host = new LocalHost({
        readFile: (p) => (p === `maps/${fc.map}.bsp` ? mapBytes : undefined),
        seed: 5489,
        ruleset: 'v321',
        entityString: MONSTERS ? (raw) => raw : withoutMonsters,
      });
      host.loadMap(fc.map);
      // an explicit start for both games: LocalHost runs settle frames at load that the C host does not
      const settled = host.player!;
      const start = fc.start ?? `${settled.origin.x},${settled.origin.y},${settled.origin.z},${settled.angles.y}`;
      {
        // as v321.oracle.test.ts places the player (the C host moves its info_player_start to the same point)
        const [x, y, z, yaw] = start.split(',').map(Number) as [number, number, number, number];
        const p0 = host.player!;
        p0.origin = { x, y, z };
        p0.old_origin = { x, y, z };
        p0.angles = { x: 0, y: yaw, z: 0 };
        host.map.world.link(p0);
      }
      host.player!.flags |= 0x10; // FL_GODMODE
      // the brush entities by their model ("*12"), as the C dump names its movers
      const movers = new Map<string, { origin: { x: number; y: number; z: number } }>();
      host.map.game.entities.forEachEntity((e) => {
        if (typeof e.model === 'string' && e.model.startsWith('*')) movers.set(e.model, e);
      });

      const bsp = isArena(fc.map) ? arenaFile(fc.map) : extractMap(`maps/${fc.map}.bsp`, FULL_PAK_PATH).file;
      const out = join(OUT, `s${seed}.jsonl`);
      execFileSync(BIN, [bsp, fc.map, String(lines.length), out, `route=${route}`, 'god=1', ...(MONSTERS ? [] : ['nomonsters=1']), `start=${start}`]);
      const cFrames = readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as CFrame);
      // Once the level exit starts the intermission, both games stop running ClientEndServerFrame (which sets the
      // entity's angles), so the view compared from then on is the client's own (ps.viewangles in the C dump). The C
      // host stops a frame or so later, when the game asks for the next map; frames past that are not differences.
      let exiting = false;
      const view = (p: NonNullable<LocalHost['player']>) =>
        exiting && p.client?.v_angle ? p.client.v_angle : { x: p.angles.x * 3, y: p.angles.y };
      let accum = 0;
      let fi = 0;
      const first: string[] = [];
      const note = (frame: number, what: string) => first.length < 3 && first.push(`frame ${frame}: ${what}`);
      for (let t = 0; t < lines.length; t++) {
        for (const c of routeCommands(lines[t]!)) {
          if (c.startsWith('!')) continue;
          try { host.command(c); } catch { /* the C game ignores what it does not know */ }
        }
        const cmd = routeCommand(lines[t]!, t);
        host.stepClientCmd(cmd);
        exiting ||= !!(host.map.game.entities.level as { intermissiontime?: number }).intermissiontime;
        accum += cmd.msec;
        while (accum >= 100) {
          accum -= 100;
          const cf = cFrames[fi];
          if (!cf) { if (!exiting) note(fi, 'C has no frame'); fi++; continue; }
          const p = host.player!;
          const d3 = (a: { x: number; y: number; z: number }, b: number[]) => Math.hypot(a.x - b[0]!, a.y - b[1]!, a.z - b[2]!);
          if (d3(p.origin, cf.player.origin) > 0.01) note(fi, `origin TS ${p.origin.x.toFixed(2)},${p.origin.y.toFixed(2)},${p.origin.z.toFixed(2)} C ${cf.player.origin.join(',')}`);
          else if (d3(p.velocity, cf.player.velocity) > 0.25) note(fi, `velocity off by ${d3(p.velocity, cf.player.velocity).toFixed(2)}`);
          else if ((p.client?.pm_flags ?? 0) !== cf.player.pm_flags) note(fi, `pm_flags TS ${p.client?.pm_flags} C ${cf.player.pm_flags}`);
          else if ((p.client?.pm_time ?? 0) !== cf.player.pm_time) note(fi, `pm_time TS ${p.client?.pm_time} C ${cf.player.pm_time}`);
          else if (p.waterlevel !== cf.player.waterlevel) note(fi, `waterlevel TS ${p.waterlevel} C ${cf.player.waterlevel}`);
          else if ((p.groundentity ? 1 : 0) !== cf.player.ground) note(fi, `ground TS ${p.groundentity ? 1 : 0} C ${cf.player.ground}`);
          else if (p.health !== cf.player.health) note(fi, `health TS ${p.health} C ${cf.player.health}`);
          else if (angleDiff(view(p).x, cf.player.angles[0]!) > 0.2 || angleDiff(view(p).y, cf.player.angles[1]!) > 0.05) note(fi, `angles TS ${view(p).x.toFixed(2)},${view(p).y.toFixed(2)} C ${cf.player.angles[0]},${cf.player.angles[1]}`);
          else if (boxMismatch(host, cf.boxes ?? [])) note(fi, boxMismatch(host, cf.boxes ?? [])!);
          else {
            // every brush model the C game moves (doors, lifts, plats, rotating and conveyor brushes)
            for (const m of cf.movers) {
              const ts = movers.get(m.model);
              if (ts && Math.hypot(ts.origin.x - m.origin[0]!, ts.origin.y - m.origin[1]!, ts.origin.z - m.origin[2]!) > 0.05) {
                note(fi, `mover ${m.model} TS ${ts.origin.x.toFixed(2)},${ts.origin.y.toFixed(2)},${ts.origin.z.toFixed(2)} C ${m.origin.join(',')}`);
                break;
              }
            }
          }
          fi++;
        }
      }
      host.map.game.shutdown();
      rows.push(`seed ${seed} ${fc.map} start=${start} ${lines.length} cmds: ${first.length ? first.join('; ') : 'no difference'}`);
    }
    writeFileSync(join(OUT, 'summary.txt'), rows.join('\n') + '\n');
    console.log(rows.join('\n'));
    if (process.env.FUZZ321_STRICT) expect(rows.filter((r) => !r.endsWith('no difference'))).toEqual([]);
  }, 600_000);
});
