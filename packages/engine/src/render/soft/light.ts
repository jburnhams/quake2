import {
  dotProduct,
  f,
  vectorCopy,
  vectorLength,
  vectorMA,
  vectorSubtract,
  type Vec3,
} from './math.js';
import {
  CONTENTS_NODE,
  MAXLIGHTMAPS,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  type SoftModel,
  type SoftNode,
  type SoftPlane,
} from './model.js';
import type { SoftDLight, SoftState } from './state.js';
import { VID_CBITS } from './types.js';

interface LightState {
  blocklights: Uint32Array;
  pointcolor: Vec3;
  lightspot: Vec3;
  lightplane: SoftPlane | null;
}

const lightStates = new WeakMap<SoftState, LightState>();

function getLightState(state: SoftState): LightState {
  let ls = lightStates.get(state);
  if (!ls) {
    ls = {
      blocklights: new Uint32Array(1024),
      pointcolor: [0, 0, 0],
      lightspot: [0, 0, 0],
      lightplane: null,
    };
    lightStates.set(state, ls);
  }
  return ls;
}

/**
 * Returns the per-state `blocklights[1024]` buffer (r_light.c:blocklights).
 */
export function getBlocklights(state: SoftState): Uint32Array {
  return getLightState(state).blocklights;
}

/**
 * Port of ref_soft/r_light.c:R_MarkLights.
 */
export function rMarkLights(
  state: SoftState,
  light: SoftDLight,
  bit: number,
  node: SoftNode,
): void {
  if (node.contents !== CONTENTS_NODE) {
    return;
  }

  const splitplane = node.plane!;
  const dist = f(dotProduct(light.origin, splitplane.normal) - splitplane.dist);

  // PGM: negative lights have negative intensity
  let i = Math.trunc(light.intensity) | 0;
  if (i < 0) {
    i = -i | 0;
  }

  if (dist > i) {
    const child = node.children[0];
    if (child) {
      rMarkLights(state, light, bit, child);
    }
    return;
  }
  if (dist < -i) {
    const child = node.children[1];
    if (child) {
      rMarkLights(state, light, bit, child);
    }
    return;
  }

  // mark the polygons
  const world = state.r_worldmodel;
  if (world) {
    const surfaces = world.surfaces;
    const first = node.firstsurface;
    const count = node.numsurfaces;
    for (let k = 0; k < count; k++) {
      const surf = surfaces[first + k]!;
      if (surf.dlightframe !== state.r_dlightframecount) {
        surf.dlightbits = 0;
        surf.dlightframe = state.r_dlightframecount;
      }
      surf.dlightbits = (surf.dlightbits | bit) | 0;
    }
  }

  const c0 = node.children[0];
  if (c0) {
    rMarkLights(state, light, bit, c0);
  }
  const c1 = node.children[1];
  if (c1) {
    rMarkLights(state, light, bit, c1);
  }
}

/**
 * Port of ref_soft/r_light.c:R_PushDlights.
 */
export function rPushDlights(state: SoftState, model: SoftModel): void {
  state.r_dlightframecount = state.r_framecount;
  const headnode = model.nodes[model.firstnode];
  if (!headnode) {
    return;
  }

  const dlights = state.r_newrefdef.dlights;
  for (let i = 0; i < dlights.length; i++) {
    rMarkLights(state, dlights[i]!, 1 << i, headnode);
  }
}

/**
 * Port of ref_soft/r_light.c:RecursiveLightPoint.
 */
function recursiveLightPoint(
  state: SoftState,
  ls: LightState,
  node: SoftNode,
  start: Vec3,
  end: Vec3,
): number {
  if (node.contents !== CONTENTS_NODE) {
    return -1;
  }

  const plane = node.plane!;
  const front = f(dotProduct(start, plane.normal) - plane.dist);
  const back = f(dotProduct(end, plane.normal) - plane.dist);
  const side = front < 0 ? 1 : 0;

  if ((back < 0 ? 1 : 0) === side) {
    const child = node.children[side];
    return child ? recursiveLightPoint(state, ls, child, start, end) : -1;
  }

  const frac = f(front / f(front - back));
  const mid: Vec3 = [
    f(start[0] + f(f(end[0] - start[0]) * frac)),
    f(start[1] + f(f(end[1] - start[1]) * frac)),
    f(start[2] + f(f(end[2] - start[2]) * frac)),
  ];
  if (plane.type < 3) {
    mid[plane.type] = plane.dist;
  }

  // go down front side
  const frontChild = node.children[side];
  if (frontChild) {
    const r = recursiveLightPoint(state, ls, frontChild, start, mid);
    if (r >= 0) {
      return r;
    }
  }

  if ((back < 0 ? 1 : 0) === side) {
    return -1;
  }

  // check for impact on this node
  vectorCopy(mid, ls.lightspot);
  ls.lightplane = plane;

  const world = state.r_worldmodel!;
  const surfaces = world.surfaces;
  const first = node.firstsurface;
  const count = node.numsurfaces;
  const lightstyles = state.r_newrefdef.lightstyles;

  for (let i = 0; i < count; i++) {
    const surf = surfaces[first + i]!;
    if ((surf.flags & (SURF_DRAWTURB | SURF_DRAWSKY)) !== 0) {
      continue;
    }

    const v0 = surf.texinfo.vecs[0];
    const v1 = surf.texinfo.vecs[1];

    const s =
      Math.trunc(
        f(f(f(f(mid[0] * v0[0]) + f(mid[1] * v0[1])) + f(mid[2] * v0[2])) + v0[3]),
      ) | 0;
    const t =
      Math.trunc(
        f(f(f(f(mid[0] * v1[0]) + f(mid[1] * v1[1])) + f(mid[2] * v1[2])) + v1[3]),
      ) | 0;

    if (s < surf.texturemins[0] || t < surf.texturemins[1]) {
      continue;
    }

    let ds = (s - surf.texturemins[0]) | 0;
    let dt = (t - surf.texturemins[1]) | 0;

    if (ds > surf.extents[0] || dt > surf.extents[1]) {
      continue;
    }

    const samples = surf.samples;
    if (!samples) {
      return 0;
    }

    ds >>= 4;
    dt >>= 4;

    const smax = (surf.extents[0] >> 4) + 1;
    const tmax = (surf.extents[1] >> 4) + 1;
    const mapSize = smax * tmax;
    let lightmapOffset = dt * smax + ds;

    ls.pointcolor[0] = 0;
    ls.pointcolor[1] = 0;
    ls.pointcolor[2] = 0;

    for (let maps = 0; maps < MAXLIGHTMAPS && surf.styles[maps] !== 255; maps++) {
      const samp = f((samples[lightmapOffset] ?? 0) * (1.0 / 255));
      const style = lightstyles[surf.styles[maps]!];
      if (style) {
        vectorMA(ls.pointcolor, samp, style.rgb, ls.pointcolor);
      }
      lightmapOffset += mapSize;
    }

    return 1;
  }

  // go down back side
  const backChild = node.children[side ^ 1];
  return backChild ? recursiveLightPoint(state, ls, backChild, mid, end) : -1;
}

/**
 * Port of ref_soft/r_light.c:R_LightPoint.
 */
export function rLightPoint(state: SoftState, p: Vec3, color: Vec3): void {
  const world = state.r_worldmodel;
  if (!world || !world.lightdata) {
    color[0] = 1.0;
    color[1] = 1.0;
    color[2] = 1.0;
    return;
  }

  const end: Vec3 = [p[0], p[1], f(p[2] - 2048)];
  const ls = getLightState(state);
  const head = world.nodes[0];
  const r = head ? recursiveLightPoint(state, ls, head, p, end) : -1;

  if (r === -1) {
    color[0] = 0;
    color[1] = 0;
    color[2] = 0;
  } else {
    vectorCopy(ls.pointcolor, color);
  }

  // add dynamic lights
  const dlights = state.r_newrefdef.dlights;
  const entOrigin = state.currententity ? state.currententity.origin : p;
  const dist: Vec3 = [0, 0, 0];

  for (let lnum = 0; lnum < dlights.length; lnum++) {
    const dl = dlights[lnum]!;
    vectorSubtract(entOrigin, dl.origin, dist);
    let add = f(dl.intensity - vectorLength(dist));
    add = f(add * (1.0 / 256));
    if (add > 0) {
      vectorMA(color, add, dl.color, color);
    }
  }
}

/**
 * Port of ref_soft/r_light.c:R_AddDynamicLights.
 */
export function rAddDynamicLights(state: SoftState): void {
  const surf = state.r_drawsurf.surf;
  if (!surf) {
    return;
  }

  const blocklights = getLightState(state).blocklights;
  const smax = (surf.extents[0] >> 4) + 1;
  const tmax = (surf.extents[1] >> 4) + 1;
  const v0 = surf.texinfo.vecs[0];
  const v1 = surf.texinfo.vecs[1];
  const normal = surf.plane.normal;
  const dlights = state.r_newrefdef.dlights;

  for (let lnum = 0; lnum < dlights.length; lnum++) {
    if ((surf.dlightbits & (1 << lnum)) === 0) {
      continue;
    }

    const dl = dlights[lnum]!;
    let rad = f(dl.intensity);

    // PGM: negative light support
    let negativeLight = false;
    if (rad < 0) {
      negativeLight = true;
      rad = f(-rad);
    }

    const planeDist = f(dotProduct(dl.origin, normal) - surf.plane.dist);
    rad = f(rad - f(Math.abs(planeDist)));
    let minlight = f(32);
    if (rad < minlight) {
      continue;
    }
    minlight = f(rad - minlight);

    const impact0 = f(dl.origin[0] - f(normal[0] * planeDist));
    const impact1 = f(dl.origin[1] - f(normal[1] * planeDist));
    const impact2 = f(dl.origin[2] - f(normal[2] * planeDist));

    let local0 = f(
      f(f(f(impact0 * v0[0]) + f(impact1 * v0[1])) + f(impact2 * v0[2])) + v0[3],
    );
    let local1 = f(
      f(f(f(impact0 * v1[0]) + f(impact1 * v1[1])) + f(impact2 * v1[2])) + v1[3],
    );

    local0 = f(local0 - surf.texturemins[0]);
    local1 = f(local1 - surf.texturemins[1]);

    for (let t = 0; t < tmax; t++) {
      let td = Math.trunc(f(local1 - t * 16)) | 0;
      if (td < 0) {
        td = -td | 0;
      }
      for (let s = 0; s < smax; s++) {
        let sd = Math.trunc(f(local0 - s * 16)) | 0;
        if (sd < 0) {
          sd = -sd | 0;
        }
        const dist = f(sd > td ? (sd + (td >> 1)) | 0 : (td + (sd >> 1)) | 0);
        const idx = t * smax + s;
        // PGM
        // C: `unsigned blocklights[1024]; blocklights[idx] += (rad - dist)*256;`
        // Compound assignment promotes the unsigned LHS to float32 before adding/subtracting
        // the float32 delta, then truncates the float32 sum back to unsigned int.
        if (!negativeLight) {
          if (dist < minlight) {
            const delta = f(f(rad - dist) * 256);
            blocklights[idx] = Math.trunc(f(f(blocklights[idx]!) + delta)) >>> 0;
          }
        } else {
          if (dist < minlight) {
            const delta = f(f(rad - dist) * 256);
            blocklights[idx] = Math.trunc(f(f(blocklights[idx]!) - delta)) >>> 0;
          }
          if (f(blocklights[idx]!) < minlight) {
            blocklights[idx] = Math.trunc(minlight) >>> 0;
          }
        }
      }
    }
  }
}

/**
 * Port of ref_soft/r_light.c:R_BuildLightMap.
 * Combine and scale multiple lightmaps into the 8.8 format in blocklights.
 */
export function rBuildLightMap(state: SoftState): void {
  const surf = state.r_drawsurf.surf;
  if (!surf) {
    return;
  }

  const blocklights = getLightState(state).blocklights;
  const smax = (surf.extents[0] >> 4) + 1;
  const tmax = (surf.extents[1] >> 4) + 1;
  const size = smax * tmax;

  if (
    state.cvars.r_fullbright !== 0 ||
    !state.r_worldmodel ||
    !state.r_worldmodel.lightdata
  ) {
    for (let i = 0; i < size; i++) {
      blocklights[i] = 0;
    }
    return;
  }

  // clear to no light
  for (let i = 0; i < size; i++) {
    blocklights[i] = 0;
  }

  // add all the lightmaps
  const samples = surf.samples;
  if (samples) {
    let lightmapOffset = 0;
    for (let maps = 0; maps < MAXLIGHTMAPS && surf.styles[maps] !== 255; maps++) {
      const scale = state.r_drawsurf.lightadj[maps]! >>> 0; // 8.8 fraction
      for (let i = 0; i < size; i++) {
        blocklights[i] =
          (blocklights[i]! + Math.imul(samples[lightmapOffset + i]!, scale)) >>> 0;
      }
      lightmapOffset += size;
    }
  }

  // add all the dynamic lights
  if (surf.dlightframe === state.r_framecount) {
    rAddDynamicLights(state);
  }

  // bound, invert, and shift
  const shift = 8 - VID_CBITS;
  for (let i = 0; i < size; i++) {
    let t = blocklights[i]! | 0;
    if (t < 0) {
      t = 0;
    }
    t = (255 * 256 - t) >> shift;
    if (t < (1 << 6)) {
      t = 1 << 6;
    }
    blocklights[i] = t >>> 0;
  }
}
