// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { parseBsp, type BspMap } from '@quake2ts/formats';
import { Library } from '../src/library/library';
import { worldFromMap, type LabWorld } from '../src/labs/world';
import { floorHeight, mapFloors, mapPortals, viewFrom, type Floor } from '../src/labs/pvs/pvs';
import { FramePvs } from '../src/play/pvs';
import type { CollisionModel } from '@quake2ts/shared';
import { demoPak } from './setup';

let map: BspMap;
let world: LabWorld;
let floors: Floor[];
beforeAll(async () => {
  const library = new Library();
  library.mount('pak.pak', demoPak.buffer.slice(demoPak.byteOffset, demoPak.byteOffset + demoPak.byteLength) as ArrayBuffer);
  map = parseBsp(await library.read('maps/demo1.bsp'));
  world = worldFromMap(map);
  floors = mapFloors(map);
});

const eyeAtStart = () => ({ ...world.start.origin, z: world.start.origin.z + 22 });

// The PVS lab's view: which of demo1's floors the port's renderer draws from an eye.
describe('PVS lab view', () => {
  it('finds demo1 floors that face up, lowest first, with the height under a point', () => {
    expect(floors.length).toBeGreaterThan(500);
    expect(floors.every((f, i) => i === 0 || f.top >= floors[i - 1]!.top)).toBe(true);
    const f = floors.find((x) => x.plane.normal.z > 0.999)!;
    const [x, y] = f.points[0]!;
    expect(floorHeight(f, x, y)).toBeCloseTo(f.top, 0);
  });

  it("names the door that opens demo1's one area portal", () => {
    expect(mapPortals(map)).toEqual([{ number: 1, door: '*8' }]);
  });

  it('draws a part of the level from the start, its own cluster among it', () => {
    const v = viewFrom(map, floors, eyeAtStart(), new Set());
    expect(v.cluster).toBeGreaterThanOrEqual(0);
    expect(v.clustersSeen).toBeGreaterThan(1);
    expect(v.clustersSeen).toBeLessThan(v.clusters / 2);
    expect(v.facesDrawn).toBeLessThan(v.worldFaces / 2);
    const fates = [...v.fate.values()];
    expect(fates).toContain('here');
    expect(fates).toContain('drawn');
    expect(fates).toContain('hidden');
  });

  it('culls what lies past a closed door that the PVS alone would draw, and draws it once the door opens', () => {
    // Every floor in the second area (behind door *8): look from the floors around it until one sees through.
    const seesDoor = floors
      .map((f) => {
        const [x, y] = f.points[0]!;
        return { x: x + 0.5, y: y + 0.5, z: f.top + 46 };
      })
      .map((eye) => viewFrom(map, floors, eye, new Set()))
      .find((v) => v.facesBehindDoors > 0)!;
    expect(seesDoor).toBeDefined();
    const opened = viewFrom(map, floors, seesDoor.eye, new Set([1]));
    expect(opened.facesBehindDoors).toBe(0);
    expect(opened.facesDrawn).toBe(seesDoor.facesDrawn + seesDoor.facesBehindDoors);
    expect([...seesDoor.fate.values()]).toContain('door');
  }, 30_000); // walks every floor of an area through the PVS: about 4 s here, over 5 s on a CI runner

  it('FramePvs.touchesPhs includes a cluster in PHS but outside PVS', () => {
    const model = {
      planes: [{ normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0, signbits: 0 }],
      nodes: [{ plane: { normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0, signbits: 0 }, children: [-1, -2] }],
      leaves: [
        { contents: 0, cluster: 0, area: 0, firstLeafBrush: 0, numLeafBrushes: 0 },
        { contents: 0, cluster: 1, area: 0, firstLeafBrush: 0, numLeafBrushes: 0 },
      ],
      brushes: [],
      leafBrushes: [],
      bmodels: [{ mins: { x: -100, y: -100, z: -100 }, maxs: { x: 100, y: 100, z: 100 }, origin: { x: 0, y: 0, z: 0 }, headnode: 0 }],
      visibility: {
        numClusters: 2,
        clusters: [
          { pvs: Uint8Array.from([0b01]), phs: Uint8Array.from([0b11]) },
          { pvs: Uint8Array.from([0b10]), phs: Uint8Array.from([0b11]) },
        ],
      },
    } as unknown as CollisionModel;

    const pvs = new FramePvs(model, { x: 20, y: 0, z: 0 });
    const inOtherCluster = { absmin: { x: -30, y: -5, z: -5 }, absmax: { x: -20, y: 5, z: 5 } };
    expect(pvs.touches(inOtherCluster)).toBe(false);
    expect(pvs.touchesPhs(inOtherCluster)).toBe(true);
  });
});
