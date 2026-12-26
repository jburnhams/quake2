/**
 * Pure, GPU-free environment helpers for Enhanced rendering:
 * Quake II / 007 `.fog` file parsing, skybox horizon color & sun sampling,
 * Berserker `.lit` relighting parsing, procedural BSP accent lights, and haze/dlight resolution.
 */
import type { Vec3 } from '@quake2ts/shared';
import type { BspMap } from '../assets/bsp.js';
import { MAX_DLIGHTS, type DLight } from './dlight.js';

export interface WorldFogConfig {
  readonly color: readonly [number, number, number];
  readonly start: number;
  readonly end: number;
  readonly maxDensity: number;
}

export interface WorldSunLight {
  readonly direction: readonly [number, number, number];
  readonly color: readonly [number, number, number];
}

export interface WorldAccentLight {
  readonly origin: readonly [number, number, number];
  readonly color: readonly [number, number, number];
  readonly intensity: number;
}

export interface WorldRelightData {
  readonly sun?: WorldSunLight;
  readonly ambient?: readonly [number, number, number];
  readonly lights: readonly WorldAccentLight[];
}

const DISABLED_FOG: WorldFogConfig = {
  color: [0, 0, 0],
  start: 0,
  end: 1,
  maxDensity: 0,
};

const DEFAULT_HORIZON_COLOR: readonly [number, number, number] = [0.16, 0.19, 0.23];
const DEFAULT_SUN_LIGHT: WorldSunLight = {
  direction: [0.25, 0.16, 0.95],
  color: [1.0, 0.96, 0.88],
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalize3(x: number, y: number, z: number): readonly [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-6) return DEFAULT_SUN_LIGHT.direction;
  return [x / len, y / len, z / len];
}

function parseVec3(raw: string | undefined): readonly [number, number, number] | null {
  if (!raw) return null;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length < 3) return null;
  const [x, y, z] = parts;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x!, y!, z!];
}

/**
 * Parses a Quake II / 007 `.fog` file line:
 * `<mapname> <density> <mode> <r> <g> <b> <start> <end>`
 * (e.g. `bondlibrary 0.10 2 0.30 0.30 0.30 50 1000`).
 */
export function parseQuakeFogFile(text: string): WorldFogConfig | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 8) continue;
    const density = Number(parts[1]);
    const r = Number(parts[3]);
    const g = Number(parts[4]);
    const b = Number(parts[5]);
    const startRaw = Number(parts[6]);
    const endRaw = Number(parts[7]);
    if (
      !Number.isFinite(density) ||
      !Number.isFinite(r) ||
      !Number.isFinite(g) ||
      !Number.isFinite(b) ||
      !Number.isFinite(startRaw) ||
      !Number.isFinite(endRaw)
    ) {
      continue;
    }
    const start = Math.max(0, startRaw);
    const end = Math.max(start + 64, endRaw);
    const maxDensity = Math.max(0.25, Math.min(0.85, 0.35 + Math.max(0, density) * 0.7));
    return {
      color: [clamp01(r), clamp01(g), clamp01(b)],
      start,
      end,
      maxDensity,
    };
  }
  return null;
}

/**
 * Averages RGB across the horizon band (rows 42%..62%) of the 4 horizontal cubemap faces
 * (indices 0:+X, 1:-X, 4:+Z, 5:-Z), ignoring top (+Y) and bottom (-Y).
 */
export function computeSkyboxHorizonColor(
  faces: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array],
  size: number,
): readonly [number, number, number] {
  if (size <= 0) return DEFAULT_HORIZON_COLOR;
  const rowStart = Math.max(0, Math.floor(size * 0.42));
  const rowEnd = Math.min(size, Math.max(rowStart + 1, Math.ceil(size * 0.62)));
  const horizontalFaces = [0, 1, 4, 5] as const;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;

  for (const faceIndex of horizontalFaces) {
    const rgba = faces[faceIndex];
    if (!rgba || rgba.length < size * size * 4) continue;
    for (let y = rowStart; y < rowEnd; y++) {
      const rowOffset = y * size * 4;
      for (let x = 0; x < size; x++) {
        const i = rowOffset + x * 4;
        rSum += rgba[i]!;
        gSum += rgba[i + 1]!;
        bSum += rgba[i + 2]!;
        count++;
      }
    }
  }

  if (count === 0) return DEFAULT_HORIZON_COLOR;
  const inv = 1 / (count * 255);
  return [clamp01(rSum * inv), clamp01(gSum * inv), clamp01(bSum * inv)];
}

/**
 * Samples the upper hemisphere of a GL/WebGPU cubemap skybox (`+Y` full face + top half of
 * `+X/-X/+Z/-Z`), weighting bright pixels by `luma^4` to extract the dominant sun direction
 * in Quake world space (`quake = (-gz, -gx, gy)`) and a gently clamped sun tint.
 */
export function computeSkyboxSunLight(
  faces: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array],
  size: number,
): WorldSunLight {
  if (size <= 0) return DEFAULT_SUN_LIGHT;
  const stride = Math.max(1, Math.floor(size / 32));
  const sampleFaces = [0, 1, 2, 4, 5] as const;

  let wx = 0;
  let wy = 0;
  let wz = 0;
  let cr = 0;
  let cg = 0;
  let cb = 0;
  let wSum = 0;

  for (const faceIndex of sampleFaces) {
    const rgba = faces[faceIndex];
    if (!rgba || rgba.length < size * size * 4) continue;
    const maxY = faceIndex === 2 ? size : Math.max(1, Math.ceil(size / 2));
    for (let y = 0; y < maxY; y += stride) {
      const tc = size > 1 ? ((y + 0.5) / size) * 2 - 1 : 0;
      for (let x = 0; x < size; x += stride) {
        const sc = size > 1 ? ((x + 0.5) / size) * 2 - 1 : 0;
        const i = (y * size + x) * 4;
        const r = rgba[i]! / 255;
        const g = rgba[i + 1]! / 255;
        const b = rgba[i + 2]! / 255;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (luma <= 0.35) continue;
        const w = luma * luma * luma * luma;

        let gx = 0;
        let gy = 0;
        let gz = 0;
        if (faceIndex === 0) { gx = 1; gy = -tc; gz = -sc; }
        else if (faceIndex === 1) { gx = -1; gy = -tc; gz = sc; }
        else if (faceIndex === 2) { gx = sc; gy = 1; gz = tc; }
        else if (faceIndex === 4) { gx = sc; gy = -tc; gz = 1; }
        else { gx = -sc; gy = -tc; gz = -1; }

        const qNorm = normalize3(-gz, -gx, gy);
        wx += qNorm[0] * w;
        wy += qNorm[1] * w;
        wz += qNorm[2] * w;
        cr += r * w;
        cg += g * w;
        cb += b * w;
        wSum += w;
      }
    }
  }

  if (wSum <= 1e-6) return DEFAULT_SUN_LIGHT;

  const dirRaw = normalize3(wx, wy, wz);
  const direction = dirRaw[2] < 0.25 ? normalize3(dirRaw[0], dirRaw[1], 0.25) : dirRaw;

  const ar = cr / wSum;
  const ag = cg / wSum;
  const ab = cb / wSum;
  const peak = Math.max(ar, ag, ab, 1e-4);
  const clampTint = (v: number) => Math.max(0.6, Math.min(1.0, 0.55 + 0.45 * (v / peak)));
  return {
    direction,
    color: [clampTint(ar), clampTint(ag), clampTint(ab)],
  };
}

/**
 * Parses a Berserker@Quake2 `.lit` relighting text file (`worldspawn.ambient`, `sun`/`smallsun`,
 * and `light` entities). Skips initially-off lights (`spawnflags & 1`) and caps at `maxLights`.
 */
export function parseBerserkerLitFile(text: string, maxLights = 128): WorldRelightData {
  const cleaned = text.replace(/\/\/[^\r\n]*/g, '');
  let sun: WorldSunLight | undefined;
  let ambient: readonly [number, number, number] | undefined;
  const lights: WorldAccentLight[] = [];

  for (const block of cleaned.match(/\{[^{}]*\}/g) ?? []) {
    const props: Record<string, string> = {};
    for (const m of block.matchAll(/"([^"]+)"\s+"([^"]*)"/g)) {
      props[m[1]!.toLowerCase()] = m[2]!;
    }
    const cls = props['classname']?.toLowerCase();
    if (!cls) continue;

    if (cls === 'worldspawn') {
      const amb = parseVec3(props['ambient']);
      if (amb) {
        ambient = [clamp01(amb[0]), clamp01(amb[1]), clamp01(amb[2])];
      }
    } else if ((cls === 'sun' || cls === 'smallsun') && !sun) {
      const origin = parseVec3(props['origin']);
      if (!origin) continue;
      const colorRaw = parseVec3(props['color']);
      sun = {
        direction: normalize3(origin[0], origin[1], origin[2]),
        color: colorRaw
          ? [clamp01(colorRaw[0]), clamp01(colorRaw[1]), clamp01(colorRaw[2])]
          : [1.0, 0.95, 0.86],
      };
    } else if (cls === 'light' && lights.length < maxLights) {
      const spawnflags = Number(props['spawnflags'] ?? 0) | 0;
      if (spawnflags & 1) continue;
      const origin = parseVec3(props['origin']);
      if (!origin) continue;
      const colorRaw = parseVec3(props['color'] ?? props['_color']);
      const color: readonly [number, number, number] = colorRaw
        ? [clamp01(colorRaw[0]), clamp01(colorRaw[1]), clamp01(colorRaw[2])]
        : [1, 1, 1];
      let radius = 0;
      const radVec = parseVec3(props['radius']);
      if (radVec) {
        radius = Math.max(Math.abs(radVec[0]), Math.abs(radVec[1]), Math.abs(radVec[2]));
      } else {
        const scalar = Number(props['light'] ?? props['radius']);
        radius = Number.isFinite(scalar) ? Math.abs(scalar) : 140;
      }
      const intensity = Math.max(40, Math.min(260, radius));
      lights.push({ origin, color, intensity });
    }
  }

  return {
    ...(sun ? { sun } : {}),
    ...(ambient ? { ambient } : {}),
    lights,
  };
}

/**
 * Zero-byte fallback for public maps without `.lit` files: extracts saturated colored `light`
 * entities directly from the BSP entity lump to drive subtle specular/normal accents in Enhanced mode.
 */
export function synthesizeBspAccentLights(map: BspMap, maxLights = 48): readonly WorldAccentLight[] {
  const out: WorldAccentLight[] = [];
  const entities = map.entities?.entities;
  if (!entities?.length) return out;

  for (const entity of entities) {
    if (out.length >= maxLights) break;
    if (entity.classname?.toLowerCase() !== 'light') continue;
    const props = entity.properties;
    const spawnflags = Number(props['spawnflags'] ?? 0) | 0;
    if (spawnflags & 1) continue;
    const origin = parseVec3(props['origin']);
    const colorRaw = parseVec3(props['_color'] ?? props['color']);
    if (!origin || !colorRaw) continue;
    const r = clamp01(colorRaw[0]);
    const g = clamp01(colorRaw[1]);
    const b = clamp01(colorRaw[2]);
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;
    if (sat <= 0.18) continue;
    const rawIntensity = Number(props['light'] ?? 150);
    const intensity = Math.max(60, Math.min(220, Number.isFinite(rawIntensity) ? Math.abs(rawIntensity) : 150));
    out.push({ origin, color: [r, g, b], intensity });
  }
  return out;
}

/**
 * Merges the nearest static relight accent lights within 1100 units into the frame's dynamic lights.
 * Returns `liveDlights` untouched when `enhancedLighting` is false (preserving Classic parity).
 */
export function mergeEnhancedDlights(
  liveDlights: readonly DLight[] | undefined,
  relightLights: readonly WorldAccentLight[] | undefined,
  cameraPosition: Vec3,
  enhancedLighting: boolean,
  maxAdded = 8,
): readonly DLight[] | undefined {
  if (!enhancedLighting || !relightLights?.length) return liveDlights;
  const baseCount = liveDlights?.length ?? 0;
  const budget = Math.min(maxAdded, MAX_DLIGHTS - baseCount);
  if (budget <= 0) return liveDlights;

  const maxDistSq = 1100 * 1100;
  const candidates: { distSq: number; light: WorldAccentLight }[] = [];
  for (const light of relightLights) {
    const dx = light.origin[0] - cameraPosition.x;
    const dy = light.origin[1] - cameraPosition.y;
    const dz = light.origin[2] - cameraPosition.z;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq <= maxDistSq) {
      candidates.push({ distSq, light });
    }
  }
  if (!candidates.length) return liveDlights;
  candidates.sort((a, b) => a.distSq - b.distSq);

  const selected: DLight[] = candidates.slice(0, budget).map(({ light }) => ({
    origin: { x: light.origin[0], y: light.origin[1], z: light.origin[2] },
    color: { x: light.color[0] * 0.55, y: light.color[1] * 0.55, z: light.color[2] * 0.55 },
    intensity: light.intensity * 0.65,
    die: Infinity,
  }));

  return liveDlights?.length ? [...liveDlights, ...selected] : selected;
}

/**
 * Resolves the effective fog configuration for the current frame.
 * Always returns disabled fog (`maxDensity: 0`) when `enhancedLighting` is false so Classic mode is untouched.
 */
export function resolveEnhancedFog(
  world: { readonly fog?: WorldFogConfig; readonly skyHorizonColor?: readonly [number, number, number] } | undefined,
  enhancedLighting: boolean,
): WorldFogConfig {
  if (!enhancedLighting) return DISABLED_FOG;
  if (world?.fog) return world.fog;
  return {
    color: world?.skyHorizonColor ?? DEFAULT_HORIZON_COLOR,
    start: 650,
    end: 4200,
    maxDensity: 0.4,
  };
}
