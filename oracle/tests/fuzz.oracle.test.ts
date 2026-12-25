/**
 * The game fuzzer's gates (oracle/tests/fuzz.ts): the TS game against id's rerelease game, and
 * /play's effects against id's client, on seeded random play.
 *
 * 1. Repros: every shrunk case in fuzz-cases/ (one per bug the fuzzer found and was fixed) no longer
 *    shows the difference it was saved for (its `# key` line). A monster's arena case (`arena-<monster>`,
 *    a room built for it, see arena.ts) has `# key *`: it shows no difference but its `# allow` keys.
 * 2. The corpus: fuzz-corpus/ holds cases made once from fixed seeds (the inputs are made by playing
 *    the TS game, so a fix to the game would change freshly made ones). Each is replayed through both
 *    games and may show only the differences fuzz-baseline.json lists for it: a new kind of difference
 *    fails, and one that has gone (a fix) asks for the baseline to be cut. `FUZZ_UPDATE=1` rewrites
 *    the baseline (and `FUZZ_UPDATE=corpus` remakes the corpus first); say why in the commit.
 *    The corpus has two kinds: `seed-N` plays the demo maps, `rand-N` plays a random map made from its seed
 *    (arena.ts randomMapEntities: the map is fuzzed too, with random items, barrels, monsters and spawn keys).
 * 3. Fresh cases (`FUZZ_CASES=n`, from `FUZZ_SEED`, default the date): made and replayed now, each
 *    difference shrunk to a repro in oracle/build/fuzz/repros/ with a summary in summary.md. It reports
 *    and does not fail unless `FUZZ_STRICT=1`: until the port matches, every case differs somewhere.
 *    The nightly workflow (fuzz.yml) runs it and keeps the repros.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';
import { hasSoftRenderOracle } from './render-check';
import { caseText, FUZZ_DIR, FUZZ_MAPS, generateCase, readCase, runCase, shrinkCase, type FuzzCase } from './fuzz';
import type { Difference } from './compare';

const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');
const fullPak = existsSync(FULL_PAK_PATH);
const CASES_DIR = join(__dirname, 'fuzz-cases');
const CORPUS_DIR = join(__dirname, 'fuzz-corpus');
const BASELINE = join(__dirname, 'fuzz-baseline.json');

/** The corpus: this many cases of this many ticks, from seeds 1, 2, ... on all three demo maps. */
const CORPUS_CASES = 12;
const CORPUS_TICKS = 600;
/** And this many on random maps (named rand-1...), made from the seeds 101, 102, ... */
const RAND_CASES = 8;
const makeCorpus = (kind: 'seed' | 'rand') => {
  for (let n = 1; n <= (kind === 'seed' ? CORPUS_CASES : RAND_CASES); n++) {
    const fc = kind === 'seed' ? generateCase(n, { ticks: CORPUS_TICKS, commands: true }) : generateCase(100 + n, { ticks: CORPUS_TICKS, commands: true, maps: ['rand'] });
    writeFileSync(join(CORPUS_DIR, `${kind}-${n}.txt`), caseText(fc));
  }
};

const everything = { game: true, events: true, display: true, scene: true, render: !process.env.FUZZ_NO_RENDER, limit: 100_000, firstOnly: true };

describe.skipIf(!existsSync(bin))('the game fuzzer', () => {
  const repros = existsSync(CASES_DIR) ? readdirSync(CASES_DIR).filter((f) => f.endsWith('.txt') && (!process.env.FUZZ_ONLY || process.env.FUZZ_ONLY.split(',').includes(f.replace(/\.txt$/, '')))).sort() : [];
  for (const file of repros) {
    it(`no longer shows the difference repro ${file} was saved for`, (ctx) => {
      const path = join(CASES_DIR, file);
      const lines = readFileSync(path, 'utf8').split('\n');
      const key = lines.find((l) => l.startsWith('# key '))?.slice('# key '.length);
      expect(key, `${file} has no "# key" line`).toBeTruthy();
      const isRender = key!.startsWith('render.');
      if (isRender && !hasSoftRenderOracle()) {
        if (process.env.CI) {
          expect(hasSoftRenderOracle(), 'render repro requires q2ref-soft and full demo pak').toBe(true);
        }
        ctx.skip();
      }
      // `# key *` (a monster's arena case): no difference at all, but those `# allow` names
      const allow = lines.find((l) => l.startsWith('# allow '))?.slice('# allow '.length).split(' ') ?? [];
      const fc = readCase(path);
      const shown = runCase(fc, `repro-${file.replace(/\.txt$/, '')}`, { ...everything, render: isRender }).differences.filter((d) =>
        key === '*' ? !allow.includes(d.key) : d.key === key || (isRender && d.key === 'render.soft.threw'),
      );
      expect(shown.map((d) => d.row)).toEqual([]);
    }, 300_000);
  }

  it.skipIf(!fullPak)(`replays the ${CORPUS_CASES + RAND_CASES}-case corpus with no difference the baseline does not list`, () => {
    if (process.env.FUZZ_UPDATE === 'corpus') {
      rmSync(CORPUS_DIR, { recursive: true, force: true });
      mkdirSync(CORPUS_DIR, { recursive: true });
      makeCorpus('seed');
      makeCorpus('rand');
    } else if (process.env.FUZZ_UPDATE === 'rand') {
      // only the random-map cases (the demo-map ones stay as they were made)
      for (const f of readdirSync(CORPUS_DIR)) if (f.startsWith('rand-')) rmSync(join(CORPUS_DIR, f));
      makeCorpus('rand');
    }
    const baseline: Record<string, string[]> = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
    const files = readdirSync(CORPUS_DIR).filter((f) => f.endsWith('.txt') && (!process.env.FUZZ_ONLY || process.env.FUZZ_ONLY.split(',').includes(f.replace(/\.txt$/, '')))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const found: Record<string, string[]> = {};
    const fresh: string[] = [];
    const gone: string[] = [];
    for (const file of files) {
      const name = file.replace(/\.txt$/, '');
      const diffs = runCase(readCase(join(CORPUS_DIR, file)), `corpus-${name}`, everything).differences;
      const keys = [...new Set(diffs.map((d) => d.key))].sort();
      found[name] = keys;
      const known = new Set(baseline[name] ?? []);
      for (const d of diffs) if (!known.has(d.key)) fresh.push(`${name}: ${d.row}`);
      for (const k of known) if (!keys.includes(k)) gone.push(`${name}: ${k}`);
    }
    if (process.env.FUZZ_UPDATE) {
      // with FUZZ_ONLY only those cases were replayed: keep the rest of the baseline
      writeFileSync(BASELINE, `${JSON.stringify(process.env.FUZZ_ONLY ? { ...baseline, ...found } : found, null, 1)}\n`);
      return;
    }
    if (gone.length) {
      console.warn(`These differences have gone (a fix): rerun with FUZZ_UPDATE=1 to cut them from the baseline.\n${gone.join('\n')}`);
    }
    expect(fresh, 'differences the baseline does not list (a regression, or a new kind of difference)').toEqual([]);
  }, 1_800_000);

  const freshCases = Number(process.env.FUZZ_CASES ?? 0);
  it.skipIf(!freshCases)(`plays ${freshCases} fresh cases and shrinks each difference to a repro`, () => {
    const base = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : Math.floor(Date.now() / 86_400_000) * 1000;
    const ticks = Number(process.env.FUZZ_TICKS || 1200);
    const shrinkBudget = Number(process.env.FUZZ_SHRINK || 40);
    const sweepDir = process.env.FUZZ_OUT ? process.env.FUZZ_OUT : FUZZ_DIR;
    mkdirSync(sweepDir, { recursive: true });
    const out = join(sweepDir, 'repros');
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const byKey = new Map<string, { count: number; first: Difference; seed: number }>();
    // every kind with all the seeds and ticks it showed in, for oracle/scripts/fuzz-sweep.mjs to group
    const sweep: Record<string, { seed: number; tick: number; row: string }[]> = {};
    const cases: FuzzCase[] = [];
    for (let i = 0; i < freshCases; i++) {
      const seed = base + i;
      // the demo maps and random ones, about as often as each other
      const fc = generateCase(seed, { ticks, commands: true, demo: !!process.env.FUZZ_DEMO, maps: process.env.FUZZ_RAND_ONLY ? ['rand'] : [...FUZZ_MAPS, ...FUZZ_MAPS.map(() => 'rand')] });
      cases.push(fc);
      for (const d of runCase(fc, `fresh-${seed}`, everything).differences) {
        (sweep[d.key] ??= []).push({ seed, tick: d.tick, row: d.row.slice(0, 400) });
        const k = byKey.get(d.key);
        if (k) k.count++;
        else byKey.set(d.key, { count: 1, first: d, seed });
      }
    }
    // shrink the root of each case: its earliest difference, once per key
    const shrunk = new Set<string>();
    for (const fc of shrinkBudget > 0 ? cases : []) {
      const first = runCase(fc, `fresh-${fc.seed}`, everything).differences[0];
      if (!first || shrunk.has(first.key)) continue;
      shrunk.add(first.key);
      const small = shrinkCase(fc, first.key, shrinkBudget);
      const rows = runCase(small, `fresh-${fc.seed}`, everything).differences.filter((d) => d.key === first.key).map((d) => d.row);
      const slug = first.key.replace(/[^\w.-]+/g, '_').slice(0, 80);
      writeFileSync(join(out, `${slug}.txt`), caseText(small, [`key ${first.key}`, ...rows]));
    }
    const summary = [
      `# Game fuzzer: ${freshCases} cases of up to ${ticks} ticks from seed ${base}`,
      '',
      `${byKey.size} kinds of difference; ${shrunk.size} shrunk to repros (the earliest difference of each case, in the`,
      'fuzz-repros artifact). A repro is a route file: once its bug is fixed, copy it into `oracle/tests/fuzz-cases/`, where',
      'the gate holds it to its `# key` line from then on.',
      '',
      '| difference | cases | first seen |',
      '|---|---|---|',
      ...[...byKey.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .map(([key, v]) => `| \`${key}\` | ${v.count} | seed ${v.seed}: ${v.first.row.replace(/\|/g, '\\|').slice(0, 200)} |`),
    ].join('\n');
    writeFileSync(join(sweepDir, 'summary.md'), `${summary}\n`);
    writeFileSync(join(sweepDir, 'sweep.json'), JSON.stringify(sweep));
    console.log(summary);
    if (process.env.FUZZ_STRICT) expect([...byKey.keys()]).toEqual([]);
  }, 7_200_000);
});
