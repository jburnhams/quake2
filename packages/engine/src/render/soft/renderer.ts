import { rAliasDrawModel } from './alias.js';
import { rDrawBeam } from './beam.js';
import {
  drawChar,
  drawFadeScreen,
  drawFill,
  drawGetPicSize,
  drawPic,
  drawStretchPic,
  drawStretchRaw,
  drawTileClear,
} from './draw.js';
import { rEdgeDrawing } from './edge.js';
import { SoftImageManager } from './image.js';
import { rLightPoint, rPushDlights } from './light.js';
import { f, vec3Origin, vectorCopy, vectorSubtract, type Vec3 } from './math.js';
import type { SoftModel } from './model.js';
import {
  blitIndexedToRgba,
  buildGammaTable,
  calcPalette,
  gammaCorrectPalette,
  loadColormap,
  type SoftBlendState,
} from './palette.js';
import { rDrawParticles } from './part.js';
import { rDrawAlphaSurfaces, setPolyCacheSurface } from './poly.js';
import { dWarpScreen } from './scan.js';
import { rDrawSprite } from './sprite.js';
import {
  MAXHEIGHT,
  MAXWIDTH,
  MAX_LIGHTSTYLES,
  RDF_NOWORLDMODEL,
  RF_BEAM,
  RF_TRANSLUCENT,
  SoftState,
  type SoftCvars,
  type SoftDLight,
  type SoftLightStyle,
  type SoftParticle,
  type SoftRefEntity,
} from './state.js';
import { dCacheSurface } from './surf.js';
import {
  getVidModeInfo,
  type SoftDrawCmd,
  type SoftFileSource,
  type SoftImage,
  type SoftVidDef,
} from './types.js';

export interface SoftRendererOptions {
  mode?: number;
  gamma?: number;
}

export interface SoftEntityInput {
  model: SoftModel | string | null;
  frame?: number;
  oldframe?: number;
  backlerp?: number;
  origin?: readonly [number, number, number];
  oldorigin?: readonly [number, number, number];
  angles?: readonly [number, number, number];
  skinnum?: number;
  skin?: SoftImage | string | null;
  flags?: number;
  lightstyle?: number;
  alpha?: number;
}

export interface SoftFrameInput {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fovX?: number;
  fovY?: number;
  vieworg?: readonly [number, number, number];
  viewangles?: readonly [number, number, number];
  blend?: readonly [number, number, number, number];
  time?: number;
  rdflags?: number;
  areabits?: Uint8Array | null;
  /** Updates persistent light styles when provided (either RGB triplets or precomputed SoftLightStyle). */
  lightstyles?: readonly (readonly [number, number, number] | SoftLightStyle)[];
  entities?: readonly SoftEntityInput[];
  dlights?: readonly SoftDLight[];
  particles?: readonly SoftParticle[];
}

// Wire D_CacheSurface into poly.ts once at module load for non-warp alpha surfaces.
setPolyCacheSurface((state, surface, miplevel) => dCacheSurface(state, surface, miplevel));

/**
 * Port of client/cl_view.c:CalcFov for converting horizontal FOV to vertical FOV.
 */
export function calcSoftFovY(fovX: number, width: number, height: number): number {
  if (fovX < 1 || fovX > 179 || width <= 0 || height <= 0) {
    return 73.739795;
  }
  const x = width / Math.tan((fovX / 360) * Math.PI);
  return (Math.atan(height / x) * 360) / Math.PI;
}

export class SoftRenderer {
  readonly state: SoftState;
  readonly images: SoftImageManager;
  readonly basePaletteRgb: Uint8Array;
  readonly currentPaletteRgb: Uint8Array = new Uint8Array(768);
  readonly vid: SoftVidDef;

  gammaTable: Uint8Array;
  private drawChars: SoftImage | null = null;
  private readonly blendState: SoftBlendState = { modified: false };
  private prevMode = 0;

  constructor(files: SoftFileSource, options: SoftRendererOptions = {}) {
    this.images = new SoftImageManager(files);
    const palette = loadColormap(files);
    this.basePaletteRgb = palette.basePaletteRgb;

    const mode = options.mode ?? 0;
    const modeInfo = getVidModeInfo(mode);
    if (!modeInfo) {
      throw new Error(`Invalid video mode: ${options.mode}`);
    }

    this.vid = {
      width: modeInfo.width,
      height: modeInfo.height,
      rowbytes: modeInfo.width,
      buffer: new Uint8Array(modeInfo.width * modeInfo.height),
      colormap: palette.colormap,
      alphamap: palette.alphamap,
    };

    this.state = new SoftState(files, this.images, this.vid);
    this.state.cvars.sw_mode = mode;
    this.state.cvars.vid_gamma = f(options.gamma ?? 1.0);
    this.state.sw_modeModified = false;
    this.state.vid_gammaModified = false;
    this.prevMode = mode;

    this.gammaTable = buildGammaTable(options.gamma ?? 1.0);
    this.drawChars = this.images.findPic('conchars');
    gammaCorrectPalette(this.basePaletteRgb, this.gammaTable, this.currentPaletteRgb);
  }

  get width(): number {
    return this.vid.width;
  }

  get height(): number {
    return this.vid.height;
  }

  get buffer(): Uint8Array {
    return this.vid.buffer;
  }

  get zbuffer(): Int16Array {
    return this.state.d_pzbuffer;
  }

  init(mode = 0, gamma = 1.0): void {
    this.drawChars = this.images.findPic('conchars');
    this.blendState.modified = false;
    for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
      this.state.r_newrefdef.lightstyles[i] = { rgb: [1, 1, 1], white: 3 };
    }
    this.setMode(mode);
    this.setGamma(gamma);
  }

  setMode(mode: number): void {
    const modeInfo = getVidModeInfo(mode);
    if (!modeInfo) {
      throw new Error(`Invalid video mode: ${mode}`);
    }
    this.state.initGraphics(modeInfo.width, modeInfo.height);
    this.state.cvars.sw_mode = mode;
    this.prevMode = mode;
    this.state.sw_modeModified = false;
  }

  /**
   * Resizes the software framebuffer to an arbitrary dimension clamped to [1..MAXWIDTH] x [1..MAXHEIGHT].
   */
  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.min(MAXWIDTH, Math.trunc(width)));
    const h = Math.max(1, Math.min(MAXHEIGHT, Math.trunc(height)));
    if (w === this.vid.width && h === this.vid.height) {
      return;
    }
    this.state.initGraphics(w, h);
  }

  setGamma(gamma: number): void {
    this.state.cvars.vid_gamma = f(gamma);
    this.state.vid_gammaModified = false;
    this.gammaTable = buildGammaTable(gamma);
    gammaCorrectPalette(this.basePaletteRgb, this.gammaTable, this.currentPaletteRgb);
  }

  setCvar(name: keyof SoftCvars | string, value: number): void {
    const key = name === 'hand' ? 'r_lefthand' : name;
    if (key in this.state.cvars) {
      this.state.setCvar(key as keyof SoftCvars, value);
    }
  }

  beginFrame(): void {
    if (this.state.vid_gammaModified) {
      this.state.vid_gammaModified = false;
      this.gammaTable = buildGammaTable(this.state.cvars.vid_gamma);
      gammaCorrectPalette(this.basePaletteRgb, this.gammaTable, this.currentPaletteRgb);
    }
    if (this.state.sw_modeModified) {
      const mode = Math.trunc(this.state.cvars.sw_mode);
      const modeInfo = getVidModeInfo(mode);
      if (modeInfo) {
        this.state.initGraphics(modeInfo.width, modeInfo.height);
        this.prevMode = mode;
      } else {
        this.state.cvars.sw_mode = this.prevMode;
      }
      this.state.sw_modeModified = false;
    }
  }

  beginRegistration(map: string): void {
    this.state.r_newrefdef.entities = [];
    this.state.r_newrefdef.dlights = [];
    this.state.r_newrefdef.particles = [];
    this.state.r_newrefdef.areabits = null;
    this.state.currententity = null;
    this.state.models.beginRegistration(map);
  }

  registerModel(name: string): SoftModel | null {
    return this.state.models.registerModel(name);
  }

  registerSkin(name: string): SoftImage | null {
    return this.images.registerSkin(name);
  }

  setSky(name: string, rotate: number, axis: readonly [number, number, number]): void {
    this.state.setSky(name, rotate, [f(axis[0]), f(axis[1]), f(axis[2])]);
  }

  endRegistration(): void {
    this.state.models.endRegistration();
  }

  lightPoint(p: readonly [number, number, number]): Vec3 {
    const prevEntity = this.state.currententity;
    if (!prevEntity) {
      this.state.currententity = this.state.r_worldentity;
    }
    const color: Vec3 = [0, 0, 0];
    try {
      rLightPoint(this.state, [f(p[0]), f(p[1]), f(p[2])], color);
    } finally {
      this.state.currententity = prevEntity;
    }
    return color;
  }

  private drawEntity(ent: SoftRefEntity): void {
    const s = this.state;
    s.currententity = ent;
    if (ent.flags & RF_BEAM) {
      s.modelorg[0] = f(-s.r_origin[0]);
      s.modelorg[1] = f(-s.r_origin[1]);
      s.modelorg[2] = f(-s.r_origin[2]);
      vectorCopy(vec3Origin, s.r_entorigin);
      rDrawBeam(s, ent);
      return;
    }
    const model = ent.model;
    s.currentmodel = model;
    if (!model) {
      return;
    }
    vectorCopy(ent.origin, s.r_entorigin);
    vectorSubtract(s.r_origin, s.r_entorigin, s.modelorg);
    if (model.type === 'sprite') {
      rDrawSprite(s);
    } else if (model.type === 'alias') {
      rAliasDrawModel(s);
    }
  }

  private drawEntitiesOnList(): void {
    const s = this.state;
    if (s.cvars.r_drawentities === 0) {
      return;
    }
    let hasTranslucent = false;
    const ents = s.r_newrefdef.entities;
    for (let i = 0; i < ents.length; i++) {
      const ent = ents[i]!;
      s.currententity = ent;
      if (ent.flags & RF_TRANSLUCENT) {
        hasTranslucent = true;
        continue;
      }
      this.drawEntity(ent);
    }
    if (!hasTranslucent) {
      return;
    }
    for (let i = 0; i < ents.length; i++) {
      const ent = ents[i]!;
      s.currententity = ent;
      if (!(ent.flags & RF_TRANSLUCENT)) {
        continue;
      }
      this.drawEntity(ent);
    }
  }

  private setLightLevel(): void {
    const s = this.state;
    if (
      (s.r_newrefdef.rdflags & RDF_NOWORLDMODEL) !== 0 ||
      s.cvars.r_drawentities === 0 ||
      !s.currententity
    ) {
      s.cvars.r_lightlevel = 150.0;
      return;
    }
    const light: Vec3 = [0, 0, 0];
    rLightPoint(s, s.r_newrefdef.vieworg, light);
    s.cvars.r_lightlevel = f(150.0 * light[0]);
  }

  /**
   * Port of ref_soft/r_main.c:R_RenderFrame (preceded by R_BeginFrame(0)).
   */
  renderFrame(input: SoftFrameInput): void {
    this.beginFrame();
    const s = this.state;
    const rd = s.r_newrefdef;

    rd.x = (input.x ?? 0) | 0;
    rd.y = (input.y ?? 0) | 0;
    rd.width = (input.width ?? this.vid.width) | 0;
    rd.height = (input.height ?? this.vid.height) | 0;
    rd.fovX = f(input.fovX ?? 90.0);
    rd.fovY = f(input.fovY ?? 73.739795);
    const org = input.vieworg ?? [0, 0, 0];
    const ang = input.viewangles ?? [0, 0, 0];
    const blend = input.blend ?? [0, 0, 0, 0];
    rd.vieworg = [f(org[0]), f(org[1]), f(org[2])];
    rd.viewangles = [f(ang[0]), f(ang[1]), f(ang[2])];
    rd.blend = [f(blend[0]), f(blend[1]), f(blend[2]), f(blend[3])];
    rd.time = f(input.time ?? 0);
    rd.rdflags = (input.rdflags ?? 0) | 0;
    rd.areabits = input.areabits ?? null;

    if (input.lightstyles) {
      const n = Math.min(input.lightstyles.length, MAX_LIGHTSTYLES);
      for (let i = 0; i < n; i++) {
        const entry = input.lightstyles[i]!;
        if (Array.isArray(entry)) {
          const r = f(entry[0]);
          const g = f(entry[1]);
          const b = f(entry[2]);
          rd.lightstyles[i] = { rgb: [r, g, b], white: f(f(r + g) + b) };
        } else {
          const ls = entry as SoftLightStyle;
          rd.lightstyles[i] = {
            rgb: [f(ls.rgb[0]), f(ls.rgb[1]), f(ls.rgb[2])],
            white: f(ls.white),
          };
        }
      }
    }

    rd.entities = (input.entities ?? []).map((e): SoftRefEntity => {
      const eOrg = e.origin ?? [0, 0, 0];
      const eOld = e.oldorigin ?? [0, 0, 0];
      const eAng = e.angles ?? [0, 0, 0];
      return {
        model: typeof e.model === 'string' ? this.registerModel(e.model) : (e.model ?? null),
        frame: (e.frame ?? 0) | 0,
        oldframe: (e.oldframe ?? 0) | 0,
        backlerp: f(e.backlerp ?? 0),
        origin: [f(eOrg[0]), f(eOrg[1]), f(eOrg[2])],
        oldorigin: [f(eOld[0]), f(eOld[1]), f(eOld[2])],
        angles: [f(eAng[0]), f(eAng[1]), f(eAng[2])],
        skinnum: (e.skinnum ?? 0) | 0,
        skin: typeof e.skin === 'string' ? this.registerSkin(e.skin) : (e.skin ?? null),
        flags: (e.flags ?? 0) | 0,
        lightstyle: (e.lightstyle ?? 0) | 0,
        alpha: f(e.alpha ?? 0),
      };
    });

    rd.dlights = (input.dlights ?? []).slice(0, 32).map((d) => ({
      origin: [f(d.origin[0]), f(d.origin[1]), f(d.origin[2])],
      color: [f(d.color[0]), f(d.color[1]), f(d.color[2])],
      intensity: f(d.intensity),
    }));

    rd.particles = (input.particles ?? []).map((p) => ({
      origin: [f(p.origin[0]), f(p.origin[1]), f(p.origin[2])],
      color: p.color | 0,
      alpha: f(p.alpha),
    }));

    if (!s.r_worldmodel && !(rd.rdflags & RDF_NOWORLDMODEL)) {
      throw new Error('R_RenderView: NULL worldmodel');
    }

    vectorCopy(rd.vieworg, s.r_refdef.vieworg);
    vectorCopy(rd.viewangles, s.r_refdef.viewangles);

    s.rSetupFrame();
    s.rMarkLeaves();
    if (s.r_worldmodel) {
      rPushDlights(s, s.r_worldmodel);
    }
    rEdgeDrawing(s);
    this.drawEntitiesOnList();
    rDrawParticles(s);
    rDrawAlphaSurfaces(s);
    this.setLightLevel();
    if (s.r_dowarp) {
      dWarpScreen(s);
    }
    this.calcPalette(rd.blend);
  }

  clear(color = 0): void {
    this.vid.buffer.fill(color & 0xff);
  }

  calcPalette(blend: readonly [number, number, number, number]): boolean {
    return calcPalette(
      blend,
      this.basePaletteRgb,
      this.gammaTable,
      this.currentPaletteRgb,
      this.blendState,
    );
  }

  /**
   * Port of ref_soft/r_main.c:R_CinematicSetPalette.
   * Clears the framebuffer to 0 and applies the given 768-byte RGB palette,
   * or reverts to the base palette when null.
   */
  cinematicSetPalette(rgb: Uint8Array | null): void {
    this.vid.buffer.fill(0);
    if (rgb) {
      gammaCorrectPalette(rgb, this.gammaTable, this.currentPaletteRgb);
    } else {
      gammaCorrectPalette(this.basePaletteRgb, this.gammaTable, this.currentPaletteRgb);
    }
  }

  drawPic(x: number, y: number, name: string): void {
    drawPic(this.vid, this.images, x, y, name);
  }

  drawStretchPic(x: number, y: number, w: number, h: number, name: string): void {
    drawStretchPic(this.vid, this.images, x, y, w, h, name);
  }

  drawStretchRaw(
    x: number,
    y: number,
    w: number,
    h: number,
    cols: number,
    rows: number,
    data: Uint8Array,
  ): void {
    drawStretchRaw(this.vid, x, y, w, h, cols, rows, data);
  }

  drawChar(x: number, y: number, num: number): void {
    drawChar(this.vid, this.drawChars, x, y, num);
  }

  drawTileClear(x: number, y: number, w: number, h: number, name: string): void {
    drawTileClear(this.vid, this.images, x, y, w, h, name);
  }

  drawFill(x: number, y: number, w: number, h: number, c: number): void {
    drawFill(this.vid, x, y, w, h, c);
  }

  drawFadeScreen(): void {
    drawFadeScreen(this.vid);
  }

  drawGetPicSize(name: string): { width: number; height: number } {
    return drawGetPicSize(this.images, name);
  }

  executeDrawCmds(cmds: readonly SoftDrawCmd[]): void {
    for (const cmd of cmds) {
      switch (cmd[0]) {
        case 'pic':
          this.drawPic(cmd[1], cmd[2], cmd[3]);
          break;
        case 'stretch':
          this.drawStretchPic(cmd[1], cmd[2], cmd[3], cmd[4], cmd[5]);
          break;
        case 'char':
          this.drawChar(cmd[1], cmd[2], cmd[3]);
          break;
        case 'tile':
          this.drawTileClear(cmd[1], cmd[2], cmd[3], cmd[4], cmd[5]);
          break;
        case 'fill':
          this.drawFill(cmd[1], cmd[2], cmd[3], cmd[4], cmd[5]);
          break;
        case 'fade':
          this.drawFadeScreen();
          break;
      }
    }
  }

  blitRgba(out?: Uint8ClampedArray): Uint8ClampedArray {
    return blitIndexedToRgba(this.vid.buffer, this.currentPaletteRgb, out);
  }
}
