import { getBlocklights, rBuildLightMap } from './light.js';
import { MAXLIGHTMAPS, type SoftSurfCache, type SoftSurface } from './model.js';
import type { SoftState } from './state.js';

const f = Math.fround;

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

let sBlocklights: Uint32Array = new Uint32Array(0);
let sColormap: Uint8Array = new Uint8Array(0);
let sSource: Uint8Array = new Uint8Array(0);
let sSurfdat: Uint8Array = new Uint8Array(0);
let sLightwidth = 0;
let sNumvblocks = 0;
let sSourcetstep = 0;
let sSurfrowbytes = 0;
let sSourcemax = 0;
let sStepback = 0;

/**
 * Port of ref_soft/r_surf.c:R_DrawSurfaceBlock8_mip0.
 */
function rDrawSurfaceBlock8Mip0(
  lightptr: number,
  psource: number,
  prowdest: number,
): void {
  const blocklights = sBlocklights;
  const colormap = sColormap;
  const r_source = sSource;
  const surfdat = sSurfdat;
  const r_lightwidth = sLightwidth;
  const r_numvblocks = sNumvblocks;
  const sourcetstep = sSourcetstep;
  const surfrowbytes = sSurfrowbytes;
  const r_sourcemax = sSourcemax;
  const r_stepback = sStepback;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 4;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 4;

    for (let i = 0; i < 16; i++) {
      const lightstep = ((lightleft - lightright) | 0) >> 4;
      let light = lightright;

      surfdat[prowdest + 15] = colormap[(light & 0xff00) + r_source[psource + 15]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 14] = colormap[(light & 0xff00) + r_source[psource + 14]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 13] = colormap[(light & 0xff00) + r_source[psource + 13]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 12] = colormap[(light & 0xff00) + r_source[psource + 12]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 11] = colormap[(light & 0xff00) + r_source[psource + 11]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 10] = colormap[(light & 0xff00) + r_source[psource + 10]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 9] = colormap[(light & 0xff00) + r_source[psource + 9]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 8] = colormap[(light & 0xff00) + r_source[psource + 8]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 7] = colormap[(light & 0xff00) + r_source[psource + 7]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 6] = colormap[(light & 0xff00) + r_source[psource + 6]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 5] = colormap[(light & 0xff00) + r_source[psource + 5]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 4] = colormap[(light & 0xff00) + r_source[psource + 4]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 3] = colormap[(light & 0xff00) + r_source[psource + 3]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 2] = colormap[(light & 0xff00) + r_source[psource + 2]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 1] = colormap[(light & 0xff00) + r_source[psource + 1]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest] = colormap[(light & 0xff00) + r_source[psource]!]!;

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
function rDrawSurfaceBlock8Mip1(
  lightptr: number,
  psource: number,
  prowdest: number,
): void {
  const blocklights = sBlocklights;
  const colormap = sColormap;
  const r_source = sSource;
  const surfdat = sSurfdat;
  const r_lightwidth = sLightwidth;
  const r_numvblocks = sNumvblocks;
  const sourcetstep = sSourcetstep;
  const surfrowbytes = sSurfrowbytes;
  const r_sourcemax = sSourcemax;
  const r_stepback = sStepback;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 3;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 3;

    for (let i = 0; i < 8; i++) {
      const lightstep = ((lightleft - lightright) | 0) >> 3;
      let light = lightright;

      surfdat[prowdest + 7] = colormap[(light & 0xff00) + r_source[psource + 7]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 6] = colormap[(light & 0xff00) + r_source[psource + 6]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 5] = colormap[(light & 0xff00) + r_source[psource + 5]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 4] = colormap[(light & 0xff00) + r_source[psource + 4]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 3] = colormap[(light & 0xff00) + r_source[psource + 3]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 2] = colormap[(light & 0xff00) + r_source[psource + 2]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 1] = colormap[(light & 0xff00) + r_source[psource + 1]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest] = colormap[(light & 0xff00) + r_source[psource]!]!;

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
function rDrawSurfaceBlock8Mip2(
  lightptr: number,
  psource: number,
  prowdest: number,
): void {
  const blocklights = sBlocklights;
  const colormap = sColormap;
  const r_source = sSource;
  const surfdat = sSurfdat;
  const r_lightwidth = sLightwidth;
  const r_numvblocks = sNumvblocks;
  const sourcetstep = sSourcetstep;
  const surfrowbytes = sSurfrowbytes;
  const r_sourcemax = sSourcemax;
  const r_stepback = sStepback;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 2;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 2;

    for (let i = 0; i < 4; i++) {
      const lightstep = ((lightleft - lightright) | 0) >> 2;
      let light = lightright;

      surfdat[prowdest + 3] = colormap[(light & 0xff00) + r_source[psource + 3]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 2] = colormap[(light & 0xff00) + r_source[psource + 2]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest + 1] = colormap[(light & 0xff00) + r_source[psource + 1]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest] = colormap[(light & 0xff00) + r_source[psource]!]!;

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
function rDrawSurfaceBlock8Mip3(
  lightptr: number,
  psource: number,
  prowdest: number,
): void {
  const blocklights = sBlocklights;
  const colormap = sColormap;
  const r_source = sSource;
  const surfdat = sSurfdat;
  const r_lightwidth = sLightwidth;
  const r_numvblocks = sNumvblocks;
  const sourcetstep = sSourcetstep;
  const surfrowbytes = sSurfrowbytes;
  const r_sourcemax = sSourcemax;
  const r_stepback = sStepback;

  for (let v = 0; v < r_numvblocks; v++) {
    let lightleft = blocklights[lightptr]! | 0;
    let lightright = blocklights[lightptr + 1]! | 0;
    lightptr += r_lightwidth;
    const lightleftstep = ((blocklights[lightptr]! | 0) - lightleft) >> 1;
    const lightrightstep = ((blocklights[lightptr + 1]! | 0) - lightright) >> 1;

    for (let i = 0; i < 2; i++) {
      const lightstep = ((lightleft - lightright) | 0) >> 1;
      let light = lightright;

      surfdat[prowdest + 1] = colormap[(light & 0xff00) + r_source[psource + 1]!]!; light = (light + lightstep) | 0;
      surfdat[prowdest] = colormap[(light & 0xff00) + r_source[psource]!]!;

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
  const mip = mt.pixels[surfmip];
  if (!mip) {
    return;
  }
  // C R_LoadWal allocates all 4 mips in a single contiguous buffer (`image->pixels[0..3]`),
  // so non-16-aligned textures (e.g. 125x125 in jug17, 73x72 in jug14) read into mip N+1
  // across block boundaries before `psource >= r_sourcemax` wraps.
  const r_source =
    mip.byteOffset + mip.byteLength < mip.buffer.byteLength
      ? new Uint8Array(mip.buffer, mip.byteOffset)
      : mip;

  const texwidth = mt.width >> surfmip;
  const blocksize = 16 >> surfmip;
  const blockdivshift = 4 - surfmip;

  const r_numhblocks = r_drawsurf.surfwidth >> blockdivshift;
  const smax = mt.width >> surfmip;
  const tmax = mt.height >> surfmip;

  // << 16 components guarantee positive values for %
  let soffset = ((surf.texturemins[0] >> surfmip) + (smax << 16)) % smax;
  const basetoffset =
    (((surf.texturemins[1] >> surfmip) + (tmax << 16)) % tmax) * texwidth;

  sBlocklights = getBlocklights(state);
  sColormap = state.vid.colormap;
  sSource = r_source;
  sSurfdat = surfdat;
  sLightwidth = (surf.extents[0] >> 4) + 1;
  sNumvblocks = r_drawsurf.surfheight >> blockdivshift;
  sSourcetstep = texwidth;
  sSurfrowbytes = r_drawsurf.rowbytes;
  sSourcemax = tmax * smax;
  sStepback = tmax * texwidth;

  let pcolumndest = 0;

  if (surfmip === 0) {
    for (let u = 0; u < r_numhblocks; u++) {
      rDrawSurfaceBlock8Mip0(u, basetoffset + soffset, pcolumndest);
      soffset += blocksize;
      if (soffset >= smax) soffset = 0;
      pcolumndest += blocksize;
    }
  } else if (surfmip === 1) {
    for (let u = 0; u < r_numhblocks; u++) {
      rDrawSurfaceBlock8Mip1(u, basetoffset + soffset, pcolumndest);
      soffset += blocksize;
      if (soffset >= smax) soffset = 0;
      pcolumndest += blocksize;
    }
  } else if (surfmip === 2) {
    for (let u = 0; u < r_numhblocks; u++) {
      rDrawSurfaceBlock8Mip2(u, basetoffset + soffset, pcolumndest);
      soffset += blocksize;
      if (soffset >= smax) soffset = 0;
      pcolumndest += blocksize;
    }
  } else {
    for (let u = 0; u < r_numhblocks; u++) {
      rDrawSurfaceBlock8Mip3(u, basetoffset + soffset, pcolumndest);
      soffset += blocksize;
      if (soffset >= smax) soffset = 0;
      pcolumndest += blocksize;
    }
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
