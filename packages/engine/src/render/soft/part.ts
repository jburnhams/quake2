import {
  cFloatToInt32,
  dotProduct,
  f,
  vectorCopy,
  vectorScale,
  vectorSubtract,
  type Vec3,
} from './math.js';
import { PARTICLE_Z_CLIP, type SoftParticle, type SoftState } from './state.js';

const PARTICLE_33 = 0;
const PARTICLE_66 = 1;
const PARTICLE_OPAQUE = 2;

const partLocal: Vec3 = [0, 0, 0];
const partTransformed: Vec3 = [0, 0, 0];

/*
** R_DrawParticle (portable C path, r_part.c:467-587)
*/
function rDrawParticle(state: SoftState, pparticle: SoftParticle, level: number): void {
  const color = pparticle.color | 0;

  // transform the particle
  vectorSubtract(pparticle.origin, state.r_origin, partLocal);

  partTransformed[0] = dotProduct(partLocal, state.r_pright);
  partTransformed[1] = dotProduct(partLocal, state.r_pup);
  partTransformed[2] = dotProduct(partLocal, state.r_ppn);

  if (partTransformed[2] < PARTICLE_Z_CLIP) {
    return;
  }

  // project the point
  const zi = f(1.0 / partTransformed[2]);
  const u = Math.trunc(f(state.xcenter + f(zi * partTransformed[0])) + 0.5) | 0;
  const v = Math.trunc(f(state.ycenter - f(zi * partTransformed[1])) + 0.5) | 0;

  if (
    v > state.d_vrectbottom_particle ||
    u > state.d_vrectright_particle ||
    v < state.d_vrecty ||
    u < state.d_vrectx
  ) {
    return;
  }

  // compute addresses of zbuffer, framebuffer, and Z-buffer reference value
  const zwidth = state.d_zwidth;
  const screenwidth = state.r_screenwidth;
  const zbuf = state.d_pzbuffer;
  const vbuf = state.d_viewbuffer;
  const alphamap = state.vid.alphamap;

  let pz = (state.zspantable[v]! + u) | 0;
  let pdest = (state.d_scantable[v]! + u) | 0;
  const izi = cFloatToInt32(f(zi * 0x8000));

  // determine the screen area covered by the particle, clamped to min/max
  let pix = izi >> state.d_pix_shift;
  if (pix < state.d_pix_min) {
    pix = state.d_pix_min;
  } else if (pix > state.d_pix_max) {
    pix = state.d_pix_max;
  }

  // render the appropriate pixels
  let count = pix;

  switch (level) {
    case PARTICLE_33:
      for (; count > 0; count--, pz += zwidth, pdest += screenwidth) {
        for (let i = 0; i < pix; i++) {
          if (zbuf[pz + i]! <= izi) {
            zbuf[pz + i] = izi;
            vbuf[pdest + i] = alphamap[color + (vbuf[pdest + i]! << 8)]!;
          }
        }
      }
      break;

    case PARTICLE_66:
      for (; count > 0; count--, pz += zwidth, pdest += screenwidth) {
        for (let i = 0; i < pix; i++) {
          if (zbuf[pz + i]! <= izi) {
            zbuf[pz + i] = izi;
            vbuf[pdest + i] = alphamap[(color << 8) + vbuf[pdest + i]!]!;
          }
        }
      }
      break;

    default: // PARTICLE_OPAQUE
      for (; count > 0; count--, pz += zwidth, pdest += screenwidth) {
        for (let i = 0; i < pix; i++) {
          if (zbuf[pz + i]! <= izi) {
            zbuf[pz + i] = izi;
            vbuf[pdest + i] = color;
          }
        }
      }
      break;
  }
}

/*
** R_DrawParticles (r_part.c:599-638)
*/
export function rDrawParticles(state: SoftState): void {
  vectorScale(state.vright, state.xscaleshrink, state.r_pright);
  vectorScale(state.vup, state.yscaleshrink, state.r_pup);
  vectorCopy(state.vpn, state.r_ppn);

  const particles = state.r_newrefdef.particles;
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    const alpha = f(p.alpha);
    let level: number;
    if (alpha > 0.66) {
      level = PARTICLE_OPAQUE;
    } else if (alpha > 0.33) {
      level = PARTICLE_66;
    } else {
      level = PARTICLE_33;
    }

    rDrawParticle(state, p, level);
  }
}
