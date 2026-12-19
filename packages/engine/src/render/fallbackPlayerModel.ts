/**
 * Procedural Quake 2 player & third-person weapon MD2 models used as an automatic fallback when
 * a PAK does not include `players/<model>/tris.md2` or `players/<model>/weapon.md2` (for example,
 * the Quake 2 3.14 shareware demo PAK, which keeps `players/` loose outside `pak0.pak`).
 *
 * Matches Quake 2's player bounding box (`z = -24..+32`, facing `+X`, `+Y` left, `+Z` up) and
 * all 198 standard `m_player.h` animation frames (stand, run, attack, pain, jump, crouch, death)
 * so third-person and cinematic demo cameras render an animated marine instead of an empty box.
 */
import type { Vec3 } from '@quake2ts/shared';
import type { Md2Frame, Md2Model, Md2TexCoord, Md2Triangle, Md2Vertex } from '../assets/md2.js';
import type { PreparedTexture } from '../assets/texture.js';

export const FALLBACK_PLAYER_SKIN = '__fallback__/player_marine.pcx';
export const FALLBACK_WEAPON_SKIN = '__fallback__/player_weapon.pcx';
export const PLAYER_FRAME_COUNT = 198;

const SKIN_SIZE = 64;
const MD2_MAGIC = 844121161; // 'IDP2'
const MD2_VERSION = 8;

/** 4 color quadrants on the 64×64 procedural skin texture. */
type MaterialRegion = 'armor' | 'undersuit' | 'visor' | 'metal';

interface BoxPart {
  readonly min: Vec3;
  readonly max: Vec3;
  /** Material for all faces except optionally the +X front face (e.g. helmet visor). */
  readonly material: MaterialRegion;
  readonly frontMaterial?: MaterialRegion;
  /** Transform evaluated per frame to produce world/model-space vertices for this limb. */
  readonly transform: (frame: number, v: Vec3) => Vec3;
}

interface PoseParams {
  /** Pelvis vertical offset from neutral standing height. */
  pelvisZ: number;
  /** Forward lean of torso in radians (positive leans forward toward +X). */
  torsoPitch: number;
  /** Torso yaw twist in radians. */
  torsoYaw: number;
  /** Head pitch in radians. */
  headPitch: number;
  /** Left/right hip swing in radians (positive swings leg forward toward +X). */
  hipL: number;
  hipR: number;
  /** Left/right knee bend in radians (positive bends shin backward toward -X). */
  kneeL: number;
  kneeR: number;
  /** Weapon / arm recoil pull back (-X) and raise (+Z) in world units. */
  armKickX: number;
  armKickZ: number;
  /** Whole-body pitch for death animations (radians, positive tips backward). */
  deathPitch: number;
  /** Whole-body drop to the floor for death animations. */
  deathDropZ: number;
}

function poseForFrame(frame: number): PoseParams {
  const p: PoseParams = {
    pelvisZ: 0,
    torsoPitch: 0.05,
    torsoYaw: 0,
    headPitch: 0,
    hipL: 0,
    hipR: 0,
    kneeL: 0.08,
    kneeR: 0.08,
    armKickX: 0,
    armKickZ: 0,
    deathPitch: 0,
    deathDropZ: 0,
  };

  if (frame <= 39) {
    // stand01..stand40: subtle idle breathing
    const phase = (frame / 40) * Math.PI * 2;
    p.pelvisZ = Math.sin(phase) * 0.6;
    p.torsoPitch = 0.05 + Math.sin(phase) * 0.025;
    p.armKickZ = Math.sin(phase) * 0.4;
  } else if (frame <= 45) {
    // run1..run6: energetic 6-frame sprint cycle
    const phase = ((frame - 40) / 6) * Math.PI * 2;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    p.pelvisZ = Math.abs(c) * 2.2 - 1.0;
    p.torsoPitch = 0.22;
    p.torsoYaw = s * 0.14;
    p.hipL = s * 0.72;
    p.hipR = -s * 0.72;
    p.kneeL = Math.max(0.08, -c * 0.75 + 0.35);
    p.kneeR = Math.max(0.08, c * 0.75 + 0.35);
    p.armKickX = -Math.abs(s) * 1.2;
    p.armKickZ = Math.abs(c) * 1.0;
  } else if (frame <= 53) {
    // attack1..attack8: firing recoil
    const t = (frame - 46) / 7;
    const kick = Math.sin(t * Math.PI);
    p.torsoPitch = 0.08 - kick * 0.14;
    p.armKickX = -kick * 3.8;
    p.armKickZ = kick * 1.6;
    p.hipL = 0.18;
    p.hipR = -0.18;
    p.kneeL = 0.18;
    p.kneeR = 0.15;
  } else if (frame <= 65) {
    // pain101..pain304: flinch recoil
    const local = (frame - 54) % 4;
    const flinch = Math.sin(((local + 0.5) / 4) * Math.PI);
    p.torsoPitch = -flinch * 0.35;
    p.headPitch = -flinch * 0.3;
    p.pelvisZ = -flinch * 1.8;
    p.armKickX = -flinch * 2.0;
  } else if (frame <= 71) {
    // jump1..jump6: launch -> tucked airborne -> land
    const t = (frame - 66) / 5;
    const air = Math.sin(t * Math.PI);
    p.pelvisZ = air * 5.0 - 1.5;
    p.torsoPitch = 0.18;
    p.hipL = air * 0.65;
    p.hipR = air * 0.45;
    p.kneeL = 0.25 + air * 0.95;
    p.kneeR = 0.25 + air * 0.75;
    p.armKickZ = air * 2.0;
  } else if (frame <= 134) {
    // flip / salute / taunt / wave / point: idle stance with gentle sway
    const phase = ((frame - 72) / 16) * Math.PI * 2;
    p.torsoYaw = Math.sin(phase) * 0.18;
    p.armKickZ = Math.sin(phase) * 1.5;
  } else if (frame <= 153) {
    // crstnd01..crstnd19: crouched idle
    const phase = ((frame - 135) / 19) * Math.PI * 2;
    p.pelvisZ = -10.5 + Math.sin(phase) * 0.4;
    p.torsoPitch = 0.28;
    p.hipL = 0.85;
    p.hipR = 0.72;
    p.kneeL = 1.25;
    p.kneeR = 1.15;
  } else if (frame <= 159) {
    // crwalk1..crwalk6: crouched walk
    const phase = ((frame - 154) / 6) * Math.PI * 2;
    const s = Math.sin(phase);
    p.pelvisZ = -10.5 + Math.abs(Math.cos(phase)) * 1.2;
    p.torsoPitch = 0.32;
    p.hipL = 0.8 + s * 0.35;
    p.hipR = 0.8 - s * 0.35;
    p.kneeL = 1.15 + Math.max(0, -s) * 0.35;
    p.kneeR = 1.15 + Math.max(0, s) * 0.35;
  } else if (frame <= 168) {
    // crattak1..crattak9: crouched attack
    const kick = Math.sin(((frame - 160) / 8) * Math.PI);
    p.pelvisZ = -10.5;
    p.torsoPitch = 0.26 - kick * 0.1;
    p.hipL = 0.85;
    p.hipR = 0.72;
    p.kneeL = 1.25;
    p.kneeR = 1.15;
    p.armKickX = -kick * 3.2;
    p.armKickZ = kick * 1.2;
  } else if (frame <= 172) {
    // crpain1..crpain4
    const flinch = Math.sin((((frame - 169) + 0.5) / 4) * Math.PI);
    p.pelvisZ = -11.0;
    p.torsoPitch = 0.2 - flinch * 0.28;
    p.hipL = 0.85;
    p.hipR = 0.75;
    p.kneeL = 1.25;
    p.kneeR = 1.2;
  } else if (frame <= 177) {
    // crdeath1..crdeath5: collapse forward rigidly from crouch
    const t = (frame - 173) / 4;
    p.pelvisZ = -10.5;
    p.deathPitch = -t * 1.25;
    p.deathDropZ = -t * 1.5;
  } else {
    // death101..death308: tip backward rigidly onto the floor
    const group = frame <= 183 ? (frame - 178) / 5 : frame <= 189 ? (frame - 184) / 5 : (frame - 190) / 7;
    const t = Math.min(1, Math.max(0, group));
    p.deathPitch = t * 1.42;
    p.deathDropZ = -t * 1.5;
    p.kneeL = 0.2 + t * 0.3;
    p.kneeR = 0.15 + t * 0.2;
  }

  return p;
}

function rotY(v: Vec3, pivot: Vec3, angle: number): Vec3 {
  if (angle === 0) return v;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = v.x - pivot.x;
  const dz = v.z - pivot.z;
  return {
    x: pivot.x + dx * c + dz * s,
    y: v.y,
    z: pivot.z - dx * s + dz * c,
  };
}

function rotZ(v: Vec3, pivot: Vec3, angle: number): Vec3 {
  if (angle === 0) return v;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = v.x - pivot.x;
  const dy = v.y - pivot.y;
  return {
    x: pivot.x + dx * c - dy * s,
    y: pivot.y + dx * s + dy * c,
    z: v.z,
  };
}

function applyDeathAndPelvis(v: Vec3, pose: PoseParams): Vec3 {
  const shifted: Vec3 = { x: v.x, y: v.y, z: v.z + pose.pelvisZ };
  if (pose.deathPitch === 0 && pose.deathDropZ === 0) return shifted;
  const pitched = rotY(shifted, { x: 0, y: 0, z: -18 }, -pose.deathPitch);
  return { x: pitched.x, y: pitched.y, z: pitched.z + pose.deathDropZ };
}

function applyTorso(v: Vec3, pose: PoseParams): Vec3 {
  const waist: Vec3 = { x: 0, y: 0, z: 3 };
  let p = rotY(v, waist, pose.torsoPitch);
  p = rotZ(p, waist, pose.torsoYaw);
  return applyDeathAndPelvis(p, pose);
}

function applyHead(v: Vec3, pose: PoseParams): Vec3 {
  const neck: Vec3 = { x: 0, y: 0, z: 18 };
  const p = rotY(v, neck, pose.headPitch);
  return applyTorso(p, pose);
}

function applyArm(v: Vec3, pose: PoseParams): Vec3 {
  const kicked: Vec3 = { x: v.x + pose.armKickX, y: v.y, z: v.z + pose.armKickZ };
  return applyTorso(kicked, pose);
}

function applyLeg(v: Vec3, side: 'L' | 'R', isLower: boolean, pose: PoseParams): Vec3 {
  const hipY = side === 'L' ? 4.5 : -4.5;
  const hip: Vec3 = { x: 0, y: hipY, z: 0 };
  const knee: Vec3 = { x: 0, y: hipY, z: -12 };
  const hipAngle = side === 'L' ? -pose.hipL : -pose.hipR;
  const kneeAngle = side === 'L' ? pose.kneeL : pose.kneeR;

  let p = v;
  if (isLower) {
    // Bend shin backward around knee
    p = rotY(p, knee, kneeAngle);
  }
  p = rotY(p, hip, hipAngle);
  return applyDeathAndPelvis(p, pose);
}

/** 6 faces of an axis-aligned box, each with 4 CCW outward-facing corner indices. */
const BOX_FACES: readonly {
  readonly corners: readonly [number, number, number, number];
  readonly isFront?: boolean;
}[] = [
  { corners: [1, 3, 7, 5], isFront: true }, // +X (front)
  { corners: [2, 0, 4, 6] }, // -X (back)
  { corners: [3, 2, 6, 7] }, // +Y (left)
  { corners: [0, 1, 5, 4] }, // -Y (right)
  { corners: [4, 5, 7, 6] }, // +Z (top)
  { corners: [2, 3, 1, 0] }, // -Z (bottom)
];

function boxCorners(min: Vec3, max: Vec3): readonly Vec3[] {
  return [
    { x: min.x, y: min.y, z: min.z }, // 0: ---
    { x: max.x, y: min.y, z: min.z }, // 1: +--
    { x: min.x, y: max.y, z: min.z }, // 2: -+-
    { x: max.x, y: max.y, z: min.z }, // 3: ++-
    { x: min.x, y: min.y, z: max.z }, // 4: --+
    { x: max.x, y: min.y, z: max.z }, // 5: +-+
    { x: min.x, y: max.y, z: max.z }, // 6: -++
    { x: max.x, y: max.y, z: max.z }, // 7: +++
  ];
}

function regionUvRect(region: MaterialRegion): { s0: number; s1: number; t0: number; t1: number } {
  // Note: buildMd2Geometry maps V = 1 - t / skinHeight, so t in [half..SKIN_SIZE] samples y in [0..half]
  // and t in [0..half] samples y in [half..SKIN_SIZE].
  const half = SKIN_SIZE / 2;
  const pad = 2;
  switch (region) {
    case 'armor':
      return { s0: pad, s1: half - pad, t0: half + pad, t1: SKIN_SIZE - pad };
    case 'undersuit':
      return { s0: half + pad, s1: SKIN_SIZE - pad, t0: half + pad, t1: SKIN_SIZE - pad };
    case 'visor':
      return { s0: pad, s1: half - pad, t0: pad, t1: half - pad };
    case 'metal':
      return { s0: half + pad, s1: SKIN_SIZE - pad, t0: pad, t1: half - pad };
  }
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  return len > 1e-6 ? { x: v.x / len, y: v.y / len, z: v.z / len } : { x: 0, y: 0, z: 1 };
}

/** Build an `Md2Model` from articulated box parts across all `PLAYER_FRAME_COUNT` frames. */
function buildArticulatedMd2(parts: readonly BoxPart[], skinName: string): Md2Model {
  const texCoords: Md2TexCoord[] = [];
  const triangles: Md2Triangle[] = [];
  const restVerts: { part: BoxPart; local: Vec3 }[] = [];

  for (const part of parts) {
    const corners = boxCorners(part.min, part.max);
    for (const face of BOX_FACES) {
      const mat = face.isFront && part.frontMaterial ? part.frontMaterial : part.material;
      const uv = regionUvRect(mat);

      const vBase = restVerts.length;
      for (const ci of face.corners) {
        restVerts.push({ part, local: corners[ci]! });
      }

      const tcBase = texCoords.length;
      texCoords.push(
        { s: uv.s0, t: uv.t1 },
        { s: uv.s1, t: uv.t1 },
        { s: uv.s1, t: uv.t0 },
        { s: uv.s0, t: uv.t0 },
      );

      triangles.push(
        { vertexIndices: [vBase, vBase + 1, vBase + 2], texCoordIndices: [tcBase, tcBase + 1, tcBase + 2] },
        { vertexIndices: [vBase, vBase + 2, vBase + 3], texCoordIndices: [tcBase, tcBase + 2, tcBase + 3] },
      );
    }
  }

  const frames: Md2Frame[] = [];
  for (let f = 0; f < PLAYER_FRAME_COUNT; f++) {
    const positions: Vec3[] = restVerts.map(({ part, local }) => part.transform(f, local));
    const vertices: Md2Vertex[] = [];

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    // Each face has 4 dedicated vertices (flat-shaded crisp low-poly marine look).
    for (let i = 0; i < positions.length; i += 4) {
      const p0 = positions[i]!;
      const p1 = positions[i + 1]!;
      const p2 = positions[i + 2]!;
      const e1 = { x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z };
      const e2 = { x: p2.x - p0.x, y: p2.y - p0.y, z: p2.z - p0.z };
      const normal = normalize(cross(e1, e2));

      for (let k = 0; k < 4; k++) {
        const pos = positions[i + k]!;
        if (pos.x < minX) minX = pos.x;
        if (pos.y < minY) minY = pos.y;
        if (pos.z < minZ) minZ = pos.z;
        if (pos.x > maxX) maxX = pos.x;
        if (pos.y > maxY) maxY = pos.y;
        if (pos.z > maxZ) maxZ = pos.z;
        vertices.push({ position: pos, normalIndex: 0, normal });
      }
    }

    frames.push({
      name: `frame_${f}`,
      vertices,
      minBounds: { x: minX, y: minY, z: minZ },
      maxBounds: { x: maxX, y: maxY, z: maxZ },
    });
  }

  return {
    header: {
      ident: MD2_MAGIC,
      version: MD2_VERSION,
      skinWidth: SKIN_SIZE,
      skinHeight: SKIN_SIZE,
      frameSize: 40 + restVerts.length * 4,
      numSkins: 1,
      numVertices: restVerts.length,
      numTexCoords: texCoords.length,
      numTriangles: triangles.length,
      numGlCommands: 0,
      numFrames: frames.length,
      offsetSkins: 68,
      offsetTexCoords: 0,
      offsetTriangles: 0,
      offsetFrames: 0,
      offsetGlCommands: 0,
      offsetEnd: 0,
      magic: MD2_MAGIC,
    },
    skins: [{ name: skinName }],
    texCoords,
    triangles,
    frames,
    glCommands: [],
  };
}

/** Paint a 64×64 procedural RGBA texture with tactical olive armor, charcoal undersuit, amber visor, and gunmetal. */
function buildProceduralSkin(isWeapon: boolean): PreparedTexture {
  const rgba = new Uint8Array(SKIN_SIZE * SKIN_SIZE * 4);
  const half = SKIN_SIZE / 2;

  for (let y = 0; y < SKIN_SIZE; y++) {
    for (let x = 0; x < SKIN_SIZE; x++) {
      const qx = x < half ? 0 : 1;
      const qy = y < half ? 0 : 1;
      const lx = (x % half) / half;
      const ly = (y % half) / half;
      // Subtle panel bevel shading inside each quadrant.
      const edge = Math.min(lx, 1 - lx, ly, 1 - ly);
      const bevel = edge < 0.14 ? 0.78 : 1.0 - Math.abs(ly - 0.35) * 0.18;

      let r = 128, g = 128, b = 128;
      if (qx === 0 && qy === 0) {
        // Armor: tactical olive-drab marine green
        r = Math.round(92 * bevel);
        g = Math.round(118 * bevel);
        b = Math.round(74 * bevel);
      } else if (qx === 1 && qy === 0) {
        // Undersuit / boots: dark tactical charcoal
        r = Math.round(52 * bevel);
        g = Math.round(58 * bevel);
        b = Math.round(64 * bevel);
      } else if (qx === 0 && qy === 1) {
        // Visor / energy accent: warm Quake amber-gold
        const glow = 0.85 + 0.15 * Math.sin(lx * Math.PI);
        r = Math.round(248 * glow);
        g = Math.round(178 * glow);
        b = Math.round(42 * glow);
      } else {
        // Metal / weapon steel
        const stripe = isWeapon && ly > 0.42 && ly < 0.58 ? 1.25 : 1.0;
        r = Math.min(255, Math.round(112 * bevel * stripe));
        g = Math.min(255, Math.round(118 * bevel * stripe));
        b = Math.min(255, Math.round(126 * bevel * stripe));
      }

      const idx = (y * SKIN_SIZE + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }

  return {
    width: SKIN_SIZE,
    height: SKIN_SIZE,
    levels: [{ level: 0, width: SKIN_SIZE, height: SKIN_SIZE, rgba }],
    source: 'pcx',
  };
}

export interface FallbackModelAsset {
  readonly model: Md2Model;
  readonly skinName: string;
  readonly texture: PreparedTexture;
}

let cachedPlayer: FallbackModelAsset | null = null;
let cachedWeapon: FallbackModelAsset | null = null;

/** Build (and cache) the procedural Quake 2 marine body model + skin. */
export function createFallbackPlayerModel(): FallbackModelAsset {
  if (cachedPlayer) return cachedPlayer;

  const poses = Array.from({ length: PLAYER_FRAME_COUNT }, (_, f) => poseForFrame(f));

  const parts: BoxPart[] = [
    // Pelvis / belt
    {
      min: { x: -5, y: -7.5, z: -1 },
      max: { x: 5, y: 7.5, z: 4.5 },
      material: 'undersuit',
      transform: (f, v) => applyDeathAndPelvis(v, poses[f]!),
    },
    // Armored torso / chest plate
    {
      min: { x: -6, y: -8.5, z: 4 },
      max: { x: 6.5, y: 8.5, z: 18 },
      material: 'armor',
      transform: (f, v) => applyTorso(v, poses[f]!),
    },
    // Tactical backpack
    {
      min: { x: -10.5, y: -5.5, z: 6.5 },
      max: { x: -5.8, y: 5.5, z: 17 },
      material: 'metal',
      transform: (f, v) => applyTorso(v, poses[f]!),
    },
    // Helmeted head with amber visor on front (+X)
    {
      min: { x: -4.5, y: -4.8, z: 18.5 },
      max: { x: 5.5, y: 4.8, z: 28.5 },
      material: 'armor',
      frontMaterial: 'visor',
      transform: (f, v) => applyHead(v, poses[f]!),
    },
    // Shoulder pauldrons (left & right)
    {
      min: { x: -4.5, y: 8.2, z: 13.5 },
      max: { x: 5, y: 12.8, z: 18.8 },
      material: 'armor',
      transform: (f, v) => applyTorso(v, poses[f]!),
    },
    {
      min: { x: -4.5, y: -12.8, z: 13.5 },
      max: { x: 5, y: -8.2, z: 18.8 },
      material: 'armor',
      transform: (f, v) => applyTorso(v, poses[f]!),
    },
    // Left arm (supporting weapon across chest)
    {
      min: { x: -1, y: 7.5, z: 8 },
      max: { x: 6.5, y: 11.5, z: 14.2 },
      material: 'undersuit',
      transform: (f, v) => applyArm(v, poses[f]!),
    },
    {
      min: { x: 5.5, y: 1.5, z: 7.5 },
      max: { x: 13.5, y: 8.5, z: 11 },
      material: 'armor',
      transform: (f, v) => applyArm(v, poses[f]!),
    },
    // Right arm (holding weapon grip)
    {
      min: { x: -1, y: -11.5, z: 7.5 },
      max: { x: 6.5, y: -7.5, z: 14.2 },
      material: 'undersuit',
      transform: (f, v) => applyArm(v, poses[f]!),
    },
    {
      min: { x: 5.5, y: -9.5, z: 7.5 },
      max: { x: 14.5, y: -5.5, z: 11.2 },
      material: 'armor',
      transform: (f, v) => applyArm(v, poses[f]!),
    },
    // Left thigh + shin/boot
    {
      min: { x: -3.8, y: 1.4, z: -12 },
      max: { x: 3.8, y: 7.6, z: 0 },
      material: 'armor',
      transform: (f, v) => applyLeg(v, 'L', false, poses[f]!),
    },
    {
      min: { x: -3.5, y: 1.7, z: -24 },
      max: { x: 4.8, y: 7.3, z: -11.5 },
      material: 'undersuit',
      transform: (f, v) => applyLeg(v, 'L', true, poses[f]!),
    },
    // Right thigh + shin/boot
    {
      min: { x: -3.8, y: -7.6, z: -12 },
      max: { x: 3.8, y: -1.4, z: 0 },
      material: 'armor',
      transform: (f, v) => applyLeg(v, 'R', false, poses[f]!),
    },
    {
      min: { x: -3.5, y: -7.3, z: -24 },
      max: { x: 4.8, y: -1.7, z: -11.5 },
      material: 'undersuit',
      transform: (f, v) => applyLeg(v, 'R', true, poses[f]!),
    },
  ];

  cachedPlayer = {
    model: buildArticulatedMd2(parts, FALLBACK_PLAYER_SKIN),
    skinName: FALLBACK_PLAYER_SKIN,
    texture: buildProceduralSkin(false),
  };
  return cachedPlayer;
}

/** Build (and cache) the procedural third-person rifle model + skin aligned with the marine's hands. */
export function createFallbackPlayerWeaponModel(): FallbackModelAsset {
  if (cachedWeapon) return cachedWeapon;

  const poses = Array.from({ length: PLAYER_FRAME_COUNT }, (_, f) => poseForFrame(f));

  const parts: BoxPart[] = [
    // Receiver body
    {
      min: { x: 8, y: -7.8, z: 7.8 },
      max: { x: 22, y: -4.2, z: 12.2 },
      material: 'metal',
      transform: (f, v) => applyArm(v, poses[f]!),
    },
    // Extended barrel with amber muzzle accent on +X front
    {
      min: { x: 21.5, y: -6.9, z: 9.2 },
      max: { x: 31, y: -5.1, z: 11.4 },
      material: 'undersuit',
      frontMaterial: 'visor',
      transform: (f, v) => applyArm(v, poses[f]!),
    },
  ];

  cachedWeapon = {
    model: buildArticulatedMd2(parts, FALLBACK_WEAPON_SKIN),
    skinName: FALLBACK_WEAPON_SKIN,
    texture: buildProceduralSkin(true),
  };
  return cachedWeapon;
}

const PLAYER_BODY_RE = /^players\/[^/]+\/tris\.md2$/i;
const PLAYER_WEAPON_RE = /^players\/[^/]+\/weapon\.md2$/i;

/** Return a procedural fallback model when `name` is a missing Quake 2 player body or weapon MD2. */
export function fallbackPlayerModelFor(name: string): FallbackModelAsset | undefined {
  if (PLAYER_BODY_RE.test(name)) return createFallbackPlayerModel();
  if (PLAYER_WEAPON_RE.test(name)) return createFallbackPlayerWeaponModel();
  return undefined;
}
