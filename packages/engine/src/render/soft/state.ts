import { drawFill } from './draw.js';
import type { SoftImageManager } from './image.js';
import {
  angleVectors,
  dotProduct,
  f,
  rTransformPlane,
  transformVector,
  vectorCopy,
  vectorNormalize,
  type Mat3x4,
  type Vec3,
} from './math.js';
import {
  MAXLIGHTMAPS,
  MAX_MAP_EDGES,
  MAX_MAP_FACES,
  MAX_MAP_VERTS,
  SURF_DRAWSKYBOX,
  SoftModelManager,
  type SoftEdgeRec,
  type SoftModel,
  type SoftNode,
  type SoftPlane,
  type SoftSurfCache,
  type SoftSurface,
  type SoftTexInfo,
  type SoftVertex,
} from './model.js';
import type { SoftFileSource, SoftImage, SoftVidDef } from './types.js';

export const MAXHEIGHT = 1200;
export const MAXWIDTH = 1600;
export const WARP_WIDTH = 320;
export const WARP_HEIGHT = 240;
export const TURB_TEX_SIZE = 64;
export const CYCLE = 128;
export const AMP = 8 * 0x10000;
export const AMP2 = 3;
export const SPEED = 20;
export const PARTICLE_Z_CLIP = 8.0;

export const NUMSTACKEDGES = 2000;
export const MINEDGES = NUMSTACKEDGES;
export const NUMSTACKSURFACES = 1000;
export const MINSURFACES = NUMSTACKSURFACES;
export const MAXSPANS = 3000;

export const CLIP_EPSILON = 0.001;
export const BACKFACE_EPSILON = 0.01;
export const NEAR_CLIP = 0.01;

export const MAXALIASVERTS = 2000;
export const ALIAS_Z_CLIP_PLANE = 4;
export const BMODEL_FULLY_CLIPPED = 0x10;

export const ALIAS_LEFT_CLIP = 1;
export const ALIAS_TOP_CLIP = 2;
export const ALIAS_RIGHT_CLIP = 4;
export const ALIAS_BOTTOM_CLIP = 8;
export const ALIAS_Z_CLIP = 16;
export const ALIAS_XY_CLIP_MASK = 15;

export const MAXVERTS = 64;
export const MAXWORKINGVERTS = 68;
export const NUM_MIPS = 4;
export const XCENTERING = 0.5;
export const YCENTERING = 0.5;

export const RDF_UNDERWATER = 1;
export const RDF_NOWORLDMODEL = 2;
export const RDF_IRGOGGLES = 4;
export const RDF_UVGOGGLES = 8;

export const RF_MINLIGHT = 1;
export const RF_VIEWERMODEL = 2;
export const RF_WEAPONMODEL = 4;
export const RF_FULLBRIGHT = 8;
export const RF_DEPTHHACK = 16;
export const RF_TRANSLUCENT = 32;
export const RF_FRAMELERP = 64;
export const RF_BEAM = 128;
export const RF_CUSTOMSKIN = 256;
export const RF_GLOW = 512;
export const RF_SHELL_RED = 1024;
export const RF_SHELL_GREEN = 2048;
export const RF_SHELL_BLUE = 4096;
export const RF_IR_VISIBLE = 0x00008000;
export const RF_SHELL_DOUBLE = 0x00010000;
export const RF_SHELL_HALF_DAM = 0x00020000;
export const RF_USE_DISGUISE = 0x00040000;

export const SHELL_RED_COLOR = 0xf2;
export const SHELL_GREEN_COLOR = 0xd0;
export const SHELL_BLUE_COLOR = 0xf3;
export const SHELL_RG_COLOR = 0xdc;
export const SHELL_RB_COLOR = 0x68;
export const SHELL_BG_COLOR = 0x78;
export const SHELL_DOUBLE_COLOR = 0xdf;
export const SHELL_HALF_DAM_COLOR = 0x90;
export const SHELL_CYAN_COLOR = 0x72;
export const SHELL_WHITE_COLOR = 0xd7;

export const MAX_LIGHTSTYLES = 256;
export const PLANE_ANYZ = 5;
export const MAX_MAP_AREAS = 256;
export const SURFCACHE_SIZE_AT_320X240 = 1024 * 768;

// ref_soft/r_misc.c:basemip
export const BASEMIP: readonly [number, number, number] = [
  f(1.0),
  f(0.5 * 0.8),
  f(0.25 * 0.8),
];

// ref_soft/r_rast.c skybox geometry tables
export const SKYBOX_PLANES: readonly number[] = [
  2, -128, 0, -128, 2, 128, 1, 128, 0, 128, 1, -128,
];
export const BOX_SURFEDGES: readonly number[] = [
  1, 2, 3, 4,
  -1, 5, 6, 7,
  8, 9, -6, 10,
  -2, -7, -9, 11,
  12, -3, -11, -8,
  -12, -10, -5, -4,
];
export const BOX_EDGES: readonly number[] = [
  1, 2, 2, 3, 3, 4, 4, 1, 1, 5, 5, 6, 6, 2, 7, 8, 8, 6, 5, 7, 8, 3, 7, 4,
];
export const BOX_FACES: readonly number[] = [0, 0, 2, 2, 2, 0];
export const BOX_VECS: readonly [Vec3, Vec3][] = [
  [[0, -1, 0], [-1, 0, 0]],
  [[0, 1, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0]],
  [[1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [0, 0, -1]],
  [[-1, 0, 0], [0, 0, -1]],
];
export const BOX_VERTS: readonly Vec3[] = [
  [-1, -1, -1],
  [-1, 1, -1],
  [1, 1, -1],
  [1, -1, -1],
  [-1, -1, 1],
  [-1, 1, 1],
  [1, -1, 1],
  [1, 1, 1],
];

// ref_soft/r_main.c skybox image suffixes and mapping
export const SKY_SUFS: readonly string[] = ['rt', 'bk', 'lf', 'ft', 'up', 'dn'];
export const R_SKYSIDEIMAGE: readonly number[] = [5, 2, 4, 1, 0, 3];

export interface SoftRefEntity {
  model: SoftModel | null;
  angles: Vec3;
  origin: Vec3;
  frame: number;
  oldorigin: Vec3;
  oldframe: number;
  backlerp: number;
  skinnum: number;
  lightstyle: number;
  alpha: number;
  skin: SoftImage | null;
  flags: number;
}

export interface SoftDLight {
  origin: Vec3;
  color: Vec3;
  intensity: number;
}

export interface SoftParticle {
  origin: Vec3;
  color: number;
  alpha: number;
}

export interface SoftLightStyle {
  rgb: Vec3;
  white: number;
}

export interface SoftRefDef {
  x: number;
  y: number;
  width: number;
  height: number;
  fovX: number;
  fovY: number;
  vieworg: Vec3;
  viewangles: Vec3;
  blend: [number, number, number, number];
  time: number;
  rdflags: number;
  areabits: Uint8Array | null;
  lightstyles: SoftLightStyle[];
  entities: SoftRefEntity[];
  dlights: SoftDLight[];
  particles: SoftParticle[];
}

export interface SoftCvars {
  sw_aliasstats: number;
  sw_allow_modex: number;
  sw_clearcolor: number;
  sw_drawflat: number;
  sw_draworder: number;
  sw_maxedges: number;
  sw_maxsurfs: number;
  sw_mipcap: number;
  sw_mipscale: number;
  sw_mode: number;
  sw_reportedgeout: number;
  sw_reportsurfout: number;
  sw_stipplealpha: number;
  sw_surfcacheoverride: number;
  sw_waterwarp: number;
  r_drawworld: number;
  r_drawentities: number;
  r_dspeeds: number;
  r_fullbright: number;
  r_lerpmodels: number;
  r_novis: number;
  r_speeds: number;
  r_lightlevel: number;
  r_lefthand: number;
  sw_lockpvs: number;
  vid_fullscreen: number;
  vid_gamma: number;
}

export interface SoftVRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SoftOldRefDef {
  vrect: SoftVRect;
  aliasvrect: SoftVRect;
  vrectright: number;
  vrectbottom: number;
  aliasvrectright: number;
  aliasvrectbottom: number;
  vrectrightedge: number;
  fvrectx: number;
  fvrecty: number;
  fvrectx_adj: number;
  fvrecty_adj: number;
  vrect_x_adj_shift20: number;
  vrectright_adj_shift20: number;
  fvrectright_adj: number;
  fvrectbottom_adj: number;
  fvrectright: number;
  fvrectbottom: number;
  horizontalFieldOfView: number;
  xOrigin: number;
  yOrigin: number;
  vieworg: Vec3;
  viewangles: Vec3;
  ambientlight: number;
}

export interface SoftClipPlane {
  normal: Vec3;
  dist: number;
  next: SoftClipPlane | null;
  leftedge: boolean;
  rightedge: boolean;
}

export interface SoftSpan {
  u: number;
  v: number;
  count: number;
  pnext: SoftSpan | null;
}

export interface SoftSurf {
  /** Stable slot index within `state.surfaces` (replaces C pointer comparison `a > b`). */
  index: number;
  next: SoftSurf | null;
  prev: SoftSurf | null;
  spans: SoftSpan | null;
  key: number;
  last_u: number;
  spanstate: number;
  flags: number;
  msurf: SoftSurface | null;
  entity: SoftRefEntity | null;
  nearzi: number;
  insubmodel: boolean;
  d_ziorigin: number;
  d_zistepu: number;
  d_zistepv: number;
}

export interface SoftEdge {
  u: number;
  u_step: number;
  prev: SoftEdge | null;
  next: SoftEdge | null;
  surfs: [number, number];
  nextremove: SoftEdge | null;
  nearzi: number;
  owner: SoftEdgeRec | null;
}

export interface SoftEmitPoint {
  u: number;
  v: number;
  s: number;
  t: number;
  zi: number;
}

export interface SoftPolyDesc {
  nump: number;
  pverts: SoftEmitPoint[];
  pixels: Uint8Array | null;
  pixel_width: number;
  pixel_height: number;
  vup: Vec3;
  vright: Vec3;
  vpn: Vec3;
  dist: number;
  s_offset: number;
  t_offset: number;
  viewer_position: Vec3;
  drawspanlet: (() => void) | null;
  stipple_parity: number;
}

export interface SoftFinalVert {
  u: number;
  v: number;
  s: number;
  t: number;
  l: number;
  zi: number;
  flags: number;
  xyz: Vec3;
}

export interface SoftAffineTriDesc {
  pskin: Uint8Array | null;
  skinwidth: number;
  skinheight: number;
  numtriangles: number;
  drawtype: number;
  seamfixupX16: number;
  do_vis_thresh: boolean;
  vis_thresh: number;
  pfinalverts: SoftFinalVert[];
  triXyz: Int16Array;
  triSt: Int16Array;
}

export interface SoftDrawSurf {
  surfdat: Uint8Array | null;
  rowbytes: number;
  surf: SoftSurface | null;
  lightadj: Int32Array;
  image: SoftImage | null;
  surfmip: number;
  surfwidth: number;
  surfheight: number;
}

export function createDefaultCvars(): SoftCvars {
  return {
    sw_aliasstats: 0,
    sw_allow_modex: 1,
    sw_clearcolor: 2,
    sw_drawflat: 0,
    sw_draworder: 0,
    sw_maxedges: 2000,
    sw_maxsurfs: 1000,
    sw_mipcap: 0,
    sw_mipscale: 1,
    sw_mode: 0,
    sw_reportedgeout: 0,
    sw_reportsurfout: 0,
    sw_stipplealpha: 0,
    sw_surfcacheoverride: 0,
    sw_waterwarp: 1,
    r_drawworld: 1,
    r_drawentities: 1,
    r_dspeeds: 0,
    r_fullbright: 0,
    r_lerpmodels: 1,
    r_novis: 0,
    r_speeds: 0,
    r_lightlevel: 0,
    r_lefthand: 0,
    sw_lockpvs: 0,
    vid_fullscreen: 0,
    vid_gamma: 1,
  };
}

export function createEmptyRefEntity(): SoftRefEntity {
  return {
    model: null,
    angles: [0, 0, 0],
    origin: [0, 0, 0],
    frame: 0,
    oldorigin: [0, 0, 0],
    oldframe: 0,
    backlerp: 0,
    skinnum: 0,
    lightstyle: 0,
    alpha: 0,
    skin: null,
    flags: 0,
  };
}

export function createEmptyRefDef(): SoftRefDef {
  return {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    fovX: 90,
    fovY: 73.739795,
    vieworg: [0, 0, 0],
    viewangles: [0, 0, 0],
    blend: [0, 0, 0, 0],
    time: 0,
    rdflags: 0,
    areabits: null,
    lightstyles: Array.from({ length: MAX_LIGHTSTYLES }, () => ({ rgb: [1, 1, 1] as Vec3, white: 3 })),
    entities: [],
    dlights: [],
    particles: [],
  };
}

export function createEmptyOldRefDef(): SoftOldRefDef {
  return {
    vrect: { x: 0, y: 0, width: 0, height: 0 },
    aliasvrect: { x: 0, y: 0, width: 0, height: 0 },
    vrectright: 0,
    vrectbottom: 0,
    aliasvrectright: 0,
    aliasvrectbottom: 0,
    vrectrightedge: 0,
    fvrectx: 0,
    fvrecty: 0,
    fvrectx_adj: 0,
    fvrecty_adj: 0,
    vrect_x_adj_shift20: 0,
    vrectright_adj_shift20: 0,
    fvrectright_adj: 0,
    fvrectbottom_adj: 0,
    fvrectright: 0,
    fvrectbottom: 0,
    horizontalFieldOfView: 0,
    xOrigin: XCENTERING,
    yOrigin: YCENTERING,
    vieworg: [0, 0, 0],
    viewangles: [0, 0, 0],
    ambientlight: 0,
  };
}

export function createEmptySurf(index: number): SoftSurf {
  return {
    index,
    next: null,
    prev: null,
    spans: null,
    key: 0,
    last_u: 0,
    spanstate: 0,
    flags: 0,
    msurf: null,
    entity: null,
    nearzi: 0,
    insubmodel: false,
    d_ziorigin: 0,
    d_zistepu: 0,
    d_zistepv: 0,
  };
}

export function createEmptyEdge(): SoftEdge {
  return {
    u: 0,
    u_step: 0,
    prev: null,
    next: null,
    surfs: [0, 0],
    nextremove: null,
    nearzi: 0,
    owner: null,
  };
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

function createEmptyPlane(): SoftPlane {
  return { normal: [0, 0, 0], dist: 0, type: 0, signbits: 0 };
}

/**
 * Shared mutable state container for the purist ref_soft port.
 * Mirrors the global variables of ref_soft/r_main.c, r_misc.c, r_rast.c,
 * r_edge.c, r_surf.c, r_bsp.c, r_poly.c, r_alias.c, and r_part.c.
 */
export class SoftState {
  readonly vid: SoftVidDef;
  readonly images: SoftImageManager;
  readonly models: SoftModelManager;
  readonly cvars: SoftCvars = createDefaultCvars();

  r_fullbrightModified = false;
  sw_modeModified = false;
  vid_gammaModified = false;

  r_newrefdef: SoftRefDef = createEmptyRefDef();
  r_refdef: SoftOldRefDef = createEmptyOldRefDef();

  // sky state
  skyname = '';
  skyrotate = 0;
  readonly skyaxis: Vec3 = [0, 0, 0];
  r_skyframe = 0;
  r_skyfaces: SoftSurface[] = [];
  readonly r_skyplanes: SoftPlane[] = Array.from({ length: 6 }, createEmptyPlane);
  readonly r_skytexinfo: SoftTexInfo[] = Array.from({ length: 6 }, createEmptyTexInfo);
  r_skyverts: SoftVertex[] = [];
  r_skyedges: SoftEdgeRec[] = [];
  r_skysurfedgesStart = 0;

  // turbulence tables (r_rast.c / r_main.c)
  readonly sintable: Int32Array = new Int32Array(1280);
  readonly intsintable: Int32Array = new Int32Array(MAXWIDTH + CYCLE);
  readonly blanktable: Int32Array = new Int32Array(1280);

  // warp buffer
  readonly r_warpbuffer: Uint8Array = new Uint8Array(WARP_WIDTH * WARP_HEIGHT);
  r_dowarp = false;

  // view basis and origin
  readonly vup: Vec3 = [0, 0, 0];
  readonly base_vup: Vec3 = [0, 0, 0];
  readonly vpn: Vec3 = [0, 0, 0];
  readonly base_vpn: Vec3 = [0, 0, 0];
  readonly vright: Vec3 = [0, 0, 0];
  readonly base_vright: Vec3 = [0, 0, 0];
  readonly r_origin: Vec3 = [0, 0, 0];
  readonly modelorg: Vec3 = [0, 0, 0];
  readonly r_entorigin: Vec3 = [0, 0, 0];
  readonly viewlightvec: Vec3 = [0, 0, 0];

  // screen projection parameters
  xcenter = 0;
  ycenter = 0;
  xscale = 0;
  yscale = 0;
  xscaleinv = 0;
  yscaleinv = 0;
  xscaleshrink = 0;
  yscaleshrink = 0;
  aliasxscale = 0;
  aliasyscale = 0;
  aliasxcenter = 0;
  aliasycenter = 0;
  r_aliasuvscale = 1.0;
  verticalFieldOfView = 0;
  xOrigin = XCENTERING;
  yOrigin = YCENTERING;
  r_screenwidth = 0;
  scale_for_mip = 0;

  // frustum clip planes
  readonly screenedge: SoftPlane[] = Array.from({ length: 4 }, createEmptyPlane);
  readonly view_clipplanes: SoftClipPlane[] = [
    { normal: [0, 0, 0], dist: 0, next: null, leftedge: true, rightedge: false },
    { normal: [0, 0, 0], dist: 0, next: null, leftedge: false, rightedge: true },
    { normal: [0, 0, 0], dist: 0, next: null, leftedge: false, rightedge: false },
    { normal: [0, 0, 0], dist: 0, next: null, leftedge: false, rightedge: false },
  ];
  readonly r_frustum_indexes: Int32Array = new Int32Array(4 * 6);
  readonly pfrustum_indexes: Int32Array = new Int32Array(4);

  // frame counters and stats
  r_framecount = 1;
  r_visframecount = 0;
  r_dlightframecount = 0;
  d_spanpixcount = 0;
  c_faceclip = 0;
  c_surf = 0;
  r_polycount = 0;
  r_drawnpolycount = 0;
  r_wholepolycount = 0;
  r_amodels_drawn = 0;
  r_outofsurfaces = 0;
  r_outofedges = 0;
  r_maxsurfsseen = 0;
  r_maxedgesseen = 0;
  r_cnumsurfs = MINSURFACES;
  r_numallocatededges = MINEDGES;
  r_surfsonstack = false;
  r_clipflags = 0;
  r_currentkey = 0;
  r_currentbkey = 0;

  // view leaf / cluster
  r_viewleaf: SoftNode | null = null;
  r_viewcluster = -1;
  r_oldviewcluster = -1;

  // world and current entity/model
  readonly r_worldentity: SoftRefEntity = createEmptyRefEntity();
  r_worldmodel: SoftModel | null = null;
  currentmodel: SoftModel | null = null;
  currententity: SoftRefEntity | null = null;
  insubmodel = false;
  r_pcurrentvertbase: SoftVertex[] = [];
  readonly entity_rotation: [Vec3, Vec3, Vec3] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  // view buffer and z-buffer
  d_viewbuffer: Uint8Array;
  d_pzbuffer: Int16Array = new Int16Array(0);
  d_zrowbytes = 0;
  d_zwidth = 0;
  readonly d_scantable: Int32Array = new Int32Array(MAXHEIGHT);
  /** Row offsets into `d_pzbuffer` (replaces C `short *zspantable[MAXHEIGHT]`). */
  readonly zspantable: Int32Array = new Int32Array(MAXHEIGHT);
  d_vrectx = 0;
  d_vrecty = 0;
  d_vrectright_particle = 0;
  d_vrectbottom_particle = 0;
  d_pix_min = 1;
  d_pix_max = 1;
  d_pix_shift = 0;

  // mipmap control
  d_minmip = 0;
  readonly d_scalemip: Float32Array = new Float32Array(NUM_MIPS - 1);

  // surface cache
  sc_size = 0;
  sc_base: SoftSurfCache | null = null;
  sc_rover: SoftSurfCache | null = null;
  d_initial_rover: SoftSurfCache | null = null;
  d_roverwrapped = false;
  r_cache_thrash = false;

  // edge and surface lists (r_edge.c)
  // surfaces[0] = dummy, surfaces[1] = background, surfaces[2..] = active
  surfaces: SoftSurf[] = [];
  surface_p = 2;
  surf_max = MINSURFACES + 1;
  r_edges: SoftEdge[] = [];
  edge_p = 0;
  edge_max = MINEDGES;
  readonly newedges: (SoftEdge | null)[] = new Array<SoftEdge | null>(MAXHEIGHT).fill(null);
  readonly removeedges: (SoftEdge | null)[] = new Array<SoftEdge | null>(MAXHEIGHT).fill(null);
  readonly edge_head: SoftEdge = createEmptyEdge();
  readonly edge_tail: SoftEdge = createEmptyEdge();
  readonly edge_aftertail: SoftEdge = createEmptyEdge();
  readonly edge_sentinel: SoftEdge = createEmptyEdge();
  current_iv = 0;
  fv = 0;
  edge_head_u_shift20 = 0;
  edge_tail_u_shift20 = 0;

  // rasterizer / span state (r_scan.c / r_surf.c)
  d_sdivzstepu = 0;
  d_tdivzstepu = 0;
  d_zistepu = 0;
  d_sdivzstepv = 0;
  d_tdivzstepv = 0;
  d_zistepv = 0;
  d_sdivzorigin = 0;
  d_tdivzorigin = 0;
  d_ziorigin = 0;
  sadjust = 0;
  tadjust = 0;
  bbextents = 0;
  bbextentt = 0;
  cachewidth = 0;
  cacheblock: Uint8Array | null = null;

  readonly r_drawsurf: SoftDrawSurf = {
    surfdat: null,
    rowbytes: 0,
    surf: null,
    lightadj: new Int32Array(MAXLIGHTMAPS),
    image: null,
    surfmip: 0,
    surfwidth: 0,
    surfheight: 0,
  };

  // polygon / alpha surfaces (r_poly.c)
  r_alpha_surfaces: SoftSurface | null = null;
  readonly r_polydesc: SoftPolyDesc = {
    nump: 0,
    pverts: [],
    pixels: null,
    pixel_width: 0,
    pixel_height: 0,
    vup: [0, 0, 0],
    vright: [0, 0, 0],
    vpn: [0, 0, 0],
    dist: 0,
    s_offset: 0,
    t_offset: 0,
    viewer_position: [0, 0, 0],
    drawspanlet: null,
    stipple_parity: 0,
  };

  // alias / polyset state (r_alias.c / r_polyse.c)
  d_aflatcolor = 0;
  r_aliasblendcolor = 0;
  readonly r_affinetridesc: SoftAffineTriDesc = {
    pskin: null,
    skinwidth: 0,
    skinheight: 0,
    numtriangles: 0,
    drawtype: 0,
    seamfixupX16: 0,
    do_vis_thresh: false,
    vis_thresh: 0,
    pfinalverts: [],
    triXyz: new Int16Array(0),
    triSt: new Int16Array(0),
  };
  readonly aliastransform: Mat3x4 = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  readonly aliasworldtransform: Mat3x4 = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  readonly aliasoldworldtransform: Mat3x4 = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];

  // particle basis (r_part.c)
  readonly r_pright: Vec3 = [0, 0, 0];
  readonly r_pup: Vec3 = [0, 0, 0];
  readonly r_ppn: Vec3 = [0, 0, 0];

  constructor(files: SoftFileSource, images: SoftImageManager, vid: SoftVidDef) {
    this.vid = vid;
    this.images = images;
    this.d_viewbuffer = vid.buffer;

    this.models = new SoftModelManager(files, images, {
      onFlushCaches: () => this.flushCaches(),
      onResetViewCluster: () => {
        this.r_oldviewcluster = -1;
      },
      onWorldLoaded: (world) => {
        this.r_worldmodel = world;
        this.initSkyBox(world);
      },
      onNewMap: () => {
        this.r_worldmodel = this.models.worldModel;
        this.rNewMap();
      },
    });

    this.initTurb();
    this.initGraphics(vid.width, vid.height);
    this.rNewMap();
  }

  setCvar<K extends keyof SoftCvars>(name: K, value: SoftCvars[K]): void {
    const prev = this.cvars[name];
    this.cvars[name] = value;
    if (name === 'r_fullbright' && prev !== value) {
      this.r_fullbrightModified = true;
    } else if (name === 'sw_mode' && prev !== value) {
      this.sw_modeModified = true;
    } else if (name === 'vid_gamma' && prev !== value) {
      this.vid_gammaModified = true;
    }
  }

  /**
   * Port of ref_soft/r_main.c:R_InitTurb.
   */
  initTurb(): void {
    for (let i = 0; i < 1280; i++) {
      this.sintable[i] = Math.trunc(AMP + Math.sin((i * 3.14159 * 2) / CYCLE) * AMP) | 0;
      this.blanktable[i] = 0;
    }
    for (let i = 0; i < this.intsintable.length; i++) {
      this.intsintable[i] = Math.trunc(AMP2 + Math.sin((i * 3.14159 * 2) / CYCLE) * AMP2) | 0;
    }
  }

  /**
   * Port of ref_soft/r_main.c:R_InitGraphics.
   */
  initGraphics(width: number, height: number): void {
    this.vid.width = width;
    this.vid.height = height;
    this.vid.rowbytes = width;
    if (this.vid.buffer.length !== width * height) {
      this.vid.buffer = new Uint8Array(width * height);
    }
    this.d_viewbuffer = this.vid.buffer;
    this.d_pzbuffer = new Int16Array(width * height);
    this.initCaches();
  }

  /**
   * Port of ref_soft/r_surf.c:R_InitCaches.
   */
  initCaches(): void {
    let size: number;
    if (this.cvars.sw_surfcacheoverride !== 0) {
      size = Math.trunc(this.cvars.sw_surfcacheoverride);
    } else {
      size = SURFCACHE_SIZE_AT_320X240;
      const pix = this.vid.width * this.vid.height;
      if (pix > 64000) {
        size += (pix - 64000) * 3;
      }
    }
    size = (size + 8191) & ~8191;
    this.sc_size = size;
    this.sc_base = null;
    this.sc_rover = null;
    this.flushCaches();
  }

  /**
   * Port of ref_soft/r_surf.c:D_FlushCaches.
   */
  flushCaches(): void {
    let c = this.sc_base;
    while (c) {
      if (c.ownerSurface) {
        c.ownerSurface.cachespots[c.ownerMip] = null;
        c.ownerSurface = null;
      }
      c = c.next;
    }

    const head: SoftSurfCache = {
      next: null,
      ownerSurface: null,
      ownerMip: 0,
      lightadj: new Int32Array(MAXLIGHTMAPS),
      dlight: 0,
      size: this.sc_size,
      width: 0,
      height: 0,
      mipscale: 0,
      image: null,
      data: new Uint8Array(0),
    };
    this.sc_base = head;
    this.sc_rover = head;
  }

  /**
   * Port of ref_soft/r_rast.c:R_InitSkyBox.
   */
  initSkyBox(world: SoftModel): void {
    const baseSurf = world.numsurfaces;
    world.numsurfaces += 6;
    const baseVert = world.numvertexes;
    world.numvertexes += 8;
    const baseEdge = world.numedges;
    world.numedges += 12;
    const baseSurfEdge = world.numsurfedges;
    world.numsurfedges += 24;

    if (
      world.numsurfaces > MAX_MAP_FACES ||
      world.numvertexes > MAX_MAP_VERTS ||
      world.numedges > MAX_MAP_EDGES
    ) {
      throw new Error('InitSkyBox: map overflow');
    }

    this.r_skyfaces = world.surfaces.slice(baseSurf, baseSurf + 6);
    this.r_skyverts = world.vertexes.slice(baseVert, baseVert + 8);
    this.r_skyedges = world.edges.slice(baseEdge, baseEdge + 12);
    this.r_skysurfedgesStart = baseSurfEdge;

    for (let i = 0; i < 6; i++) {
      const plane = this.r_skyplanes[i]!;
      plane.normal[0] = 0;
      plane.normal[1] = 0;
      plane.normal[2] = 0;
      plane.normal[SKYBOX_PLANES[i * 2]!] = 1;
      plane.dist = SKYBOX_PLANES[i * 2 + 1]!;
      plane.type = 0;
      plane.signbits = 0;

      const tex = this.r_skytexinfo[i]!;
      const bv0 = BOX_VECS[i]![0]!;
      const bv1 = BOX_VECS[i]![1]!;
      tex.vecs[0][0] = bv0[0];
      tex.vecs[0][1] = bv0[1];
      tex.vecs[0][2] = bv0[2];
      tex.vecs[0][3] = 0;
      tex.vecs[1][0] = bv1[0];
      tex.vecs[1][1] = bv1[1];
      tex.vecs[1][2] = bv1[2];
      tex.vecs[1][3] = 0;

      const face = this.r_skyfaces[i]!;
      face.visframe = 0;
      face.dlightframe = 0;
      face.dlightbits = 0;
      face.plane = plane;
      face.numedges = 4;
      face.flags = BOX_FACES[i]! | SURF_DRAWSKYBOX;
      face.firstedge = world.numsurfedges - 24 + i * 4;
      face.texinfo = tex;
      face.cachespots[0] = null;
      face.cachespots[1] = null;
      face.cachespots[2] = null;
      face.cachespots[3] = null;
      face.texturemins[0] = -128;
      face.texturemins[1] = -128;
      face.extents[0] = 256;
      face.extents[1] = 256;
      face.styles.fill(0);
      face.samples = null;
      face.nextalphasurface = null;
    }

    for (let i = 0; i < 24; i++) {
      const be = BOX_SURFEDGES[i]!;
      if (be > 0) {
        world.surfedges[baseSurfEdge + i] = world.numedges - 13 + be;
      } else {
        world.surfedges[baseSurfEdge + i] = -(world.numedges - 13 + -be);
      }
    }

    for (let i = 0; i < 12; i++) {
      const edge = this.r_skyedges[i]!;
      edge.v0 = world.numvertexes - 9 + BOX_EDGES[i * 2]!;
      edge.v1 = world.numvertexes - 9 + BOX_EDGES[i * 2 + 1]!;
      edge.cachedEdgeIndex = -1;
      edge.cachedEdgeReversed = false;
      edge.cachedClipFrame = 0;
    }
  }

  /**
   * Port of ref_soft/r_main.c:R_SetSky.
   */
  setSky(name: string, rotate: number, axis: readonly [number, number, number]): void {
    this.skyname = name;
    this.skyrotate = f(rotate);
    vectorCopy(axis, this.skyaxis);

    for (let i = 0; i < 6; i++) {
      const pathname = `env/${this.skyname}${SKY_SUFS[R_SKYSIDEIMAGE[i]!]!}.pcx`;
      this.r_skytexinfo[i]!.image = this.images.findImage(pathname, 'sky');
    }
  }

  /**
   * Port of ref_soft/r_misc.c:TransformVector using view basis.
   */
  transformVector(inp: readonly [number, number, number], out: Vec3): void {
    transformVector(inp, out, this.vright, this.vup, this.vpn);
  }

  /**
   * Port of ref_soft/r_misc.c:R_TransformPlane using view basis and origin.
   */
  rTransformPlane(p: { normal: readonly [number, number, number]; dist: number }, normalOut: Vec3): number {
    return rTransformPlane(p, this.r_origin, this.vright, this.vup, this.vpn, normalOut);
  }

  /**
   * Port of ref_soft/r_misc.c:R_TransformFrustum.
   */
  rTransformFrustum(): void {
    for (let i = 0; i < 4; i++) {
      const n = this.screenedge[i]!.normal;
      const v0 = n[2];
      const v1 = f(-n[0]);
      const v2 = n[1];

      const c0 = f(f(f(v1 * this.vright[0]) + f(v2 * this.vup[0])) + f(v0 * this.vpn[0]));
      const c1 = f(f(f(v1 * this.vright[1]) + f(v2 * this.vup[1])) + f(v0 * this.vpn[1]));
      const c2 = f(f(f(v1 * this.vright[2]) + f(v2 * this.vup[2])) + f(v0 * this.vpn[2]));

      const cp = this.view_clipplanes[i]!;
      cp.normal[0] = c0;
      cp.normal[1] = c1;
      cp.normal[2] = c2;
      cp.dist = dotProduct(this.modelorg, cp.normal);
    }
  }

  /**
   * Port of ref_soft/r_misc.c:R_SetUpFrustumIndexes.
   */
  rSetUpFrustumIndexes(): void {
    let offset = 0;
    for (let i = 0; i < 4; i++) {
      const n = this.view_clipplanes[i]!.normal;
      for (let j = 0; j < 3; j++) {
        if (n[j]! < 0) {
          this.r_frustum_indexes[offset + j] = j;
          this.r_frustum_indexes[offset + j + 3] = j + 3;
        } else {
          this.r_frustum_indexes[offset + j] = j + 3;
          this.r_frustum_indexes[offset + j + 3] = j;
        }
      }
      this.pfrustum_indexes[i] = offset;
      offset += 6;
    }
  }

  /**
   * Port of ref_soft/r_misc.c:D_ViewChanged.
   */
  dViewChanged(): void {
    this.scale_for_mip = this.xscale;
    if (this.yscale > this.xscale) {
      this.scale_for_mip = this.yscale;
    }

    this.d_zwidth = this.vid.width;
    this.d_zrowbytes = this.vid.width * 2;

    this.d_pix_min = Math.trunc(this.r_refdef.vrect.width / 320);
    if (this.d_pix_min < 1) {
      this.d_pix_min = 1;
    }

    this.d_pix_max = Math.trunc(f(this.r_refdef.vrect.width) / (320.0 / 4.0) + 0.5);
    this.d_pix_shift = 8 - Math.trunc(f(this.r_refdef.vrect.width) / 320.0 + 0.5);
    if (this.d_pix_max < 1) {
      this.d_pix_max = 1;
    }

    this.d_vrectx = this.r_refdef.vrect.x;
    this.d_vrecty = this.r_refdef.vrect.y;
    this.d_vrectright_particle = (this.r_refdef.vrectright - this.d_pix_max) | 0;
    this.d_vrectbottom_particle = (this.r_refdef.vrectbottom - this.d_pix_max) | 0;

    for (let i = 0; i < this.vid.height; i++) {
      this.d_scantable[i] = (i * this.r_screenwidth) | 0;
      this.zspantable[i] = (i * this.d_zwidth) | 0;
    }

    if (this.r_newrefdef.rdflags & RDF_NOWORLDMODEL) {
      this.d_pzbuffer.fill(-1);
      drawFill(
        this.vid,
        this.r_newrefdef.x,
        this.r_newrefdef.y,
        this.r_newrefdef.width,
        this.r_newrefdef.height,
        Math.trunc(this.cvars.sw_clearcolor) & 0xff,
      );
    }
  }

  /**
   * Port of ref_soft/r_misc.c:R_ViewChanged.
   */
  rViewChanged(vr: SoftVRect): void {
    this.r_refdef.vrect = { x: vr.x, y: vr.y, width: vr.width, height: vr.height };

    this.r_refdef.horizontalFieldOfView = f(
      2 * Math.tan(f(f(this.r_newrefdef.fovX) / 360) * Math.PI),
    );
    this.verticalFieldOfView = f(
      2 * Math.tan(f(f(this.r_newrefdef.fovY) / 360) * Math.PI),
    );

    this.r_refdef.fvrectx = f(vr.x);
    this.r_refdef.fvrectx_adj = f(f(vr.x) - 0.5);
    this.r_refdef.vrect_x_adj_shift20 = ((vr.x << 20) + (1 << 19) - 1) | 0;
    this.r_refdef.fvrecty = f(vr.y);
    this.r_refdef.fvrecty_adj = f(f(vr.y) - 0.5);
    this.r_refdef.vrectright = (vr.x + vr.width) | 0;
    this.r_refdef.vrectright_adj_shift20 = ((this.r_refdef.vrectright << 20) + (1 << 19) - 1) | 0;
    this.r_refdef.fvrectright = f(this.r_refdef.vrectright);
    this.r_refdef.fvrectright_adj = f(f(this.r_refdef.vrectright) - 0.5);
    this.r_refdef.vrectrightedge = f(f(this.r_refdef.vrectright) - 0.99);
    this.r_refdef.vrectbottom = (vr.y + vr.height) | 0;
    this.r_refdef.fvrectbottom = f(this.r_refdef.vrectbottom);
    this.r_refdef.fvrectbottom_adj = f(f(this.r_refdef.vrectbottom) - 0.5);

    this.r_refdef.aliasvrect.x = Math.trunc(f(vr.x * this.r_aliasuvscale));
    this.r_refdef.aliasvrect.y = Math.trunc(f(vr.y * this.r_aliasuvscale));
    this.r_refdef.aliasvrect.width = Math.trunc(f(vr.width * this.r_aliasuvscale));
    this.r_refdef.aliasvrect.height = Math.trunc(f(vr.height * this.r_aliasuvscale));
    this.r_refdef.aliasvrectright = (this.r_refdef.aliasvrect.x + this.r_refdef.aliasvrect.width) | 0;
    this.r_refdef.aliasvrectbottom = (this.r_refdef.aliasvrect.y + this.r_refdef.aliasvrect.height) | 0;

    this.xOrigin = this.r_refdef.xOrigin;
    this.yOrigin = this.r_refdef.yOrigin;

    this.xcenter = f(f(f(f(vr.width) * XCENTERING) + f(vr.x)) - 0.5);
    this.aliasxcenter = f(this.xcenter * this.r_aliasuvscale);
    this.ycenter = f(f(f(f(vr.height) * YCENTERING) + f(vr.y)) - 0.5);
    this.aliasycenter = f(this.ycenter * this.r_aliasuvscale);

    this.xscale = f(f(vr.width) / this.r_refdef.horizontalFieldOfView);
    this.aliasxscale = f(this.xscale * this.r_aliasuvscale);
    this.xscaleinv = f(1.0 / this.xscale);

    this.yscale = this.xscale;
    this.aliasyscale = f(this.yscale * this.r_aliasuvscale);
    this.yscaleinv = f(1.0 / this.yscale);
    this.xscaleshrink = f(f(vr.width - 6) / this.r_refdef.horizontalFieldOfView);
    this.yscaleshrink = this.xscaleshrink;

    // left side clip
    this.screenedge[0]!.normal[0] = f(-1.0 / f(this.xOrigin * this.r_refdef.horizontalFieldOfView));
    this.screenedge[0]!.normal[1] = 0;
    this.screenedge[0]!.normal[2] = 1;
    this.screenedge[0]!.type = PLANE_ANYZ;

    // right side clip
    this.screenedge[1]!.normal[0] = f(
      1.0 / ((1.0 - this.xOrigin) * this.r_refdef.horizontalFieldOfView),
    );
    this.screenedge[1]!.normal[1] = 0;
    this.screenedge[1]!.normal[2] = 1;
    this.screenedge[1]!.type = PLANE_ANYZ;

    // top side clip
    this.screenedge[2]!.normal[0] = 0;
    this.screenedge[2]!.normal[1] = f(-1.0 / f(this.yOrigin * this.verticalFieldOfView));
    this.screenedge[2]!.normal[2] = 1;
    this.screenedge[2]!.type = PLANE_ANYZ;

    // bottom side clip
    this.screenedge[3]!.normal[0] = 0;
    this.screenedge[3]!.normal[1] = f(
      1.0 / ((1.0 - this.yOrigin) * this.verticalFieldOfView),
    );
    this.screenedge[3]!.normal[2] = 1;
    this.screenedge[3]!.type = PLANE_ANYZ;

    for (let i = 0; i < 4; i++) {
      vectorNormalize(this.screenedge[i]!.normal);
    }

    this.dViewChanged();
  }

  /**
   * Port of ref_soft/r_misc.c:R_SetupFrame.
   */
  rSetupFrame(): void {
    if (this.r_fullbrightModified) {
      this.r_fullbrightModified = false;
      this.flushCaches();
    }

    this.r_framecount = (this.r_framecount + 1) | 0;

    vectorCopy(this.r_refdef.vieworg, this.modelorg);
    vectorCopy(this.r_refdef.vieworg, this.r_origin);
    angleVectors(this.r_refdef.viewangles, this.vpn, this.vright, this.vup);

    if (!(this.r_newrefdef.rdflags & RDF_NOWORLDMODEL) && this.r_worldmodel) {
      this.r_viewleaf = this.models.pointInLeaf(this.r_origin, this.r_worldmodel);
      this.r_viewcluster = this.r_viewleaf.cluster;
    }

    this.r_dowarp =
      this.cvars.sw_waterwarp !== 0 && (this.r_newrefdef.rdflags & RDF_UNDERWATER) !== 0;

    let vrect: SoftVRect;
    if (this.r_dowarp) {
      vrect = {
        x: 0,
        y: 0,
        width: this.r_newrefdef.width < WARP_WIDTH ? this.r_newrefdef.width : WARP_WIDTH,
        height: this.r_newrefdef.height < WARP_HEIGHT ? this.r_newrefdef.height : WARP_HEIGHT,
      };
      this.d_viewbuffer = this.r_warpbuffer;
      this.r_screenwidth = WARP_WIDTH;
    } else {
      vrect = {
        x: this.r_newrefdef.x,
        y: this.r_newrefdef.y,
        width: this.r_newrefdef.width,
        height: this.r_newrefdef.height,
      };
      this.d_viewbuffer = this.vid.buffer;
      this.r_screenwidth = this.vid.rowbytes;
    }

    this.rViewChanged(vrect);

    this.rTransformFrustum();
    this.rSetUpFrustumIndexes();

    vectorCopy(this.vpn, this.base_vpn);
    vectorCopy(this.vright, this.base_vright);
    vectorCopy(this.vup, this.base_vup);

    this.c_faceclip = 0;
    this.d_spanpixcount = 0;
    this.r_polycount = 0;
    this.r_drawnpolycount = 0;
    this.r_wholepolycount = 0;
    this.r_amodels_drawn = 0;
    this.r_outofsurfaces = 0;
    this.r_outofedges = 0;

    this.d_roverwrapped = false;
    this.d_initial_rover = this.sc_rover;

    this.d_minmip = Math.trunc(this.cvars.sw_mipcap);
    if (this.d_minmip > 3) {
      this.d_minmip = 3;
    } else if (this.d_minmip < 0) {
      this.d_minmip = 0;
    }

    for (let i = 0; i < NUM_MIPS - 1; i++) {
      this.d_scalemip[i] = f(BASEMIP[i]! * f(this.cvars.sw_mipscale));
    }

    this.d_aflatcolor = 0;
  }

  /**
   * Port of ref_soft/r_main.c:R_MarkLeaves.
   */
  rMarkLeaves(): void {
    if (
      this.r_oldviewcluster === this.r_viewcluster &&
      this.cvars.r_novis === 0 &&
      this.r_viewcluster !== -1
    ) {
      return;
    }

    if (this.cvars.sw_lockpvs !== 0) {
      return;
    }

    const world = this.r_worldmodel;
    if (!world) {
      return;
    }

    this.r_visframecount = (this.r_visframecount + 1) | 0;
    this.r_oldviewcluster = this.r_viewcluster;

    if (this.cvars.r_novis !== 0 || this.r_viewcluster === -1 || !world.vis) {
      for (let i = 0; i < world.numleafs; i++) {
        world.leafs[i]!.visframe = this.r_visframecount;
      }
      for (let i = 0; i < world.numnodes; i++) {
        world.nodes[i]!.visframe = this.r_visframecount;
      }
      return;
    }

    const vis = this.models.clusterPVS(this.r_viewcluster, world);
    for (let i = 0; i < world.numleafs; i++) {
      const leaf = world.leafs[i]!;
      const cluster = leaf.cluster;
      if (cluster === -1) {
        continue;
      }
      if ((vis[cluster >> 3]! & (1 << (cluster & 7))) !== 0) {
        let node: SoftNode | null = leaf;
        do {
          if (node.visframe === this.r_visframecount) {
            break;
          }
          node.visframe = this.r_visframecount;
          node = node.parent;
        } while (node);
      }
    }
  }

  /**
   * Port of ref_soft/r_main.c:R_NewMap.
   */
  rNewMap(): void {
    this.r_viewcluster = -1;

    this.r_cnumsurfs = Math.trunc(this.cvars.sw_maxsurfs);
    if (this.r_cnumsurfs <= MINSURFACES) {
      this.r_cnumsurfs = MINSURFACES;
    }

    this.r_surfsonstack = this.r_cnumsurfs <= NUMSTACKSURFACES;
    // surface 0 is dummy, surface 1 is background, 2..r_cnumsurfs are active
    this.surfaces = new Array<SoftSurf>(this.r_cnumsurfs + 1);
    for (let i = 0; i <= this.r_cnumsurfs; i++) {
      this.surfaces[i] = createEmptySurf(i);
    }
    this.surface_p = 2;
    this.surf_max = this.r_cnumsurfs + 1;

    this.r_maxedgesseen = 0;
    this.r_maxsurfsseen = 0;

    this.r_numallocatededges = Math.trunc(this.cvars.sw_maxedges);
    if (this.r_numallocatededges < MINEDGES) {
      this.r_numallocatededges = MINEDGES;
    }

    this.r_edges = new Array<SoftEdge>(this.r_numallocatededges);
    for (let i = 0; i < this.r_numallocatededges; i++) {
      this.r_edges[i] = createEmptyEdge();
    }
    this.edge_p = 0;
    this.edge_max = this.r_numallocatededges;
  }

  /**
   * Port of ref_soft/r_surf.c:R_TextureAnimation.
   */
  rTextureAnimation(tex: SoftTexInfo): SoftImage | null {
    if (!tex.next) {
      return tex.image;
    }

    const ent = this.currententity ?? this.r_worldentity;
    let c = (ent.frame % tex.numframes) | 0;
    let cur: SoftTexInfo = tex;
    while (c > 0 && cur.next) {
      cur = cur.next;
      c--;
    }

    return cur.image;
  }
}
