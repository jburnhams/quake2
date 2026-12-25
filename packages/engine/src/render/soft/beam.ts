import {
  f,
  perpendicularVector,
  rotatePointAroundVector,
  vectorAdd,
  vectorNormalize,
  vectorScale,
  type Vec3,
} from './math.js';
import { rIMFlatShadedQuad } from './poly.js';
import type { SoftRefEntity, SoftState } from './state.js';

const NUM_BEAM_SEGS = 6;

const perpvec: Vec3 = [0, 0, 0];
const direction: Vec3 = [0, 0, 0];
const normalizedDirection: Vec3 = [0, 0, 0];
const oldorigin: Vec3 = [0, 0, 0];
const origin: Vec3 = [0, 0, 0];
const startPoints: Vec3[] = Array.from({ length: NUM_BEAM_SEGS }, (): Vec3 => [0, 0, 0]);
const endPoints: Vec3[] = Array.from({ length: NUM_BEAM_SEGS }, (): Vec3 => [0, 0, 0]);

/*
** R_DrawBeam
*/
export function rDrawBeam(state: SoftState, e: SoftRefEntity): void {
  oldorigin[0] = e.oldorigin[0];
  oldorigin[1] = e.oldorigin[1];
  oldorigin[2] = e.oldorigin[2];

  origin[0] = e.origin[0];
  origin[1] = e.origin[1];
  origin[2] = e.origin[2];

  normalizedDirection[0] = direction[0] = f(oldorigin[0] - origin[0]);
  normalizedDirection[1] = direction[1] = f(oldorigin[1] - origin[1]);
  normalizedDirection[2] = direction[2] = f(oldorigin[2] - origin[2]);

  if (vectorNormalize(normalizedDirection) === 0) {
    return;
  }

  perpendicularVector(perpvec, normalizedDirection);
  // Matches C integer division: e->frame / 2
  vectorScale(perpvec, Math.trunc(e.frame / 2), perpvec);

  for (let i = 0; i < NUM_BEAM_SEGS; i++) {
    const start = startPoints[i]!;
    const end = endPoints[i]!;
    rotatePointAroundVector(
      start,
      normalizedDirection,
      perpvec,
      (360.0 / NUM_BEAM_SEGS) * i,
    );
    vectorAdd(start, origin, start);
    vectorAdd(start, direction, end);
  }

  const color = e.skinnum & 0xff;
  const alpha = f(e.alpha);

  for (let i = 0; i < NUM_BEAM_SEGS; i++) {
    const next = (i + 1) % NUM_BEAM_SEGS;
    rIMFlatShadedQuad(
      state,
      startPoints[i]!,
      endPoints[i]!,
      endPoints[next]!,
      startPoints[next]!,
      color,
      alpha,
    );
  }
}
