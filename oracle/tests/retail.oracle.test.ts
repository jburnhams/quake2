/**
 * Retail & expansion parity tests against id Software's C oracles.
 *
 * Uses the local Quake 2 installation in Q2_GAMEDIR (default ~/.local/share/quake2) when present,
 * and skips cleanly in CI where copyrighted retail assets are absent.
 *
 * Checks every .bsp, .md2 and .sp2 across baseq2, xatrix, rogue, ctf, zaero and smd against
 * ref_gl's gl_model.c (q2model).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  PakArchive,
  collisionModelFromBsp,
  parseBsp,
  parseMd2,
  parseSprite,
  surfaceExtents,
  textureAnimationFrames,
} from '@quake2ts/engine';
import { BUILD_DIR, RETAIL_GAMEDIR, modelOracleBin, retailPakPath, runOracleLines } from './oracle';

const RETAIL_PAKS = [
  ['baseq2', 'pak0.pak'],
  ['baseq2', 'pak1.pak'],
  ['baseq2', 'pak3.pak'],
  ['ctf', 'pak0.pak'],
  ['xatrix', 'pak0.pak'],
  ['rogue', 'pak0.pak'],
  ['zaero', 'pak0.pak'],
  ['smd', 'pak0.pak'],
] as const;

const presentPaks = RETAIL_PAKS
  .map(([game, pak]) => ({ label: `${game}/${pak}`, path: retailPakPath(game, pak) }))
  .filter((p) => existsSync(p.path));

const f32 = Math.fround;

interface Extracted {
  name: string;
  file: string;
  data: ArrayBuffer;
}

describe.skipIf(presentPaks.length === 0)(`retail & extras match ref_gl gl_model.c (${RETAIL_GAMEDIR})`, () => {
  let bin: string;

  beforeAll(() => {
    bin = modelOracleBin();
  });

  for (const pakSpec of presentPaks) {
    it(`loads every BSP, MD2 and SP2 in ${pakSpec.label}`, () => {
      const buf = readFileSync(pakSpec.path);
      const pak = PakArchive.fromArrayBuffer(pakSpec.label, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      const dir = join(BUILD_DIR, 'retail-models', pakSpec.label.replace(/[\\/]/g, '_'));
      mkdirSync(dir, { recursive: true });

      const files: Record<'bsp' | 'md2' | 'sp2', Extracted[]> = { bsp: [], md2: [], sp2: [] };
      for (const { name } of pak.listEntries()) {
        const ext = name.slice(-3).toLowerCase() as keyof typeof files;
        if (!(ext in files)) continue;
        const bytes = pak.readFile(name);
        const file = join(dir, name.replace(/[\\/]/g, '_'));
        writeFileSync(file, bytes);
        files[ext].push({
          name,
          file,
          data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        });
      }

      const diffs: string[] = [];
      const check = (label: string, ts: unknown, c: unknown) => {
        const norm = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isInteger(x) ? Math.fround(x) : x));
        if (norm(ts) !== norm(c) && diffs.length < 20) {
          diffs.push(`${label}: ts=${norm(ts).slice(0, 120)} c=${norm(c).slice(0, 120)}`);
        }
      };

      if (files.bsp.length > 0) {
        const answers = runOracleLines(bin, [], files.bsp.map((m) => `bsp ${m.file}`));
        files.bsp.forEach((m, mi) => {
          const c = answers[mi];
          if (c.error) {
            diffs.push(`${m.name}: oracle error ${c.error}`);
            return;
          }
          const map = parseBsp(m.data);
          const collision = collisionModelFromBsp(map);
          check(`${m.name} planes.len`, map.planes.length, c.planes.length);
          check(`${m.name} faces.len`, map.faces.length, c.faces.length);
          check(`${m.name} leafs.len`, map.leafs.length, c.leafs.length);
          check(`${m.name} counts`, [map.edges.length, map.vertices.length, map.surfEdges.length], [c.edges, c.vertexes, c.surfedges]);
          map.planes.forEach((p, i) => check(`${m.name} plane[${i}]`, [...p.normal, p.dist, p.type, collision.planes[i].signbits], c.planes[i]));
          map.texInfo.forEach((t, i) =>
            check(
              `${m.name} texinfo[${i}]`,
              [[...t.s, t.sOffset], [...t.t, t.tOffset], t.flags, t.nextTexInfo > 0 ? t.nextTexInfo : -1, textureAnimationFrames(map.texInfo, i), `textures/${t.texture}.wal`],
              c.texinfo[i],
            ),
          );
          map.faces.forEach((face, i) => {
            const { textureMins, extents } = surfaceExtents(map, i);
            const flags = (face.side ? 2 : 0) | (map.texInfo[face.texInfo].flags & 0x8 ? 0x10 : 0);
            check(`${m.name} face[${i}]`, [face.planeIndex, flags, face.firstEdge, face.numEdges, face.texInfo, ...textureMins, ...extents, ...face.styles, face.lightOffset], c.faces[i]);
          });
          map.models.forEach((b, i) => {
            const spread = (v: readonly number[], by: number) => v.map((x) => f32(x + by));
            check(
              `${m.name} submodel[${i}]`,
              [spread(b.mins, -1), spread(b.maxs, 1), [...b.origin], b.headNode, b.firstFace, b.numFaces],
              [c.submodels[i][0], c.submodels[i][1], c.submodels[i][2], ...c.submodels[i].slice(4)],
            );
          });
          const vis = map.visibility;
          check(`${m.name} clusters`, vis?.numClusters ?? 0, c.numclusters);
          vis?.clusters.forEach((cl, i) =>
            check(`${m.name} pvs[${i}]`, Buffer.from(cl.pvs.subarray(0, (vis.numClusters + 7) >> 3)).toString('hex'), c.pvs[i]),
          );
        });
      }

      if (files.md2.length > 0) {
        const answers = runOracleLines(bin, [], files.md2.map((m) => `md2 ${m.file}`));
        files.md2.forEach((m, mi) => {
          const c = answers[mi];
          if (c.error) {
            expect(() => parseMd2(m.data), `${m.name} refused by C (${c.error})`).toThrow();
            return;
          }
          const md2 = parseMd2(m.data);
          const h = md2.header;
          check(
            `${m.name} header`,
            [h.skinWidth, h.skinHeight, h.frameSize, h.numSkins, h.numVertices, h.numTexCoords, h.numTriangles, h.numGlCommands, h.numFrames, h.offsetEnd, h.version],
            c.header,
          );
          check(`${m.name} skins`, md2.skins.map((s) => s.name), c.skins);
          check(`${m.name} st`, md2.texCoords.flatMap((t) => [t.s, t.t]), c.st);
          check(`${m.name} tris`, md2.triangles.flatMap((t) => [...t.vertexIndices, ...t.texCoordIndices]), c.tris);
        });
      }

      if (files.sp2.length > 0) {
        const answers = runOracleLines(bin, [], files.sp2.map((m) => `sp2 ${m.file}`));
        files.sp2.forEach((m, mi) => {
          const c = answers[mi];
          if (c.error) {
            expect(() => parseSprite(m.data), `${m.name} refused by C (${c.error})`).toThrow();
            return;
          }
          const sp2 = parseSprite(m.data);
          check(`${m.name} frames`, sp2.frames.map((f) => [f.width, f.height, f.originX, f.originY, f.name]), c.frames);
        });
      }

      expect(diffs, diffs.join('\n')).toEqual([]);
    }, 120_000);
  }
});
