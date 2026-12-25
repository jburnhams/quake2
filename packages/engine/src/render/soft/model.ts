import type { SoftImageManager } from './image.js';
import { dotProduct, f, vectorLength, type Vec3 } from './math.js';
import type { SoftFileSource, SoftImage } from './types.js';

// r_model.h surface flags (distinct from texinfo TEX_SURF_* flags)
export const SURF_PLANEBACK = 2;
export const SURF_DRAWSKY = 4;
export const SURF_DRAWTURB = 0x10;
export const SURF_DRAWBACKGROUND = 0x40;
export const SURF_DRAWSKYBOX = 0x80;
export const SURF_FLOW = 0x100;

// qfiles.h texinfo SURF_* flags
export const TEX_SURF_LIGHT = 1;
export const TEX_SURF_SLICK = 2;
export const TEX_SURF_SKY = 4;
export const TEX_SURF_WARP = 8;
export const TEX_SURF_TRANS33 = 0x10;
export const TEX_SURF_TRANS66 = 0x20;
export const TEX_SURF_FLOWING = 0x40;
export const TEX_SURF_NODRAW = 0x80;

export const CONTENTS_NODE = -1;
export const CONTENTS_SOLID = 1;

export const MAXLIGHTMAPS = 4;
export const MIPLEVELS = 4;
export const MAX_MOD_KNOWN = 256;
export const MAX_MD2SKINS = 32;
export const MAX_SKINNAME = 64;
export const MAX_LBM_HEIGHT = 480;
export const MAX_VERTS = 2048;

export const BSPVERSION = 38;
export const ALIAS_VERSION = 8;
export const SPRITE_VERSION = 2;

export const IDBSPHEADER = 0x50534249; // "IBSP"
export const IDALIASHEADER = 0x32504449; // "IDP2"
export const IDSPRITEHEADER = 0x32534449; // "IDS2"

export const MAX_MAP_LEAFS = 65536;
export const MAX_MAP_VERTS = 65536;
export const MAX_MAP_FACES = 65536;
export const MAX_MAP_EDGES = 128000;
export const DVIS_PVS = 0;

const LUMP_PLANES = 1;
const LUMP_VERTEXES = 2;
const LUMP_VISIBILITY = 3;
const LUMP_NODES = 4;
const LUMP_TEXINFO = 5;
const LUMP_FACES = 6;
const LUMP_LIGHTING = 7;
const LUMP_LEAFS = 8;
const LUMP_LEAFFACES = 9;
const LUMP_EDGES = 11;
const LUMP_SURFEDGES = 12;
const LUMP_MODELS = 13;

export interface SoftVertex {
  position: Vec3;
}

export interface SoftPlane {
  normal: Vec3;
  dist: number;
  type: number;
  signbits: number;
}

/**
 * Port of r_model.h:medge_t.
 * Instead of C byte-offset bit packing (which collides with edge index 0),
 * `cachedEdgeIndex` is the index into `state.edges` (-1 = uncached),
 * `cachedEdgeReversed` records whether vertex order was swapped, and
 * `cachedClipFrame` stores `state.r_framecount` when the edge was fully
 * clipped (matching `FULLY_CLIPPED_CACHED`).
 */
export interface SoftEdgeRec {
  v0: number;
  v1: number;
  cachedEdgeIndex: number;
  cachedEdgeReversed: boolean;
  cachedClipFrame: number;
}

export interface SoftTexInfo {
  vecs: [
    [number, number, number, number],
    [number, number, number, number],
  ];
  mipadjust: number;
  image: SoftImage | null;
  flags: number;
  numframes: number;
  next: SoftTexInfo | null;
}

export interface SoftSurfCache {
  next: SoftSurfCache | null;
  ownerSurface: SoftSurface | null;
  ownerMip: number;
  lightadj: Int32Array;
  dlight: number;
  size: number;
  width: number;
  height: number;
  mipscale: number;
  image: SoftImage | null;
  data: Uint8Array;
}

export interface SoftSurface {
  visframe: number;
  dlightframe: number;
  dlightbits: number;
  plane: SoftPlane;
  flags: number;
  firstedge: number;
  numedges: number;
  cachespots: [
    SoftSurfCache | null,
    SoftSurfCache | null,
    SoftSurfCache | null,
    SoftSurfCache | null,
  ];
  texturemins: [number, number];
  extents: [number, number];
  texinfo: SoftTexInfo;
  styles: Uint8Array;
  /** Subarray view into model.lightdata, or null if no lightmap samples. */
  samples: Uint8Array | null;
  nextalphasurface: SoftSurface | null;
}

/**
 * Unified representation of r_model.h:mnode_t and mleaf_t.
 * Internal nodes have `contents === CONTENTS_NODE` (-1); leafs have any other value.
 */
export interface SoftNode {
  /** Index within model.nodes (internal node) or model.leafs (leaf). */
  index: number;
  contents: number;
  visframe: number;
  minmaxs: Int16Array;
  parent: SoftNode | null;
  // node specific
  plane: SoftPlane | null;
  children: [SoftNode | null, SoftNode | null];
  firstsurface: number;
  numsurfaces: number;
  // leaf specific
  cluster: number;
  area: number;
  firstmarksurface: number;
  nummarksurfaces: number;
  key: number;
}

export interface SoftSubmodel {
  mins: Vec3;
  maxs: Vec3;
  origin: Vec3;
  headnode: number;
  firstface: number;
  numfaces: number;
}

export interface SoftMd2Frame {
  scale: Vec3;
  translate: Vec3;
  name: string;
  /** Raw dtrivertx_t bytes: numXyz * 4 (v0, v1, v2, lightnormalindex). */
  verts: Uint8Array;
}

export interface SoftMd2Data {
  skinwidth: number;
  skinheight: number;
  framesize: number;
  numSkins: number;
  numXyz: number;
  numSt: number;
  numTris: number;
  numGlcmds: number;
  numFrames: number;
  skinNames: string[];
  stS: Int16Array;
  stT: Int16Array;
  triXyz: Int16Array;
  triSt: Int16Array;
  frames: SoftMd2Frame[];
  glcmds: Int32Array;
}

export interface SoftSpriteFrame {
  width: number;
  height: number;
  originX: number;
  originY: number;
  name: string;
}

export interface SoftSpriteData {
  ident: number;
  version: number;
  numframes: number;
  frames: SoftSpriteFrame[];
}

export interface SoftVisData {
  numclusters: number;
  /** Interleaved PVS/PHS offsets: bitofs[cluster * 2 + DVIS_PVS|DVIS_PHS]. */
  bitofs: Int32Array;
  raw: Uint8Array;
}

export type SoftModelType = 'bad' | 'brush' | 'sprite' | 'alias';

export interface SoftModel {
  name: string;
  registrationSequence: number;
  type: SoftModelType;
  numframes: number;
  flags: number;
  mins: Vec3;
  maxs: Vec3;
  clipbox: boolean;
  clipmins: Vec3;
  clipmaxs: Vec3;
  // brush model
  firstmodelsurface: number;
  nummodelsurfaces: number;
  numsubmodels: number;
  submodels: SoftSubmodel[];
  numplanes: number;
  planes: SoftPlane[];
  numleafs: number;
  leafs: SoftNode[];
  numvertexes: number;
  vertexes: SoftVertex[];
  numedges: number;
  edges: SoftEdgeRec[];
  numnodes: number;
  firstnode: number;
  nodes: SoftNode[];
  numtexinfo: number;
  texinfo: SoftTexInfo[];
  numsurfaces: number;
  surfaces: SoftSurface[];
  numsurfedges: number;
  surfedges: Int32Array;
  nummarksurfaces: number;
  marksurfaces: SoftSurface[];
  vis: SoftVisData | null;
  lightdata: Uint8Array | null;
  // alias models and sprites
  skins: (SoftImage | null)[];
  md2: SoftMd2Data | null;
  sprite: SoftSpriteData | null;
  extradatasize: number;
}

interface Lump {
  fileofs: number;
  filelen: number;
}

function createEmptyPlane(): SoftPlane {
  return { normal: [0, 0, 0], dist: 0, type: 0, signbits: 0 };
}

function createEmptyTexInfo(): SoftTexInfo {
  return {
    vecs: [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
    mipadjust: 0,
    image: null,
    flags: 0,
    numframes: 0,
    next: null,
  };
}

function createEmptyEdgeRec(): SoftEdgeRec {
  return {
    v0: 0,
    v1: 0,
    cachedEdgeIndex: -1,
    cachedEdgeReversed: false,
    cachedClipFrame: 0,
  };
}

function createEmptySurface(): SoftSurface {
  return {
    visframe: 0,
    dlightframe: 0,
    dlightbits: 0,
    plane: createEmptyPlane(),
    flags: 0,
    firstedge: 0,
    numedges: 0,
    cachespots: [null, null, null, null],
    texturemins: [0, 0],
    extents: [0, 0],
    texinfo: createEmptyTexInfo(),
    styles: new Uint8Array(MAXLIGHTMAPS),
    samples: null,
    nextalphasurface: null,
  };
}

export function createEmptyModel(): SoftModel {
  return {
    name: '',
    registrationSequence: 0,
    type: 'bad',
    numframes: 0,
    flags: 0,
    mins: [0, 0, 0],
    maxs: [0, 0, 0],
    clipbox: false,
    clipmins: [0, 0, 0],
    clipmaxs: [0, 0, 0],
    firstmodelsurface: 0,
    nummodelsurfaces: 0,
    numsubmodels: 0,
    submodels: [],
    numplanes: 0,
    planes: [],
    numleafs: 0,
    leafs: [],
    numvertexes: 0,
    vertexes: [],
    numedges: 0,
    edges: [],
    numnodes: 0,
    firstnode: 0,
    nodes: [],
    numtexinfo: 0,
    texinfo: [],
    numsurfaces: 0,
    surfaces: [],
    numsurfedges: 0,
    surfedges: new Int32Array(0),
    nummarksurfaces: 0,
    marksurfaces: [],
    vis: null,
    lightdata: null,
    skins: new Array<SoftImage | null>(MAX_MD2SKINS).fill(null),
    md2: null,
    sprite: null,
    extradatasize: 0,
  };
}

function readCString(bytes: Uint8Array, offset: number, maxLen: number): string {
  const end = Math.min(bytes.length, offset + maxLen);
  let out = '';
  for (let i = offset; i < end; i++) {
    const ch = bytes[i]!;
    if (ch === 0) {
      break;
    }
    out += String.fromCharCode(ch);
  }
  return out;
}

function readLump(view: DataView, index: number): Lump {
  const ofs = 8 + index * 8;
  return {
    fileofs: view.getInt32(ofs, true),
    filelen: view.getInt32(ofs + 4, true),
  };
}

function toInt16(n: number): number {
  return (n << 16) >> 16;
}

export interface SoftModelCallbacks {
  onWorldLoaded?: (world: SoftModel) => void;
  onFlushCaches?: () => void;
  onResetViewCluster?: () => void;
  onNewMap?: () => void;
}

/**
 * Port of ref_soft/r_model.c model loading, caching, and BSP visibility queries.
 */
export class SoftModelManager {
  readonly files: SoftFileSource;
  readonly images: SoftImageManager;
  readonly modKnown: SoftModel[] = [];
  readonly modInline: SoftModel[] = [];
  readonly modNovis: Uint8Array = new Uint8Array(MAX_MAP_LEAFS / 8).fill(0xff);
  readonly rLeafToVis: Int32Array = new Int32Array(MAX_MAP_LEAFS);
  readonly rVisToLeaf: Int32Array = new Int32Array(MAX_MAP_LEAFS);
  private readonly decompressedVis: Uint8Array = new Uint8Array(MAX_MAP_LEAFS / 8);

  modNumKnown = 0;
  rNumVisLeafs = 0;
  registrationSequence = 1;
  worldModel: SoftModel | null = null;

  onWorldLoaded?: (world: SoftModel) => void;
  onFlushCaches?: () => void;
  onResetViewCluster?: () => void;
  onNewMap?: () => void;

  constructor(
    files: SoftFileSource,
    images: SoftImageManager,
    callbacks: SoftModelCallbacks = {},
  ) {
    this.files = files;
    this.images = images;
    this.onWorldLoaded = callbacks.onWorldLoaded;
    this.onFlushCaches = callbacks.onFlushCaches;
    this.onResetViewCluster = callbacks.onResetViewCluster;
    this.onNewMap = callbacks.onNewMap;

    for (let i = 0; i < MAX_MOD_KNOWN; i++) {
      this.modKnown.push(createEmptyModel());
      this.modInline.push(createEmptyModel());
    }
  }

  /**
   * Port of ref_soft/r_model.c:Mod_ForName.
   */
  forName(name: string, crash = false): SoftModel | null {
    if (!name) {
      throw new Error('Mod_ForName: NULL name');
    }

    // inline models are grabbed only from worldmodel
    if (name[0] === '*') {
      const i = parseInt(name.slice(1), 10) || 0;
      if (i < 1 || !this.worldModel || i >= this.worldModel.numsubmodels) {
        throw new Error('bad inline model number');
      }
      return this.modInline[i]!;
    }

    // search the currently loaded models
    for (let i = 0; i < this.modNumKnown; i++) {
      const mod = this.modKnown[i]!;
      if (mod.name === name) {
        return mod;
      }
    }

    // find a free model slot
    let slot = 0;
    for (; slot < this.modNumKnown; slot++) {
      if (!this.modKnown[slot]!.name) {
        break;
      }
    }
    if (slot === this.modNumKnown) {
      if (this.modNumKnown === MAX_MOD_KNOWN) {
        throw new Error('mod_numknown == MAX_MOD_KNOWN');
      }
      this.modNumKnown++;
    }

    const mod = this.modKnown[slot]!;
    mod.name = name;

    const bytes = this.files.readFile(name);
    if (!bytes) {
      if (crash) {
        throw new Error(`Mod_NumForName: ${name} not found`);
      }
      mod.name = '';
      return null;
    }

    if (bytes.length < 4) {
      throw new Error(`Mod_NumForName: unknown fileid for ${name}`);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ident = view.getInt32(0, true);

    switch (ident) {
      case IDALIASHEADER:
        this.loadAliasModel(mod, bytes, view);
        break;
      case IDSPRITEHEADER:
        this.loadSpriteModel(mod, bytes, view);
        break;
      case IDBSPHEADER:
        this.loadBrushModel(mod, slot, bytes, view);
        break;
      default:
        throw new Error(`Mod_NumForName: unknown fileid for ${name}`);
    }

    mod.extradatasize = bytes.length;
    return mod;
  }

  /**
   * Port of ref_soft/r_model.c:Mod_PointInLeaf.
   */
  pointInLeaf(p: readonly [number, number, number], model: SoftModel): SoftNode {
    if (!model || model.nodes.length === 0) {
      throw new Error('Mod_PointInLeaf: bad model');
    }

    let node: SoftNode = model.nodes[0]!;
    while (true) {
      if (node.contents !== CONTENTS_NODE) {
        return node;
      }
      const plane = node.plane!;
      const d = f(dotProduct(p, plane.normal) - plane.dist);
      node = d > 0 ? node.children[0]! : node.children[1]!;
    }
  }

  /**
   * Port of ref_soft/r_model.c:Mod_DecompressVis.
   */
  decompressVis(inOffset: number, model: SoftModel): Uint8Array {
    const out = this.decompressedVis;
    const vis = model.vis;
    if (!vis) {
      return this.modNovis;
    }
    const row = (vis.numclusters + 7) >> 3;
    const raw = vis.raw;

    if (inOffset < 0 || inOffset >= raw.length) {
      for (let i = 0; i < row; i++) {
        out[i] = 0xff;
      }
      return out;
    }

    let inPos = inOffset;
    let outPos = 0;
    do {
      const b = raw[inPos] ?? 0;
      if (b !== 0) {
        out[outPos++] = b;
        inPos++;
        continue;
      }

      let c = raw[inPos + 1] ?? 0;
      inPos += 2;
      while (c > 0) {
        if (outPos < out.length) {
          out[outPos] = 0;
        }
        outPos++;
        c--;
      }
    } while (outPos < row);

    return out;
  }

  /**
   * Port of ref_soft/r_model.c:Mod_ClusterPVS.
   */
  clusterPVS(cluster: number, model: SoftModel): Uint8Array {
    if (cluster === -1 || !model.vis) {
      return this.modNovis;
    }
    const offset = model.vis.bitofs[cluster * 2 + DVIS_PVS] ?? 0;
    return this.decompressVis(offset, model);
  }

  /**
   * Port of ref_soft/r_model.c:R_BeginRegistration.
   */
  beginRegistration(model: string, flushmap = false): SoftModel | null {
    this.registrationSequence = (this.registrationSequence + 1) | 0;
    this.images.registrationSequence = this.registrationSequence;
    this.onResetViewCluster?.();

    const fullname = `maps/${model}.bsp`;
    this.onFlushCaches?.();

    const first = this.modKnown[0]!;
    if (first.name !== fullname || flushmap) {
      this.free(first);
    }

    this.worldModel = this.registerModel(fullname);
    this.onNewMap?.();
    return this.worldModel;
  }

  /**
   * Port of ref_soft/r_model.c:R_RegisterModel.
   */
  registerModel(name: string): SoftModel | null {
    const mod = this.forName(name, false);
    if (!mod) {
      return null;
    }

    mod.registrationSequence = this.registrationSequence;

    if (mod.type === 'sprite' && mod.sprite) {
      for (let i = 0; i < mod.sprite.numframes; i++) {
        mod.skins[i] = this.images.findImage(mod.sprite.frames[i]!.name, 'sprite');
      }
    } else if (mod.type === 'alias' && mod.md2) {
      for (let i = 0; i < mod.md2.numSkins; i++) {
        mod.skins[i] = this.images.findImage(mod.md2.skinNames[i]!, 'skin');
      }
      mod.numframes = mod.md2.numFrames;
    } else if (mod.type === 'brush') {
      for (let i = 0; i < mod.numtexinfo; i++) {
        const image = mod.texinfo[i]!.image;
        if (image) {
          image.registrationSequence = this.registrationSequence;
        }
      }
    }

    return mod;
  }

  /**
   * Port of ref_soft/r_model.c:R_EndRegistration.
   */
  endRegistration(): void {
    for (let i = 0; i < this.modNumKnown; i++) {
      const mod = this.modKnown[i]!;
      if (!mod.name) {
        continue;
      }
      if (mod.registrationSequence !== this.registrationSequence) {
        this.free(mod);
      }
    }
    this.images.freeUnusedImages();
  }

  /**
   * Port of ref_soft/r_model.c:Mod_Free.
   */
  free(mod: SoftModel): void {
    const idx = this.modKnown.indexOf(mod);
    if (idx !== -1) {
      this.modKnown[idx] = createEmptyModel();
    } else {
      Object.assign(mod, createEmptyModel());
    }
    if (this.worldModel === mod) {
      this.worldModel = null;
    }
  }

  /**
   * Port of ref_soft/r_model.c:Mod_FreeAll.
   */
  freeAll(): void {
    for (let i = 0; i < this.modNumKnown; i++) {
      const mod = this.modKnown[i]!;
      if (mod.extradatasize) {
        this.free(mod);
      }
    }
  }

  private loadBrushModel(mod: SoftModel, slot: number, bytes: Uint8Array, view: DataView): void {
    mod.type = 'brush';
    if (slot !== 0) {
      throw new Error('Loaded a brush model after the world');
    }

    if (bytes.length < 8 + 19 * 8) {
      throw new Error(`Mod_LoadBrushModel: ${mod.name} header truncated`);
    }

    const version = view.getInt32(4, true);
    if (version !== BSPVERSION) {
      throw new Error(
        `Mod_LoadBrushModel: ${mod.name} has wrong version number (${version} should be ${BSPVERSION})`,
      );
    }

    this.loadVertexes(mod, view, readLump(view, LUMP_VERTEXES));
    this.loadEdges(mod, view, readLump(view, LUMP_EDGES));
    this.loadSurfedges(mod, view, readLump(view, LUMP_SURFEDGES));
    this.loadLighting(mod, bytes, readLump(view, LUMP_LIGHTING));
    this.loadPlanes(mod, view, readLump(view, LUMP_PLANES));
    this.loadTexinfo(mod, bytes, view, readLump(view, LUMP_TEXINFO));
    this.loadFaces(mod, view, readLump(view, LUMP_FACES));
    this.loadMarksurfaces(mod, view, readLump(view, LUMP_LEAFFACES));
    this.loadVisibility(mod, bytes, view, readLump(view, LUMP_VISIBILITY));
    this.loadLeafs(mod, view, readLump(view, LUMP_LEAFS));
    this.loadNodes(mod, view, readLump(view, LUMP_NODES));
    this.loadSubmodels(mod, view, readLump(view, LUMP_MODELS));

    this.rNumVisLeafs = 0;
    if (mod.nodes.length > 0) {
      this.numberLeafs(mod, mod.nodes[0]!);
    }

    // set up the submodels (matching *starmod = *loadmodel)
    for (let i = 0; i < mod.numsubmodels; i++) {
      const bm = mod.submodels[i]!;
      if (bm.headnode >= mod.numnodes) {
        throw new Error(`Inline model ${i} has bad firstnode`);
      }

      const starmod: SoftModel = {
        ...mod,
        firstmodelsurface: bm.firstface,
        nummodelsurfaces: bm.numfaces,
        firstnode: bm.headnode,
        mins: [bm.mins[0], bm.mins[1], bm.mins[2]],
        maxs: [bm.maxs[0], bm.maxs[1], bm.maxs[2]],
      };
      this.modInline[i] = starmod;

      if (i === 0) {
        mod.firstmodelsurface = starmod.firstmodelsurface;
        mod.nummodelsurfaces = starmod.nummodelsurfaces;
        mod.firstnode = starmod.firstnode;
        mod.mins = [starmod.mins[0], starmod.mins[1], starmod.mins[2]];
        mod.maxs = [starmod.maxs[0], starmod.maxs[1], starmod.maxs[2]];
      }
    }

    this.onWorldLoaded?.(mod);
  }

  private loadLighting(mod: SoftModel, bytes: Uint8Array, l: Lump): void {
    if (!l.filelen) {
      mod.lightdata = null;
      return;
    }
    const size = Math.trunc(l.filelen / 3);
    const out = new Uint8Array(size);
    let inPos = l.fileofs;
    for (let i = 0; i < size; i++, inPos += 3) {
      const r = bytes[inPos]!;
      const g = bytes[inPos + 1]!;
      const b = bytes[inPos + 2]!;
      if (r > g && r > b) {
        out[i] = r;
      } else if (g > r && g > b) {
        out[i] = g;
      } else {
        out[i] = b;
      }
    }
    mod.lightdata = out;
  }

  private numberLeafs(mod: SoftModel, node: SoftNode): void {
    if (node.contents !== CONTENTS_NODE) {
      if (node.contents & CONTENTS_SOLID) {
        return;
      }
      this.rLeafToVis[node.index] = this.rNumVisLeafs;
      this.rVisToLeaf[this.rNumVisLeafs] = node.index;
      this.rNumVisLeafs++;
      return;
    }
    this.numberLeafs(mod, node.children[0]!);
    this.numberLeafs(mod, node.children[1]!);
  }

  private loadVisibility(mod: SoftModel, bytes: Uint8Array, view: DataView, l: Lump): void {
    if (!l.filelen) {
      mod.vis = null;
      return;
    }
    const raw = bytes.slice(l.fileofs, l.fileofs + l.filelen);
    const numclusters = view.getInt32(l.fileofs, true);
    const bitofs = new Int32Array(numclusters * 2);
    for (let i = 0; i < numclusters; i++) {
      const ofs = l.fileofs + 4 + i * 8;
      bitofs[i * 2] = view.getInt32(ofs, true);
      bitofs[i * 2 + 1] = view.getInt32(ofs + 4, true);
    }
    mod.vis = { numclusters, bitofs, raw };
  }

  private loadVertexes(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 12 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 12;
    const out: SoftVertex[] = new Array(count + 8); // extra for skybox
    mod.vertexes = out;
    mod.numvertexes = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 12;
      out[i] = {
        position: [
          view.getFloat32(ofs, true),
          view.getFloat32(ofs + 4, true),
          view.getFloat32(ofs + 8, true),
        ],
      };
    }
    for (let i = count; i < count + 8; i++) {
      out[i] = { position: [0, 0, 0] };
    }
  }

  private loadSubmodels(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 48 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 48;
    const out: SoftSubmodel[] = new Array(count);
    mod.submodels = out;
    mod.numsubmodels = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 48;
      out[i] = {
        mins: [
          f(view.getFloat32(ofs, true) - 1),
          f(view.getFloat32(ofs + 4, true) - 1),
          f(view.getFloat32(ofs + 8, true) - 1),
        ],
        maxs: [
          f(view.getFloat32(ofs + 12, true) + 1),
          f(view.getFloat32(ofs + 16, true) + 1),
          f(view.getFloat32(ofs + 20, true) + 1),
        ],
        origin: [
          view.getFloat32(ofs + 24, true),
          view.getFloat32(ofs + 28, true),
          view.getFloat32(ofs + 32, true),
        ],
        headnode: view.getInt32(ofs + 36, true),
        firstface: view.getInt32(ofs + 40, true),
        numfaces: view.getInt32(ofs + 44, true),
      };
    }
  }

  private loadEdges(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 4 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 4;
    const out: SoftEdgeRec[] = new Array(count + 13); // extra for skybox
    mod.edges = out;
    mod.numedges = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 4;
      out[i] = {
        v0: view.getUint16(ofs, true),
        v1: view.getUint16(ofs + 2, true),
        cachedEdgeIndex: -1,
        cachedEdgeReversed: false,
        cachedClipFrame: 0,
      };
    }
    for (let i = count; i < count + 13; i++) {
      out[i] = createEmptyEdgeRec();
    }
  }

  private loadTexinfo(mod: SoftModel, bytes: Uint8Array, view: DataView, l: Lump): void {
    if (l.filelen % 76 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 76;
    const out: SoftTexInfo[] = new Array(count + 6); // extra for skybox
    for (let i = 0; i < count + 6; i++) {
      out[i] = createEmptyTexInfo();
    }

    mod.texinfo = out;
    mod.numtexinfo = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 76;
      const tex = out[i]!;
      for (let j = 0; j < 4; j++) {
        tex.vecs[0][j] = view.getFloat32(ofs + j * 4, true);
        tex.vecs[1][j] = view.getFloat32(ofs + (4 + j) * 4, true);
      }

      const len1 = vectorLength([tex.vecs[0][0], tex.vecs[0][1], tex.vecs[0][2]]);
      const len2 = vectorLength([tex.vecs[1][0], tex.vecs[1][1], tex.vecs[1][2]]);
      const avg = f(f(len1 + len2) / 2);

      if (avg < 0.32) {
        tex.mipadjust = 4;
      } else if (avg < 0.49) {
        tex.mipadjust = 3;
      } else if (avg < 0.99) {
        tex.mipadjust = 2;
      } else {
        tex.mipadjust = 1;
      }

      tex.flags = view.getInt32(ofs + 32, true);

      const next = view.getInt32(ofs + 72, true);
      if (next > 0) {
        tex.next = out[next] ?? null;
      }

      const texName = readCString(bytes, ofs + 40, 32);
      const name = `textures/${texName}.wal`;
      tex.image = this.images.findImage(name, 'wall');
      if (!tex.image) {
        tex.image = this.images.noTextureMip;
        tex.flags = 0;
      }
    }

    // count animation frames
    for (let i = 0; i < count; i++) {
      const tex = out[i]!;
      tex.numframes = 1;
      let step = tex.next;
      while (step && step !== tex) {
        tex.numframes++;
        step = step.next;
      }
    }
  }

  private calcSurfaceExtents(mod: SoftModel, s: SoftSurface): void {
    const mins = [f(999999), f(999999)];
    const maxs = [f(-999999), f(-999999)];
    const tex = s.texinfo;

    for (let i = 0; i < s.numedges; i++) {
      const e = mod.surfedges[s.firstedge + i]!;
      const v =
        e >= 0
          ? mod.vertexes[mod.edges[e]!.v0]!
          : mod.vertexes[mod.edges[-e]!.v1]!;
      const p = v.position;

      for (let j = 0; j < 2; j++) {
        const tv = tex.vecs[j]!;
        const val = f(
          f(f(f(p[0] * tv[0]) + f(p[1] * tv[1])) + f(p[2] * tv[2])) + tv[3],
        );
        if (val < mins[j]!) {
          mins[j] = val;
        }
        if (val > maxs[j]!) {
          maxs[j] = val;
        }
      }
    }

    for (let i = 0; i < 2; i++) {
      const bmin = Math.trunc(Math.floor(f(mins[i]! / 16)));
      const bmax = Math.trunc(Math.ceil(f(maxs[i]! / 16)));

      s.texturemins[i] = toInt16(bmin * 16);
      s.extents[i] = toInt16((bmax - bmin) * 16);
      if (s.extents[i]! < 16) {
        s.extents[i] = 16;
      }
      if (!(tex.flags & (TEX_SURF_WARP | TEX_SURF_SKY)) && s.extents[i]! > 256) {
        throw new Error('Bad surface extents');
      }
    }
  }

  private loadFaces(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 20 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 20;
    const out: SoftSurface[] = new Array(count + 6); // extra for skybox
    mod.surfaces = out;
    mod.numsurfaces = count;

    for (let surfnum = 0; surfnum < count; surfnum++) {
      const ofs = l.fileofs + surfnum * 20;
      const firstedge = view.getInt32(ofs + 4, true);
      const numedges = view.getInt16(ofs + 8, true);
      if (numedges < 3) {
        throw new Error(`Surface with ${numedges} edges`);
      }

      const planenum = view.getUint16(ofs, true);
      const side = view.getInt16(ofs + 2, true);
      const texinfoIdx = view.getInt16(ofs + 10, true);
      const lightofs = view.getInt32(ofs + 16, true);

      const styles = new Uint8Array(MAXLIGHTMAPS);
      for (let i = 0; i < MAXLIGHTMAPS; i++) {
        styles[i] = view.getUint8(ofs + 12 + i);
      }

      const surf: SoftSurface = {
        visframe: 0,
        dlightframe: 0,
        dlightbits: 0,
        plane: mod.planes[planenum]!,
        flags: side !== 0 ? SURF_PLANEBACK : 0,
        firstedge,
        numedges,
        cachespots: [null, null, null, null],
        texturemins: [0, 0],
        extents: [0, 0],
        texinfo: mod.texinfo[texinfoIdx]!,
        styles,
        samples:
          lightofs === -1 || !mod.lightdata
            ? null
            : mod.lightdata.subarray(Math.trunc(lightofs / 3)),
        nextalphasurface: null,
      };

      this.calcSurfaceExtents(mod, surf);

      if (surf.texinfo.image) {
        if (surf.texinfo.flags & TEX_SURF_SKY) {
          surf.flags |= SURF_DRAWSKY;
        } else if (surf.texinfo.flags & TEX_SURF_WARP) {
          surf.flags |= SURF_DRAWTURB;
          surf.extents[0] = 16384;
          surf.extents[1] = 16384;
          surf.texturemins[0] = -8192;
          surf.texturemins[1] = -8192;
        } else if (surf.texinfo.flags & TEX_SURF_FLOWING) {
          surf.flags |= SURF_DRAWTURB | SURF_FLOW;
          surf.extents[0] = 16384;
          surf.extents[1] = 16384;
          surf.texturemins[0] = -8192;
          surf.texturemins[1] = -8192;
        }
      }

      out[surfnum] = surf;
    }

    for (let i = count; i < count + 6; i++) {
      out[i] = createEmptySurface();
    }
  }

  private setParent(node: SoftNode, parent: SoftNode | null): void {
    node.parent = parent;
    if (node.contents !== CONTENTS_NODE) {
      return;
    }
    this.setParent(node.children[0]!, node);
    this.setParent(node.children[1]!, node);
  }

  private loadNodes(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 28 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 28;
    const out: SoftNode[] = new Array(count);
    mod.nodes = out;
    mod.numnodes = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 28;
      const minmaxs = new Int16Array(6);
      for (let j = 0; j < 3; j++) {
        minmaxs[j] = view.getInt16(ofs + 12 + j * 2, true);
        minmaxs[3 + j] = view.getInt16(ofs + 18 + j * 2, true);
      }
      const planenum = view.getInt32(ofs, true);
      out[i] = {
        index: i,
        contents: CONTENTS_NODE,
        visframe: 0,
        minmaxs,
        parent: null,
        plane: mod.planes[planenum]!,
        children: [null, null],
        firstsurface: view.getUint16(ofs + 24, true),
        numsurfaces: view.getUint16(ofs + 26, true),
        cluster: -1,
        area: 0,
        firstmarksurface: 0,
        nummarksurfaces: 0,
        key: 0,
      };
    }

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 28;
      const node = out[i]!;
      for (let j = 0; j < 2; j++) {
        const p = view.getInt32(ofs + 4 + j * 4, true);
        if (p >= 0) {
          node.children[j] = out[p]!;
        } else {
          node.children[j] = mod.leafs[-1 - p]!;
        }
      }
    }

    if (count > 0) {
      this.setParent(out[0]!, null);
    }
  }

  private loadLeafs(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 28 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 28;
    const out: SoftNode[] = new Array(count);
    mod.leafs = out;
    mod.numleafs = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 28;
      const minmaxs = new Int16Array(6);
      for (let j = 0; j < 3; j++) {
        minmaxs[j] = view.getInt16(ofs + 8 + j * 2, true);
        minmaxs[3 + j] = view.getInt16(ofs + 14 + j * 2, true);
      }
      out[i] = {
        index: i,
        contents: view.getInt32(ofs, true),
        visframe: 0,
        minmaxs,
        parent: null,
        plane: null,
        children: [null, null],
        firstsurface: 0,
        numsurfaces: 0,
        cluster: view.getInt16(ofs + 4, true),
        area: view.getInt16(ofs + 6, true),
        firstmarksurface: view.getUint16(ofs + 20, true),
        nummarksurfaces: view.getUint16(ofs + 22, true),
        key: 0,
      };
    }
  }

  private loadMarksurfaces(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 2 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 2;
    const out: SoftSurface[] = new Array(count);
    mod.marksurfaces = out;
    mod.nummarksurfaces = count;

    for (let i = 0; i < count; i++) {
      const j = view.getInt16(l.fileofs + i * 2, true);
      if (j < 0 || j >= mod.numsurfaces) {
        throw new Error('Mod_ParseMarksurfaces: bad surface number');
      }
      out[i] = mod.surfaces[j]!;
    }
  }

  private loadSurfedges(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 4 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 4;
    const out = new Int32Array(count + 24); // extra for skybox
    mod.surfedges = out;
    mod.numsurfedges = count;

    for (let i = 0; i < count; i++) {
      out[i] = view.getInt32(l.fileofs + i * 4, true);
    }
  }

  private loadPlanes(mod: SoftModel, view: DataView, l: Lump): void {
    if (l.filelen % 20 !== 0) {
      throw new Error(`MOD_LoadBmodel: funny lump size in ${mod.name}`);
    }
    const count = l.filelen / 20;
    const out: SoftPlane[] = new Array(count + 6); // extra for skybox
    mod.planes = out;
    mod.numplanes = count;

    for (let i = 0; i < count; i++) {
      const ofs = l.fileofs + i * 20;
      const nx = view.getFloat32(ofs, true);
      const ny = view.getFloat32(ofs + 4, true);
      const nz = view.getFloat32(ofs + 8, true);
      let bits = 0;
      if (nx < 0) bits |= 1;
      if (ny < 0) bits |= 2;
      if (nz < 0) bits |= 4;
      out[i] = {
        normal: [nx, ny, nz],
        dist: view.getFloat32(ofs + 12, true),
        type: view.getInt32(ofs + 16, true) & 0xff,
        signbits: bits,
      };
    }
    for (let i = count; i < count + 6; i++) {
      out[i] = createEmptyPlane();
    }
  }

  private loadAliasModel(mod: SoftModel, bytes: Uint8Array, view: DataView): void {
    if (bytes.length < 68) {
      throw new Error(`${mod.name} header truncated`);
    }

    const version = view.getInt32(4, true);
    if (version !== ALIAS_VERSION) {
      throw new Error(`${mod.name} has wrong version number (${version} should be ${ALIAS_VERSION})`);
    }

    const skinwidth = view.getInt32(8, true);
    const skinheight = view.getInt32(12, true);
    const framesize = view.getInt32(16, true);
    const numSkins = view.getInt32(20, true);
    const numXyz = view.getInt32(24, true);
    const numSt = view.getInt32(28, true);
    const numTris = view.getInt32(32, true);
    const numGlcmds = view.getInt32(36, true);
    const numFrames = view.getInt32(40, true);
    const ofsSkins = view.getInt32(44, true);
    const ofsSt = view.getInt32(48, true);
    const ofsTris = view.getInt32(52, true);
    const ofsFrames = view.getInt32(56, true);
    const ofsGlcmds = view.getInt32(60, true);
    const ofsEnd = view.getInt32(64, true);

    if (ofsEnd < 68 || ofsEnd > bytes.length) {
      throw new Error(`model ${mod.name} is truncated`);
    }
    if (skinheight > MAX_LBM_HEIGHT) {
      throw new Error(`model ${mod.name} has a skin taller than ${MAX_LBM_HEIGHT}`);
    }
    if (numXyz <= 0) {
      throw new Error(`model ${mod.name} has no vertices`);
    }
    if (numXyz > MAX_VERTS) {
      throw new Error(`model ${mod.name} has too many vertices`);
    }
    if (numSt <= 0) {
      throw new Error(`model ${mod.name} has no st vertices`);
    }
    if (numTris <= 0) {
      throw new Error(`model ${mod.name} has no triangles`);
    }
    if (numFrames <= 0) {
      throw new Error(`model ${mod.name} has no frames`);
    }

    const stS = new Int16Array(numSt);
    const stT = new Int16Array(numSt);
    for (let i = 0; i < numSt; i++) {
      const ofs = ofsSt + i * 4;
      stS[i] = view.getInt16(ofs, true);
      stT[i] = view.getInt16(ofs + 2, true);
    }

    const triXyz = new Int16Array(numTris * 3);
    const triSt = new Int16Array(numTris * 3);
    for (let i = 0; i < numTris; i++) {
      const ofs = ofsTris + i * 12;
      for (let j = 0; j < 3; j++) {
        triXyz[i * 3 + j] = view.getInt16(ofs + j * 2, true);
        triSt[i * 3 + j] = view.getInt16(ofs + 6 + j * 2, true);
      }
    }

    const frames: SoftMd2Frame[] = new Array(numFrames);
    const vertByteCount = numXyz * 4;
    for (let i = 0; i < numFrames; i++) {
      const ofs = ofsFrames + i * framesize;
      frames[i] = {
        scale: [
          view.getFloat32(ofs, true),
          view.getFloat32(ofs + 4, true),
          view.getFloat32(ofs + 8, true),
        ],
        translate: [
          view.getFloat32(ofs + 12, true),
          view.getFloat32(ofs + 16, true),
          view.getFloat32(ofs + 20, true),
        ],
        name: readCString(bytes, ofs + 24, 16),
        verts: bytes.slice(ofs + 40, ofs + 40 + vertByteCount),
      };
    }

    const glcmds = new Int32Array(numGlcmds);
    for (let i = 0; i < numGlcmds; i++) {
      glcmds[i] = view.getInt32(ofsGlcmds + i * 4, true);
    }

    const skinNames: string[] = new Array(numSkins);
    for (let i = 0; i < numSkins; i++) {
      const skinName = readCString(bytes, ofsSkins + i * MAX_SKINNAME, MAX_SKINNAME);
      skinNames[i] = skinName;
      mod.skins[i] = this.images.findImage(skinName, 'skin');
    }

    mod.type = 'alias';
    mod.numframes = numFrames;
    mod.md2 = {
      skinwidth,
      skinheight,
      framesize,
      numSkins,
      numXyz,
      numSt,
      numTris,
      numGlcmds,
      numFrames,
      skinNames,
      stS,
      stT,
      triXyz,
      triSt,
      frames,
      glcmds,
    };
  }

  private loadSpriteModel(mod: SoftModel, bytes: Uint8Array, view: DataView): void {
    if (bytes.length < 12) {
      throw new Error(`${mod.name} header truncated`);
    }

    const ident = view.getInt32(0, true);
    const version = view.getInt32(4, true);
    const numframes = view.getInt32(8, true);

    if (version !== SPRITE_VERSION) {
      throw new Error(`${mod.name} has wrong version number (${version} should be ${SPRITE_VERSION})`);
    }
    if (numframes > MAX_MD2SKINS) {
      throw new Error(`${mod.name} has too many frames (${numframes} > ${MAX_MD2SKINS})`);
    }

    const frames: SoftSpriteFrame[] = new Array(numframes);
    for (let i = 0; i < numframes; i++) {
      const ofs = 12 + i * 80;
      const width = view.getInt32(ofs, true);
      const height = view.getInt32(ofs + 4, true);
      const originX = view.getInt32(ofs + 8, true);
      const originY = view.getInt32(ofs + 12, true);
      const name = readCString(bytes, ofs + 16, MAX_SKINNAME);
      frames[i] = { width, height, originX, originY, name };
      mod.skins[i] = this.images.findImage(name, 'sprite');
    }

    mod.type = 'sprite';
    mod.numframes = numframes;
    mod.sprite = { ident, version, numframes, frames };
  }
}
