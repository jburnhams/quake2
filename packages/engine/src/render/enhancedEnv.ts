/**
 * Pure, GPU-free environment helpers for Enhanced rendering:
 * Quake II / 007 `.fog` file parsing, skybox horizon color sampling, and atmospheric haze resolution.
 */

export interface WorldFogConfig {
  readonly color: readonly [number, number, number];
  readonly start: number;
  readonly end: number;
  readonly maxDensity: number;
}

const DISABLED_FOG: WorldFogConfig = {
  color: [0, 0, 0],
  start: 0,
  end: 1,
  maxDensity: 0,
};

const DEFAULT_HORIZON_COLOR: readonly [number, number, number] = [0.16, 0.19, 0.23];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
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
