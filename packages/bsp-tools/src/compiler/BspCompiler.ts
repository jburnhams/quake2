import {
  type Vec3,
  CONTENTS_SOLID,
  createEmptyBounds3,
  windingBounds,
  windingCenter,
  addVec3,
  scaleVec3,
  createWinding,
  baseWindingForPlane,
  chopWindingByPlanes,
  splitWinding,
  copyWinding,
  dotVec3,
  crossVec3,
  normalizeVec3,
  subtractVec3,
  MAX_WORLD_COORD,
  windingPlane
} from '@quake2ts/shared';

import type { BrushDef, EntityDef, TextureDef } from '../builder/types.js';
import {
  type BspData,
  type BspPlane,
  type BspNode,
  type BspLeaf,
  type BspFace,
  type BspTexInfo,
  type BspModel,
  type BspBrush,
  type BspBrushSide,
  type BspEdge,
  type BspVisibility,
  type BspArea,
  type BspAreaPortal,
  BSP_VERSION
} from '../types/bsp.js';

import type { CompileBrush, CompileFace, CompilePlane, CompileSide, MapBrush } from '../types/compile.js';
import { PlaneSet } from './planes.js';
import { createBrushList, processCsg, addBoxBevels, updateBrushBounds } from './csg.js';
import { buildTree, flattenTree } from './tree.js';
import { extractFaces, assignFacesToNodes, mergeCoplanarFaces, subdivideFaces, fixTJunctions } from './faces.js';
import { buildEdges } from './edges.js';
import { generateTrivialVis, computeVisibility } from './vis.js';
import { generatePortals } from './portals.js';
import { serializeEntities } from '../output/entityString.js';

// Lighting logic (currently simple placeholders or partial implementations)
import { generateFullbrightLighting } from './lighting.js';
import { fillLeafFacesAndBounds } from './leafFaces.js';
import { parseLights } from '../lighting/lights.js';
import { computeFastLighting } from '../lighting/fast.js';

export interface CompilerOptions {
  verbose?: boolean;
  noVis?: boolean;
  fastVis?: boolean;
  noLighting?: boolean;
  fastLighting?: boolean;
  radiosity?: boolean;
  preserveDetail?: boolean;
  onProgress?: (stage: string, percent: number) => void;
}

export interface CompileResult {
  bsp: BspData;
  stats: {
    planes: number;
    nodes: number;
    leafs: number;
    faces: number;
    brushes: number;
    edges: number;
    vertices: number;
  };
}

export class TexInfoManager {
  private texInfos: BspTexInfo[] = [];
  private lookup = new Map<string, number>();

  getTexInfos(): BspTexInfo[] {
    return this.texInfos;
  }

  findOrAdd(texture: TextureDef, normal: Vec3): number {
    const scaleX = texture.scaleX || 1;
    const scaleY = texture.scaleY || 1;

    // Calculate base S and T vectors based on face normal
    // Quake mapping heuristics:
    let baseS: Vec3;
    let baseT: Vec3;

    const absX = Math.abs(normal.x);
    const absY = Math.abs(normal.y);
    const absZ = Math.abs(normal.z);

    if (absZ >= absX && absZ >= absY) {
      // Z is dominant: Project onto XY plane
      baseS = { x: 1, y: 0, z: 0 };
      baseT = { x: 0, y: -1, z: 0 };
    } else if (absX >= absY && absX >= absZ) {
      // X is dominant: Project onto YZ plane
      baseS = { x: 0, y: 1, z: 0 };
      baseT = { x: 0, y: 0, z: -1 };
    } else {
      // Y is dominant: Project onto XZ plane
      baseS = { x: 1, y: 0, z: 0 };
      baseT = { x: 0, y: 0, z: -1 };
    }

    const s = scaleVec3(baseS, 1 / scaleX);
    const t = scaleVec3(baseT, 1 / scaleY);

    // Include the generated vectors in the lookup key so orientation matters
    const key = `${texture.name}_${texture.offsetX}_${texture.offsetY}_${texture.rotation}_${texture.scaleX}_${texture.scaleY}_${s.x},${s.y},${s.z}_${t.x},${t.y},${t.z}`;

    if (this.lookup.has(key)) {
      return this.lookup.get(key)!;
    }

    const ti: BspTexInfo = {
      s,
      sOffset: texture.offsetX || 0,
      t,
      tOffset: texture.offsetY || 0,
      flags: 0,
      value: 0,
      texture: texture.name,
      nextTexInfo: -1
    };

    const index = this.texInfos.length;
    this.texInfos.push(ti);
    this.lookup.set(key, index);

    return index;
  }
}

export class BspCompiler {
  private planeSet = new PlaneSet();
  private texInfoManager = new TexInfoManager();

  // Internal state
  private compileBrushes: CompileBrush[] = [];
  private mapBrushes: MapBrush[] = [];

  constructor(
    private options: CompilerOptions = {},
    shared?: { planeSet: PlaneSet; texInfoManager: TexInfoManager }
  ) {
    if (shared) {
      this.planeSet = shared.planeSet;
      this.texInfoManager = shared.texInfoManager;
    }
  }

  /**
   * Compiles the world, and each entity that has brushes (func_door, trigger_*, ...) as a submodel of
   * its own, as qbsp does: its brushes make a tree of their own whose head node the entity's
   * `model "*N"` names, model 0 being the world. Every submodel shares the world's planes and
   * texinfos, and is compiled first so the plane list is complete when the world is.
   */
  compile(
    inputBrushes: BrushDef[],
    inputEntities: EntityDef[]
  ): CompileResult {
    const subs: BspData[] = [];
    const entities = inputEntities.map((e) => {
      if (!e.brushes?.length) return e;
      const sub = new BspCompiler(
        { ...this.options, noLighting: true, noVis: true },
        { planeSet: this.planeSet, texInfoManager: this.texInfoManager },
      );
      // As qbsp: a submodel's brushes are relative to the entity's origin, which the game adds back
      // when it places the model, so brushes written in world space move by -origin.
      const o = (e.properties.origin ?? '').trim().split(/\s+/).map(Number);
      const shift = o.length === 3 && o.every(Number.isFinite) ? { x: o[0]!, y: o[1]!, z: o[2]! } : null;
      const brushes = shift
        ? e.brushes.map((b) => ({ ...b, sides: b.sides.map((side) => ({ ...side, plane: { normal: side.plane.normal, dist: side.plane.dist - dotVec3(side.plane.normal, shift) } })) }))
        : e.brushes;
      subs.push(sub.compileModel(brushes, []).bsp);
      const { brushes: _brushes, ...rest } = e;
      return { ...rest, properties: { ...e.properties, model: `*${subs.length}` } };
    });
    const world = this.compileModel(inputBrushes, entities);
    if (!subs.length) return world;
    const bsp = mergeSubmodels(world.bsp, subs);
    return { bsp, stats: { ...world.stats, nodes: bsp.nodes.length, leafs: bsp.leafs.length, faces: bsp.faces.length, brushes: bsp.brushes.length, edges: bsp.edges.length, vertices: bsp.vertices.length } };
  }

  private compileModel(
    inputBrushes: BrushDef[],
    inputEntities: EntityDef[]
  ): CompileResult {
    // 1. Prepare Brushes
    this.prepareBrushes(inputBrushes);

    // 2. CSG Operations
    if (this.options.verbose) console.log('Processing CSG...');
    const csgBrushes = processCsg(
      this.compileBrushes,
      this.planeSet,
      {
        preserveDetail: this.options.preserveDetail,
        verbose: this.options.verbose
      }
    );

    // 3. Build BSP Tree
    if (this.options.verbose) console.log('Building BSP Tree...');
    const root = buildTree(csgBrushes, this.planeSet, new Set());

    // 4. Extract Faces
    if (this.options.verbose) console.log('Extracting Faces...');
    let faces = extractFaces(root, this.planeSet.getPlanes());

    // 5. Merge Faces
    if (this.options.verbose) console.log('Merging Faces...');
    faces = mergeCoplanarFaces(faces);

    // 5b. Subdivide Faces (id's qbsp3/faces.c:SubdivideFace / Mod_LoadFaces 256-unit extent limit)
    if (this.options.verbose) console.log('Subdividing Faces...');
    faces = subdivideFaces(faces, this.texInfoManager.getTexInfos());

    // 6. Fix T-Junctions
    if (this.options.verbose) console.log('Fixing T-Junctions...');
    faces = fixTJunctions(faces);

    // 7. Assign Faces to Nodes
    if (this.options.verbose) console.log('Assigning Faces to Nodes...');
    const faceMap = assignFacesToNodes(faces, root, this.planeSet.getPlanes());

    // 8. Flatten Tree / Generate Models
    if (this.options.verbose) console.log('Flattening Tree...');
    const flattened = flattenTree(root, faceMap);

    // 9. Build Edges & Vertices
    if (this.options.verbose) console.log('Building Edges...');
    const edgeData = buildEdges(flattened.serializedFaces);

    // A face names the node's (positive) plane and says by its side which way it faces, as qbsp
    // writes it (faces.c: `f->planenum & ~1`, side `f->planenum & 1`).
    const facePlanes = flattened.serializedFaces.map((f) => this.planeSet.positive(f.planeNum));

    // 10. Generate Output Data
    const planes = this.planeSet.getPlanes().map(p => ({
      normal: p.normal,
      dist: p.dist,
      type: p.type
    }));

    // Generate BspBrush and BspBrushSide lumps
    const bspBrushes: BspBrush[] = [];
    const bspBrushSides: BspBrushSide[] = [];

    for (const mapBrush of this.mapBrushes) {
      const firstSide = bspBrushSides.length;
      let numSides = 0;

      for (const side of mapBrush.sides) {
        bspBrushSides.push({
          planeIndex: side.planeNum,
          texInfo: side.texInfo
        });
        numSides++;
      }

      bspBrushes.push({
        firstSide,
        numSides,
        contents: mapBrush.contents
      });
    }

    // Update BspFaces with edge indices
    const faceMetadata: { firstEdge: number, numEdges: number }[] = [];
    let currentEdgeOffset = 0;

    for (const f of flattened.serializedFaces) {
      const num = f.winding.numPoints;
      faceMetadata.push({ firstEdge: currentEdgeOffset, numEdges: num });
      currentEdgeOffset += num;
    }

    const finalFaces: BspFace[] = flattened.serializedFaces.map((f, i) => {
      const meta = faceMetadata[i];
      const facePlane = planes[facePlanes[i]!]!;
      const faceWindingPlane = windingPlane(f.winding);
      const side = dotVec3(faceWindingPlane.normal, facePlane.normal) > 0 ? 0 : 1;

      return {
        planeIndex: facePlanes[i]!,
        side: side,
        firstEdge: meta.firstEdge,
        numEdges: meta.numEdges,
        texInfo: f.texInfo,
        styles: [0, 0, 0, 0],
        lightOffset: -1
      };
    });

    // 11. Lighting
    // Explicitly cast to Uint8Array to avoid ArrayBuffer mismatch in older TS/Node envs
    let lightMaps = new Uint8Array(0) as Uint8Array;
    if (!this.options.noLighting) {
      if (this.options.verbose) console.log('Generating Lighting...');

      const compilePlanes = this.planeSet.getPlanes();
      const texInfos = this.texInfoManager.getTexInfos();
      const compileFaces = flattened.serializedFaces;

      if (this.options.fastLighting || !this.options.radiosity) {
        const lights = parseLights(inputEntities as any);
        const packed = computeFastLighting(
          compileFaces,
          texInfos,
          lights,
          root,
          compilePlanes
        );

        lightMaps = packed.data;

        for (let i = 0; i < finalFaces.length; i++) {
          const offset = packed.faceOffsets[i];
          if (offset >= 0) {
            (finalFaces[i] as any).lightOffset = offset;
            (finalFaces[i] as any).styles = packed.faceStyles[i];
          } else {
            (finalFaces[i] as any).lightOffset = -1;
            (finalFaces[i] as any).styles = [255, 255, 255, 255];
          }
        }
      } else {
        lightMaps = generateFullbrightLighting(
            finalFaces,
            edgeData.vertices,
            this.texInfoManager.getTexInfos(),
            edgeData.surfEdges,
            edgeData.edges,
            planes
        ) as Uint8Array;
      }
    }

    // 12. Visibility
    if (this.options.verbose) console.log('Generating Visibility...');
    let maxCluster = -1;
    for (const l of flattened.leafs) {
      if (l.cluster !== undefined && l.cluster > maxCluster) maxCluster = l.cluster;
    }
    const numClusters = maxCluster + 1;

    let visibility: BspVisibility | undefined = undefined;

    if (this.options.noVis || numClusters === 0) {
      visibility = generateTrivialVis(numClusters);
    } else {
      // 12a. Generate Portals
      const portals = generatePortals(
        root,
        planes,
        {
          x: flattened.nodes[0]?.mins?.[0] || 0,
          y: flattened.nodes[0]?.mins?.[1] || 0,
          z: flattened.nodes[0]?.mins?.[2] || 0
        },
        {
          x: flattened.nodes[0]?.maxs?.[0] || 0,
          y: flattened.nodes[0]?.maxs?.[1] || 0,
          z: flattened.nodes[0]?.maxs?.[2] || 0
        }
      );

      // 12b. Compute Visibility
      visibility = computeVisibility(portals, numClusters, {
        fast: this.options.fastVis,
        onProgress: (p) => this.options.onProgress?.('vis', p)
      });
    }

    // 13. Entities
    const entityString = serializeEntities(inputEntities);

    // 14. Assemble BSP
    const bsp: BspData = {
      header: { version: BSP_VERSION, lumps: new Map() },
      entities: { raw: entityString },
      planes,
      vertices: edgeData.vertices,
      nodes: flattened.nodes,
      texInfo: this.texInfoManager.getTexInfos(),
      faces: finalFaces,
      lightMaps,
      lightMapInfo: [],
      leafs: flattened.leafs,
      leafLists: {
        leafFaces: flattened.leafFacesList,
        leafBrushes: flattened.leafBrushesList
      },
      edges: edgeData.edges,
      surfEdges: edgeData.surfEdges, // Int32Array
      models: [{
        mins: flattened.nodes[0]?.mins ? {
            x: flattened.nodes[0].mins[0],
            y: flattened.nodes[0].mins[1],
            z: flattened.nodes[0].mins[2]
        } : {x:0, y:0, z:0},
        maxs: flattened.nodes[0]?.maxs ? {
            x: flattened.nodes[0].maxs[0],
            y: flattened.nodes[0].maxs[1],
            z: flattened.nodes[0].maxs[2]
        } : {x:0, y:0, z:0},
        origin: { x: 0, y: 0, z: 0 },
        headNode: 0,
        firstFace: 0,
        numFaces: finalFaces.length
      }], // Model 0
      brushes: bspBrushes,
      brushSides: bspBrushSides,
      visibility,
      areas: [],
      areaPortals: []
    };

    return {
      bsp: fillLeafFacesAndBounds(bsp),
      stats: {
        planes: planes.length,
        nodes: flattened.nodes.length,
        leafs: flattened.leafs.length,
        faces: finalFaces.length,
        brushes: bspBrushes.length,
        edges: edgeData.edges.length,
        vertices: edgeData.vertices.length
      }
    };
  }

  private prepareBrushes(inputBrushes: BrushDef[]) {
    // Clear previous state
    this.compileBrushes = [];
    this.mapBrushes = [];

    for (const def of inputBrushes) {
      const sides: CompileSide[] = [];
      const brushPlanes: { normal: Vec3; dist: number }[] = [];

      for (const sideDef of def.sides) {
        const planeNum = this.planeSet.findOrAdd(sideDef.plane.normal, sideDef.plane.dist);
        const texInfo = this.texInfoManager.findOrAdd(sideDef.texture, sideDef.plane.normal);

        brushPlanes.push({ normal: sideDef.plane.normal, dist: sideDef.plane.dist });

        sides.push({
          planeNum,
          texInfo,
          visible: true,
          tested: false,
          bevel: false,
          winding: undefined
        });
      }

      for (let i = 0; i < sides.length; i++) {
        const side = sides[i];
        const plane = brushPlanes[i];

        let w: import('@quake2ts/shared').Winding | null = baseWindingForPlane(plane.normal, plane.dist);

        for (let j = 0; j < brushPlanes.length; j++) {
          if (i === j) continue;
          if (!w) break;
          const clipPlane = brushPlanes[j];
          const split = splitWinding(w, clipPlane.normal, clipPlane.dist);
          w = split.back;
        }

        if (w) {
          side.winding = w;
        } else {
          side.visible = false;
        }
      }

      const mapBrush: MapBrush = {
        entityNum: 0, // Default worldspawn
        brushNum: this.mapBrushes.length,
        original: def, // Assigned matching type change
        sides,
        contents: def.contents ?? CONTENTS_SOLID,
        bounds: createEmptyBounds3()
      };

      const compileBrush: CompileBrush = {
        original: mapBrush,
        sides,
        bounds: createEmptyBounds3(),
        next: null
      };

      updateBrushBounds(compileBrush);
      mapBrush.bounds = compileBrush.bounds;

      addBoxBevels(compileBrush, this.planeSet);

      this.compileBrushes.push(compileBrush);
      this.mapBrushes.push(mapBrush);
    }
  }
}

/**
 * Appends each submodel's tree to the world's lumps and lists it as model 1, 2, ... Leaf 0 (the
 * solid leaf) stays shared; a submodel's other leaves come after the world's, with cluster -1 as
 * qbsp gives them, since the world's visibility knows nothing of them.
 */
function mergeSubmodels(world: BspData, subs: BspData[]): BspData {
  const vertices = [...world.vertices];
  const edges = [...world.edges];
  const surfEdges: number[] = Array.from(world.surfEdges);
  const nodes = [...world.nodes];
  const leafs = [...world.leafs];
  const faces = [...world.faces];
  const brushes = [...world.brushes];
  const brushSides = [...world.brushSides];
  const leafFaces = [...world.leafLists.leafFaces];
  const leafBrushes = [...world.leafLists.leafBrushes];
  const models = [...world.models];

  for (const sub of subs) {
    const vertexBase = vertices.length;
    const edgeBase = edges.length - 1; // sub edge i (i >= 1) becomes edgeBase + i
    const surfEdgeBase = surfEdges.length;
    const nodeBase = nodes.length;
    const leafBase = leafs.length - 1; // sub leaf l (l >= 1) becomes leafBase + l
    const faceBase = faces.length;
    const brushBase = brushes.length;
    const sideBase = brushSides.length;
    const leafAt = (l: number) => (l === 0 ? 0 : leafBase + l);

    vertices.push(...sub.vertices);
    for (let i = 1; i < sub.edges.length; i++) {
      const [a, b] = sub.edges[i]!.vertices;
      edges.push({ vertices: [a + vertexBase, b + vertexBase] });
    }
    for (const se of sub.surfEdges) surfEdges.push(se < 0 ? -(-se + edgeBase) : se + edgeBase);
    for (const n of sub.nodes) {
      const child = (c: number) => (c >= 0 ? c + nodeBase : -(leafAt(-c - 1) + 1));
      nodes.push({ ...n, children: [child(n.children[0]), child(n.children[1])], firstFace: n.firstFace + faceBase });
    }
    sub.leafs.forEach((l, i) => {
      if (i === 0) return;
      // a brush model is drawn from its face range, so no leaf lists its faces
      leafs.push({ ...l, cluster: -1, numLeafFaces: 0 });
      leafFaces.push([]);
      leafBrushes.push((sub.leafLists.leafBrushes[i] ?? []).map((b) => b + brushBase));
    });
    for (const f of sub.faces) faces.push({ ...f, firstEdge: f.firstEdge + surfEdgeBase, lightOffset: -1 });
    for (const b of sub.brushes) brushes.push({ ...b, firstSide: b.firstSide + sideBase });
    brushSides.push(...sub.brushSides);
    const model = sub.models[0]!;
    models.push({ ...model, headNode: nodeBase, firstFace: faceBase, numFaces: sub.faces.length });
  }

  return {
    ...world,
    vertices,
    edges,
    surfEdges: Int32Array.from(surfEdges),
    nodes,
    leafs,
    faces,
    brushes,
    brushSides,
    leafLists: { leafFaces, leafBrushes },
    models,
  };
}
