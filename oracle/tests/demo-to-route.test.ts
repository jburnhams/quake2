import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import {
  collectDemoInputs,
  convertDemoBuffer,
  formatRouteFile,
  parseCliArgs,
  resolveMapForDemo,
} from '../../scripts/demo-to-route';
import { demoPointsFromBuffer, extractInitialStateFromDemo } from './demoroute';
import {
  BinaryWriter,
  MZ_CHAINGUN1,
  MZ_CHAINGUN3,
  MZ_LOGIN,
  MZ_LOGOUT,
  MZ_RESPAWN,
  ServerCommand,
  U_ANGLE2,
  U_EFFECTS16,
  U_EFFECTS8,
  U_MODEL,
  U_MOREBITS1,
  U_MOREBITS2,
  U_ORIGIN1,
  U_ORIGIN2,
  U_ORIGIN3,
  type DemoTimeline,
} from '@quake2ts/shared';
import { FULL_PAK_PATH } from './oracle';

const PAK_PATH = resolve(__dirname, '../../pak.pak');

describe('demo-to-route CLI helpers', () => {
  it('parses CLI options and flags', () => {
    const opts = parseCliArgs([
      'a.dm2',
      'dir/',
      '--out',
      '/tmp/routes',
      '--game',
      'xatrix',
      '--ticks',
      '200',
      '--no-god',
      '--verify',
      '--dry-run',
    ]);
    expect(opts.inputs).toHaveLength(2);
    expect(opts.out).toBe(resolve('/tmp/routes'));
    expect(opts.game).toBe('xatrix');
    expect(opts.maxTicks).toBe(200);
    expect(opts.god).toBe(false);
    expect(opts.verify).toBe(true);
    expect(opts.dryRun).toBe(true);

    expect(parseCliArgs(['x.dm2', '--all']).maxTicks).toBe(0);
    expect(() => parseCliArgs(['--ticks', '-5'])).toThrow();
    expect(() => parseCliArgs(['--unknown'])).toThrow();
    expect(() => parseCliArgs(['--out'])).toThrow(/Missing value for --out/);
    expect(() => parseCliArgs(['--gamedir', '--verify'])).toThrow(/Missing value for --gamedir/);
  });

  it('resolves maps with precedence and infers game from archive location', () => {
    const dir = mkdtempSync(join(tmpdir(), 'q2-resolve-map-'));
    try {
      const xatrixDir = join(dir, 'xatrix');
      mkdirSync(xatrixDir, { recursive: true });
      const xatrixPak = join(xatrixDir, 'pak0.pak');
      const xMap = new Uint8Array([1, 2, 3, 4]);
      const headerSize = 12;
      const pakBuf = Buffer.alloc(headerSize + xMap.length + 64);
      pakBuf.write('PACK', 0, 'ascii');
      pakBuf.writeInt32LE(headerSize + xMap.length, 4);
      pakBuf.writeInt32LE(64, 8);
      Buffer.from(xMap).copy(pakBuf, headerSize);
      pakBuf.write('maps/xswamp.bsp', headerSize + xMap.length, 'ascii');
      pakBuf.writeInt32LE(headerSize, headerSize + xMap.length + 56);
      pakBuf.writeInt32LE(xMap.length, headerSize + xMap.length + 60);
      writeFileSync(xatrixPak, pakBuf);

      const fromArchive = resolveMapForDemo('xswamp', { gamedir: dir, paks: [], fromPak: xatrixPak });
      expect(fromArchive?.game).toBe('xatrix');
      expect(Array.from(fromArchive?.mapBytes ?? [])).toEqual([1, 2, 3, 4]);

      const explicitGame = resolveMapForDemo('xswamp', { gamedir: dir, game: 'custom', paks: [], fromPak: xatrixPak });
      expect(explicitGame?.game).toBe('custom');

      expect(resolveMapForDemo('nonexistent', { gamedir: dir, paks: [] })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collects .dm2 entries from a .pak archive and formats # fuzz route files', () => {
    const inputs = collectDemoInputs([PAK_PATH]);
    expect(inputs.length).toBeGreaterThan(0);
    expect(inputs[0]!.fromPak).toBe(PAK_PATH);

    const text = formatRouteFile(
      {
        id: 'baseq2-sample',
        game: 'baseq2',
        map: 'demo1',
        protocol: 34,
        start: '144,-336,33,0',
        lines: ['25 0 0 0 0 200 0 0', '25 2 0 15 0 300 0 0'],
        medianError: 1.5,
        maxError: 3.2,
      },
      'sample.dm2',
      true,
    );
    const [headerLine, ...cmdLines] = text.trim().split('\n');
    expect(headerLine!.startsWith('# fuzz ')).toBe(true);
    const header = JSON.parse(headerLine!.slice('# fuzz '.length));
    expect(header).toMatchObject({
      map: 'demo1',
      game: 'baseq2',
      start: '144,-336,33,0',
      god: true,
      source: 'sample.dm2',
      protocol: 34,
    });
    expect(cmdLines).toHaveLength(2);
  });

  it.skipIf(!existsSync(FULL_PAK_PATH))(
    'converts a real 3.14 .dm2 from FULL_PAK_PATH into 40 Hz usercmds',
    () => {
      const inputs = collectDemoInputs([FULL_PAK_PATH]);
      expect(inputs.length).toBeGreaterThan(0);

      const buf = readFileSync(FULL_PAK_PATH);
      const pak = PakArchive.fromArrayBuffer(
        'pak0.pak',
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
      );
      const demo = inputs.find((i) => i.id.endsWith('-q2demo1') || i.id.endsWith('-demo1')) ?? inputs[0]!;
      const demoBytes = demo.readBytes();
      const parsed = demoPointsFromBuffer(
        demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer,
      );
      const mapBytes = pak.readFile(`maps/${parsed.map}.bsp`);

      const route = convertDemoBuffer({
        id: demo.id,
        game: 'baseq2',
        demoBytes,
        mapBytes,
        maxTicks: 40,
        god: true,
      });
      expect(route.map).toBe(parsed.map);
      expect(route.lines).toHaveLength(40);
      expect(route.lines.every((l) => l.startsWith('25 ') && l.split(' ').length === 8)).toBe(true);
    },
  );

  it('extracts delta_angles and brush angles, velocity, and wrapped angularVelocity', () => {
    const brush = (x: number, y: number, z: number, yaw: number) => ({
      number: 20,
      modelindex: 2,
      origin: { x, y, z },
      angles: { x: 0, y: yaw, z: 0 },
    });
    const demo = {
      protocol: 34,
      frames: [
        {
          serverFrame: 1,
          time: 0,
          player: { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, viewangles: { x: 0, y: 0, z: 0 }, delta_angles: { x: 0, y: 90, z: 0 }, gun_index: 0, stats: [] },
          entities: new Map([[20, brush(0, 0, 10, 175)]]),
        },
        {
          serverFrame: 2,
          time: 0.1,
          player: { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, viewangles: { x: 0, y: 0, z: 0 }, delta_angles: { x: 0, y: 90, z: 0 }, gun_index: 0, stats: [] },
          entities: new Map([[20, brush(0, 0, 20, -175)]]),
        },
      ],
      modelName: (idx: number) => (idx === 2 ? '*1' : undefined),
      itemName: () => undefined,
    } as unknown as DemoTimeline;

    const init = extractInitialStateFromDemo(demo)!;
    expect(init.delta_angles).toEqual({ x: 0, y: 90, z: 0 });
    expect(init.movedBrushes).toHaveLength(1);
    const b = init.movedBrushes![0]!;
    expect(b.model).toBe('*1');
    expect(b.origin).toEqual({ x: 0, y: 0, z: 10 });
    expect(b.angles).toEqual({ x: 0, y: 175, z: 0 });
    expect(b.velocity!.z).toBeCloseTo(100, 5);
    expect(b.angularVelocity!.y).toBeCloseTo(100, 5);
  });

  it('parses and validates --c-oracle, --threads, --skill, --horizon-frames, and --iters', () => {
    const opts = parseCliArgs([
      'run.dm2',
      '--c-oracle',
      '--threads',
      '8',
      '--skill',
      '2',
      '--horizon-frames',
      '6',
      '--iters',
      '120',
    ]);
    expect(opts.cOracle).toBe(true);
    expect(opts.format).toBe('q2rep');
    expect(opts.ruleset).toBe('v321');
    expect(opts.clFps).toBe(125);
    expect(opts.threads).toBe(8);
    expect(opts.skill).toBe(2);
    expect(opts.horizonFrames).toBe(6);
    expect(opts.optIters).toBe(120);

    expect(() => parseCliArgs(['run.dm2', '--threads', '0'])).toThrow(/Invalid --threads/);
    expect(() => parseCliArgs(['run.dm2', '--threads', '1.5'])).toThrow(/Invalid --threads/);
    expect(() => parseCliArgs(['run.dm2', '--c-oracle', '--format', 'txt'])).toThrow(/requires --format q2rep/);
    expect(() => parseCliArgs(['run.dm2', '--c-oracle', '--ruleset', 'rerelease'])).toThrow(/cannot be combined/);
    expect(() => parseCliArgs(['run.dm2', '--c-oracle', '--verify'])).toThrow(/cannot be combined/);
    expect(() => parseCliArgs(['run.dm2', '--skill', '4'])).toThrow(/Invalid --skill/);
    expect(() => parseCliArgs(['run.dm2', '--horizon-frames', '0'])).toThrow(/Invalid --horizon-frames/);
    expect(() => parseCliArgs(['run.dm2', '--iters', '0'])).toThrow(/Invalid --iters/);
  });
});

const EF_QUAD = 0x00008000;
const EF_PENT = 0x00010000;
const PM_FREEZE = 4;

interface SyntheticEntitySpec {
  number: number;
  modelIndex: number;
  origin: { x: number; y: number; z: number };
  angles?: { x: number; y: number; z: number };
}

interface SyntheticFrameSpec {
  serverFrame?: number;
  pmType?: number;
  origin?: { x: number; y: number; z: number };
  velocity?: { x: number; y: number; z: number };
  gunIndex?: number;
  gunFrame?: number;
  stats?: Record<number, number>;
  viewerEffects?: number;
  entities?: SyntheticEntitySpec[];
  muzzleFlashes?: number[];
}

function buildSyntheticDm2(opts: {
  map?: string;
  models?: Record<number, string>;
  images?: Record<number, string>;
  items?: Record<number, string>;
  frames: SyntheticFrameSpec[];
}): ArrayBuffer {
  const blocks: Uint8Array[] = [];
  const pushBlock = (payload: Uint8Array) => {
    const wrapped = new Uint8Array(4 + payload.length);
    new DataView(wrapped.buffer).setInt32(0, payload.length, true);
    wrapped.set(payload, 4);
    blocks.push(wrapped);
  };

  // Block 0: svc_serverdata + configstrings (protocol 34 layout: models=32, images=544, items=1056)
  const hdr = new BinaryWriter();
  hdr.writeByte(ServerCommand.serverdata);
  hdr.writeLong(34);
  hdr.writeLong(1);
  hdr.writeByte(0);
  hdr.writeString('baseq2');
  hdr.writeShort(0); // playerNum = 0 -> viewer entity = 1
  hdr.writeString('Test');
  const writeCs = (idx: number, val: string) => {
    hdr.writeByte(ServerCommand.configstring);
    hdr.writeShort(idx);
    hdr.writeString(val);
  };
  writeCs(32 + 1, `maps/${opts.map ?? 'base1'}.bsp`);
  for (const [k, v] of Object.entries(opts.models ?? {})) writeCs(32 + Number(k), v);
  for (const [k, v] of Object.entries(opts.images ?? {})) writeCs(544 + Number(k), v);
  for (const [k, v] of Object.entries(opts.items ?? {})) writeCs(1056 + Number(k), v);
  pushBlock(hdr.getData());

  // Subsequent blocks: whole svc_frame snapshots
  opts.frames.forEach((fr, idx) => {
    const w = new BinaryWriter();
    w.writeByte(ServerCommand.frame);
    w.writeLong(fr.serverFrame ?? idx + 1);
    w.writeLong(-1); // uncompressed whole frame
    w.writeByte(0); // surpressCount
    w.writeByte(0); // areaBytes

    w.writeByte(ServerCommand.playerinfo);
    let psFlags = 0;
    if (fr.pmType !== undefined) psFlags |= 1;
    if (fr.origin !== undefined) psFlags |= 2;
    if (fr.velocity !== undefined) psFlags |= 4;
    if (fr.gunIndex !== undefined) psFlags |= 4096;
    if (fr.gunFrame !== undefined) psFlags |= 8192;
    w.writeShort(psFlags);
    if (fr.pmType !== undefined) w.writeByte(fr.pmType);
    if (fr.origin !== undefined) {
      w.writeShort(Math.round(fr.origin.x * 8));
      w.writeShort(Math.round(fr.origin.y * 8));
      w.writeShort(Math.round(fr.origin.z * 8));
    }
    if (fr.velocity !== undefined) {
      w.writeShort(Math.round(fr.velocity.x * 8));
      w.writeShort(Math.round(fr.velocity.y * 8));
      w.writeShort(Math.round(fr.velocity.z * 8));
    }
    if (fr.gunIndex !== undefined) w.writeByte(fr.gunIndex);
    if (fr.gunFrame !== undefined) {
      w.writeByte(fr.gunFrame);
      w.writeByte(0); w.writeByte(0); w.writeByte(0); // gun_offset
      w.writeByte(0); w.writeByte(0); w.writeByte(0); // gun_angles
    }

    let statbits = 0;
    const stats = fr.stats ?? {};
    for (const k of Object.keys(stats)) statbits |= 1 << Number(k);
    w.writeLong(statbits);
    for (let i = 0; i < 32; i++) {
      if (statbits & (1 << i)) w.writeShort(stats[i]!);
    }

    w.writeByte(ServerCommand.packetentities);
    if (fr.viewerEffects !== undefined) {
      const bits = U_EFFECTS8 | U_EFFECTS16 | U_MOREBITS1 | U_MOREBITS2;
      w.writeByte(bits & 0xff);
      w.writeByte((bits >> 8) & 0xff);
      w.writeByte((bits >> 16) & 0xff);
      w.writeByte(1); // viewer entity number
      w.writeLong(fr.viewerEffects);
    }
    for (const ent of fr.entities ?? []) {
      let bits = U_MODEL | U_ORIGIN1 | U_ORIGIN2 | U_ORIGIN3 | U_MOREBITS1;
      if (ent.angles !== undefined) bits |= U_ANGLE2;
      w.writeByte(bits & 0xff);
      w.writeByte((bits >> 8) & 0xff);
      w.writeByte(ent.number);
      w.writeByte(ent.modelIndex);
      w.writeShort(Math.round(ent.origin.x * 8));
      w.writeShort(Math.round(ent.origin.y * 8));
      w.writeShort(Math.round(ent.origin.z * 8));
      if (ent.angles !== undefined) {
        w.writeByte(Math.round((ent.angles.y * 256) / 360) & 0xff);
      }
    }
    w.writeShort(0); // end of packetentities

    for (const flash of fr.muzzleFlashes ?? []) {
      w.writeByte(ServerCommand.muzzleflash);
      w.writeShort(1); // viewer entity
      w.writeByte(flash);
    }

    pushBlock(w.getData());
  });

  const total = blocks.reduce((acc, b) => acc + b.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const b of blocks) {
    out.set(b, offset);
    offset += b.length;
  }
  return out.buffer;
}

function makeMockDemo(opts: {
  frames: Array<{
    serverFrame: number;
    time: number;
    gun_index?: number;
    gun_frame?: number;
    stats?: number[];
    viewerEffects?: number;
  }>;
  models?: Record<number, string>;
  images?: Record<number, string>;
  items?: Record<number, string>;
  initialInventory?: { serverFrame: number; counts: number[] };
}): DemoTimeline {
  return {
    protocol: 34,
    levelName: 'Test',
    mapName: 'maps/base1.bsp',
    viewer: 1,
    duration: (opts.frames.at(-1)?.time ?? 0),
    models: [],
    lightStyles: [],
    sounds: [],
    events: [],
    frames: opts.frames.map((fr) => ({
      serverFrame: fr.serverFrame,
      time: fr.time,
      player: {
        pm_type: 0,
        origin: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        viewangles: { x: 0, y: 0, z: 0 },
        viewoffset: { x: 0, y: 0, z: 22 },
        pm_flags: 0,
        gun_index: fr.gun_index ?? 0,
        gun_frame: fr.gun_frame ?? 0,
        stats: fr.stats ?? [],
      },
      entities: new Map(
        fr.viewerEffects !== undefined
          ? [[1, { number: 1, modelindex: 255, origin: { x: 0, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 }, effects: fr.viewerEffects }]]
          : [],
      ),
    })),
    modelName: (idx: number) => opts.models?.[idx],
    imageName: (idx: number) => opts.images?.[idx],
    itemName: (idx: number) => opts.items?.[idx],
    soundName: () => undefined,
    ...(opts.initialInventory ? { initialInventory: opts.initialInventory } : {}),
  } as unknown as DemoTimeline;
}

describe('extractInitialStateFromDemo parity fixes', () => {
  it('detects Power Shield via blink scan without feeding cells into state.armor', () => {
    const statsFrame = (armorIcon: number, armorVal: number) => {
      const s = new Array(32).fill(0);
      s[1] = 100;
      s[4] = armorIcon;
      s[5] = armorVal;
      return s;
    };
    const demoA = makeMockDemo({
      images: { 1: 'i_bodyarmor', 2: 'i_powershield' },
      frames: [
        { serverFrame: 1, time: 0, stats: statsFrame(1, 100) },
        { serverFrame: 11, time: 1.0, stats: statsFrame(2, 50) },
      ],
    });
    const initA = extractInitialStateFromDemo(demoA)!;
    expect(initA.powerArmor).toBe('shield');
    expect(initA.armor).toBe(100);
    expect(initA.armorType).toBe('body');

    const demoB = makeMockDemo({
      images: { 1: 'i_bodyarmor', 2: 'i_powershield' },
      frames: [
        { serverFrame: 1, time: 0, stats: statsFrame(2, 50) },
        { serverFrame: 11, time: 1.0, stats: statsFrame(1, 100) },
      ],
    });
    const initB = extractInitialStateFromDemo(demoB)!;
    expect(initB.powerArmor).toBe('shield');
    expect(initB.armor).toBe(100);
    expect(initB.armorType).toBe('body');
  });

  it('infers hand = 2 (center-handed) from STAT_HELPICON matching weapon icon', () => {
    const stats = new Array(32).fill(0);
    stats[1] = 100;
    stats[11] = 3; // STAT_HELPICON -> w_blaster
    const demo = makeMockDemo({
      models: { 2: 'models/weapons/v_blast/tris.md2' },
      images: { 3: 'w_blaster' },
      frames: [{ serverFrame: 1, time: 0, gun_index: 2, stats }],
    });
    const init = extractInitialStateFromDemo(demo)!;
    expect(init.hand).toBe(2);
  });

  it('detects EF_QUAD timer and masked EF_PENT invulnerability from viewer entity effects', () => {
    const stats = new Array(32).fill(0);
    stats[1] = 100;
    stats[9] = 4; // STAT_TIMER_ICON -> p_quad
    stats[10] = 20; // STAT_TIMER -> 20s remaining
    const demo = makeMockDemo({
      images: { 4: 'p_quad' },
      frames: [
        { serverFrame: 1, time: 0, stats, viewerEffects: EF_QUAD | EF_PENT },
      ],
    });
    const init = extractInitialStateFromDemo(demo)!;
    expect(init.quadSec).toBeCloseTo(20.5, 5);
    expect(init.invulnSec).toBeGreaterThan(0);
  });

  it('does not leak weapons picked up mid-demo via STAT_PICKUP_STRING into initial giveItems', () => {
    const s0 = new Array(32).fill(0);
    s0[1] = 100;
    const s1 = new Array(32).fill(0);
    s1[1] = 100;
    s1[7] = 5; // STAT_PICKUP_ICON
    s1[8] = 1056 + 10; // STAT_PICKUP_STRING -> CS_ITEMS (1056) + 10 = "Shotgun"
    const s2 = new Array(32).fill(0);
    s2[1] = 100;
    s2[3] = 10;
    const demo = makeMockDemo({
      models: { 2: 'models/weapons/v_blast/tris.md2', 3: 'models/weapons/v_shotg/tris.md2' },
      images: { 5: 'w_shotgun' },
      items: { 10: 'Shotgun' },
      frames: [
        { serverFrame: 1, time: 0, gun_index: 2, stats: s0 },
        { serverFrame: 2, time: 0.1, gun_index: 2, stats: s1 },
        { serverFrame: 3, time: 0.2, gun_index: 3, stats: s2 },
      ],
    });
    const init = extractInitialStateFromDemo(demo);
    expect(init?.giveItems ?? []).not.toContain('shotgun');
  });

  it('detects Bandolier and Ammo Pack capacity upgrades from ammo counts exceeding base caps', () => {
    const bandoStats = new Array(32).fill(0);
    bandoStats[1] = 100;
    bandoStats[3] = 250; // bullets > 200 (base cap), <= 250 (bandolier cap)
    const bandoDemo = makeMockDemo({
      models: { 2: 'models/weapons/v_machn/tris.md2' },
      frames: [{ serverFrame: 1, time: 0, gun_index: 2, stats: bandoStats }],
    });
    expect(extractInitialStateFromDemo(bandoDemo)?.giveItems).toContain('bandolier');

    const packStats = new Array(32).fill(0);
    packStats[1] = 100;
    packStats[3] = 300; // bullets > 250 (bandolier cap) -> ammo pack
    const packDemo = makeMockDemo({
      models: { 2: 'models/weapons/v_machn/tris.md2' },
      frames: [{ serverFrame: 1, time: 0, gun_index: 2, stats: packStats }],
    });
    expect(extractInitialStateFromDemo(packDemo)?.giveItems).toContain('ammo pack');
  });
});

describe('demoPointsFromBuffer weapon/fire/exit parity', () => {
  it('tracks v_handgr prime/hold/throw via fireHold', () => {
    const buf = buildSyntheticDm2({
      models: { 2: 'models/weapons/v_handgr/tris.md2' },
      frames: [
        { gunIndex: 2, gunFrame: 16, stats: { 1: 100, 3: 5 } }, // idle
        { gunIndex: 2, gunFrame: 1, stats: { 1: 100, 3: 5 } },  // prime
        { gunIndex: 2, gunFrame: 11, stats: { 1: 100, 3: 5 } }, // enters hold frame
        { gunIndex: 2, gunFrame: 11, stats: { 1: 100, 3: 5 } }, // cooking/holding (11 -> 11)
        { gunIndex: 2, gunFrame: 12, stats: { 1: 100, 3: 4 } }, // throw/release (11 -> 12)
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[0]!.fireHold).toBeFalsy();
    expect(parsed.points[1]!.firing).toBe(true);
    expect(parsed.points[1]!.fireHold).toBe(true);
    expect(parsed.points[2]!.fireHold).toBeFalsy();
    expect(parsed.points[3]!.firing).toBe(true);
    expect(parsed.points[3]!.fireHold).toBe(true);
    expect(parsed.points[4]!.firing).toBe(false);
    expect(parsed.points[4]!.fireHold).toBeFalsy();
  });

  it('lead-compensates weapon switches to DEACTIVATE_FIRST under the points[k] contract', () => {
    const buf = buildSyntheticDm2({
      models: {
        2: 'models/weapons/v_blast/tris.md2',
        3: 'models/weapons/v_shotg/tris.md2',
      },
      frames: [
        { gunIndex: 2, gunFrame: 20, stats: { 1: 100 } }, // blaster idle
        { gunIndex: 2, gunFrame: 53, stats: { 1: 100 } }, // blaster DEACTIVATE_FIRST
        { gunIndex: 2, gunFrame: 54, stats: { 1: 100 } }, // blaster deactivating
        { gunIndex: 3, gunFrame: 1, stats: { 1: 100, 3: 10 } }, // shotgun activating
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[1]!.weaponCmd).toBe('use shotgun');
    expect(parsed.points[3]!.weaponCmd).toBeUndefined();
  });

  it('trims trailing PM_FREEZE frames and marks exitsLevel: true', () => {
    const buf = buildSyntheticDm2({
      frames: [
        { pmType: 0, origin: { x: 0, y: 0, z: 0 }, stats: { 1: 100 } },
        { pmType: 0, origin: { x: 30, y: 0, z: 0 }, stats: { 1: 100 } },
        { pmType: PM_FREEZE, origin: { x: 1500, y: 1500, z: 500 }, stats: { 1: 100 } },
        { pmType: PM_FREEZE, origin: { x: 1500, y: 1500, z: 500 }, stats: { 1: 100 } },
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.exitsLevel).toBe(true);
    expect(parsed.points).toHaveLength(2);
    expect(parsed.points[1]!.origin.x).toBe(30);
  });

  it('suppresses chaingun spin-down flashes and excludes MZ_LOGIN/LOGOUT/RESPAWN', () => {
    const buf = buildSyntheticDm2({
      models: {
        2: 'models/weapons/v_chain/tris.md2',
        3: 'models/weapons/v_blast/tris.md2',
      },
      frames: [
        { gunIndex: 2, gunFrame: 40, stats: { 1: 100, 3: 100 } },
        { gunIndex: 2, gunFrame: 8, stats: { 1: 100, 3: 99 }, muzzleFlashes: [MZ_CHAINGUN1] },
        { gunIndex: 2, gunFrame: 12, stats: { 1: 100, 3: 98 }, muzzleFlashes: [MZ_CHAINGUN1] },
        { gunIndex: 2, gunFrame: 22, stats: { 1: 100, 3: 97 }, muzzleFlashes: [MZ_CHAINGUN1] },
        { gunIndex: 3, gunFrame: 20, stats: { 1: 100 }, muzzleFlashes: [MZ_LOGIN] },
        { gunIndex: 3, gunFrame: 20, stats: { 1: 100 }, muzzleFlashes: [MZ_LOGOUT] },
        { gunIndex: 3, gunFrame: 20, stats: { 1: 100 }, muzzleFlashes: [MZ_RESPAWN] },
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[1]!.firing).toBe(true);
    expect(parsed.points[2]!.firing).toBe(false);
    expect(parsed.points[3]!.firing).toBe(false);
    expect(parsed.points[4]!.firing).toBe(false);
    expect(parsed.points[5]!.firing).toBe(false);
    expect(parsed.points[6]!.firing).toBe(false);
  });
});

describe('demoPointsFromBuffer mover and double-jump hints', () => {
  it('computes moverDelta and moverActivated across stationary -> moving -> continuing -> stopped frames and ignores PVS pop-in', () => {
    const buf = buildSyntheticDm2({
      models: { 2: '*1', 3: '*2' },
      frames: [
        { entities: [{ number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 0 } }] },
        { entities: [{ number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 0 } }] },
        {
          entities: [
            { number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 16 } },
            // *2 enters PVS already displaced; must not cause a bogus pop-in delta on frame 2.
            { number: 11, modelIndex: 3, origin: { x: 200, y: 0, z: 0 } },
          ],
        },
        {
          entities: [
            { number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 32 } },
            { number: 11, modelIndex: 3, origin: { x: 200, y: 0, z: 0 } },
          ],
        },
        {
          entities: [
            { number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 32 } },
            { number: 11, modelIndex: 3, origin: { x: 200, y: 0, z: 0 } },
          ],
        },
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[0]!.moverDelta).toBeUndefined();
    expect(parsed.points[0]!.moverActivated).toBeFalsy();
    expect(parsed.points[0]!.activatedMoverModels).toBeUndefined();
    expect(parsed.points[1]!.moverDelta).toBeUndefined();
    expect(parsed.points[1]!.moverActivated).toBeFalsy();
    expect(parsed.points[1]!.activatedMoverModels).toBeUndefined();
    expect(parsed.points[2]!.moverDelta).toBeCloseTo(16, 5);
    expect(parsed.points[2]!.moverActivated).toBe(true);
    expect(parsed.points[2]!.activatedMoverModels).toEqual(['*1']);
    expect(parsed.points[3]!.moverDelta).toBeCloseTo(16, 5);
    expect(parsed.points[3]!.moverActivated).toBeFalsy();
    expect(parsed.points[3]!.activatedMoverModels).toBeUndefined();
    expect(parsed.points[4]!.moverDelta).toBeUndefined();
    expect(parsed.points[4]!.moverActivated).toBeFalsy();
    expect(parsed.points[4]!.activatedMoverModels).toBeUndefined();
  });

  it('sets moverActivated and activatedMoverModels on rotating brush entities without inflating moverDelta', () => {
    const buf = buildSyntheticDm2({
      models: { 2: '*1' },
      frames: [
        { entities: [{ number: 10, modelIndex: 2, origin: { x: 10, y: 20, z: 0 }, angles: { x: 0, y: 0, z: 0 } }] },
        { entities: [{ number: 10, modelIndex: 2, origin: { x: 10, y: 20, z: 0 }, angles: { x: 0, y: 15, z: 0 } }] },
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[0]!.moverActivated).toBeFalsy();
    expect(parsed.points[0]!.activatedMoverModels).toBeUndefined();
    expect(parsed.points[1]!.moverActivated).toBe(true);
    expect(parsed.points[1]!.activatedMoverModels).toEqual(['*1']);
    expect(parsed.points[1]!.moverDelta).toBeUndefined();
  });

  it('records multiple simultaneously activating translating and rotating mover models and omits when empty', () => {
    const buf = buildSyntheticDm2({
      models: { 2: '*12', 3: '*47' },
      frames: [
        {
          entities: [
            { number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 } },
            { number: 11, modelIndex: 3, origin: { x: 10, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 } },
          ],
        },
        {
          entities: [
            { number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 8 }, angles: { x: 0, y: 0, z: 0 } },
            { number: 11, modelIndex: 3, origin: { x: 10, y: 0, z: 0 }, angles: { x: 0, y: 10, z: 0 } },
          ],
        },
        {
          entities: [
            { number: 10, modelIndex: 2, origin: { x: 0, y: 0, z: 16 }, angles: { x: 0, y: 0, z: 0 } },
            { number: 11, modelIndex: 3, origin: { x: 10, y: 0, z: 0 }, angles: { x: 0, y: 20, z: 0 } },
          ],
        },
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[0]!.activatedMoverModels).toBeUndefined();
    expect(parsed.points[1]!.activatedMoverModels).toEqual(['*12', '*47']);
    expect(parsed.points[2]!.activatedMoverModels).toBeUndefined();
  });

  it('flags doubleJumpHint for vz > 290 and rising velocity spikes, not normal single jumps', () => {
    const buf = buildSyntheticDm2({
      frames: [
        { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
        { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 270 } },   // normal jump
        { origin: { x: 0, y: 0, z: 23 }, velocity: { x: 0, y: 0, z: 190 } },  // gravity decay
        { origin: { x: 0, y: 0, z: 38 }, velocity: { x: 0, y: 0, z: 110 } },  // gravity decay
        { origin: { x: 0, y: 0, z: 50 }, velocity: { x: 0, y: 0, z: 340 } },  // direct double-jump > 290
        { origin: { x: 0, y: 0, z: 75 }, velocity: { x: 0, y: 0, z: 180 } },  // still rising
        { origin: { x: 0, y: 0, z: 98 }, velocity: { x: 0, y: 0, z: 260 } },  // secondary rising spike (+80)
      ],
    });
    const parsed = demoPointsFromBuffer(buf);
    expect(parsed.points[0]!.doubleJumpHint).toBeFalsy();
    expect(parsed.points[1]!.doubleJumpHint).toBeFalsy();
    expect(parsed.points[2]!.doubleJumpHint).toBeFalsy();
    expect(parsed.points[3]!.doubleJumpHint).toBeFalsy();
    expect(parsed.points[4]!.doubleJumpHint).toBe(true);
    expect(parsed.points[5]!.doubleJumpHint).toBeFalsy();
    expect(parsed.points[6]!.doubleJumpHint).toBe(true);
  });

  it('handles minimal mock timelines with missing entities and modelName without crashing', async () => {
    vi.resetModules();
    vi.doMock('../../apps/explorer/src/labs/demo/timeline', () => ({
      readDemo: () => ({
        protocol: 34,
        mapName: 'maps/base1.bsp',
        viewer: 1,
        duration: 0.1,
        frames: [
          {
            serverFrame: 1,
            time: 0,
            player: {
              pm_type: 0,
              origin: { x: 0, y: 0, z: 0 },
              velocity: { x: 0, y: 0, z: 0 },
              viewangles: { x: 0, y: 0, z: 0 },
              viewoffset: { x: 0, y: 0, z: 22 },
              pm_flags: 0,
              gun_index: 0,
              gun_frame: 0,
              stats: [],
            },
          },
          {
            serverFrame: 2,
            time: 0.1,
            player: {
              pm_type: 0,
              origin: { x: 10, y: 0, z: 0 },
              velocity: { x: 0, y: 0, z: 0 },
              viewangles: { x: 0, y: 0, z: 0 },
              viewoffset: { x: 0, y: 0, z: 22 },
              pm_flags: 0,
              gun_index: 0,
              gun_frame: 0,
              stats: [],
            },
          },
        ],
      }),
    }));
    try {
      const mod = await import('./demoroute');
      const parsed = mod.demoPointsFromBuffer(new ArrayBuffer(0));
      expect(parsed.points).toHaveLength(2);
      expect(parsed.points[0]!.moverDelta).toBeUndefined();
      expect(parsed.points[0]!.moverActivated).toBeFalsy();
      expect(parsed.points[0]!.doubleJumpHint).toBeFalsy();
      expect(parsed.points[1]!.moverDelta).toBeUndefined();
      expect(parsed.points[1]!.moverActivated).toBeFalsy();
      expect(parsed.points[1]!.doubleJumpHint).toBeFalsy();
    } finally {
      vi.doUnmock('../../apps/explorer/src/labs/demo/timeline');
      vi.resetModules();
    }
  });
});
