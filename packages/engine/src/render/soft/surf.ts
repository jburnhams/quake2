import { getBlocklights, rBuildLightMap } from './light.js';
import { f } from './math.js';
import { MAXLIGHTMAPS, type SoftSurfCache, type SoftSurface } from './model.js';
import type { SoftState } from './state.js';

interface SurfDrawCtx {
  blocklights: Uint32Array;
  colormap: Uint8Array;
  r_source: Uint8Array;
  surfdat: Uint8Array;
  r_lightptr: number;
  r_lightwidth: number;
  r_numvblocks: number;
  pbasesource: number;
  prowdestbase: number;
  sourcetstep: number;
  surfrowbytes: number;
  r_sourcemax: number;
  r_stepback: number;
}

/**
 * Port of ref_soft/r_edge.c:D_MipLevelForScale.
 */
export function dMipLevelForScale(state: SoftState, scale: number): number {
  const s = f(scale);
  let lmiplevel: number;

  if (s >= state.d_scalemip[0]!) {
    lmiplevel = 0;
  } else if (s >= state.d_scalemip[1]!) {
    lmiplevel = 1;
  } else if (s >= state.d_scalemip[2]!) {
    lmiplevel = 2;
  } else {
    lmiplevel = 3;
  }

  if (lmiplevel < state.d_minmip) {
    lmiplevel = state.d_minmip;
  }

  return lmiplevel;
}

/**
 * Port of ref_soft/r_surf.c:R_DrawSurfaceBlock8_mip0.
 */
function rDrawSurfaceBlock8Mip0(ctx: SurfDrawCtx): void {
  const {
    blocklights,
    colormap,
    r_source,
    surfdat,
    r_lightwidth,
    r_numvblocks,
    sourcetstep,
    surfrowbytes,
    r_sourcemax,
    r_stepback,
  } = ctx;
  let lightptr = ctx.r_lightptr;
  let psource = ctx.pbasesource;
  let prowdest = ctx.prowdestbase;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 4;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 4;

    for (let i = 0; i < 16; i++) {
      const lighttemp = (lightleft - lightright) | 0;
      const lightstep = lighttemp >> 4;
      let light = lightright;

      for (let b = 15; b >= 0; b--) {
        const pix = r_source[psource + b]!;
        surfdat[prowdest + b] = colormap[(light & 0xff00) + pix]!;
        light = (light + lightstep) | 0;
      }

      psource += sourcetstep;
      lightright = (lightright + lightrightstep) | 0;
      lightleft = (lightleft + lightleftstep) | 0;
      prowdest += surfrowbytes;
    }

    if (psource >= r_sourcemax) {
      psource -= r_stepback;
    }
  }
}

/**
 * Port of ref_soft/r_surf.c:R_DrawSurfaceBlock8_mip1.
 */
function rDrawSurfaceBlock8Mip1(ctx: SurfDrawCtx): void {
  const {
    blocklights,
    colormap,
    r_source,
    surfdat,
    r_lightwidth,
    r_numvblocks,
    sourcetstep,
    surfrowbytes,
    r_sourcemax,
    r_stepback,
  } = ctx;
  let lightptr = ctx.r_lightptr;
  let psource = ctx.pbasesource;
  let prowdest = ctx.prowdestbase;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 3;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 3;

    for (let i = 0; i < 8; i++) {
      const lighttemp = (lightleft - lightright) | 0;
      const lightstep = lighttemp >> 3;
      let light = lightright;

      for (let b = 7; b >= 0; b--) {
        const pix = r_source[psource + b]!;
        surfdat[prowdest + b] = colormap[(light & 0xff00) + pix]!;
        light = (light + lightstep) | 0;
      }

      psource += sourcetstep;
      lightright = (lightright + lightrightstep) | 0;
      lightleft = (lightleft + lightleftstep) | 0;
      prowdest += surfrowbytes;
    }

    if (psource >= r_sourcemax) {
      psource -= r_stepback;
    }
  }
}

/**
 * Port of ref_soft/r_surf.c:R_DrawSurfaceBlock8_mip2.
 */
function rDrawSurfaceBlock8Mip2(ctx: SurfDrawCtx): void {
  const {
    blocklights,
    colormap,
    r_source,
    surfdat,
    r_lightwidth,
    r_numvblocks,
    sourcetstep,
    surfrowbytes,
    r_sourcemax,
    r_stepback,
  } = ctx;
  let lightptr = ctx.r_lightptr;
  let psource = ctx.pbasesource;
  let prowdest = ctx.prowdestbase;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 2;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 2;

    for (let i = 0; i < 4; i++) {
      const lighttemp = (lightleft - lightright) | 0;
      const lightstep = lighttemp >> 2;
      let light = lightright;

      for (let b = 3; b >= 0; b--) {
        const pix = r_source[psource + b]!;
        surfdat[prowdest + b] = colormap[(light & 0xff00) + pix]!;
        light = (light + lightstep) | 0;
      }

      psource += sourcetstep;
      lightright = (lightright + lightrightstep) | 0;
      lightleft = (lightleft + lightleftstep) | 0;
      prowdest += surfrowbytes;
    }

    if (psource >= r_sourcemax) {
      psource -= r_stepback;
    }
  }
}

/**
 * Port of ref_soft/r_surf.c:R_DrawSurfaceBlock8_mip3.
 */
function rDrawSurfaceBlock8Mip3(ctx: SurfDrawCtx): void {
  const {
    blocklights,
    colormap,
    r_source,
    surfdat,
    r_lightwidth,
    r_numvblocks,
    sourcetstep,
    surfrowbytes,
    r_sourcemax,
    r_stepback,
  } = ctx;
  let lightptr = ctx.r_lightptr;
  let psource = ctx.pbasesource;
  let prowdest = ctx.prowdestbase;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 1;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 1;

    for (let i = 0; i < 2; i++) {
      const lighttemp = (lightleft - lightright) | 0;
      const lightstep = lighttemp >> 1;
      let light = lightright;

      for (let b = 1; b >= 0; b--) {
        const pix = r_source[psource + b]!;
        surfdat[prowdest + b] = colormap[(light & 0xff00) + pix]!;
        light = (light + lightstep) | 0;
      }

      psource += sourcetstep;
      lightright = (lightright + lightrightstep) | 0;
      lightleft = (lightleft + lightleftstep) | 0;
      prowdest += surfrowbytes;
    }

    if (psource >= r_sourcemax) {
      psource -= r_stepback;
    }
  }
}

const surfMipTable: readonly ((ctx: SurfDrawCtx) => void)[] = [
  rDrawSurfaceBlock8Mip0,
  rDrawSurfaceBlock8Mip1,
  rDrawSurfaceBlock8Mip2,
  rDrawSurfaceBlock8Mip3,
];

/**
 * Port of ref_soft/r_surf.c:R_DrawSurface.
 */
export function rDrawSurface(state: SoftState): void {
  const r_drawsurf = state.r_drawsurf;
  const mt = r_drawsurf.image;
  const surf = r_drawsurf.surf;
  const surfdat = r_drawsurf.surfdat;
  if (!mt || !surf || !surfdat) {
    return;
  }

  const surfmip = r_drawsurf.surfmip;
  const r_source = mt.pixels[surfmip];
  if (!r_source) {
    return;
  }

  const texwidth = mt.width >> surfmip;
  const blocksize = 16 >> surfmip;
  const blockdivshift = 4 - surfmip;

  const r_lightwidth = (surf.extents[0] >> 4) + 1;
  const r_numhblocks = r_drawsurf.surfwidth >> blockdivshift;
  const r_numvblocks = r_drawsurf.surfheight >> blockdivshift;

  const pblockdrawer = surfMipTable[surfmip]!;
  const horzblockstep = blocksize;

  const smax = mt.width >> surfmip;
  const twidth = texwidth;
  const tmax = mt.height >> surfmip;
  const sourcetstep = texwidth;
  const r_stepback = tmax * twidth;
  const r_sourcemax = tmax * smax;

  // << 16 components guarantee positive values for %
  let soffset = ((surf.texturemins[0] >> surfmip) + (smax << 16)) % smax;
  const basetoffset =
    (((surf.texturemins[1] >> surfmip) + (tmax << 16)) % tmax) * twidth;

  const ctx: SurfDrawCtx = {
    blocklights: getBlocklights(state),
    colormap: state.vid.colormap,
    r_source,
    surfdat,
    r_lightptr: 0,
    r_lightwidth,
    r_numvblocks,
    pbasesource: 0,
    prowdestbase: 0,
    sourcetstep,
    surfrowbytes: r_drawsurf.rowbytes,
    r_sourcemax,
    r_stepback,
  };

  let pcolumndest = 0;

  for (let u = 0; u < r_numhblocks; u++) {
    ctx.r_lightptr = u;
    ctx.prowdestbase = pcolumndest;
    ctx.pbasesource = basetoffset + soffset;

    pblockdrawer(ctx);

    soffset = soffset + blocksize;
    if (soffset >= smax) {
      soffset = 0;
    }

    pcolumndest += horzblockstep;
  }
}

/**
 * Port of ref_soft/r_surf.c:D_CacheSurface.
 * Allocates per-surface mip cache entries linked off `state.sc_base` so
 * `state.flushCaches()` invalidates them identically to the C cache pool.
 */
export function dCacheSurface(
  state: SoftState,
  surface: SoftSurface,
  miplevel: number,
): SoftSurfCache {
  const r_drawsurf = state.r_drawsurf;
  const lightstyles = state.r_newrefdef.lightstyles;

  // if the surface is animating or flashing, flush the cache
  r_drawsurf.image = state.rTextureAnimation(surface.texinfo);
  r_drawsurf.lightadj[0] =
    Math.trunc(f((lightstyles[surface.styles[0]!]?.white ?? 0) * 128)) | 0;
  r_drawsurf.lightadj[1] =
    Math.trunc(f((lightstyles[surface.styles[1]!]?.white ?? 0) * 128)) | 0;
  r_drawsurf.lightadj[2] =
    Math.trunc(f((lightstyles[surface.styles[2]!]?.white ?? 0) * 128)) | 0;
  r_drawsurf.lightadj[3] =
    Math.trunc(f((lightstyles[surface.styles[3]!]?.white ?? 0) * 128)) | 0;

  // see if the cache holds appropriate data
  let cache = surface.cachespots[miplevel];
  if (
    cache &&
    cache.dlight === 0 &&
    surface.dlightframe !== state.r_framecount &&
    cache.image === r_drawsurf.image &&
    cache.lightadj[0] === r_drawsurf.lightadj[0] &&
    cache.lightadj[1] === r_drawsurf.lightadj[1] &&
    cache.lightadj[2] === r_drawsurf.lightadj[2] &&
    cache.lightadj[3] === r_drawsurf.lightadj[3]
  ) {
    return cache;
  }

  // determine shape of surface
  const surfscale = f(1.0 / (1 << miplevel));
  r_drawsurf.surfmip = miplevel;
  r_drawsurf.surfwidth = surface.extents[0] >> miplevel;
  r_drawsurf.rowbytes = r_drawsurf.surfwidth;
  r_drawsurf.surfheight = surface.extents[1] >> miplevel;

  // allocate memory if needed (don't reallocate if a texture just animated)
  if (!cache) {
    const byteSize = r_drawsurf.surfwidth * r_drawsurf.surfheight;
    cache = {
      next: state.sc_base ? state.sc_base.next : null,
      ownerSurface: surface,
      ownerMip: miplevel,
      lightadj: new Int32Array(MAXLIGHTMAPS),
      dlight: 0,
      size: byteSize,
      width: r_drawsurf.surfwidth,
      height: r_drawsurf.surfheight,
      mipscale: surfscale,
      image: null,
      data: new Uint8Array(byteSize),
    };
    if (state.sc_base) {
      state.sc_base.next = cache;
    }
    surface.cachespots[miplevel] = cache;
  }

  cache.dlight = surface.dlightframe === state.r_framecount ? 1 : 0;

  r_drawsurf.surfdat = cache.data;

  cache.image = r_drawsurf.image;
  cache.lightadj[0] = r_drawsurf.lightadj[0]!;
  cache.lightadj[1] = r_drawsurf.lightadj[1]!;
  cache.lightadj[2] = r_drawsurf.lightadj[2]!;
  cache.lightadj[3] = r_drawsurf.lightadj[3]!;

  // draw and light the surface texture
  r_drawsurf.surf = surface;

  state.c_surf = (state.c_surf + 1) | 0;

  rBuildLightMap(state);
  rDrawSurface(state);

  return cache;
}
