/**
 * Tick-by-tick comparison of a rerelease run and a TS run (oracle/tests/rgame.ts): every edict's
 * state, the player's state, the game's own fields (health, movement, inventory) and everything
 * the game sent (effects, sounds). Shared by the lockstep gates and the fuzzer.
 */
import type { Edict, EdictState, GameEvent, Run } from './rgame';

/** One difference: the first tick it shows, a key naming the kind (edict class and field), and a row to print. */
export interface Difference {
  tick: number;
  key: string;
  row: string;
}

export interface CompareOptions {
  /** Also compare the game's own fields (Edict.g: health, inventory...). The fuzzer does; the older gates did not. */
  game?: boolean;
  /** Also compare what the game sent each tick (effects and sounds; prints are left out, see eventsOf). */
  events?: boolean;
  /** Stop after this many differences (default 30). */
  limit?: number;
  /** Report each key once, at its first tick (default true). */
  firstOnly?: boolean;
}

const TOLERANCE = 1 / 128;
/**
 * FUZZ_TIGHT=1 compares positions, angles and velocities exactly (as float32) instead of 1/128:
 * the tolerance hides 1 to 2 ulp differences that later become branch flips (a flyer's velocity exactly 0 or not,
 * an aim 0.009 off). Use it to find the first inexact float of a drift; the C's %.9g text is rounded to float32 first. ideal_yaw too; other scalars stay at 1/128.
 */
const TIGHT = !!process.env.FUZZ_TIGHT;
const near = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((x, i) => (TIGHT ? Math.fround(x) === Math.fround(b[i]!) : Math.abs(x - b[i]!) <= TOLERANCE));

/** The edict state both sides dump, as "field C=… TS=…" rows. */
export function edictDifferences(c: Edict, t: Edict): string[] {
  const out: string[] = [];
  const check = (field: string, a: unknown, b: unknown, same: boolean) => {
    if (!same) out.push(`${field} C=${JSON.stringify(a)} TS=${JSON.stringify(b)}`);
  };
  check('classname', c.classname, t.classname, c.classname === t.classname);
  check('origin', c.origin, t.origin, near(c.origin, t.origin));
  check('angles', c.angles, t.angles, near(c.angles, t.angles));
  check('models', c.modelNames, t.modelNames, JSON.stringify(c.modelNames) === JSON.stringify(t.modelNames));
  check('frame', c.frame, t.frame, c.frame === t.frame);
  check('skin', c.skin, t.skin, c.skin === t.skin);
  check('solid', c.solid, t.solid, c.solid === t.solid);
  check('svflags', c.svflags, t.svflags, c.svflags === t.svflags);
  check('mins', c.mins, t.mins, near(c.mins, t.mins));
  check('maxs', c.maxs, t.maxs, near(c.maxs, t.maxs));
  return out;
}

/** multicast_t by name: the TS enum numbers PVS and PHS the other way round from game.h. */
const C_MULTICAST = ['all', 'phs', 'pvs'];
const TS_MULTICAST = ['all', 'pvs', 'phs'];

/**
 * The events compared, normalised: messages and sounds. Prints are left out: the rerelease prints
 * through localisation keys (Loc_Print "$g_…") where the TS game prints English.
 */
function eventsOf(ev: GameEvent[] | undefined, side: 'c' | 'ts'): GameEvent[] {
  return (ev ?? [])
    .filter((e) => e[0] === 'mc' || e[0] === 'uc' || e[0] === 'snd' || e[0] === 'psnd' || e[0] === 'lsnd')
    // the port prints an obituary as a broadcast svc_print (the rerelease localises it: a "loc" event, left out)
    .filter((e) => !(e[0] === 'mc' && (e[3] as unknown[])?.[0] === 10))
    .map((e) => (e[0] === 'mc' ? ['mc', (side === 'c' ? C_MULTICAST : TS_MULTICAST)[e[1] as number] ?? e[1], e[2], e[3]] : e));
}

/** Two event values equal: numbers to the tolerance (a WriteDir is a direction), the rest exactly. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= TOLERANCE;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  return a === b;
}

/** A short name for an event, for its difference key: "mc temp_entity 1" (TE_BLOOD), "snd weapons/blastf1a.wav". */
function eventName(e: GameEvent | undefined): string {
  if (!e) return 'none';
  if (e[0] === 'mc' || e[0] === 'uc') {
    const w = e[3] as unknown[];
    return `${e[0]} svc${w[0]}${w[0] === 3 ? ` te${w[1]}` : ''}`;
  }
  return `${e[0]} ${e[3]}`;
}

/**
 * An edict's game state (rgame.ts EdictState), field by field, through `check` (which names the
 * difference after the edict's class). The think function itself is not compared, only that there is
 * one and when it runs; the timestamps are whole milliseconds, so they match exactly.
 */
function stateDifferences(a: EdictState, b: EdictState, check: (field: string, x: unknown, y: unknown, same: boolean) => void): void {
  // a client's think is the port's own (player_think places its noise; the rerelease has none)
  for (const k of ['enemy', 'oldenemy', 'goal', 'movetarget', 'owner', 'activator', ...(a.client ? [] : (['nextthink', 'think'] as const)), 'count', 'dmg', 'spawnflags', 'mass', 'painDebounce', 'airFinished', 'targetname', 'target', 'killtarget', 'message', 'moverState'] as const) {
    if (a[k] !== undefined || b[k] !== undefined) check(`s.${k}`, a[k], b[k], a[k] === b[k]);
  }
  for (const k of ['gravity', 'speed', 'wait', 'delay'] as const) check(`s.${k}`, a[k], b[k], Math.abs(a[k] - b[k]) <= TOLERANCE);
  if (a.aiflags !== undefined || b.aiflags !== undefined) check('s.aiflags', a.aiflags, b.aiflags, a.aiflags === b.aiflags);
  if (a.powerArmor || b.powerArmor) check('s.powerArmor', a.powerArmor, b.powerArmor, JSON.stringify(a.powerArmor) === JSON.stringify(b.powerArmor));
  if (a.mi && b.mi) {
    // the port numbers the attack states from AS_STRAIGHT (0), the rerelease from AS_NONE (0): both read as straight at spawn
    const cs = Math.max(0, a.mi.attack_state - 1);
    check('s.mi.attack_state', a.mi.attack_state, b.mi.attack_state, cs === b.mi.attack_state);
    for (const k of ['attack_finished', 'pausetime', 'search_time', 'trail_time', 'idle_time', 'melee_debounce', 'random_change', 'bad_move'] as const) check(`s.mi.${k}`, a.mi[k], b.mi[k], a.mi[k] === b.mi[k]);
    check('s.mi.last_sighting', a.mi.last_sighting, b.mi.last_sighting, near(a.mi.last_sighting, b.mi.last_sighting));
    check('s.mi.ideal_yaw', a.mi.ideal_yaw, b.mi.ideal_yaw, TIGHT ? Math.fround(a.mi.ideal_yaw) === Math.fround(b.mi.ideal_yaw) : Math.abs(a.mi.ideal_yaw - b.mi.ideal_yaw) <= TOLERANCE);
  }
  if (a.client && b.client) {
    for (const k of Object.keys(a.client) as (keyof NonNullable<EdictState['client']>)[]) {
      check(`s.client.${k}`, a.client[k], b.client[k], Math.abs(a.client[k] - b.client[k]) <= (k === 'killerYaw' ? TOLERANCE : 0));
    }
  }
}

/** Every difference between two runs, at most `limit`, each key once unless firstOnly is false. */
/** Bit 31 as the port's signed int and the host's unsigned print are the same; higher bits stay. */
const unsigned32 = (v: number) => (v < 0 ? v + 2 ** 32 : v);

export function compareRuns(c: Run, ts: Run, opts: CompareOptions = {}): Difference[] {
  const limit = opts.limit ?? 30;
  const firstOnly = opts.firstOnly ?? true;
  const out: Difference[] = [];
  const seen = new Set<string>();
  const add = (tick: number, key: string, row: string) => {
    if (out.length >= limit || (firstOnly && seen.has(key))) return;
    seen.add(key);
    out.push({ tick, key, row: `tick ${tick} ${row}` });
  };
  if (c.ticks.length !== ts.ticks.length) add(Math.min(c.ticks.length, ts.ticks.length), 'ticks', `ran C=${c.ticks.length} TS=${ts.ticks.length} ticks (one side left the level)`);
  const n = Math.min(c.ticks.length, ts.ticks.length);
  for (let t = 0; t < n && out.length < limit; t++) {
    const ct = c.ticks[t]!;
    const tt = ts.ticks[t]!;
    if (ct.rng !== tt.rng) add(t, 'rng', `random draws C=${ct.rng} TS=${tt.rng}`);
    const cm = new Map(ct.e.map((e) => [e.n, e]));
    const tm = new Map(tt.e.map((e) => [e.n, e]));
    for (const num of [...new Set([...cm.keys(), ...tm.keys()])].sort((x, y) => x - y)) {
      const a = cm.get(num);
      const b = tm.get(num);
      if (!a || !b) {
        const cls = a ? a.classname : b!.classname;
        add(t, `only.${cls}`, `${num}: only in ${a ? 'C' : 'TS'} (${cls})`);
        continue;
      }
      const check = (field: string, x: unknown, y: unknown, same: boolean) => {
        if (!same) add(t, `${a.classname}.${field}`, `${num} ${a.classname}: ${field} C=${JSON.stringify(x)} TS=${JSON.stringify(y)}`);
      };
      for (const d of edictDifferences(a, b)) add(t, `${a.classname}.${d.split(' ')[0]}`, `${num} ${a.classname}: ${d}`);
      check('model indexes', a.model, b.model, JSON.stringify(a.model) === JSON.stringify(b.model));
      check('old_origin', a.old_origin, b.old_origin, near(a.old_origin ?? [], b.old_origin ?? []));
      // effects holds bit 31 (EF_TRACKERTRAIL): the host prints it unsigned, the port holds a signed int
      for (const k of ['effects', 'renderfx', 'sound', 'event', 'clipmask'] as const) check(k, a[k], b[k], k === 'effects' ? unsigned32(a[k] ?? 0) === unsigned32(b[k] ?? 0) : a[k] === b[k]);
      // alpha and scale are floats: the host prints nine digits, the port holds a double
      for (const k of ['alpha', 'scale'] as const) check(k, a[k], b[k], Math.fround(a[k] ?? 0) === Math.fround(b[k] ?? 0));
      if (a.ps) {
        const cp = a.ps;
        const tp = b.ps!;
        for (const k of ['velocity', 'delta', 'viewangles', 'viewoffset', 'kick', 'gunangles', 'gunoffset', 'blend', 'damage_blend'] as const) {
          check(`ps.${k}`, cp[k], tp[k], near(cp[k] ?? [], tp[k] ?? []));
        }
        for (const k of ['pm_type', 'pm_flags', 'pm_time', 'viewheight', 'gunindex', 'gunframe', 'gunskin', 'gunrate', 'fov', 'rdflags'] as const) {
          check(`ps.${k}`, cp[k], tp[k], cp[k] === tp[k]);
        }
        const cs = cp.stats ?? [];
        const tsStats = tp.stats ?? [];
        for (let i = 0; i < Math.max(cs.length, tsStats.length); i++) {
          check(`ps.stats[${i}]`, cs[i] ?? 0, tsStats[i] ?? 0, (cs[i] ?? 0) === (tsStats[i] ?? 0));
        }
      }
      if (opts.game && a.g && b.g) {
        const ga = a.g;
        const gb = b.g;
        for (const k of ['health', 'max_health', 'deadflag', 'takedamage', 'movetype', 'ground', 'waterlevel', 'watertype'] as const) {
          check(`g.${k}`, ga[k], gb[k], ga[k] === gb[k]);
        }
        // the low 32 flags: the port's flags are a 32-bit number in bit operations, so FL_TRAP (bit 32,
        // read only by bots and Rogue's weapons) and FL_TRAP_LASER_FIELD have no place in it
        check('g.flags', ga.flags, gb.flags, ga.flags % 2 ** 32 === gb.flags % 2 ** 32);
        for (const k of ['velocity', 'avelocity'] as const) check(`g.${k}`, ga[k], gb[k], near(ga[k], gb[k]));
        if (ga.weapon !== undefined) check('g.weapon', ga.weapon, gb.weapon, ga.weapon === gb.weapon);
        if (ga.s && gb.s) stateDifferences(ga.s, gb.s, check);
        if (ga.inv) {
          for (const item of new Set([...Object.keys(ga.inv), ...Object.keys(gb.inv ?? {})])) {
            const x = ga.inv[item] ?? 0;
            const y = gb.inv?.[item] ?? 0;
            check(`g.inv.${item}`, x, y, x === y);
          }
        }
      }
    }
    if (opts.game && ct.lv && tt.lv) {
      for (const k of Object.keys(ct.lv) as (keyof typeof ct.lv)[]) {
        if (ct.lv[k] !== tt.lv[k]) add(t, `level.${k}`, `level.${k} C=${JSON.stringify(ct.lv[k])} TS=${JSON.stringify(tt.lv[k])}`);
      }
    }
    for (const e of tt.ev ?? []) {
      if (e[0] === 'unsupported') add(t, `unsupported.${e[1]}`, `the TS game has no ${e[1]} (for ${JSON.stringify(e[3])})`);
    }
    if (opts.events) {
      const ce = eventsOf(ct.ev, 'c');
      const te = eventsOf(tt.ev, 'ts');
      // matched in order, each side's next unmatched event of the same name (a sound one tick
      // apart from the other side's shows as two differences, not a shifted list)
      const used = new Set<number>();
      for (const e of ce) {
        const name = eventName(e);
        const j = te.findIndex((x, i) => !used.has(i) && eventName(x) === name);
        if (j < 0) {
          add(t, `event.missing.${name}`, `event ${name} only in C: ${JSON.stringify(e)}`);
          continue;
        }
        used.add(j);
        if (!sameValue(e, te[j])) add(t, `event.${name}`, `event ${name}: C=${JSON.stringify(e)} TS=${JSON.stringify(te[j])}`);
      }
      te.forEach((e, i) => {
        if (!used.has(i)) add(t, `event.extra.${eventName(e)}`, `event ${eventName(e)} only in TS: ${JSON.stringify(e)}`);
      });
    }
  }
  return out;
}
