/**
 * Direct differential fuzzer for the pure-TS `ref_soft` software renderer
 * (`packages/engine/src/render/soft/`) against id's unmodified C `q2ref-soft`.
 *
 * Unlike `SoftRenderCheck` (which renders real gameplay `RefDef` frames from `OriginalClient`),
 * this generator synthesizes adversarial frames directly: randomized demo maps (`demo1`, `demo2`, `demo3`) and procedural `rand-*` maps,
 * video modes, gamma, cvars, sub-viewports, FOVs, camera poses (including real water leaves with
 * `RDF_UNDERWATER`), screen blends (including alpha > 1), `areabits`, light styles, brush
 * submodels, MD2 models (all `RF_*` flags/shells/lerps/near-clip/view weapon), SP2 sprites,
 * `RF_BEAM` lasers, dynamic lights, particles, and clipped 2D HUD draw commands.
 */
import {
  RDF_UNDERWATER,
  RF_BEAM,
  RF_DEPTHHACK,
  RF_FULLBRIGHT,
  RF_GLOW,
  RF_MINLIGHT,
  RF_SHELL_BLUE,
  RF_SHELL_DOUBLE,
  RF_SHELL_GREEN,
  RF_SHELL_HALF_DAM,
  RF_SHELL_RED,
  RF_TRANSLUCENT,
  RF_WEAPONMODEL,
  SoftRenderer,
  calcSoftFovY,
  getVidModeInfo,
  loadPcx8,
  parseBsp,
  parseMd2,
  parseSprite,
  type SoftDrawCmd,
  type SoftEntityInput,
  type SoftFrameInput,
} from '@quake2ts/engine';
import { CONTENTS_LAVA, CONTENTS_SLIME, CONTENTS_WATER } from '@quake2ts/shared';
import { arenaBsp, arenaFile, isArena } from './arena';
import { prng } from './prng';
import {
  diffBytes,
  diffZBuffer,
  drawCmdToSoftLine,
  getFullDemoPak,
  makeSoftFileSource,
  runSoftOracleBatch,
  softFrameToJson,
} from './render-check';

export interface RenderFuzzCase {
  seed: number;
  map: string;
  mode: number;
  gamma: number;
  cvars: Partial<Record<string, number>>;
  sky: { name: string; rotate: number; axis: [number, number, number] };
  frame: SoftFrameInput;
  drawCmds: SoftDrawCmd[];
  checkZ?: boolean;
}

export interface RenderFuzzDiff {
  kind: 'pixels' | 'palette' | 'zbuf' | 'hud' | 'error';
  message: string;
}

const DEFAULT_CVARS: Readonly<Record<string, number>> = {
  hand: 0,
  sw_stipplealpha: 0,
  sw_drawflat: 0,
  sw_waterwarp: 1,
  r_fullbright: 0,
  r_novis: 0,
  sw_mipcap: 0,
  sw_mipscale: 1,
};

const WATER_CONTENTS = CONTENTS_WATER | CONTENTS_SLIME | CONTENTS_LAVA;
const SKY_SUFFIXES = ['rt', 'bk', 'lf', 'ft', 'up', 'dn'] as const;
const SHELL_FLAGS = [
  RF_SHELL_RED,
  RF_SHELL_GREEN,
  RF_SHELL_BLUE,
  RF_SHELL_DOUBLE,
  RF_SHELL_HALF_DAM,
] as const;

interface DiscoveredMd2 {
  name: string;
  numFrames: number;
  numSkins: number;
}

interface DiscoveredSprite {
  name: string;
  numFrames: number;
}

interface DiscoveredAssets {
  md2s: DiscoveredMd2[];
  sprites: DiscoveredSprite[];
  pics: string[];
  tilePics: string[];
  skies: string[];
}

interface MapGeometryInfo {
  drySpots: [number, number, number][];
  waterSpots: [number, number, number][];
  numSubmodels: number;
  sky: { name: string; rotate: number; axis: [number, number, number] };
}

let cachedAssets: DiscoveredAssets | undefined;
const mapInfoCache = new Map<string, MapGeometryInfo>();

function discoverAssets(): DiscoveredAssets {
  if (cachedAssets) return cachedAssets;
  const pak = getFullDemoPak();
  const entries = pak.listEntries().map((e) => e.name);
  const entrySet = new Set(entries.map((n) => n.toLowerCase()));

  const md2s: DiscoveredMd2[] = [];
  const sprites: DiscoveredSprite[] = [];
  const pics: string[] = [];
  const tilePics: string[] = [];
  const skyCandidates = new Set<string>();

  for (const name of entries) {
    const lower = name.toLowerCase();
    if (lower.endsWith('.md2')) {
      try {
        const bytes = pak.readFile(name);
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const model = parseMd2(ab);
        if (model.frames.length <= 0) continue;
        // Skip models with skins missing or taller than MAX_LBM_HEIGHT (480) or failing PCX decode.
        const skinsOk =
          model.skins.length === 0 ||
          model.skins.every((s) => {
            const skinEntry = s.name.replace(/\\/g, '/').replace(/^\/+/, '');
            if (!pak.getEntry(skinEntry)) return true; // falls back to r_notexture_mip identically
            const decoded = loadPcx8(pak.readFile(skinEntry));
            return decoded !== null && decoded.height <= 480;
          });
        if (!skinsOk) continue;
        md2s.push({ name, numFrames: model.frames.length, numSkins: Math.max(1, model.skins.length) });
      } catch {
        // skip unreadable md2
      }
    } else if (lower.endsWith('.sp2')) {
      try {
        const bytes = pak.readFile(name);
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const sprite = parseSprite(ab);
        if (sprite.frames.length <= 0) continue;
        sprites.push({ name, numFrames: sprite.frames.length });
      } catch {
        // skip unreadable sp2
      }
    } else if (lower.startsWith('pics/') && lower.endsWith('.pcx') && !lower.includes('colormap') && !lower.includes('conchars')) {
      try {
        const decoded = loadPcx8(pak.readFile(name));
        if (!decoded) continue;
        const shortName = name.slice('pics/'.length, -'.pcx'.length);
        pics.push(shortName);
        if (decoded.width >= 64 && decoded.height >= 64) {
          tilePics.push(shortName);
        }
      } catch {
        // skip unreadable pic
      }
    } else if (lower.startsWith('env/') && lower.endsWith('.pcx')) {
      const base = name.slice('env/'.length, -'.pcx'.length);
      if (base.length > 2) skyCandidates.add(base.slice(0, -2));
    }
  }

  const skies = [...skyCandidates].filter((prefix) =>
    SKY_SUFFIXES.every((suf) => entrySet.has(`env/${prefix}${suf}.pcx`.toLowerCase())),
  );
  if (skies.length === 0) skies.push('unit1_');
  if (tilePics.length === 0 && pics.length > 0) tilePics.push(pics[0]!);

  cachedAssets = { md2s, sprites, pics, tilePics, skies };
  return cachedAssets;
}

function getMapInfo(map: string): MapGeometryInfo {
  const cached = mapInfoCache.get(map);
  if (cached) return cached;

  const bytes = isArena(map) ? arenaBsp(map) : getFullDemoPak().readFile(`maps/${map}.bsp`);
  const bsp = parseBsp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

  const drySpots: [number, number, number][] = [];
  const waterSpots: [number, number, number][] = [];

  for (const ent of bsp.entities.entities) {
    const org = ent.properties?.origin;
    if (!org) continue;
    const parts = org.trim().split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
      drySpots.push([parts[0]!, parts[1]!, parts[2]! + 22]);
    }
  }

  for (const leaf of bsp.leafs) {
    if (leaf.cluster < 0) continue;
    const cx = (leaf.mins[0] + leaf.maxs[0]) * 0.5;
    const cy = (leaf.mins[1] + leaf.maxs[1]) * 0.5;
    const cz = (leaf.mins[2] + leaf.maxs[2]) * 0.5;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) continue;
    if (leaf.contents & WATER_CONTENTS) {
      waterSpots.push([cx, cy, cz]);
    } else if (drySpots.length < 400) {
      drySpots.push([cx, cy, cz]);
    }
  }

  if (drySpots.length === 0) drySpots.push([0, 0, 24]);

  const props = bsp.entities.worldspawn?.properties ?? {};
  const skyName = props.sky?.trim() || 'unit1_';
  const skyRotate = Number(props.skyrotate) || 0;
  const axisParts = (props.skyaxis ?? '0 0 0').trim().split(/\s+/).map(Number);
  const info: MapGeometryInfo = {
    drySpots,
    waterSpots,
    numSubmodels: Math.max(0, bsp.models.length - 1),
    sky: {
      name: skyName,
      rotate: skyRotate,
      axis: [axisParts[0] || 0, axisParts[1] || 0, axisParts[2] || 0],
    },
  };
  mapInfoCache.set(map, info);
  return info;
}

const fround = (n: number): number => Math.fround(n);

function angleForward(pitch: number, yaw: number): [number, number, number] {
  const p = (pitch * Math.PI) / 180;
  const y = (yaw * Math.PI) / 180;
  const cp = Math.cos(p);
  return [cp * Math.cos(y), cp * Math.sin(y), -Math.sin(p)];
}

/** Synthesizes a deterministic adversarial `RenderFuzzCase` from `seed`. */
export function generateRenderCase(
  seed: number,
  opts: { maps?: string[]; maxMode?: number } = {},
): RenderFuzzCase {
  const rng = prng(seed);
  const assets = discoverAssets();
  const mapChoices = opts.maps ?? ['demo1', 'demo2', 'demo3', 'rand'];
  const picked = rng.pick(mapChoices);
  const map = picked === 'rand' ? `rand-${seed}` : picked;
  const info = getMapInfo(map);

  const maxMode = Math.max(0, Math.min(9, opts.maxMode ?? 3));
  const mode = rng.int(0, maxMode);
  const modeInfo = getVidModeInfo(mode)!;
  const vidW = modeInfo.width;
  const vidH = modeInfo.height;
  const gamma = fround(0.5 + rng.next() * 1.0);

  const cvars: Partial<Record<string, number>> = {
    hand: rng.chance(0.25) ? rng.pick([0, 1, 2]) : 0,
    sw_stipplealpha: rng.chance(0.35) ? 1 : 0,
    sw_drawflat: 0,
    sw_waterwarp: rng.chance(0.2) ? 0 : 1,
    r_fullbright: rng.chance(0.15) ? 1 : 0,
    r_novis: rng.chance(0.2) ? 1 : 0,
    sw_mipcap: rng.chance(0.25) ? rng.int(0, 3) : 0,
    sw_mipscale: rng.chance(0.25) ? fround(0.5 + rng.next() * 1.5) : 1,
  };

  const wantUnderwater = info.waterSpots.length > 0 && rng.chance(0.3);
  const vieworg: [number, number, number] = wantUnderwater
    ? [...rng.pick(info.waterSpots)]
    : [...rng.pick(info.drySpots)];
  const viewangles: [number, number, number] = [
    fround(rng.next() * 170 - 85),
    fround(rng.next() * 360),
    fround(rng.next() * 60 - 30),
  ];
  const rdflags = wantUnderwater ? RDF_UNDERWATER : 0;

  let x = 0;
  let y = 0;
  let width = vidW;
  let height = vidH;
  if (!wantUnderwater && rng.chance(0.4)) {
    width = rng.int(Math.min(64, vidW), vidW);
    height = rng.int(Math.min(48, vidH), vidH);
    x = rng.int(0, vidW - width);
    y = rng.int(0, vidH - height);
  }

  const fovX = fround(50 + rng.next() * 75);
  // ref_soft assumes yscale == xscale and fovY == CalcFov(fovX, width, height).
  const fovY = fround(calcSoftFovY(fovX, width, height));

  const time = fround(rng.next() * 120);

  let blend: [number, number, number, number] = [0, 0, 0, 0];
  if (rng.chance(0.45)) {
    const alpha = rng.chance(0.15) ? fround(1.0 + rng.next() * 0.8) : fround(rng.next() * 0.9);
    blend = [fround(rng.next()), fround(rng.next()), fround(rng.next()), alpha];
  }

  let areabits: Uint8Array | null = null;
  if (rng.chance(0.3)) {
    areabits = new Uint8Array(32);
    if (rng.chance(0.5)) {
      areabits.fill(0xff);
    } else {
      for (let i = 0; i < 32; i++) areabits[i] = rng.int(0, 255);
    }
  }

  const lightstyles: [number, number, number][] = [];
  for (let i = 0; i < 64; i++) {
    if (rng.chance(0.3)) {
      lightstyles.push([fround(rng.next() * 2), fround(rng.next() * 2), fround(rng.next() * 2)]);
    } else {
      lightstyles.push([1, 1, 1]);
    }
  }

  const fwd = angleForward(viewangles[0], viewangles[1]);
  const nearPoint = (minD: number, maxD: number, spread: number): [number, number, number] => {
    const d = minD + rng.next() * (maxD - minD);
    return [
      fround(vieworg[0] + fwd[0] * d + (rng.next() - 0.5) * spread),
      fround(vieworg[1] + fwd[1] * d + (rng.next() - 0.5) * spread),
      fround(vieworg[2] + fwd[2] * d + (rng.next() - 0.5) * spread),
    ];
  };

  const numEnts = rng.int(0, 12);
  const entities: SoftEntityInput[] = [];
  for (let i = 0; i < numEnts; i++) {
    const roll = rng.next();
    if (roll < 0.2 && info.numSubmodels > 0) {
      const idx = rng.int(1, info.numSubmodels);
      entities.push({
        model: `*${idx}`,
        origin: rng.chance(0.5) ? nearPoint(40, 260, 120) : [0, 0, 0],
        angles: [fround(rng.next() * 360), fround(rng.next() * 360), fround(rng.next() * 360)],
        frame: rng.int(0, 4),
      });
    } else if (roll < 0.68 && assets.md2s.length > 0) {
      const md2 = rng.pick(assets.md2s);
      const isWeapon = rng.chance(0.15);
      let flags = 0;
      if (isWeapon) {
        flags = RF_WEAPONMODEL | RF_DEPTHHACK | (rng.chance(0.5) ? RF_MINLIGHT : 0);
      } else {
        if (rng.chance(0.2)) flags |= RF_MINLIGHT;
        if (rng.chance(0.2)) flags |= RF_FULLBRIGHT;
        if (rng.chance(0.2)) flags |= RF_GLOW;
        if (rng.chance(0.25)) flags |= RF_TRANSLUCENT;
        if (rng.chance(0.2)) {
          const shellCount = rng.int(1, 2);
          for (let s = 0; s < shellCount; s++) flags |= rng.pick(SHELL_FLAGS);
        }
      }
      const frame = rng.int(0, md2.numFrames - 1);
      const oldframe = rng.chance(0.5) ? rng.int(0, md2.numFrames - 1) : frame;
      entities.push({
        model: md2.name,
        frame,
        oldframe,
        backlerp: fround(rng.next()),
        origin: isWeapon ? [...vieworg] : nearPoint(-10, 220, 140),
        oldorigin: isWeapon ? [...vieworg] : nearPoint(-10, 220, 140),
        angles: isWeapon
          ? [...viewangles]
          : [fround(rng.next() * 360), fround(rng.next() * 360), fround(rng.next() * 360)],
        skinnum: rng.int(0, md2.numSkins - 1),
        flags,
        alpha: flags & RF_TRANSLUCENT ? fround(0.2 + rng.next() * 0.8) : 0,
      });
    } else if (roll < 0.84 && assets.sprites.length > 0) {
      const sp = rng.pick(assets.sprites);
      const translucent = rng.chance(0.5);
      entities.push({
        model: sp.name,
        frame: rng.int(0, sp.numFrames - 1),
        origin: nearPoint(20, 260, 140),
        angles: [0, 0, 0],
        flags: translucent ? RF_TRANSLUCENT : 0,
        alpha: translucent ? fround(0.25 + rng.next() * 0.75) : 1,
      });
    } else {
      entities.push({
        model: null,
        origin: nearPoint(-20, 180, 160),
        oldorigin: nearPoint(-20, 260, 160),
        frame: rng.int(1, 16),
        skinnum: rng.int(0, 255),
        flags: RF_BEAM | RF_TRANSLUCENT,
        alpha: fround(0.15 + rng.next() * 0.7),
      });
    }
  }

  const numDlights = rng.int(0, 10);
  const dlights = Array.from({ length: numDlights }, () => ({
    origin: nearPoint(-20, 260, 220),
    color: [fround(rng.next()), fround(rng.next()), fround(rng.next())] as [number, number, number],
    intensity: fround(40 + rng.next() * 320),
  }));

  const numParticles = rng.int(0, 160);
  const particles = Array.from({ length: numParticles }, () => ({
    origin: nearPoint(-12, 240, 180),
    color: rng.int(0, 255),
    alpha: fround(rng.next()),
  }));

  const drawCmds: SoftDrawCmd[] = [];
  const numCmds = rng.int(0, 10);
  for (let i = 0; i < numCmds; i++) {
    const kind = rng.pick(['pic', 'stretch', 'char', 'tile', 'fill', 'fade'] as const);
    if (kind === 'pic' && assets.pics.length > 0) {
      drawCmds.push(['pic', rng.int(-32, vidW + 16), rng.int(-32, vidH + 16), rng.pick(assets.pics)]);
    } else if (kind === 'stretch' && assets.pics.length > 0) {
      const cx = rng.int(0, Math.max(0, vidW - 4));
      const maxW = Math.min(160, vidW - cx) & ~3;
      const cw = Math.max(4, rng.int(4, Math.max(4, maxW)) & ~3);
      drawCmds.push([
        'stretch',
        cx,
        rng.int(-16, Math.max(0, vidH - 16)),
        cw,
        rng.int(1, Math.min(120, vidH)),
        rng.pick(assets.pics),
      ]);
    } else if (kind === 'char') {
      drawCmds.push(['char', rng.int(0, Math.max(0, vidW - 8)), rng.int(-12, vidH + 4), rng.int(0, 255)]);
    } else if (kind === 'tile' && assets.tilePics.length > 0) {
      drawCmds.push([
        'tile',
        rng.int(-16, vidW),
        rng.int(-16, vidH),
        rng.int(1, 128),
        rng.int(1, 128),
        rng.pick(assets.tilePics),
      ]);
    } else if (kind === 'fill') {
      drawCmds.push([
        'fill',
        rng.int(-16, vidW),
        rng.int(-16, vidH),
        rng.int(1, 128),
        rng.int(1, 128),
        rng.int(0, 255),
      ]);
    } else if (kind === 'fade') {
      drawCmds.push(['fade']);
    }
  }

  const sky = rng.chance(0.25)
    ? {
        name: rng.pick(assets.skies),
        rotate: fround(rng.next() * 40),
        axis: [fround(rng.next() - 0.5), fround(rng.next() - 0.5), fround(rng.next() + 0.1)] as [number, number, number],
      }
    : info.sky;

  return {
    seed,
    map,
    mode,
    gamma,
    cvars,
    sky,
    frame: {
      x,
      y,
      width,
      height,
      fovX,
      fovY,
      vieworg,
      viewangles,
      blend,
      time,
      rdflags,
      areabits,
      lightstyles,
      entities,
      dlights,
      particles,
    },
    drawCmds,
    checkZ: true,
  };
}

function normalizeDrawCmdForOracle(rc: RenderFuzzCase, cmd: SoftDrawCmd): SoftDrawCmd | null {
  const modeInfo = getVidModeInfo(rc.mode);
  if (!modeInfo) return cmd;
  // Draw_StretchPicImplementation calls Sys_Error on out-of-bounds rects and unrolls u += 4 without tail checks.
  if (cmd[0] === 'stretch') {
    const [, x, y, w, h, name] = cmd;
    const cx = Math.max(0, Math.min(Math.max(0, modeInfo.width - 4), Math.trunc(x)));
    const cy = Math.max(0, Math.min(modeInfo.height - 1, Math.trunc(y)));
    const cw = Math.max(4, Math.min(modeInfo.width - cx, Math.trunc(w)) & ~3);
    const ch = Math.max(1, Math.min(modeInfo.height - cy, Math.trunc(h)));
    return ['stretch', cx, cy, cw, ch, name];
  }
  // Draw_Char has no horizontal bounds guard without PARANOID and writes before vid.buffer for x < 0.
  if (cmd[0] === 'char') {
    const [, x, y, ch] = cmd;
    const cx = Math.max(0, Math.min(Math.max(0, modeInfo.width - 8), Math.trunc(x)));
    return ['char', cx, y, ch];
  }
  return cmd;
}

function effectiveCvars(rc: RenderFuzzCase): Record<string, number> {
  return { ...DEFAULT_CVARS, ...rc.cvars };
}

function serializeRenderCase(rc: RenderFuzzCase): RenderFuzzCase {
  return {
    ...rc,
    cvars: { ...rc.cvars },
    sky: { name: rc.sky.name, rotate: rc.sky.rotate, axis: [...rc.sky.axis] },
    frame: {
      ...rc.frame,
      vieworg: rc.frame.vieworg ? [...rc.frame.vieworg] : undefined,
      viewangles: rc.frame.viewangles ? [...rc.frame.viewangles] : undefined,
      blend: rc.frame.blend ? [...rc.frame.blend] : undefined,
      areabits: rc.frame.areabits ? new Uint8Array(rc.frame.areabits) : null,
      lightstyles: rc.frame.lightstyles?.map((s) => (Array.isArray(s) ? ([...s] as [number, number, number]) : s)),
      entities: rc.frame.entities?.map((e) => ({ ...e })),
      dlights: rc.frame.dlights?.map((d) => ({ ...d, origin: [...d.origin], color: [...d.color] })),
      particles: rc.frame.particles?.map((p) => ({ ...p, origin: [...p.origin] })),
    },
    drawCmds: rc.drawCmds.map((c) => [...c] as SoftDrawCmd),
  };
}

/** Runs a batch of `RenderFuzzCase`s through a single `q2ref-soft` process and compares byte-for-byte with TS. */
export function runRenderCases(cases: readonly RenderFuzzCase[]): RenderFuzzDiff[][] {
  if (cases.length === 0) return [];

  const cmds: string[] = [];
  const meta: {
    rc: RenderFuzzCase;
    cvars: Record<string, number>;
    drawCmds: SoftDrawCmd[];
    startIdx: number;
    renderIdx: number;
    zIdx: number;
    hudDumpIdx: number;
    endIdx: number;
    w: number;
    h: number;
  }[] = [];

  for (let i = 0; i < cases.length; i++) {
    const rc = cases[i]!;
    const modeInfo = getVidModeInfo(rc.mode) ?? { width: 320, height: 240 };
    const cvars = effectiveCvars(rc);
    const startIdx = cmds.length;
    if (i === 0) {
      cmds.push(`init ${rc.mode} ${rc.gamma}`);
    } else {
      cmds.push(`mode ${rc.mode}`);
      cmds.push(`gamma ${rc.gamma}`);
    }
    for (const [k, v] of Object.entries(cvars)) {
      cmds.push(`cvar ${k} ${v}`);
    }
    cmds.push('clear 0');
    cmds.push('clear_z');
    cmds.push('clear_overrides');
    if (isArena(rc.map)) {
      cmds.push(`map_file maps/${rc.map}.bsp ${arenaFile(rc.map)}`);
    }
    cmds.push(`begin_reg ${rc.map}`);
    cmds.push(`set_sky ${rc.sky.name} ${rc.sky.rotate} ${rc.sky.axis[0]} ${rc.sky.axis[1]} ${rc.sky.axis[2]}`);
    cmds.push('end_reg');

    // Ensure full 64-entry lightstyles reset when a case omits lightstyles.
    const frameForRun: SoftFrameInput = rc.frame.lightstyles
      ? rc.frame
      : { ...rc.frame, lightstyles: Array.from({ length: 64 }, () => [1, 1, 1] as [number, number, number]) };
    const renderIdx = cmds.length;
    cmds.push(`render ${softFrameToJson(frameForRun, modeInfo.width, modeInfo.height)}`);

    const zIdx = rc.checkZ !== false ? cmds.length : -1;
    if (zIdx >= 0) cmds.push('dump_z');

    const drawCmds: SoftDrawCmd[] = [];
    for (const cmd of rc.drawCmds) {
      const normalized = normalizeDrawCmdForOracle(rc, cmd);
      if (normalized) drawCmds.push(normalized);
    }
    let hudDumpIdx = -1;
    if (drawCmds.length > 0) {
      for (const d of drawCmds) cmds.push(drawCmdToSoftLine(d));
      hudDumpIdx = cmds.length;
      cmds.push('dump');
    }
    meta.push({ rc, cvars, drawCmds, startIdx, renderIdx, zIdx, hudDumpIdx, endIdx: cmds.length, w: modeInfo.width, h: modeInfo.height });
  }

  let cOut: any[];
  try {
    cOut = runSoftOracleBatch(cmds);
  } catch (e) {
    const msg = (e as Error).message;
    return cases.map(() => [{ kind: 'error', message: `q2ref-soft failed: ${msg}` }]);
  }

  const results: RenderFuzzDiff[][] = [];
  for (const m of meta) {
    const diffs: RenderFuzzDiff[] = [];
    let cError: string | null = null;
    for (let i = m.startIdx; i < m.endIdx; i++) {
      if (cOut[i]?.error) {
        cError = `q2ref-soft error on "${cmds[i]!.slice(0, 100)}": ${cOut[i].error}`;
        break;
      }
    }
    if (cError) {
      diffs.push({ kind: 'error', message: cError });
      results.push(diffs);
      continue;
    }

    const files = makeSoftFileSource(m.rc.map);
    try {
      const ts = new SoftRenderer(files, { mode: m.rc.mode, gamma: m.rc.gamma });
      for (const [k, v] of Object.entries(m.cvars)) {
        ts.setCvar(k, v);
      }
      ts.beginRegistration(m.rc.map);
      ts.setSky(m.rc.sky.name, m.rc.sky.rotate, m.rc.sky.axis);
      ts.endRegistration();

      const frameForRun: SoftFrameInput = m.rc.frame.lightstyles
        ? m.rc.frame
        : { ...m.rc.frame, lightstyles: Array.from({ length: 64 }, () => [1, 1, 1] as [number, number, number]) };
      ts.renderFrame(frameForRun);

      const cRender = cOut[m.renderIdx];
      const pixMsg = diffBytes(Buffer.from(cRender.pixels, 'base64'), ts.buffer, m.w, `seed ${m.rc.seed} (${m.rc.map}) 3d`);
      if (pixMsg) diffs.push({ kind: 'pixels', message: pixMsg });

      const palMsg = diffBytes(Buffer.from(cRender.palette, 'base64'), ts.currentPaletteRgb, 256, `seed ${m.rc.seed} (${m.rc.map}) pal`);
      if (palMsg) diffs.push({ kind: 'palette', message: palMsg });

      if (m.zIdx >= 0) {
        const zMsg = diffZBuffer(Buffer.from(cOut[m.zIdx].zbuffer, 'base64'), ts.zbuffer, m.w, `seed ${m.rc.seed} (${m.rc.map}) zbuf`);
        if (zMsg) diffs.push({ kind: 'zbuf', message: zMsg });
      }

      if (m.hudDumpIdx >= 0) {
        ts.executeDrawCmds(m.drawCmds);
        const hudMsg = diffBytes(Buffer.from(cOut[m.hudDumpIdx].pixels, 'base64'), ts.buffer, m.w, `seed ${m.rc.seed} (${m.rc.map}) hud`);
        if (hudMsg) diffs.push({ kind: 'hud', message: hudMsg });
      }
    } catch (e) {
      diffs.push({ kind: 'error', message: `TS SoftRenderer threw: ${(e as Error).message}` });
    }
    results.push(diffs);
  }

  return results;
}

export function runRenderCase(rc: RenderFuzzCase): RenderFuzzDiff[] {
  return runRenderCases([rc])[0] ?? [];
}

/** Shrinks a failing `RenderFuzzCase` by dropping non-essential inputs while preserving `targetKind`. */
export function shrinkRenderCase(rc: RenderFuzzCase, budget = 60): RenderFuzzCase {
  const initialDiffs = runRenderCase(rc);
  const targetKind = initialDiffs[0]?.kind;
  if (!targetKind) return rc;

  let best = serializeRenderCase(rc);
  let runs = 0;

  const tryCandidate = (cand: RenderFuzzCase): boolean => {
    if (runs >= budget) return false;
    runs++;
    return runRenderCase(cand).some((d) => d.kind === targetKind);
  };

  const shrinkList = <T>(
    items: readonly T[] | undefined,
    apply: (next: T[]) => RenderFuzzCase,
  ): void => {
    if (!items || items.length === 0 || runs >= budget) return;
    if (tryCandidate(apply([]))) {
      best = apply([]);
      return;
    }
    let cur = [...items];
    for (let size = Math.ceil(cur.length / 2); size >= 1 && runs < budget; size = Math.floor(size / 2)) {
      for (let i = 0; i < cur.length && runs < budget; ) {
        const next = [...cur.slice(0, i), ...cur.slice(i + size)];
        if (tryCandidate(apply(next))) {
          cur = next;
          best = apply(next);
        } else {
          i += size;
        }
      }
      if (size === 1) break;
    }
  };

  if (targetKind !== 'hud') {
    if (tryCandidate({ ...best, drawCmds: [] })) best = { ...best, drawCmds: [] };
  }
  shrinkList(best.drawCmds, (next) => ({ ...best, drawCmds: next }));
  shrinkList(best.frame.particles, (next) => ({ ...best, frame: { ...best.frame, particles: next } }));
  shrinkList(best.frame.dlights, (next) => ({ ...best, frame: { ...best.frame, dlights: next } }));
  shrinkList(best.frame.entities, (next) => ({ ...best, frame: { ...best.frame, entities: next } }));

  if (best.frame.areabits && runs < budget) {
    const cand = { ...best, frame: { ...best.frame, areabits: null } };
    if (tryCandidate(cand)) best = cand;
  }
  if (best.frame.lightstyles && runs < budget) {
    const cand = { ...best, frame: { ...best.frame, lightstyles: undefined } };
    if (tryCandidate(cand)) best = cand;
  }
  if (best.frame.blend && best.frame.blend[3] !== 0 && runs < budget) {
    const cand = { ...best, frame: { ...best.frame, blend: [0, 0, 0, 0] as [number, number, number, number] } };
    if (tryCandidate(cand)) best = cand;
  }
  for (const key of Object.keys(best.cvars)) {
    if (runs >= budget) break;
    const nextCvars = { ...best.cvars };
    delete nextCvars[key];
    const cand = { ...best, cvars: nextCvars };
    if (tryCandidate(cand)) best = cand;
  }
  if (best.mode !== 0 && runs < budget) {
    const cand = {
      ...best,
      mode: 0,
      frame: { ...best.frame, x: 0, y: 0, width: 320, height: 240, fovY: calcSoftFovY(best.frame.fovX ?? 90, 320, 240) },
      drawCmds: best.drawCmds.map((c) => normalizeDrawCmdForOracle({ ...best, mode: 0 }, c)).filter((c): c is SoftDrawCmd => c !== null),
    };
    if (tryCandidate(cand)) best = cand;
  } else if (runs < budget) {
    const modeInfo = getVidModeInfo(best.mode)!;
    const cand = {
      ...best,
      frame: { ...best.frame, x: 0, y: 0, width: modeInfo.width, height: modeInfo.height },
    };
    if (tryCandidate(cand)) best = cand;
  }

  return best;
}

export function renderCaseToJson(rc: RenderFuzzCase): string {
  return JSON.stringify(
    rc,
    (_key, value) => (value instanceof Uint8Array ? Array.from(value) : value),
    2,
  );
}

export function renderCaseFromJson(text: string): RenderFuzzCase {
  const raw = JSON.parse(text) as RenderFuzzCase;
  if (Array.isArray(raw.frame.areabits)) {
    raw.frame.areabits = Uint8Array.from(raw.frame.areabits);
  }
  return raw;
}
