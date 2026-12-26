/**
 * The scene half of the fuzzer: what /play hands its renderer and its mixer for a game, against
 * what id's client would hand ref_gl and the sound code for the same game.
 *
 * The game half (compare.ts) holds the TS game to the rerelease; display.ts holds /play's drawing
 * of each effect to id's. This takes the TS game as it runs and draws each frame both ways:
 *
 * - /play: `PlayScene` (apps/explorer/src/play/scene.ts), the GPU-free frame the page draws (its
 *   particles are id's effects run on LocalHost's events), and the sounds GameAudio would start.
 * - id: the same game sent as a 3.21 server sends it (protocol 34: svc_frame, playerinfo,
 *   packetentities, svc_sound, svc_temp_entity, svc_muzzleflash), every fourth game frame as 3.21's
 *   10 Hz server does, read by `OriginalClient` (packages/client/src/cl/client.ts, the port of id's
 *   cl_*.c that the demo lockstep holds to id's client float for float) into a refdef_t.
 *
 * Each client frame lands where its lerp is 1, so both draw the game as it is at that frame, and
 * the two are compared: the view (eye, angles, field of view, screen blend), every model (which
 * model, frame, skin, position and turn, the renderer flags: glow, fullbright, translucent, shells),
 * sprites, brush models, the view weapon, dynamic lights, light style values, the particles' count
 * and colour, and the sounds each starts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { aliasModelTransform, evaluateLightStyle, parseMd2, parsePcx, parseSprite, PakArchive, type Md2Model, type RenderableMd2 } from '@quake2ts/engine';
import { BinaryWriter, ConfigStringIndex, ServerCommand, writeDeltaEntity, writePlayerState, type EntityState, type ProtocolPlayerState } from '@quake2ts/shared';
import { viewBlend } from '@quake2ts/game';
import { OriginalClient, type RefDef, type RefEntity } from '../../packages/client/src/cl/client';
import * as d from '../../packages/client/src/cl/defs';
import { monsterFlashOffset } from '../../packages/client/src/cl/tables';
import { virtualDevice } from '../../packages/client/src/cl/snd';
import { writeServerCommand } from '../../packages/server/src/protocol/write';
import { PlayScene, type SceneFrame } from '../../apps/explorer/src/play/scene';
import type { LocalEffectEvent, LocalEntityEvent } from '../../packages/server/src/localHost';
import { FramePvs } from '../../apps/explorer/src/play/pvs';
import type { EffectAudio } from '../../apps/explorer/src/play/audio';
import type { Difference } from './compare';
import { FULL_PAK_PATH, PAK_PATH } from './oracle';
import { SoftRenderCheck, type SoftRenderCheckOptions } from './render-check';
import type { GameEvent, TsGame } from './rgame';
import { pakAssets } from './demo/lockstep';

/** TE_BLUEHYPERBLASTER_KEX: the first temp entity the rerelease added after 3.21. */
const TE_FIRST_KEX = 56;

type V3 = [number, number, number];
type Vec = { x: number; y: number; z: number };

/** A sound one side started: what the mixer is told. */
interface Started {
  name: string;
  entity: number;
  channel: number;
  volume: number;
  attenuation: number;
  origin: V3 | null;
}

const pakPath = () => (existsSync(FULL_PAK_PATH) ? FULL_PAK_PATH : PAK_PATH);
let pak: PakArchive | undefined;
function readPak(name: string): Uint8Array | null {
  if (!pak) {
    const buf = readFileSync(pakPath());
    pak = PakArchive.fromArrayBuffer('pak0.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  }
  return pak.getEntry(name) ? pak.readFile(name) : null;
}

let palette: Uint8Array | undefined;
function paletteRgb(index: number): V3 {
  if (!palette) {
    const bytes = readPak('pics/colormap.pcx')!;
    palette = parsePcx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).palette;
  }
  const i = (index & 0xff) * 3;
  return [palette[i]! / 255, palette[i + 1]! / 255, palette[i + 2]! / 255];
}

const hex = (c: readonly number[] | undefined) => (c ? `#${c.slice(0, 3).map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}` : 'none');
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const vec = (v: Vec): V3 => [v.x, v.y, v.z];
const vecOf = (a: unknown): Vec => {
  const [x, y, z] = a as V3;
  return { x, y, z };
};
const fmt = (v: readonly number[]) => `(${v.map((x) => Math.round(x * 10) / 10).join(' ')})`;

/** The 3.x configstring for a rerelease one (cl/defs.ts against @quake2ts/shared), or undefined where 3.21 has none. */
function configIndex(i: number): number | undefined {
  const C = ConfigStringIndex;
  if (i <= C.SkyRotate) return i;
  const ranges: [number, number, number][] = [
    [C.Models, d.CS_MODELS, d.MAX_MODELS],
    [C.Sounds, d.CS_SOUNDS, d.MAX_SOUNDS],
    [C.Images, d.CS_IMAGES, d.MAX_IMAGES],
    [C.Lights, d.CS_LIGHTS, d.MAX_LIGHTSTYLES],
  ];
  for (const [from, to, n] of ranges) if (i >= from && i < from + n) return to + (i - from);
  if (i === C.MaxClients) return d.CS_MAXCLIENTS;
  return undefined;
}

/** The rerelease's pmtype_t as 3.21's (NORMAL, SPECTATOR, DEAD, GIB, FREEZE). */
const PM_TYPE_321 = [0, 0, 1, 1, 2, 3, 4];

const F = Math.fround;

/**
 * The scene check for one TS game run: `tick` after every game frame (before the run's dump takes
 * the frame's events), `differences` at the end.
 */
export class SceneCheck {
  private readonly client: OriginalClient;
  private readonly scene: PlayScene;
  /** A second /play that draws only the server frames, 100 ms apart as id's client does: the particles are compared there, since trails and counts depend on the frame rate. */
  private readonly scene10: PlayScene;
  private readonly renderCheck: SoftRenderCheck | undefined;
  private readonly out: Difference[] = [];
  private readonly seen = new Set<string>();
  private serverframe = 0;
  private connected = false;
  /** What the wire carries next: the game's sounds and effects since the last server frame. */
  private pending: { sounds: { entity: number; channel: number; name: string; volume: number; attenuation: number; timeofs: number; origin: Vec }[]; events: GameEvent[] } = { sounds: [], events: [] };
  /** The sounds /play started since the last server frame. */
  private playSounds: Started[] = [];
  /** The light styles /play gave the renderer one client frame before (id's lag one frame: CL_RunLightStyles runs after the view). */
  private lastStyles: { patterns: readonly (string | null)[]; time: number } | undefined;
  /** id's lights past their die time, drawn one frame more (see tick). */
  private overtime: V3[] = [];
  private stopped = false;
  private framesCompared = 0;
  /** Whether the game frame being drawn is one the server sends (every fourth). */
  private serverFrameNow = false;
  private frame10: ReturnType<PlayScene['build']> | undefined;
  /** Each entity's event in the game frames since the last server frame. */
  private events = new Map<number, number>();

  private readonly assets: ReturnType<typeof pakAssets>;
  private assetPalette: Uint8Array | undefined;

  constructor(
    private readonly game: TsGame,
    private readonly limit = 100,
    render?: boolean | SoftRenderCheckOptions,
    assets?: ReturnType<typeof pakAssets>,
  ) {
    this.assets = assets ?? pakAssets(pakPath());
    this.renderCheck = render ? new SoftRenderCheck(game.host.map.name, typeof render === 'object' ? render : undefined) : undefined;
    let clock = 0;
    this.client = new OriginalClient({ assets: this.assets, soundDevice: virtualDevice(() => clock), sound: { loadas8bit: true }, predict: false });
    const audio: EffectAudio = {
      soundindex: (name) => {
        this.effectNames.push(name);
        return this.effectNames.length - 1;
      },
      positioned_sound: (origin, index, volume, attenuation) =>
        this.playSounds.push({ name: this.effectNames[index] ?? '', entity: 0, channel: 0, volume, attenuation, origin: vec(origin) }),
      sound: (entity, channel, index, volume, attenuation) =>
        this.playSounds.push({ name: this.effectNames[index] ?? '', entity, channel, volume, attenuation, origin: null }),
    };
    // /play as a 3.21 client would run it: what the game multicast (temp entities, muzzle flashes)
    // and its entities' events arrive with the server frame they are sent in, every fourth game
    // frame, so both clients start each effect at the same cl.time
    const host = game.host;
    const tap = { effects: [] as ReturnType<typeof host.takeEffects>, events: [] as ReturnType<typeof host.takeEntityEvents> };
    const held = { effects: [] as ReturnType<typeof host.takeEffects>, events: [] as ReturnType<typeof host.takeEntityEvents> };
    const batched = new Proxy(host, {
      get: (target, key) => {
        if (key === 'takeEffects' || key === 'takeEntityEvents') {
          return () => {
            const list = key === 'takeEffects' ? 'effects' : 'events';
            const fresh = (key === 'takeEffects' ? target.takeEffects() : target.takeEntityEvents()) as never[];
            held[list].push(...fresh);
            tap[list].push(...fresh);
            if (!this.serverFrameNow) return [];
            const taken = held[list];
            held[list] = [];
            // as the wire leaves out a flash on an entity not in the frame
            if (list === 'effects') return (taken as LocalEffectEvent[]).filter((e) => e.kind === 'tempEntity' || this.sent.has(e.entity));
            return lastEventOfEach(taken as LocalEntityEvent[]);
          };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    this.scene = new PlayScene(batched, { audio });
    // the same host for the 10 Hz scene, handing it what the first one took (once, on a server frame)
    const batched10 = new Proxy(host, {
      get: (target, key) => {
        if (key === 'takeEffects' || key === 'takeEntityEvents') {
          return () => {
            if (!this.serverFrameNow) return [];
            const list = key === 'takeEffects' ? 'effects' : 'events';
            const taken = tap[list];
            tap[list] = [];
            if (list === 'effects') return (taken as LocalEffectEvent[]).filter((e) => e.kind === 'tempEntity' || this.sent.has(e.entity));
            return lastEventOfEach(taken as LocalEntityEvent[]);
          };
        }
        if (key === 'takeSounds') return () => [];
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    this.scene10 = new PlayScene(batched10, { audio: { soundindex: () => 0, positioned_sound: () => 0, sound: () => 0 } as EffectAudio });
    this.clock = (ms) => (clock = ms);
  }

  private readonly effectNames: string[] = [''];
  private readonly clock: (ms: number) => void;

  private add(tick: number, key: string, row: string): void {
    if (this.out.length >= this.limit || this.seen.has(key)) return;
    this.seen.add(key);
    this.out.push({ tick, key, row: `tick ${tick} scene: ${row}` });
  }

  getRenderCheck(): SoftRenderCheck | undefined {
    return this.renderCheck;
  }

  private readAsset(name: string): Uint8Array | null {
    return this.assets.loadFile(name);
  }

  private assetPaletteRgb(index: number): V3 {
    if (!this.assetPalette) {
      const bytes = this.readAsset('pics/colormap.pcx')!;
      this.assetPalette = parsePcx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).palette;
    }
    const i = (index & 0xff) * 3;
    return [this.assetPalette[i]! / 255, this.assetPalette[i + 1]! / 255, this.assetPalette[i + 2]! / 255];
  }

  differences(): Difference[] {
    return this.renderCheck ? [...this.out, ...this.renderCheck.differences()] : this.out;
  }

  /** One game frame: /play draws it; every fourth, the server sends it and id's client draws it. */
  tick(t: number, events: readonly GameEvent[]): void {
    if (this.stopped) return;
    const host = this.game.host;
    // what the game started, as GameAudio plays it and as SV_StartSound sends it
    for (const s of host.takeSounds()) {
      this.playSounds.push({ name: s.name, entity: s.entity, channel: s.channel, volume: s.volume, attenuation: s.attenuation, origin: vec(s.origin) });
      this.pending.sounds.push(s);
    }
    // SV_Multicast sends each only where it reaches the player (LocalHost's rule, which /play reads by)
    const reaches = (e: GameEvent) => e[0] === 'uc' || host.multicastReaches(e[1] as number, vecOf(e[2]));
    this.pending.events.push(...events.filter((e) => (e[0] === 'mc' || e[0] === 'uc') && [1, 2, 3].includes((e[3] as unknown[])[0] as number) && reaches(e)));

    // a 3.21 game runs a frame a server frame, so each entity's event (a footstep, a landing) of the
    // four game frames goes with the next one sent
    this.game.host.map.game.entities.forEachEntity((ent) => {
      if (ent.inUse && ent.event) this.events.set(ent.index, ent.event);
    });

    // a 3.21 server frame (every fourth): what the server sends, built first so /play can be given
    // the same (see the flashes in frameMessage)
    const nowMs = Math.round(host.timeSeconds * 1000);
    this.serverFrameNow = Math.round(nowMs) % 100 === 0;
    const messages: { data: Uint8Array; ack: number }[] = [];
    if (this.serverFrameNow) {
      if (!this.connected) {
        messages.push({ data: this.connectMessage(), ack: 0 });
        this.connected = true;
      }
      this.serverframe = Math.round(nowMs / 100);
      messages.push({ data: this.frameMessage(), ack: 0 });
    }

    // /play's frame, as session.ts draws it: the models first loaded, then the frame
    for (const name of this.scene.newModels()) {
      const bytes = this.readAsset(name);
      const buffer = bytes?.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer | undefined;
      if (buffer && name.endsWith('.sp2')) this.scene.sprites.set(name, parseSprite(buffer));
      else if (buffer) this.scene.models.set(name, parseMd2(buffer) as Md2Model);
    }
    const frame = this.scene.build(nowMs / 1000, 0.025, nowMs, { pitch: 0, yaw: 0 });
    if (!this.serverFrameNow) return;
    for (const name of this.scene10.newModels()) {
      const bytes = this.readAsset(name);
      const buffer = bytes?.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer | undefined;
      if (buffer && name.endsWith('.sp2')) this.scene10.sprites.set(name, parseSprite(buffer));
      else if (buffer) this.scene10.models.set(name, parseMd2(buffer) as Md2Model);
    }
    this.frame10 = this.scene10.build(nowMs / 1000, 0.1, nowMs, { pitch: 0, yaw: 0 });

    const sentNow = this.pending;
    this.pending = { sounds: [], events: [] };
    this.clock(nowMs);
    let refdef: RefDef | undefined;
    try {
      // the first frame runs the client up to the server's time; after that, one client frame a server frame
      const msec = this.client.time === 0 ? nowMs : nowMs - this.client.time;
      // the client's own view (cl.viewangles): what it sent in its usercmds, before the game adds delta_angles
      const cmd = host.player?.client?.cmd_angles;
      if (cmd) this.client.viewangles = [cmd.x, cmd.y, cmd.z];
      refdef = this.client.runFrame({ msec, realtime: nowMs, messages, ack: 0, seq: 0 }).refdef;
      // a light past its die time is drawn once more (CL_AddDLights runs before CL_RunDLights clears
      // it), or more (CL_RunDLights stops at the first dead light, so the rest wait a frame): each
      // frame of a 10 Hz client is 100 ms of light where /play, drawing every game frame, showed it
      // 25 ms more. Such a light of id's is not looked for in /play.
      this.overtime = this.client.fx.dlights.filter((dl) => dl.die < this.client.time).map((dl) => [...dl.origin] as V3);
    } catch (e) {
      this.add(t, 'scene.threw', `id's client threw reading the frame: ${(e as Error).message}; the frame's effects ${JSON.stringify(sentNow.events.map((x) => x[3]))}`);
      this.stopped = true;
      return;
    }
    for (const te of this.wireGaps) this.add(t, `scene.wire.te${te}`, `the server's writeTempEntity has no format for temp entity ${te}: a client would read the rest of the packet wrong`);
    this.wireGaps = [];
    for (const te of this.kexOnly) this.add(t, `scene.kex.te${te}`, `temp entity ${te} is the rerelease's alone: id's 3.21 client cannot draw it, so it is not compared`);
    this.kexOnly = [];
    const sounds = this.playSounds;
    this.playSounds = [];
    if (!refdef || this.client.lerpfrac !== 1) return;
    this.compare(t, refdef, frame, sounds);
    if (this.renderCheck) {
      const skyName = this.client.configstrings[d.CS_SKY] || 'unit1_';
      const skyRotate = Number(this.client.configstrings[d.CS_SKYROTATE] || 0) || 0;
      const axisParts = (this.client.configstrings[d.CS_SKYAXIS] || '0 0 0').trim().split(/\s+/).map(Number);
      const skyAxis: [number, number, number] = [axisParts[0] || 0, axisParts[1] || 0, axisParts[2] || 0];
      this.renderCheck.sample(t, refdef, { name: skyName, rotate: skyRotate, axis: skyAxis }, this.client.draws);
    }
    this.lastStyles = { patterns: frame.lightStyles, time: frame.timeSeconds };
  }

  // ------------------------------------------------------------------ the wire

  /** svc_serverdata and the configstrings, as SV_New_f sends them. */
  private connectMessage(): Uint8Array {
    const w = new BinaryWriter(1 << 20);
    w.writeByte(ServerCommand.serverdata);
    w.writeLong(34);
    w.writeLong(1);
    w.writeByte(0);
    w.writeString('baseq2');
    w.writeShort(0); // playernum: entity 1
    w.writeString(this.game.host.configstring(ConfigStringIndex.Name) ?? '');
    for (const [j, str] of this.configstrings()) {
      this.sentConfig.set(j, str);
      w.writeByte(ServerCommand.configstring);
      w.writeShort(j);
      w.writeString(str);
    }
    // SV_New_f ends with "precache": the client registers the sounds (CL_RequestNextDownload)
    w.writeByte(ServerCommand.stufftext);
    w.writeString('precache 1\n');
    return w.getData().slice();
  }

  private readonly sentConfig = new Map<number, string>();
  /** Temp entities the server's writeTempEntity has no format for, seen this frame. */
  private wireGaps: number[] = [];
  /** The rerelease's own temp entities seen this frame, left off the 3.21 wire. */
  private kexOnly: number[] = [];
  /** The entities the last frame sent: /play draws every entity and leaves the rest to its renderer's culling. */
  private readonly sent = new Set<number>();

  /**
   * The rerelease's model and sound lists run past 3.x's 256 (MAX_MODELS is 8192), so the wire
   * gives each its own number the first time it is sent, as a 3.x server's precache would have.
   */
  private readonly wireModels = new Map<number, number>([[1, 1]]);
  private readonly wireSounds = new Map<number, number>();
  private wireIndex(table: Map<number, number>, index: number): number {
    if (!index) return 0;
    // 255 is the player's own model (MODELINDEX_PLAYER), drawn from the skin's model in both
    if (index === 255 && table === this.wireModels) return 255;
    let w = table.get(index);
    if (w === undefined) {
      // CL_PrepRefresh stops at the first empty name, so the numbers run on with no gaps
      w = table.size + 1;
      if (w >= 255) return 0;
      table.set(index, w);
    }
    return w;
  }

  /** The game's configstrings at 3.x's numbers. */
  private configstrings(): [number, string][] {
    const out: [number, string][] = [];
    const C = ConfigStringIndex;
    for (let i = 0; i < C.MaxConfigStrings; i++) {
      if ((i >= C.Models && i < C.Sounds) || (i >= C.Sounds && i < C.Images)) continue;
      const j = configIndex(i);
      if (j === undefined) continue;
      const str = this.game.host.configstring(i);
      if (str !== undefined) out.push([j, str]);
    }
    for (const [i, w] of this.wireModels) {
      const str = this.game.host.modelName(i);
      if (str !== undefined) out.push([d.CS_MODELS + w, str]);
    }
    for (const [i, w] of this.wireSounds) {
      const str = this.game.host.configstring(C.Sounds + i);
      if (str !== undefined) out.push([d.CS_SOUNDS + w, str]);
    }
    return out;
  }

  /** One frame, whole (no delta), then the sounds and effects since the last: SV_WriteFrameToClient and the multicasts. */
  private frameMessage(): Uint8Array {
    const host = this.game.host;
    const w = new BinaryWriter(1 << 20);
    // number this frame's models and sounds first, so their configstrings go ahead of the frame
    host.map.game.entities.forEachEntity((ent) => {
      if (!ent.inUse) return;
      for (const m of [ent.modelindex, ent.modelindex2, ent.modelindex3, ent.modelindex4]) this.wireIndex(this.wireModels, m ?? 0);
      this.wireIndex(this.wireSounds, ent.sound ?? 0);
    });
    for (const snd of this.pending.sounds) this.soundIndex(snd.name);
    this.wireIndex(this.wireModels, host.player?.client?.gunindex ?? 0);
    // configstrings the game set since the last frame (a light switched, a model precached late)
    for (const [j, str] of this.configstrings()) {
      if (this.sentConfig.get(j) === str) continue;
      this.sentConfig.set(j, str);
      w.writeByte(ServerCommand.configstring);
      w.writeShort(j);
      w.writeString(str);
    }
    w.writeByte(ServerCommand.frame);
    w.writeLong(this.serverframe);
    w.writeLong(-1);
    w.writeByte(0); // suppress count
    w.writeByte(32); // areabits: all open
    for (let i = 0; i < 32; i++) w.writeByte(0xff);

    const player = host.player!;
    const c = player.client!;
    const ps = c.ps as unknown as { viewoffset?: Vec; viewangles?: Vec; kick_angles?: Vec; gunoffset?: Vec; gunangles?: Vec; screen_blend?: number[]; damage_blend?: number[]; stats?: number[] } | undefined;
    const zero = { x: 0, y: 0, z: 0 };
    const vo = ps?.viewoffset ?? zero;
    // SV_CalcBlend: 3.21 sends one blend, the screen blend with the damage blend over it
    const blend = viewBlend(ps);
    const pstate: ProtocolPlayerState = {
      pm_type: PM_TYPE_321[c.pm_type ?? 0] ?? 0,
      origin: player.origin,
      velocity: player.velocity,
      pm_time: c.pm_time ?? 0,
      pm_flags: c.pm_flags ?? 0,
      gravity: 800,
      delta_angles: c.delta_angles ?? zero,
      // 3.21's view offset holds the view height (the rerelease keeps it in pmove)
      viewoffset: { x: vo.x, y: vo.y, z: vo.z + (player.viewheight ?? 0) },
      viewangles: ps?.viewangles ?? c.v_angle ?? zero,
      kick_angles: ps?.kick_angles ?? zero,
      gun_index: this.wireIndex(this.wireModels, c.gunindex ?? 0),
      gun_frame: c.gun_frame ?? 0,
      gun_offset: ps?.gunoffset ?? zero,
      gun_angles: ps?.gunangles ?? zero,
      blend: blend.map((x) => Math.max(0, Math.min(255, Math.round(x * 255)))) as [number, number, number, number],
      fov: c.fov || 90,
      rdflags: c.rdflags ?? 0,
      stats: (ps?.stats ?? []).slice(0, 32).map((x) => x | 0),
      watertype: 0, // the port's extra bit 15; 3.21 has no such field
    } as ProtocolPlayerState;
    w.writeByte(ServerCommand.playerinfo);
    writePlayerState(w, pstate);

    // SV_BuildClientFrame: every entity with a model, an effect, a sound or an event that touches a
    // cluster the eye's fat PVS sees (areas are not checked); a 3.x client draws at most 128 entities,
    // which a frame of the whole map would overflow
    w.writeByte(ServerCommand.packetentities);
    this.sent.clear();
    const eye = { x: player.origin.x + vo.x, y: player.origin.y + vo.y, z: player.origin.z + vo.z + (player.viewheight ?? 0) };
    const visible = new FramePvs(host.map.model, eye);
    host.map.game.entities.forEachEntity((ent) => {
      if (!ent.inUse || ent.index === 0 || (ent.svflags ?? 0) & 1) return;
      if (!ent.modelindex && !ent.effects && !ent.sound && !this.events.has(ent.index)) return;
      if (ent !== player && !((ent.renderfx ?? 0) & d.RF_BEAM ? visible.touchesPhs(ent) : visible.touches(ent))) return;
      this.sent.add(ent.index);
      const state: EntityState = {
        number: ent.index,
        origin: ent.origin,
        angles: ent.angles,
        oldOrigin: ent.old_origin,
        modelIndex: this.wireIndex(this.wireModels, ent.modelindex ?? 0),
        modelIndex2: this.wireIndex(this.wireModels, ent.modelindex2 ?? 0),
        modelIndex3: this.wireIndex(this.wireModels, ent.modelindex3 ?? 0),
        modelIndex4: this.wireIndex(this.wireModels, ent.modelindex4 ?? 0),
        frame: ent.frame ?? 0,
        skinNum: ent.skin ?? 0,
        effects: (ent.effects ?? 0) >>> 0,
        renderfx: (ent.renderfx ?? 0) >>> 0,
        solid: 0,
        sound: this.wireIndex(this.wireSounds, ent.sound ?? 0),
        event: this.events.get(ent.index) ?? 0,
      };
      writeDeltaEntity({} as EntityState, state, w, true, true);
    });
    w.writeShort(0);
    this.events.clear();

    // svc_sound, as SV_StartSound writes it
    for (const s of this.pending.sounds) {
      const index = this.soundIndex(s.name);
      if (index === undefined) continue;
      const vol = Math.round(s.volume * 255);
      const attn = Math.round(s.attenuation * 64);
      const ofs = Math.round(s.timeofs * 1000);
      let flags = 8 | 4; // SND_ENT | SND_POS
      if (vol !== 255) flags |= 1;
      if (attn !== 64) flags |= 2;
      if (ofs) flags |= 16;
      w.writeByte(ServerCommand.sound);
      w.writeByte(flags);
      w.writeByte(index);
      if (flags & 1) w.writeByte(vol);
      if (flags & 2) w.writeByte(attn);
      if (flags & 16) w.writeByte(ofs);
      w.writeShort((s.entity << 3) | (s.channel & 7));
      w.writePos(s.origin);
    }

    // the effects the game multicast or unicast
    for (const e of this.pending.events) {
      const args = (e[3] as unknown[]).map((x) => (Array.isArray(x) ? vecOf(x) : x));
      const svc = args[0] as number;
      // the rerelease's monster flashes past 3.21's monster_flash_offset (new monsters): no 3.x client has them
      if (svc === 2 && (args[2] as number) >= monsterFlashOffset.length) continue;
      // a flash places itself on the entity that fired (cl_entities[ent].current), which a client
      // that was not sent the entity does not have: id's draws it at a stale place, /play where the
      // entity is; neither is held to the other (the PHS reaches further than the frame's PVS)
      if ((svc === 1 || svc === 2) && !this.sent.has(args[1] as number)) continue;
      if (svc === 1 || svc === 2) {
        w.writeByte(svc);
        w.writeShort(args[1] as number);
        w.writeByte(args[2] as number);
      } else {
        // the rerelease's own temp entities (TE_BLUEHYPERBLASTER_KEX and on) are not in id's 3.21
        // client, which stops at a type it does not know: each is left off its wire and named, so the
        // frames after it are still compared
        if ((args[1] as number) >= TE_FIRST_KEX) {
          this.kexOnly.push(args[1] as number);
          continue;
        }
        const sub = new BinaryWriter(1024);
        try {
          writeServerCommand(sub, ServerCommand.temp_entity, ...args.slice(1));
        } catch {
          continue;
        }
        const bytes = sub.getData();
        // the server's writer knows no format for it (it writes the type alone): what a 3.x client
        // reads next would be garbage, so it is a difference of the server's and is left off the wire
        if (bytes.length <= 2 && args.length > 2) {
          this.wireGaps.push(args[1] as number);
          continue;
        }
        for (let i = 0; i < bytes.length; i++) w.writeByte(bytes[i]!);
      }
    }
    return w.getData().slice();
  }

  private soundIndex(name: string): number | undefined {
    for (let i = 1; i < 8192; i++) {
      const str = this.game.host.configstring(ConfigStringIndex.Sounds + i);
      if (str === undefined) return undefined;
      if (str === name) return this.wireIndex(this.wireSounds, i) || undefined;
    }
    return undefined;
  }

  // ------------------------------------------------------------------ comparing

  private compare(t: number, rd: RefDef, play: SceneFrame, sounds: Started[]): void {
    const add = (key: string, row: string) => this.add(t, key, row);

    // the view
    const v = play.view;
    if (dist(rd.vieworg, vec(v.origin)) > 0.4) add('scene.view.origin', `the eye: id ${fmt(rd.vieworg)}, /play ${fmt(vec(v.origin))}`);
    const angleDiff = (a: number, b: number) => Math.abs((((a - b + 180) % 360) + 360) % 360 - 180);
    if ([0, 1, 2].some((i) => angleDiff(rd.viewangles[i]!, vec(v.angles)[i]!) > 0.25)) add('scene.view.angles', `view angles: id ${fmt(rd.viewangles)}, /play ${fmt(vec(v.angles))}`);
    if (Math.abs(rd.fov_x - v.fov) > 0.5) add('scene.view.fov', `field of view: id ${rd.fov_x}, /play ${v.fov}`);
    if (rd.blend[3] > 0.01 && Math.abs(rd.blend[3] - v.blend[3]) > 0.05) add('scene.view.blend', `screen blend: id ${hex(rd.blend)} at ${rd.blend[3].toFixed(2)}, /play ${hex([...v.blend])} at ${v.blend[3]}`);
    if (rd.rdflags & 1 /* RDF_UNDERWATER */) add('scene.view.underwater', 'id draws the view under water (RDF_UNDERWATER: warped, tinted); /play has no such flag');

    // models: by name, each id entity matched to /play's nearest of the same model
    const names = new Map<Md2Model, string>();
    for (const [name, model] of this.scene.models) names.set(model, name);
    // RenderableMd2.id counts the entities in the order the scene walked them
    const order: number[] = [];
    this.game.host.map.game.entities.forEachEntity((ent) => void order.push(ent.index));
    const playModels = play.entities
      // the entities sent, the effects' models (no id: an explosion, smoke) and the view weapon
      .filter((e): e is RenderableMd2 => e.type === 'md2' && (!!e.isViewModel || e.id === undefined || this.sent.has(order[e.id - 1] ?? -1)))
      .map((e) => ({ e, name: names.get(e.model) ?? '?', used: false }));
    // sprites: the entities sent and the effects' (no id: the BFG's explosions)
    const playSprites = play.sprites.filter((x) => x.id === undefined || this.sent.has(order[x.id - 1] ?? -1)).map((x) => ({ x, used: false }));
    const sentBrush = new Set<string>();
    this.game.host.map.game.entities.forEachEntity((ent) => {
      if (this.sent.has(ent.index) && ent.modelindex) sentBrush.add(this.game.host.modelName(ent.modelindex) ?? '');
    });
    const isWeapon = (e: RefEntity) => (e.flags & d.RF_WEAPONMODEL) !== 0;
    const beams = play.beams.map((b) => ({ b, used: false }));
    for (const e of rd.entities) {
      const model = e.model ?? '';
      // TE_WELDING_SPARKS's flash is "a better no draw flag" (cl_tent.c): RF_BEAM with a model and no
      // oldorigin, a beam with no width that ref_gl draws as nothing
      if (model && e.flags & d.RF_BEAM) continue;
      if (!model) {
        if (e.flags & d.RF_BEAM) {
          // the colour is one of four by each client's own rand(), so only where and how wide
          const b = beams.find((x) => !x.used && dist(x.b.start, e.origin) < 2 && dist(x.b.end, e.oldorigin) < 2);
          if (!b) add('scene.beam.missing', `id draws a beam (a laser) from ${fmt(e.origin)} to ${fmt(e.oldorigin)}; /play does not`);
          else {
            b.used = true;
            if (b.b.diameter !== e.frame) add('scene.beam.diameter', `beam from ${fmt(e.origin)}: id ${e.frame} wide, /play ${b.b.diameter}`);
            if (Math.abs(b.b.alpha - e.alpha) > 0.05) add('scene.beam.alpha', `beam from ${fmt(e.origin)}: id alpha ${e.alpha}, /play ${b.b.alpha}`);
          }
        }
        continue;
      }
      if (model.startsWith('*')) {
        const n = Number(model.slice(1));
        const b = play.brushModels.find((x) => x.model === n);
        if (!b) add(`scene.brush.missing`, `id draws brush model ${model} at ${fmt(e.origin)}; /play does not`);
        else {
          if (dist(e.origin, vec(b.origin)) > 0.25) add('scene.brush.origin', `brush model ${model}: id at ${fmt(e.origin)}, /play ${fmt(vec(b.origin))}`);
          if (e.frame !== (b.frame ?? 0)) add('scene.brush.frame', `brush model ${model}: id draws its textures' frame ${e.frame} (a button's lit texture, R_TextureAnimation); /play frame ${b.frame ?? 0}`);
        }
        continue;
      }
      if (model.endsWith('.sp2')) {
        const m = playSprites.filter((p) => !p.used && p.x.model === model).sort((a, b) => dist(vecOf3(a.x.origin), e.origin) - dist(vecOf3(b.x.origin), e.origin))[0];
        if (!m || dist(vecOf3(m.x.origin), e.origin) > 2) {
          add(`scene.sprite.missing.${model}`, `id draws ${model} (frame ${e.frame}) at ${fmt(e.origin)}; /play ${m ? `draws it at ${fmt(vecOf3(m.x.origin))}` : 'does not draw it'}`);
          continue;
        }
        m.used = true;
        const numFrames = this.scene.sprites.get(model)?.frames.length ?? 1;
        if (e.frame % numFrames !== m.x.frame) add(`scene.sprite.${model}.frame`, `${model}: id draws frame ${e.frame % numFrames} (sent ${e.frame}), /play ${m.x.frame}`);
        const alpha = e.flags & d.RF_TRANSLUCENT ? e.alpha : 1;
        if (Math.abs(alpha - m.x.alpha) > 0.05) add(`scene.sprite.${model}.alpha`, `${model}: id alpha ${alpha.toFixed(2)}, /play ${m.x.alpha.toFixed(2)}`);
        continue;
      }
      const candidates = playModels.filter((p) => !p.used && p.name === model && !!p.e.isViewModel === isWeapon(e));
      // the nearest, and of two in one place (two puffs of smoke where shots landed) the one at the same frame
      // (of two pieces in one place, debris from one gib, the one turned the same way)
      const turned = (c: (typeof candidates)[number]) => {
        if (isWeapon(e) || c.e.id === undefined) return 0;
        const want = aliasModelTransform(vecOf(e.origin), vecOf(e.angles));
        // (a difference inside the wire's own rounding, the 0.05 the angles check allows, costs nothing)
        return Math.max(0, ...Array.from({ length: 12 }, (_, i) => Math.abs(want[i]! - c.e.transform[i]!) - 0.05));
      };
      const crowded = candidates.filter((c) => dist(originOf(c.e), e.origin) <= 2).length > 1;
      // (client-made explosions in one place: the one at the same fade, which is the same age)
      const idAlpha = e.flags & d.RF_TRANSLUCENT ? e.alpha : 1;
      const aged = (c: (typeof candidates)[number]) => (c.e.id === undefined && model.includes('/r_explode') ? 10 * Math.abs(idAlpha - (c.e.alpha ?? 1)) : 0);
      const score = (c: (typeof candidates)[number]) => dist(originOf(c.e), e.origin) + (c.e.blend.frame1 === e.frame || (c.e.id === undefined && model.includes('/r_explode') && c.e.blend.frame1 < 30 && e.frame < 30 && c.e.blend.frame1 % 15 === e.frame % 15) ? 0 : 1.5) + (crowded ? 4 * turned(c) : 0) + aged(c);
      const p = candidates.sort((a, b) => score(a) - score(b))[0];
      const kind = isWeapon(e) ? 'weapon' : model.endsWith('.sp2') ? 'sprite' : 'model';
      if (!p || (!isWeapon(e) && dist((originOf(p.e)), e.origin) > 2)) {
        add(`scene.${kind}.missing.${model}`, `id draws ${model} (frame ${e.frame}) at ${fmt(e.origin)}; /play ${p ? `draws it at ${fmt((originOf(p.e)))}` : 'does not draw it'}`);
        continue;
      }
      p.used = true;
      const key = `scene.${kind}.${model}`;
      // R_DrawAliasModel: a frame or old frame the model does not have is drawn as frame 0 ("no such frame")
      const lacks = (f: number) => f >= p.e.model.frames.length || f < 0;
      const idFrame = lacks(e.frame) || lacks(e.oldframe) ? 0 : e.frame;
      // a rocket's explosion plays one of two runs of frames (baseframe 0 or 15), by each client's own rand()
      const run = (f: number) => (p.e.id === undefined && model.includes('/r_explode') && f >= 15 ? f - 15 : f);
      // /play blends from the game frame before (25 ms), id from the server frame before (100 ms):
      // when one side's old frame is one the model lacks (a rerelease animation), that side draws
      // frame 0 where the other draws the frame (/play marks its own as noSuchFrame)
      const oldFrameOnly = !lacks(e.frame) && (lacks(e.oldframe) || !!p.e.blend.noSuchFrame);
      const same = run(p.e.blend.frame1) === run(idFrame) || (oldFrameOnly && (p.e.blend.noSuchFrame || p.e.blend.frame1 === e.frame));
      if (!same) add(`${key}.frame`, `${model}: id draws frame ${idFrame}${idFrame !== e.frame ? ` (sent ${e.frame}, which it does not have)` : ''}, /play ${p.e.blend.frame1}`);
      const skin = e.skin ?? p.e.model.skins[e.skinnum]?.name ?? p.e.model.skins[0]?.name;
      if (skin !== p.e.skin) add(`${key}.skin`, `${model}: id skin ${e.skin ?? `#${e.skinnum}`} (${skin}), /play ${p.e.skin}`);
      // an explosion's turn is the client's own rand(), so only an entity's is compared
      if (!isWeapon(e) && p.e.id !== undefined) {
        const want = aliasModelTransform(vecOf(e.origin), vecOf(e.angles));
        // the wire carries angles in 256ths of a turn and origins in eighths, so a little apart is the same
        if (want.some((x, i) => i < 12 && Math.abs(x - p.e.transform[i]!) > 0.05)) add(`${key}.angles`, `${model}: id turned ${fmt(e.angles)}, /play's matrix differs`);
      } else if (isWeapon(e) && dist(e.origin, (originOf(p.e))) > 0.5) add(`${key}.origin`, `the view weapon: id at ${fmt(e.origin)} (the eye plus gun offset, bob), /play at ${fmt((originOf(p.e)))}`);
      const shading = d.RF_GLOW | d.RF_FULLBRIGHT | d.RF_SHELL_RED | d.RF_SHELL_GREEN | d.RF_SHELL_BLUE | d.RF_SHELL_DOUBLE | d.RF_SHELL_HALF_DAM | d.RF_MINLIGHT;
      const flags = e.flags & shading;
      const playFlags = (p.e.flags ?? 0) & shading;
      if (flags !== playFlags) add(`${key}.flags.${flags}`, `${model}: id draws it with renderer flags ${rfNames(flags) || 'none'}; /play ${rfNames(playFlags) || 'none'}`);
      const alpha = e.flags & d.RF_TRANSLUCENT ? e.alpha : 1;
      if (Math.abs(alpha - (p.e.alpha ?? 1)) > 0.05) add(`${key}.alpha`, `${model}: id alpha ${alpha.toFixed(2)}, /play ${p.e.alpha ?? 1}`);
    }
    for (const p of playSprites) if (!p.used) add(`scene.sprite.extra.${p.x.model}`, `/play draws ${p.x.model} (frame ${p.x.frame}) at ${fmt(vecOf3(p.x.origin))}; id does not`);
    for (const b of beams) if (!b.used && dist(b.b.start, b.b.end) > 0.01) add('scene.beam.extra', `/play draws a beam from ${fmt(b.b.start)} to ${fmt(b.b.end)}; id does not`);
    // the rerelease's parasite proboscis is an RF_BEAM entity with the segment model (proboscis_segment_draw):
    // the rerelease's client stretches the model along it, which /play does, and a 3.21 client draws
    // a RF_BEAM as a line whatever its model, so /play's segments have no id counterpart by design
    for (const p of playModels) if (!p.used && p.name !== 'models/monsters/parasite/segment/tris.md2') add(`scene.${p.e.isViewModel ? 'weapon' : 'model'}.extra.${p.name}`, `/play draws ${p.name} (frame ${p.e.blend.frame1}) at ${fmt((originOf(p.e)))}; id does not`);
    for (const b of play.brushModels) if (sentBrush.has(`*${b.model}`) && !rd.entities.some((e) => e.model === `*${b.model}`)) add('scene.brush.extra', `/play draws brush model *${b.model}; id does not`);

    // dynamic lights, each id light matched to /play's nearest
    const lights = play.dlights.map((l) => ({ origin: vec(l.origin), colour: [l.color.x, l.color.y, l.color.z], radius: l.intensity, used: false }));
    const claimed = new Set<object>();
    for (const l of rd.dlights) {
      // the nearest, and of two in one place (a muzzle flash and an explosion's light) the one nearer its radius
      const score = (x: (typeof lights)[number]) => dist(x.origin, l.origin) + Math.abs(x.radius - l.intensity) / 100;
      const m = lights.filter((x) => !x.used).sort((a, b) => score(a) - score(b))[0];
      if (!m || dist(m.origin, l.origin) > 16) {
        // a flash of the tick before this server frame: /play's 40 Hz build has let it die, id's client (and the
        // 10 Hz build, which runs the frame's effects together) still shows it
        const twin = this.frame10?.dlights.find((x) => !claimed.has(x) && dist(vec(x.origin), l.origin) <= 16 && dist([x.color.x, x.color.y, x.color.z], l.color) <= 0.2);
        if (twin) {
          claimed.add(twin);
          continue;
        }
        if (this.overtime.some((o) => dist(o, l.origin) < 1)) continue;
        add(`scene.dlight.missing.${hex(l.color)}`, `id lights ${hex(l.color)} radius ${Math.round(l.intensity)} at ${fmt(l.origin)}; /play has no light there`);
        continue;
      }
      m.used = true;
      if (dist(m.colour, l.color) > 0.2) add(`scene.dlight.colour.${hex(l.color)}`, `light at ${fmt(l.origin)}: id ${hex(l.color)}, /play ${hex(m.colour)}`);
      // TE_WELDING_SPARKS rolls 100 + (rand() % 75) independently per client (vs rand() & 31 for muzzle flashes).
      const weldingSparks =
        dist(l.color, [1, 1, 0.3]) <= 0.05 &&
        l.intensity >= 100 && l.intensity <= 175 &&
        m.radius >= 100 && m.radius <= 175;
      const radiusTol = weldingSparks ? 75 : 32;
      if (Math.abs(m.radius - l.intensity) > radiusTol) add(`scene.dlight.radius.${hex(l.color)}`, `light ${hex(l.color)} at ${fmt(l.origin)}: id radius ${Math.round(l.intensity)}, /play ${Math.round(m.radius)}`);
    }
    for (const m of lights) if (!m.used) add(`scene.dlight.extra.${hex(m.colour)}`, `/play lights ${hex(m.colour)} radius ${Math.round(m.radius)} at ${fmt(m.origin)}; id has no light there`);

    // light styles: id's value is the one CL_RunLightStyles set after the last frame
    if (this.lastStyles) {
      for (let i = 0; i < rd.lightstyles.length; i++) {
        const idValue = rd.lightstyles[i]!.white / 3;
        const pattern = this.lastStyles.patterns[i];
        const playValue = pattern ? evaluateLightStyle(pattern, this.lastStyles.time) : 1;
        if (Math.abs(idValue - playValue) > 0.01) {
          add('scene.lightstyle', `light style ${i} ("${pattern}"): id ${idValue.toFixed(3)}, /play ${playValue.toFixed(3)}`);
          break;
        }
      }
    }

    // particles: how many are alive and their colour (id's are palette indices)
    // (the heat beam's rings live one client frame, drawn at 25 ms steps by id's client; its frame at a
    // server instant comes before that message's beam does, so neither side's rings are compared)
    const ring = (p: { color: number; alpha: number }) => p.alpha === 0.5 && p.color >= 216 && p.color <= 223;
    const idParticles = rd.particles.filter((p) => !ring(p));
    const idCount = idParticles.length;
    const playParticles = (this.frame10 ?? play).particles.filter((p) => !ring(p));
    const n = playParticles.length;
    // (each client draws its own lifetimes with rand(), so a fading burst's counts differ by a third or so;
    // the count of the first second is left out: id's client parses the first frame's effects before cl.time
    // is the server's, so those particles are one frame older than the same effects in /play)
    // (a burst one side has none of is still reported: a missing effect, not a lifetime)
    const early = this.client.time <= 1000;
    const missing = (idCount === 0) !== (n === 0) && Math.max(idCount, n) >= 8;
    if (!early && (missing || Math.abs(idCount - n) > Math.max(16, 0.4 * Math.max(idCount, n)))) add('scene.particles.count', `${idCount} particles alive in id's client, ${n} in /play's`);
    // (the colour only once there are enough to compare: each client draws its own rand() & 7 shade, and
    // its own lifetimes, so a mix of two bursts weighs differently on each side; the palette's rows of
    // eight are what is compared, a row one side has eight or more of and the other none, as the count check above takes a burst for missing)
    else if (!early && idCount >= 16 && n >= 16) {
      const rows = (ps: readonly { color: number }[]) => {
        const count = new Map<number, number>();
        for (const p of ps) count.set(Math.trunc(p.color) >> 3, (count.get(Math.trunc(p.color) >> 3) ?? 0) + 1);
        return count;
      };
      const a = rows(idParticles);
      const b = rows(playParticles);
      const hexOf = (row: number) => hex(this.assetPaletteRgb(row * 8 + 4));
      for (const [row, c] of a) if (c >= 8 && !b.has(row)) add('scene.particles.colour', `particle colour: id has ${c} particles of palette row ${row} (${hexOf(row)}), /play none`);
      for (const [row, c] of b) if (c >= 8 && !a.has(row)) add('scene.particles.colour', `particle colour: /play has ${c} particles of palette row ${row} (${hexOf(row)}), id none`);
    }

    // sounds started since the last frame, matched by name (not on the first frame: a 3.x client
    // drops the sounds that come with the frame its precache runs on)
    if (this.framesCompared++ === 0) return;
    // a ricochet plays one time in five or so, by each client's own rand(): neither side's is compared
    const chance = (s: { name: string }) => s.name.startsWith('world/ric');
    sounds = sounds.filter((s) => !chance(s));
    const ids: Started[] = this.client.sounds
      .filter((s) => !s.local && !chance({ name: s.name ?? '' }))
      .map((s) => ({ name: s.name ?? '', entity: s.ent, channel: s.channel, volume: s.volume, attenuation: s.attenuation, origin: s.origin ? [...s.origin] as V3 : null }));
    const unused = [...sounds];
    for (const s of ids) {
      // of two by one name (the railgun's flash on the player, its trail's at the end) the one started the same way
      const same = (x: Started) => sameSound(x.name, s.name);
      let j = unused.findIndex((x) => same(x) && (x.origin === null) === (s.origin === null));
      if (j < 0) j = unused.findIndex(same);
      if (j < 0) {
        add(`scene.sound.missing.${s.name}`, `id's client starts ${s.name} (entity ${s.entity}, channel ${s.channel}); /play does not`);
        continue;
      }
      const p = unused.splice(j, 1)[0]!;
      if (p.channel !== s.channel) add(`scene.sound.${s.name}.channel`, `${s.name}: id channel ${s.channel}, /play ${p.channel}`);
      if (Math.abs(p.volume - s.volume) > 0.01) add(`scene.sound.${s.name}.volume`, `${s.name}: id volume ${s.volume.toFixed(2)}, /play ${p.volume.toFixed(2)}`);
      if (Math.abs(p.attenuation - s.attenuation) > 0.02) add(`scene.sound.${s.name}.attenuation`, `${s.name}: id attenuation ${s.attenuation}, /play ${p.attenuation}`);
      if ((s.origin === null) !== (p.origin === null) || (s.origin && p.origin && dist(s.origin, p.origin) > 1)) {
        add(`scene.sound.${s.name}.origin`, `${s.name}: id plays it ${s.origin ? `at ${fmt(s.origin)}` : `on entity ${s.entity}`}, /play ${p.origin ? `at ${fmt(p.origin)}` : `on entity ${p.entity}`}`);
      }
    }
    for (const p of unused) add(`scene.sound.extra.${p.name}`, `/play starts ${p.name}; id's client does not`);
  }
}

/**
 * An entity state carries one event, and the four game frames a server frame covers send the last of
 * them (a landing's footstep, then the next frame's monster footstep): the wire this harness builds
 * has no room for the earlier ones, so id's client never sees them.
 */
function lastEventOfEach(events: LocalEntityEvent[]): LocalEntityEvent[] {
  const last = new Map<number, number>();
  events.forEach((e, i) => last.set(e.entity, i));
  return events.filter((e, i) => last.get(e.entity) === i);
}

/** The same sound, or one of a set each client picks from with its own rand(): a footstep, a spark. */
// each picked by the client's own rand(): a footstep, a spark, the machinegun's flash (machgf1b..5b),
// a tank's machinegun flash (tnkatk2a..e, cl_fx.c's MZ2_TANK_MACHINEGUN_* case)
const sameSound = (a: string, b: string) =>
  a === b || ['player/step', 'world/spark', 'weapons/machgf', 'tank/tnkatk2'].some((p) => a.startsWith(p) && b.startsWith(p));

const vecOf3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

function originOf(e: RenderableMd2): V3 {
  return [e.transform[12]!, e.transform[13]!, e.transform[14]!];
}

function rfNames(flags: number): string {
  const names: [number, string][] = [
    [d.RF_MINLIGHT, 'MINLIGHT'], [d.RF_FULLBRIGHT, 'FULLBRIGHT'], [d.RF_GLOW, 'GLOW'], [d.RF_SHELL_RED, 'SHELL_RED'], [d.RF_SHELL_GREEN, 'SHELL_GREEN'],
    [d.RF_SHELL_BLUE, 'SHELL_BLUE'], [d.RF_SHELL_DOUBLE, 'SHELL_DOUBLE'], [d.RF_SHELL_HALF_DAM, 'SHELL_HALF_DAM'],
  ];
  return names.filter(([b]) => flags & b).map(([, n]) => n).join(' ');
}

