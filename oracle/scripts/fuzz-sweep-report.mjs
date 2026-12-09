// Merge the workers' sweep.json files and group the differences.
// A difference key is `<kind>.<what>` (see compare.ts); the family drops the parts that vary with the
// case (entity numbers, slot numbers, temp entity numbers' payloads) so the same bug in different
// entities lands in one group. Groups are ordered by how many seeds they hit; each shows the seeds,
// the earliest tick, and a few example rows so a shared cause is visible at a glance.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const all = {};
for (const w of readdirSync(dir)) {
  const f = join(dir, w, 'sweep.json');
  if (!existsSync(f)) continue;
  for (const [k, v] of Object.entries(JSON.parse(readFileSync(f, 'utf8')))) if (!k.startsWith('scene.kex.')) (all[k] ??= []).push(...v); // kex-only effects are known artifacts
}

const family = (key) =>
  key
    .replace(/\.#[0-9a-f]+/gi, '.#') // colours
    .replace(/(^|\.)\d+(?=\.|$)/g, '$1N') // entity numbers
    .replace(/\.\d+$/, '.N');

const groups = new Map();
for (const [key, rows] of Object.entries(all)) {
  const fam = family(key);
  const g = groups.get(fam) ?? { keys: [], rows: [] };
  g.keys.push(key);
  g.rows.push(...rows);
  groups.set(fam, g);
}

// A seed's root cause is its earliest difference: later ones are usually knock-on. Mark each group by
// how many seeds have it as the earliest.
const earliest = new Map();
for (const rows of Object.values(all)) {
  for (const r of rows) {
    const e = earliest.get(r.seed);
    if (!e || r.tick < e.tick) earliest.set(r.seed, r);
  }
}
const rootKeyOf = (r) => Object.keys(all).find((k) => all[k].includes(r));
const rootFam = new Map();
for (const r of earliest.values()) rootFam.set(family(rootKeyOf(r)), (rootFam.get(family(rootKeyOf(r))) ?? 0) + 1);

const seeds = new Set(Object.values(all).flat().map((r) => r.seed));
const lines = [`# Fuzz sweep: ${Object.keys(all).length} difference keys, ${groups.size} families, ${seeds.size} seeds with differences`, ''];
lines.push('## Roots: each seed\'s earliest difference (the cause; later ones are knock-on), grouped by family', '');
const roots = new Map();
for (const [seed, r] of earliest) {
  const fam = family(rootKeyOf(r));
  roots.set(fam, [...(roots.get(fam) ?? []), { seed, ...r }]);
}
for (const [fam, rs] of [...roots.entries()].sort((a, b) => b[1].length - a[1].length)) {
  lines.push(`### \`${fam}\` (${rs.length} seed${rs.length > 1 ? 's' : ''})`);
  for (const r of rs.sort((a, b) => a.tick - b.tick)) lines.push(`- seed ${r.seed} tick ${r.tick}: ${r.row.replace(/\n/g, ' ').slice(0, 300)}`);
  lines.push('');
}
lines.push('## Every family (seeds hit, how many seeds it is the root of, earliest tick)', '', '| family | seeds | root in | earliest tick |', '|---|---|---|---|');
const sorted = [...groups.entries()].sort((a, b) => (rootFam.get(b[0]) ?? 0) - (rootFam.get(a[0]) ?? 0) || new Set(b[1].rows.map((r) => r.seed)).size - new Set(a[1].rows.map((r) => r.seed)).size);
for (const [fam, g] of sorted.slice(0, 40)) lines.push(`| \`${fam}\` | ${new Set(g.rows.map((r) => r.seed)).size} | ${rootFam.get(fam) ?? 0} | ${g.rows.reduce((m, r) => Math.min(m, r.tick), Infinity)} |`);
if (sorted.length > 40) lines.push(`| … ${sorted.length - 40} more families | | | |`);
console.log(lines.join('\n'));
