/**
 * Verifies all recorded demos in the local Quake 2 installation (protocols 26, 31, 32, 34 across
 * baseq2, xatrix, rogue, zaero, jugfull) parse cleanly and converts them into 40 Hz usercmd
 * fuzzing routes (oracle/build/demo-routes/*.txt when WRITE_DEMO_ROUTES=1).
 *
 * Skips cleanly in CI when Q2_GAMEDIR (~/.local/share/quake2) is absent.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD_DIR, RETAIL_GAMEDIR } from './oracle';
import { demoPointsFromBuffer, discoverRetailDemos, recordDemoUsercmds } from './demoroute';

const demos = discoverRetailDemos();
const MAX_TICKS = Number(process.env.DEMO_ROUTE_TICKS ?? 600); // 15 s default; set DEMO_ROUTE_TICKS=6000 for full demos

describe.skipIf(demos.length === 0)(`retail & expansion demos as usercmd fuzz routes (${RETAIL_GAMEDIR})`, () => {
  for (const spec of demos) {
    it(`parses ${spec.game}/${spec.demoPath} and generates 40 Hz usercmds`, () => {
      const demoBytes = spec.readDemoBytes();
      const parsed = demoPointsFromBuffer(
        demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer,
      );
      expect(parsed.points.length).toBeGreaterThan(50);
      expect([26, 31, 32, 34]).toContain(parsed.protocol);

      const mapBytes = spec.readMapBytes(parsed.mapPath);
      expect(mapBytes, `map ${parsed.mapPath} missing for ${spec.id}`).toBeDefined();

      const route = recordDemoUsercmds({
        id: spec.id,
        game: spec.game,
        map: parsed.map,
        protocol: parsed.protocol,
        mapBytes: mapBytes!,
        points: parsed.points,
        maxTicks: MAX_TICKS,
      });

      expect(route.lines.length).toBeGreaterThan(100);
      expect(route.lines.every((l) => l.split(' ').length === 8 && l.startsWith('25 '))).toBe(true);

      if (process.env.WRITE_DEMO_ROUTES === '1') {
        const outDir = join(BUILD_DIR, 'demo-routes');
        mkdirSync(outDir, { recursive: true });
        const header = [
          `# map ${route.map}`,
          `# seed 0`,
          `# start ${route.start}`,
          `# god true`,
          `# source ${spec.game}/${spec.demoPath} (protocol ${route.protocol})`,
        ];
        writeFileSync(join(outDir, `${route.id}.txt`), `${[...header, ...route.lines].join('\n')}\n`);
      }

      if (process.env.DEMO_ROUTE_REPORT === '1') {
        console.log(
          `[demo-route] ${route.id.padEnd(16)} proto=${route.protocol} map=${route.map.padEnd(10)} ` +
            `ticks=${String(route.lines.length).padStart(4)} medianErr=${route.medianError.toFixed(1)}u maxErr=${route.maxError.toFixed(1)}u`,
        );
      }
    }, 60_000);
  }
});
