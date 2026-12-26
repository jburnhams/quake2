import { Vec3, dotVec3, scaleVec3, subtractVec3, normalizeVec3, lengthVec3 } from '@quake2ts/shared';
import type { Light } from './lights.js';
import type { TreeElement, TreeNode } from '../compiler/tree.js';
import type { CompilePlane, CompileFace } from '../types/compile.js';
import type { BspTexInfo } from '../types/bsp.js';
import { isInShadow } from './trace.js';
import { windingPlane } from '@quake2ts/shared';

/**
 * The way a face looks out: its plane's normal, turned round for a face on the back of its plane
 * (qbsp's face->side). Lighting from the plane's normal alone nudged a back face's samples into
 * the solid behind it and lit it from the wrong side, so it came out black.
 */
export function faceNormal(face: CompileFace, planes: CompilePlane[]): Vec3 {
  const n = planes[face.planeNum]!.normal;
  if (face.side === 1) return { x: -n.x, y: -n.y, z: -n.z } as Vec3;
  if (face.side === 0 || face.winding.numPoints < 3) return n;
  const w = windingPlane(face.winding).normal;
  return dotVec3(w, n) < 0 ? ({ x: -n.x, y: -n.y, z: -n.z } as Vec3) : n;
}
import { LightmapInfo, generateSamplePoints } from './lightmap.js';

export interface LightSample {
  color: Vec3;  // RGB, can exceed 1.0
}

/**
 * Calculate direct lighting at a sample point
 * Ported from q2tools/src/lightmap.c LightContributionToPoint
 * Returns a map of style index to LightSample
 */
export function calculateDirectLightStyles(
  point: Vec3,
  normal: Vec3,
  lights: Light[],
  tree: TreeElement,
  planes: CompilePlane[]
): Map<number, LightSample> {
  const styles = new Map<number, LightSample>();

  for (const light of lights) {
    const style = light.style || 0;

    let currentSample = styles.get(style);
    if (!currentSample) {
        currentSample = { color: { x: 0, y: 0, z: 0 } as Vec3 };
        styles.set(style, currentSample);
    }

    let r = 0, g = 0, b = 0;
    if (light.type === 'sun') {
      // Sun/directional light
      const dir = light.direction!;
      const dot = dotVec3(dir, normal);

      // Light is coming FROM dir. In Q2, normal dot -dir > 0 means lit.
      if (dot > 0) continue; // Face is pointing same way as light, so away from light source

      const dot2 = -dot;

      if (isInShadow(point, light, tree, planes)) continue;

      r += light.color.x * light.intensity * dot2;
      g += light.color.y * light.intensity * dot2;
      b += light.color.z * light.intensity * dot2;

      continue;
    }

    // Point or spot light
    const ox = light.origin.x - point.x;
    const oy = light.origin.y - point.y;
    const oz = light.origin.z - point.z;
    const dist = Math.sqrt(ox * ox + oy * oy + oz * oz);

    // Very close?
    if (dist < 1.0) continue;

    // Linear falloff contributes zero beyond light.intensity; skip shadow ray
    const isLinear = light.falloff !== 'inverse' && light.falloff !== 'inverse_square';
    if (isLinear && dist >= light.intensity) continue;

    const invDist = 1.0 / dist;
    const dx = ox * invDist;
    const dy = oy * invDist;
    const dz = oz * invDist;
    const dot = dx * normal.x + dy * normal.y + dz * normal.z;

    // Face points away from light
    if (dot <= 0.001) continue;

    // Check shadow
    if (isInShadow(point, light, tree, planes)) continue;

    let scale = 0;

    // Default linear falloff (Q2 style)
    if (light.falloff === 'inverse') {
      scale = (light.intensity / dist) * dot;
    } else if (light.falloff === 'inverse_square') {
      scale = (light.intensity / (dist * dist)) * dot;
    } else {
      // Linear falloff, intensity - wait * dist. Let's use standard Q2 formula
      scale = (light.intensity - dist) * dot;
      if (scale < 0) scale = 0;
    }

    if (light.type === 'spot' && light.direction) {
      // Spot attenuation
      const spotDot = -(dx * light.direction.x + dy * light.direction.y + dz * light.direction.z);
      const outerCos = Math.cos((light.outerCone || 10) * Math.PI / 180);
      const innerCos = Math.cos((light.innerCone || 0) * Math.PI / 180);

      if (spotDot < outerCos) {
        scale = 0;
      } else if (spotDot < innerCos) {
        // smooth falloff
        scale *= (spotDot - outerCos) / (innerCos - outerCos);
      }
    }

    if (scale > 0) {
      r += light.color.x * scale;
      g += light.color.y * scale;
      b += light.color.z * scale;
    }

    currentSample.color = {
      x: currentSample.color.x + r,
      y: currentSample.color.y + g,
      z: currentSample.color.z + b
    } as Vec3;
  }

  return styles;
}

/**
 * Backward compatibility signature, accumulates all lights to a single sample
 */
export function calculateDirectLight(
  point: Vec3,
  normal: Vec3,
  lights: Light[],
  tree: TreeElement,
  planes: CompilePlane[]
): LightSample {
    const styles = calculateDirectLightStyles(point, normal, lights, tree, planes);
    let rx = 0, ry = 0, rz = 0;

    for (const sample of styles.values()) {
        rx += sample.color.x;
        ry += sample.color.y;
        rz += sample.color.z;
    }

    return { color: { x: rx, y: ry, z: rz } as Vec3 };
}

/**
 * Calculate lighting for all samples on a face, separated by light styles
 */
export function lightFaceStyles(
  face: CompileFace,
  lightmapInfo: LightmapInfo,
  texInfo: BspTexInfo,
  lights: Light[],
  tree: TreeElement,
  planes: CompilePlane[]
): Map<number, LightSample[]> {
  const points = generateSamplePoints(face, lightmapInfo, texInfo, planes);
  const normal = faceNormal(face, planes);

  // Q2 nudges sample points slightly off the face to avoid self-shadowing
  const NUDGE_EPSILON = 1.0; // 1 unit in Q2

  const numSamples = points.length;
  const samplesByStyle = new Map<number, LightSample[]>();

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    // Nudge point along normal
    const nudgedPoint = {
      x: point.x + normal.x * NUDGE_EPSILON,
      y: point.y + normal.y * NUDGE_EPSILON,
      z: point.z + normal.z * NUDGE_EPSILON
    } as Vec3;

    const pointStyles = calculateDirectLightStyles(nudgedPoint, normal, lights, tree, planes);

    for (const [style, sample] of pointStyles.entries()) {
        if (!samplesByStyle.has(style)) {
            // Initialize array of black samples for this new style
            const styleArray = new Array<LightSample>(numSamples);
            for(let j=0; j<numSamples; j++) {
                styleArray[j] = { color: {x:0, y:0, z:0} as Vec3 };
            }
            samplesByStyle.set(style, styleArray);
        }

        samplesByStyle.get(style)![i] = sample;
    }
  }

  return samplesByStyle;
}

/**
 * Calculate lighting for all samples on a face (combined styles)
 */
export function lightFace(
  face: CompileFace,
  lightmapInfo: LightmapInfo,
  texInfo: BspTexInfo,
  lights: Light[],
  tree: TreeElement,
  planes: CompilePlane[]
): LightSample[] {
  const samples: LightSample[] = [];
  const points = generateSamplePoints(face, lightmapInfo, texInfo, planes);
  const normal = faceNormal(face, planes);

  const NUDGE_EPSILON = 1.0;

  for (const point of points) {
    const nudgedPoint = {
      x: point.x + normal.x * NUDGE_EPSILON,
      y: point.y + normal.y * NUDGE_EPSILON,
      z: point.z + normal.z * NUDGE_EPSILON
    } as Vec3;

    samples.push(calculateDirectLight(nudgedPoint, normal, lights, tree, planes));
  }

  return samples;
}
