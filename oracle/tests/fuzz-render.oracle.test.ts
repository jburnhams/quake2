/**
 * Differential fuzzing gates for the pure-TS `ref_soft` software renderer against C `q2ref-soft`.
 *
 * 1. Repros (`oracle/tests/fuzz-render-cases/*.json`): every saved shrunk repro must have 0 diffs.
 * 2. Fixed PR corpus (seeds 1..24 across demo1, demo2, demo3, and procedural rand-* maps): 0 diffs.
 * 3. Fresh sweep (`FUZZ_RENDER_CASES=n`, `FUZZ_RENDER_SEED=...`, `FUZZ_RENDER_MAX_MODE=...`,
 *    `FUZZ_RENDER_STRICT=1`): shrinks every failing case into `oracle/build/fuzz-render/repros/`
 *    and writes `oracle/build/fuzz-render/summary.md`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD_DIR } from './oracle';
import { hasSoftRenderOracle } from './render-check';
import {
  generateRenderCase,
  renderCaseFromJson,
  renderCaseToJson,
  runRenderCase,
  runRenderCases,
  shrinkRenderCase,
  type RenderFuzzDiff,
} from './fuzz-render';

const CASES_DIR = join(__dirname, 'fuzz-render-cases');
const OUT_DIR = process.env.FUZZ_RENDER_OUT ?? join(BUILD_DIR, 'fuzz-render');
const CORPUS_SEEDS = 24;

describe.skipIf(!hasSoftRenderOracle())('ref_soft renderer fuzzer', () => {
  const repros = existsSync(CASES_DIR)
    ? readdirSync(CASES_DIR).filter((f) => f.endsWith('.json')).sort()
    : [];

  for (const file of repros) {
    it(`no longer reproduces renderer fuzz case ${file}`, () => {
      const rc = renderCaseFromJson(readFileSync(join(CASES_DIR, file), 'utf8'));
      expect(runRenderCase(rc)).toEqual([]);
    }, 120_000);
  }

  it(`matches C q2ref-soft byte-for-byte on the ${CORPUS_SEEDS}-case renderer corpus`, () => {
    const cases = Array.from({ length: CORPUS_SEEDS }, (_, i) => generateRenderCase(i + 1, { maxMode: 3 }));
    const results = runRenderCases(cases);
    const failures: string[] = [];
    for (let i = 0; i < cases.length; i++) {
      for (const diff of results[i]!) {
        failures.push(`seed ${cases[i]!.seed} [${diff.kind}]: ${diff.message}`);
      }
    }
    expect(failures).toEqual([]);
  }, 300_000);

  const freshCount = Number(process.env.FUZZ_RENDER_CASES ?? 0);
  it.skipIf(!freshCount)(`plays ${freshCount} fresh renderer cases and shrinks any diff to a repro`, () => {
    const baseSeed = process.env.FUZZ_RENDER_SEED
      ? Number(process.env.FUZZ_RENDER_SEED)
      : Math.floor(Date.now() / 86_400_000) * 1000;
    const maxMode = Number(process.env.FUZZ_RENDER_MAX_MODE ?? 5);
    const shrinkBudget = Number(process.env.FUZZ_RENDER_SHRINK ?? 60);

    mkdirSync(OUT_DIR, { recursive: true });
    const reproDir = join(OUT_DIR, 'repros');
    rmSync(reproDir, { recursive: true, force: true });
    mkdirSync(reproDir, { recursive: true });

    const cases = Array.from({ length: freshCount }, (_, i) => generateRenderCase(baseSeed + i, { maxMode }));
    const batchSize = 16;
    const failures: { seed: number; map: string; diffs: RenderFuzzDiff[]; rc: (typeof cases)[number] }[] = [];

    for (let i = 0; i < cases.length; i += batchSize) {
      const slice = cases.slice(i, i + batchSize);
      const results = runRenderCases(slice);
      for (let j = 0; j < slice.length; j++) {
        const diffs = results[j]!;
        if (diffs.length > 0) {
          failures.push({ seed: slice[j]!.seed, map: slice[j]!.map, diffs, rc: slice[j]! });
        }
      }
    }

    const byKind = new Map<string, { count: number; firstSeed: number; firstMsg: string }>();
    for (const fail of failures) {
      for (const d of fail.diffs) {
        const cur = byKind.get(d.kind);
        if (cur) cur.count++;
        else byKind.set(d.kind, { count: 1, firstSeed: fail.seed, firstMsg: d.message });
      }
      if (shrinkBudget > 0) {
        const shrunk = shrinkRenderCase(fail.rc, shrinkBudget);
        const slug = `seed-${fail.seed}-${fail.diffs[0]!.kind}`.replace(/[^\w.-]+/g, '_');
        writeFileSync(join(reproDir, `${slug}.json`), `${renderCaseToJson(shrunk)}\n`);
      }
    }

    const summary = [
      `# ref_soft renderer fuzzer: ${freshCount} cases from seed ${baseSeed} (maxMode=${maxMode})`,
      '',
      `${failures.length} failing cases across ${byKind.size} diff kinds.`,
      '',
      ...(byKind.size === 0
        ? ['All cases matched C `q2ref-soft` with 0 differing bytes.']
        : [
            '| kind | count | first seen |',
            '|---|---|---|',
            ...[...byKind.entries()].map(
              ([kind, v]) => `| \`${kind}\` | ${v.count} | seed ${v.firstSeed}: ${v.firstMsg.replace(/\|/g, '\\|').slice(0, 200)} |`,
            ),
          ]),
    ].join('\n');

    writeFileSync(join(OUT_DIR, 'summary.md'), `${summary}\n`);
    console.log(summary);
    if (process.env.FUZZ_RENDER_STRICT) {
      expect(failures.map((f) => `seed ${f.seed} (${f.map}): ${f.diffs[0]!.message}`)).toEqual([]);
    }
  }, 1_800_000);
});
