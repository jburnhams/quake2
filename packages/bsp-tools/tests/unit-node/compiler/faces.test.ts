import { describe, it, expect } from 'vitest';
import {
  type Winding,
  createWinding,
  windingArea,
  CONTENTS_SOLID,
  CONTENTS_NONE,
  createEmptyBounds3
} from '@quake2ts/shared';
import {
  mergeCoplanarFaces,
  tryMergeWinding,
  extractFaces,
  assignFacesToNodes,
  subdivideFaces,
  fixTJunctions
} from '../../../src/compiler/faces';
import { buildArena } from '../../../src/builder/arena';
import { box } from '../../../src/builder/primitives';
import type { BspData, BspTexInfo } from '../../../src/types/bsp';
import type { CompileFace, CompilePlane, MapBrush } from '../../../src/types/compile';
import type { TreeElement, TreeNode, TreeLeaf } from '../../../src/compiler/tree';
import { createDummyBrush } from './helpers';

describe('faces', () => {
  describe('tryMergeWinding', () => {
    it('merges two adjacent squares into a rectangle', () => {
      // Square 1: (0,0) to (1,1)
      const w1: Winding = {
        numPoints: 4,
        points: [
          { x: 0, y: 1, z: 0 },
          { x: 1, y: 1, z: 0 },
          { x: 1, y: 0, z: 0 },
          { x: 0, y: 0, z: 0 }
        ]
      };

      // Square 2: (1,0) to (2,1) - shares edge x=1
      const w2: Winding = {
        numPoints: 4,
        points: [
          { x: 1, y: 1, z: 0 },
          { x: 2, y: 1, z: 0 },
          { x: 2, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 }
        ]
      };

      const normal = { x: 0, y: 0, z: 1 };

      const merged = tryMergeWinding(w1, w2, normal);

      expect(merged).not.toBeNull();
      expect(merged!.numPoints).toBe(4); // Rectangle
      expect(windingArea(merged!)).toBeCloseTo(2.0);
    });

    it('does not merge if result is concave (L-shape)', () => {
      const rectW: Winding = {
        numPoints: 4,
        points: [
            { x: 0, y: 1, z: 0 },
            { x: 2, y: 1, z: 0 },
            { x: 2, y: 0, z: 0 },
            { x: 0, y: 0, z: 0 }
        ]
      }; // 2x1 rect

      const squareW: Winding = {
        numPoints: 4,
        points: [
            { x: 0, y: 2, z: 0 },
            { x: 1, y: 2, z: 0 },
            { x: 1, y: 1, z: 0 },
            { x: 0, y: 1, z: 0 }
        ]
      }; // 1x1 above left part

      const normal = { x: 0, y: 0, z: 1 };
      expect(tryMergeWinding(rectW, squareW, normal)).toBeNull();
    });
  });

  describe('mergeCoplanarFaces', () => {
    it('merges a grid of 4 squares into 1', () => {
      const tl = {
        numPoints: 4,
        points: [{x:0,y:2,z:0}, {x:1,y:2,z:0}, {x:1,y:1,z:0}, {x:0,y:1,z:0}]
      };
      const tr = {
        numPoints: 4,
        points: [{x:1,y:2,z:0}, {x:2,y:2,z:0}, {x:2,y:1,z:0}, {x:1,y:1,z:0}]
      };
      const bl = {
        numPoints: 4,
        points: [{x:0,y:1,z:0}, {x:1,y:1,z:0}, {x:1,y:0,z:0}, {x:0,y:0,z:0}]
      };
      const br = {
        numPoints: 4,
        points: [{x:1,y:1,z:0}, {x:2,y:1,z:0}, {x:2,y:0,z:0}, {x:1,y:0,z:0}]
      };

      const faces: CompileFace[] = [
        { winding: tl, planeNum: 0, texInfo: 0, contents: 0, next: null },
        { winding: tr, planeNum: 0, texInfo: 0, contents: 0, next: null },
        { winding: bl, planeNum: 0, texInfo: 0, contents: 0, next: null },
        { winding: br, planeNum: 0, texInfo: 0, contents: 0, next: null }
      ];

      const merged = mergeCoplanarFaces(faces);

      expect(merged.length).toBe(1);
      expect(merged[0].winding.numPoints).toBe(4);
      expect(windingArea(merged[0].winding)).toBeCloseTo(4.0);
    });

    it('does not merge faces with different textures', () => {
      const f1 = {
        winding: { numPoints: 4, points: [] } as any as Winding,
        planeNum: 0,
        texInfo: 0,
        contents: 0,
        next: null
      };
      const f2 = {
        winding: { numPoints: 4, points: [] } as any as Winding,
        planeNum: 0,
        texInfo: 1,
        contents: 0,
        next: null
      };

      const merged = mergeCoplanarFaces([f1, f2]);
      expect(merged.length).toBe(2);
    });
  });

  describe('extractFaces', () => {
    it('extracts faces bordering empty space', () => {
      const planes: CompilePlane[] = [
        { normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0 }
      ];

      // Winding normal needs to face +X (towards empty leaf)
      // Current points: (0,1,1) -> (0,1,-1) -> (0,-1,-1) -> (0,-1,1)
      // (0,1,-1)-(0,1,1) = (0,0,-2)
      // (0,-1,1)-(0,1,1) = (0,-2,0)
      // Cross: (0,0,-2) x (0,-2,0) = ( (-2)*0 - (-2)*(-2), ... ) = (-4, 0, 0).
      // This is -X. We need +X.
      // Swap order.
      const sideWinding: Winding = {
        numPoints: 4,
        points: [
          { x: 0, y: 1, z: 1 },
          { x: 0, y: -1, z: 1 },
          { x: 0, y: -1, z: -1 },
          { x: 0, y: 1, z: -1 }
        ]
      };

      const side = {
        planeNum: 0,
        texInfo: 0,
        winding: sideWinding,
        visible: true,
        tested: false,
        bevel: false
      };

      const brush = createDummyBrush([side], CONTENTS_SOLID);

      const emptyLeaf: TreeLeaf = {
        contents: CONTENTS_NONE,
        brushes: [{ original: brush } as any],
        bounds: createEmptyBounds3()
      };

      const solidLeaf: TreeLeaf = {
        contents: CONTENTS_SOLID,
        brushes: [{ original: brush } as any],
        bounds: createEmptyBounds3()
      };

      // Face Normal (based on cross product in log) is -X (-1,0,0).
      // Plane Normal is +X (1,0,0).
      // So Dot = -1 (Opposed).
      // The code correctly sends this to the BACK child.
      // Therefore, the BACK child must be the EMPTY one for the face to be visible.
      const root: TreeNode = {
        planeNum: 0,
        children: [solidLeaf, emptyLeaf], // Front (Solid), Back (Empty)
        bounds: createEmptyBounds3()
      };

      const faces = extractFaces(root, planes);

      expect(faces.length).toBe(1);
      expect(faces[0].planeNum).toBe(0);
    });

    it('discards faces between two solid leaves', () => {
      const planes: CompilePlane[] = [
        { normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0 }
      ];

      const sideWinding: Winding = {
        numPoints: 3,
        points: [{x:0,y:1,z:0}, {x:0,y:0,z:0}, {x:0,y:0,z:1}]
      };

      const side = {
        planeNum: 0,
        texInfo: 0,
        winding: sideWinding,
        visible: true,
        tested: false,
        bevel: false
      };

      const brush = createDummyBrush([side], CONTENTS_SOLID);

      const solidLeaf1: TreeLeaf = {
        contents: CONTENTS_SOLID,
        brushes: [{ original: brush } as any],
        bounds: createEmptyBounds3()
      };
      const solidLeaf2: TreeLeaf = {
        contents: CONTENTS_SOLID,
        brushes: [{ original: brush } as any],
        bounds: createEmptyBounds3()
      };

      const root: TreeNode = {
        planeNum: 0,
        children: [solidLeaf1, solidLeaf2],
        bounds: createEmptyBounds3()
      };

      const faces = extractFaces(root, planes);
      expect(faces.length).toBe(0);
    });
  });

  describe('assignFacesToNodes', () => {
    it('assigns face to the node with matching plane', () => {
      const planes: CompilePlane[] = [
        { normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0 }
      ];

      const winding: Winding = {
        numPoints: 3,
        points: [{x:0,y:1,z:0}, {x:0,y:0,z:0}, {x:0,y:0,z:1}]
      };

      const face: CompileFace = {
        planeNum: 0,
        texInfo: 0,
        winding: winding,
        contents: CONTENTS_SOLID,
        next: null
      };

      const leaf: TreeLeaf = {
        contents: 0,
        brushes: [],
        bounds: createEmptyBounds3()
      };

      const root: TreeNode = {
        planeNum: 0,
        children: [leaf, leaf],
        bounds: createEmptyBounds3()
      };

      const map = assignFacesToNodes([face], root, planes);

      expect(map.has(root)).toBe(true);
      expect(map.get(root)!.length).toBe(1);
      expect(map.get(root)![0]).toBe(face);
    });

    it('traverses down to find matching node', () => {
      const planes: CompilePlane[] = [
        { normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0 },
        { normal: { x: 1, y: 0, z: 0 }, dist: 10, type: 0 }
      ];

      // Face on Plane 1 (X=10)
      const winding: Winding = {
        numPoints: 3,
        points: [{x:10,y:1,z:0}, {x:10,y:0,z:0}, {x:10,y:0,z:1}]
      };

      const face: CompileFace = {
        planeNum: 1,
        texInfo: 0,
        winding: winding,
        contents: CONTENTS_SOLID,
        next: null
      };

      const leaf: TreeLeaf = {
        contents: 0,
        brushes: [],
        bounds: createEmptyBounds3()
      };

      const child: TreeNode = {
        planeNum: 1,
        children: [leaf, leaf],
        bounds: createEmptyBounds3()
      };

      const root: TreeNode = {
        planeNum: 0,
        children: [child, leaf],
        bounds: createEmptyBounds3()
      };

      const map = assignFacesToNodes([face], root, planes);

      expect(map.has(root)).toBe(false);
      expect(map.has(child)).toBe(true);
      expect(map.get(child)![0]).toBe(face);
    });
  });

  describe('fixTJunctions', () => {
    it('splits edge where a vertex from another face touches it', () => {
      // Face 1: Big rectangle (0,0) to (2,2) at Z=0
      // 0,2 -- 2,2
      // |      |
      // 0,0 -- 2,0
      const w1: Winding = {
        numPoints: 4,
        points: [
          {x:0, y:2, z:0},
          {x:2, y:2, z:0},
          {x:2, y:0, z:0},
          {x:0, y:0, z:0}
        ]
      };

      // Face 2: Small square attached to the right side (2,1)
      // But let's say Face 2 is perpendicular?
      // T-junctions happen when meshes meet.
      // Simpler test: Coplanar adjacent face that introduces a vertex on the shared edge.
      // Face 1: (0,0)-(0,2)-(2,2)-(2,0)
      // Face 2: (2,0)-(2,1)-(3,1)-(3,0)
      // Face 3: (2,1)-(2,2)-(3,2)-(3,1)
      //
      // Face 1 shares edge x=2 with Face 2 and Face 3.
      // Face 2 has vertices (2,0) and (2,1).
      // Face 3 has vertices (2,1) and (2,2).
      //
      // Face 1 has edge (2,0) to (2,2).
      // Vertex (2,1) from Face 2/3 lies on this edge.
      // fixTJunctions should split Face 1's edge at (2,1).

      const w2: Winding = {
        numPoints: 4,
        points: [
          {x:2, y:0, z:0},
          {x:3, y:0, z:0},
          {x:3, y:1, z:0},
          {x:2, y:1, z:0}
        ]
      };

      const w3: Winding = {
        numPoints: 4,
        points: [
          {x:2, y:1, z:0},
          {x:3, y:1, z:0},
          {x:3, y:2, z:0},
          {x:2, y:2, z:0}
        ]
      };

      const f1: CompileFace = { winding: w1, planeNum: 0, texInfo: 0, contents: 0, next: null };
      const f2: CompileFace = { winding: w2, planeNum: 0, texInfo: 0, contents: 0, next: null };
      const f3: CompileFace = { winding: w3, planeNum: 0, texInfo: 0, contents: 0, next: null };

      fixTJunctions([f1, f2, f3]);

      // f1 should now have 5 points: (0,2), (2,2), (2,1), (2,0), (0,0)
      // Original was (0,2), (2,2), (2,0), (0,0) [order depends on input]
      // Input was: (0,2), (2,2), (2,0), (0,0)
      // Edge (2,2)->(2,0) is where (2,1) lies.
      // New order: (0,2), (2,2), (2,1), (2,0), (0,0)

      expect(f1.winding.numPoints).toBe(5);

      // Verify (2,1) is present
      const hasPoint = f1.winding.points.some(p => Math.abs(p.x - 2) < 0.01 && Math.abs(p.y - 1) < 0.01 && Math.abs(p.z) < 0.01);
      expect(hasPoint).toBe(true);
    });
  });

  describe('subdivideFaces', () => {
    const f32 = Math.fround;

    function faceExtents(bsp: BspData, faceIndex: number): [number, number] {
      const face = bsp.faces[faceIndex]!;
      const ti = bsp.texInfo[face.texInfo]!;
      const mins = [Infinity, Infinity];
      const maxs = [-Infinity, -Infinity];
      for (let i = 0; i < face.numEdges; i++) {
        const se = bsp.surfEdges[face.firstEdge + i]!;
        const v = se >= 0 ? bsp.vertices[bsp.edges[se]!.vertices[0]]! : bsp.vertices[bsp.edges[-se]!.vertices[1]]!;
        const px = f32(v.x), py = f32(v.y), pz = f32(v.z);
        const s = f32(f32(f32(f32(px * f32(ti.s.x)) + f32(py * f32(ti.s.y))) + f32(pz * f32(ti.s.z))) + f32(ti.sOffset));
        const t = f32(f32(f32(f32(px * f32(ti.t.x)) + f32(py * f32(ti.t.y))) + f32(pz * f32(ti.t.z))) + f32(ti.tOffset));
        if (s < mins[0]) mins[0] = s;
        if (s > maxs[0]) maxs[0] = s;
        if (t < mins[1]) mins[1] = t;
        if (t > maxs[1]) maxs[1] = t;
      }
      return [
        (Math.trunc(Math.ceil(f32(maxs[0] / 16))) - Math.trunc(Math.floor(f32(mins[0] / 16)))) * 16,
        (Math.trunc(Math.ceil(f32(maxs[1] / 16))) - Math.trunc(Math.floor(f32(mins[1] / 16)))) * 16,
      ];
    }

    it('subdivides oversized faces including non-unit S/T vectors while preserving area', () => {
      const texInfos: BspTexInfo[] = [
        {
          s: { x: 2, y: 0, z: 0 },
          sOffset: 10,
          t: { x: 0, y: -0.5, z: 0 },
          tOffset: 5,
          flags: 0,
          value: 0,
          texture: 'test',
          nextTexInfo: -1,
        },
      ];
      const w: Winding = {
        numPoints: 4,
        points: [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 1200, z: 0 },
          { x: 400, y: 1200, z: 0 },
          { x: 400, y: 0, z: 0 },
        ],
      };
      const origArea = windingArea(w);
      const out = subdivideFaces(
        [{ planeNum: 0, texInfo: 0, winding: w, contents: CONTENTS_SOLID, next: null }],
        texInfos,
      );
      expect(out.length).toBeGreaterThan(1);
      let totalArea = 0;
      for (const f of out) {
        expect(f.winding.numPoints).toBeGreaterThanOrEqual(3);
        totalArea += windingArea(f.winding);
        let minS = Infinity, maxS = -Infinity, minT = Infinity, maxT = -Infinity;
        for (const p of f.winding.points) {
          const s = f32(f32(f32(p.x) * f32(2)) + f32(10));
          const t = f32(f32(f32(p.y) * f32(-0.5)) + f32(5));
          minS = Math.min(minS, s);
          maxS = Math.max(maxS, s);
          minT = Math.min(minT, t);
          maxT = Math.max(maxT, t);
        }
        expect((Math.ceil(f32(maxS / 16)) - Math.floor(f32(minS / 16))) * 16).toBeLessThanOrEqual(256);
        expect((Math.ceil(f32(maxT / 16)) - Math.floor(f32(minT / 16))) * 16).toBeLessThanOrEqual(256);
      }
      expect(totalArea).toBeCloseTo(origArea, 2);
    });

    it('keeps every face within 256-unit extents on buildArena(2048x512, 6 pillars) and large submodels', () => {
      const bigBrush = {
        classname: 'func_wall',
        properties: {},
        brushes: [
          box({
            origin: { x: 0, y: 0, z: 64 },
            size: { x: 640, y: 512, z: 64 },
            texture: 'e1u1/metal2_1',
          }),
        ],
      };
      const { bsp } = buildArena({
        size: 2048,
        height: 512,
        pillars: 6,
        entities: [{ classname: 'info_player_start', properties: { origin: '0 0 24' } }, bigBrush],
      });

      expect(bsp.faces.length).toBeGreaterThan(20);
      expect(bsp.models.length).toBe(2);
      expect(bsp.models[1]!.numFaces).toBeGreaterThan(6);

      for (let i = 0; i < bsp.faces.length; i++) {
        const face = bsp.faces[i]!;
        expect(face.numEdges).toBeGreaterThanOrEqual(3);
        const [extS, extT] = faceExtents(bsp, i);
        expect(extS, `face ${i} S extent`).toBeLessThanOrEqual(256);
        expect(extT, `face ${i} T extent`).toBeLessThanOrEqual(256);
      }
    });

    it('terminates on zero-length texture vectors and degenerate windings', () => {
      const texInfos: BspTexInfo[] = [
        {
          s: { x: 0, y: 0, z: 0 },
          sOffset: 0,
          t: { x: 0, y: 0, z: 0 },
          tOffset: 0,
          flags: 0,
          value: 0,
          texture: 'zero',
          nextTexInfo: -1,
        },
      ];
      const face: CompileFace = {
        planeNum: 0,
        texInfo: 0,
        winding: { numPoints: 2, points: [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }] },
        contents: CONTENTS_SOLID,
        next: null,
      };
      expect(subdivideFaces([face], texInfos)).toHaveLength(1);
    });
  });
});
