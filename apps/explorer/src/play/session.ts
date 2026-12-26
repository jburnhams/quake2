// One single-player game in a canvas: LocalHost runs `map demo1` (the same game the walkthrough
// gate drives), the engine's WebGL renderer draws the world from where the player's eyes are, and
// the keyboard and mouse become the player's usercmd. Nothing here is React, so the loop runs at
// the display's rate without re-rendering the page.
//
// The game runs at 40 Hz in fixed 25 ms frames, as the rerelease does; the display draws whenever
// it can, so a frame of game time is run for every 25 ms of real time that has passed (capped,
// so a tab that was hidden does not fast-forward). Each frame draws the world, the brush models
// (doors and lifts where the game has moved them), every MD2 the game shows (monsters, items,
// gibs) and the weapon in the player's hands, each blended between animation frames as the original
// renderers do, and the effects the game multicast (muzzle flashes, impacts, explosions, footsteps)
// as id's client effects (cl_fx.c, cl_tent.c) turn them into particles, trails, explosion models and
// dynamic lights (play/scene.ts), and the sound the game and the effects start goes through the client's mixer (play/audio.ts). Models are loaded the first time the game names them, in the background, so one
// that appears mid-game (a gib) shows a frame or two later.
import { isPlayableSpawn } from '@quake2ts/bot/map';
import { readPlayerHud, type PlayerHudSnapshot } from './hud';
import { loadNavigation } from './navigation';
import {
  Camera,
  loadPalette,
  parseBsp,
  parseRenderQualityPreset,
  prepareModels,
  type BspMap,
  type FileSource,
  type RenderQualityPreset,
  type RenderableEntity,
} from '@quake2ts/engine';
import {
  LocalHost,
  applyReplayInitialState,
  applyStartPose,
  findRandomValidStart,
  isValidStartPose,
  parseStartPose,
  validateStartPosition,
  type StartPose,
} from '@quake2ts/server';
import {
  AmmoType,
  MASK_WATER,
  addReplayFrame,
  createReplaySession,
  decodeDm2Base64,
  hashBytesHex,
  pointContents,
  type ReplayInitialState,
  type ReplayMovedBrush,
  type ReplaySession,
  type WeaponId, G_GetHealthBars, ConfigStringIndex } from '@quake2ts/shared';
import type { GameModPlugin, KeyId, RegularArmorState } from '@quake2ts/game';
import { Duel } from './duel';
import { Director } from './director';
import { Spectator, type SpectatorMode } from './spectator';
import { FreeForAll, type BotScore } from './freeForAll';
import { Arena, arenaSpots, withoutMonsters, type ArenaOptions, type ArenaScore } from './arena';
import { BODY_HULLS, chooseBodies, PlayScene } from './scene';
import { createPlayRendererBackend, parseRendererKind, type PlayRendererBackend, type RendererKind } from './rendererBackend';
import { FrameStats, type FrameTimings } from './stats';
import { GameAudio } from './audio';
import { applyDemoTakeover, type DemoTakeoverState } from '../labs/demo/takeover';
import { readDemo, type DemoTimeline } from '../labs/demo/timeline';

const FRAME_MS = 25;
const MAX_CATCH_UP_FRAMES = 8;
/** Near/far planes for /play: far=16384 avoids clipping big outdoor maps (up to 8,000+ units); near=4 preserves 24-bit depth precision. */
const PLAY_NEAR = 4;
const PLAY_FAR = 16384;
// The usercmd button bits (PlayerButton in @quake2ts/shared): BUTTON_ATTACK, BUTTON_JUMP, BUTTON_CROUCH.
const BUTTON_ATTACK = 1 << 0;
const BUTTON_JUMP = 1 << 3;
const BUTTON_CROUCH = 1 << 4;
/** Run speed, as cl_forwardspeed and cl_sidespeed are in the original (200 walking, doubled to run). */
const MOVE_SPEED = 400;
const UP_SPEED = 200;
const MOUSE_DEGREES_PER_PIXEL = 0.022 * 3; // m_pitch/m_yaw 0.022 at sensitivity 3, the original defaults.

/**
 * The keys default.cfg binds to commands (the demo's own), less the ones the movement keys here
 * take (s, e, a). Each is sent once, as the key goes down.
 */
export const KEY_COMMANDS: Readonly<Record<string, string>> = {
  Digit1: 'use Blaster',
  Digit2: 'use Shotgun',
  Digit3: 'use Super Shotgun',
  Digit4: 'use Machinegun',
  Digit5: 'use Chaingun',
  Digit6: 'use Grenade Launcher',
  Digit7: 'use Rocket Launcher',
  Digit8: 'use HyperBlaster',
  Digit9: 'use Railgun',
  Digit0: 'use BFG10K',
  Enter: 'invuse',
  BracketLeft: 'invprev',
  BracketRight: 'invnext',
  Quote: 'invdrop',
  Backspace: 'invdrop',
  Slash: 'weapnext',
  KeyG: 'use grenades',
  KeyQ: 'use quad damage',
  KeyB: 'use rebreather',
  KeyI: 'use invulnerability',
  KeyP: 'use power shield',
};

export type InputState = { keys: ReadonlySet<string>; attack: boolean; pitch: number; yaw: number };

/**
 * The held keys and mouse as the usercmd the game reads each frame. The rerelease's pmove jumps
 * and crouches on the BUTTON_JUMP and BUTTON_CROUCH bits, not on upmove (cl_input.cpp sets both
 * from +moveup and +movedown), so a jump needs the bit; holding it jumps once, as PMF_JUMP_HELD
 * waits for the key to be let go.
 */
export function toUserCommand({ keys, attack, pitch, yaw }: InputState) {
  const held = (...codes: string[]) => codes.some((c) => keys.has(c));
  const axis = (plus: boolean, minus: boolean) => (plus ? 1 : 0) - (minus ? 1 : 0);
  const jump = held('Space');
  const crouch = held('KeyC', 'ControlLeft');
  const up = axis(jump, crouch);
  return {
    angles: { x: pitch, y: yaw, z: 0 },
    forwardmove: MOVE_SPEED * axis(held('KeyW', 'ArrowUp'), held('KeyS', 'ArrowDown')),
    sidemove: MOVE_SPEED * axis(held('KeyD'), held('KeyA')),
    upmove: UP_SPEED * up,
    buttons:
      (attack || held('ControlRight') ? BUTTON_ATTACK : 0) | (jump ? BUTTON_JUMP : 0) | (crouch ? BUTTON_CROUCH : 0),
  };
}

/** What the last frame drew and the game sent, for tests that drive the page (see `inspect`). */
export type FrameInspection = {
  /** The camera's view-projection matrix (column-major), to put a world point on the screen. */
  viewProjection: number[];
  /** The model name of every entity drawn (monsters, items, the weapon in the player's hands). */
  drawnModels: string[];
  /** Impacts and explosions the game sent since the last inspection, where they happened. */
  impacts: { type: number; pos: { x: number; y: number; z: number } }[];
  /** The sounds started since the last inspection, by name, oldest first. */
  sounds: string[];
  pitch: number;
  yaw: number;
};

/** `boss` is the map's health bars (target_healthbar): the name and each shown bar's share of health. */
export type PlayerStatus = { health: number; dead: boolean; map: string; hud?: PlayerHudSnapshot; boss?: { name: string; shares: number[] }; arena?: ArenaScore; duel?: boolean; watch?: { scores: BotScore[]; watching: number; mode: SpectatorMode } };

export type ReplayStatus = {
  active: boolean;
  frame: number;
  totalFrames: number;
  paused: boolean;
  speed: number;
  hashMismatch: boolean;
  recording: boolean;
  recordedFrames: number;
  /** Live 3D distance (in Quake units) between LocalHost player and embedded `.dm2` player, when present. */
  dm2DeltaUnits?: number;
};

/** Persistent player state carried across a `gamemap` campaign level transition. */
export type PlayerCarryState = {
  health: number;
  maxHealth: number;
  ownedWeapons: WeaponId[];
  currentWeapon?: WeaponId;
  ammoCounts: number[];
  ammoCaps: number[];
  armor: RegularArmorState | null;
  items: string[];
  keys: KeyId[];
  held: [number, number][];
  selectedItem?: number;
};

/** A level exit or campaign end emitted by the game (`gamemap` or `endgame`). */
export type LevelTransition =
  | { kind: 'gamemap'; map: string; spawnpoint?: string; clearUnit: boolean; carry?: PlayerCarryState }
  | { kind: 'endgame'; cinematic?: string };

export type SessionOptions = {
  canvas: HTMLCanvasElement;
  files: FileSource;
  /** Which renderer backend to draw with (`'webgl'` default, `'webgpu'`, or `'soft'`). */
  renderer?: RendererKind;
  /** Whether to load hi-res texture overrides (`.png/.tga/.jpg/.webp`). Defaults to `true`. */
  hiResTextures?: boolean;
  /** Rendering quality preset (`'classic'` exact parity default, or `'enhanced'`). */
  renderPreset?: RenderQualityPreset;
  map?: string;
  gameId?: string;
  spawnpoint?: string;
  /** Custom starting pose (`'random'`, `'x,y,z,yaw'`, or a `StartPose`). */
  start?: 'random' | StartPose | string;
  /** Demo playhead state to adopt when clicking "Play from here" in the demo viewer. */
  takeover?: DemoTakeoverState;
  /** Deterministic `.q2rep` usercmd replay to play through the live server (supports seamless `takeOver()`). */
  replay?: ReplaySession;
  /** Client physics/usercmd rate in Hz (`40` default for rerelease, or `60`/`90`/`120`/`125` for classic Q2). */
  clientFps?: number;
  /** Engine gameplay ruleset (`'rerelease'` default, or `'v321'` for classic v3.20/3.21 demos). */
  ruleset?: 'rerelease' | 'v321';
  carry?: PlayerCarryState;
  /** The port's smarter monsters; a replay uses what it was recorded with. */
  smartMonsters?: boolean;
  /** Monster skills and difficulty (GameCreateOptions.monsterSkills). */
  monsterSkills?: string;
  /** Monster deathmatch on the map (arena.ts). */
  arena?: ArenaOptions;
  /** A deathmatch against one bot with these skills (monsterSkills' form). */
  bot?: string;
  botArsenal?: boolean;
  /** The bodies the bots are drawn as (scene.ts BEAST_BODIES, PEOPLE_BODIES); left out, chooseBodies picks. */
  bodies?: readonly string[];
  /** Watch this many bots (of skills `bot`) fight each other from a cinematic camera. */
  watch?: number;
  plugins?: readonly GameModPlugin[];
  onStatus?: (status: PlayerStatus) => void;
  onReplayStatus?: (status: ReplayStatus) => void;
  /** Called on `gamemap` or `endgame`. Return `false` to reject a transition and keep the loop running. */
  onChangeLevel?: (transition: LevelTransition) => boolean | void;
};

/** Places walkaround players at a DM, coop, or team spawn when a map has no `info_player_start`. */
export function applyDmFallbackSpawn(host: LocalHost, bsp: BspMap): boolean {
  if (bsp.entities.entities.some((e) => e.classname === 'info_player_start')) return false;
  const entities = bsp.entities.entities;
  const dmSpot =
    entities.find((e) => e.classname === 'info_player_deathmatch') ??
    entities.find((e) => e.classname === 'info_player_coop') ??
    entities.find((e) => isPlayableSpawn(e.classname));
  if (!dmSpot?.properties.origin) return false;
  const parts = dmSpot.properties.origin.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || !parts.every((n) => Number.isFinite(n))) return false;
  const rawOrigin = { x: parts[0]!, y: parts[1]!, z: parts[2]! + 1 };
  const validOrigin = validateStartPosition(host.map.world, rawOrigin, host.player ?? null) ?? rawOrigin;
  const yaw = Number(dmSpot.properties.angle ?? dmSpot.properties.angles?.split(/\s+/)[1] ?? 0) || 0;
  applyStartPose(host, { origin: validOrigin, yaw });
  return true;
}

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export class GameSession {
  private readonly keys = new Set<string>();
  /**
   * Keys pressed since the last usercmd, held or not: as id's key states count a key that went down
   * and up between two frames as down for part of the frame (CL_KeyState), a tap shorter than a
   * frame (a slow machine's frames are long) still jumps.
   */
  private readonly pressed = new Set<string>();
  private attack = false;
  /**
   * Set by a press and cleared once a frame has sent it, so a click shorter than a frame still
   * fires: the original's kbutton_t "impulse down" bit (cl_input.c KeyDown sets state |= 2,
   * CL_FinishMove sends BUTTON_ATTACK when state & 3, then clears the 2).
   */
  private attackPressed = false;
  private yaw = 0;
  private pitch = 0;
  private raf = 0;
  private last = 0;
  private owed = 0;
  private lastStatus = '';
  private readonly camera: Camera;
  private readonly timings = new FrameStats();
  /** What each frame hands the renderer (scene.ts), built without the GPU so the fuzzer can check it. */
  private readonly scene: PlayScene;
  private lastDrawGameSeconds = 0;
  private lastCameraMs = 0;
  private lastDrawn: RenderableEntity[] = [];
  private impactsSinceInspect: FrameInspection['impacts'] = [];
  /** The game's sound, or null where the browser has no Web Audio. */
  private readonly audio: GameAudio | null;
  private readonly mapHash: string;
  private disposed = false;
  private replay: ReplaySession | null = null;
  private replayActive = false;
  private replayIndex = 0;
  private replayPaused = false;
  private replaySpeed = 1;
  private replayHashMismatch = false;
  private replayDm2: DemoTimeline | null = null;
  private clientMsec = FRAME_MS;
  private recordingSession: ReplaySession | null = null;
  private recordStartTime = 0;
  private pendingCommands: string[] = [];
  private lastReplayStatusKey = '';

  private constructor(
    private readonly options: SessionOptions,
    private readonly backend: PlayRendererBackend,
    private readonly host: LocalHost,
    private readonly bsp: BspMap,
    mapHash: string,
    private readonly effectiveRuleset: 'rerelease' | 'v321',
    private readonly arena: Arena | null,
    private readonly duel: Duel | null = null,
    private readonly melee: { fight: FreeForAll; director: Director; camera: Spectator } | null = null,
  ) {
    this.mapHash = mapHash;
    if (options.clientFps && options.clientFps > 0) {
      this.clientMsec = Math.max(1, Math.min(FRAME_MS, Math.round(1000 / options.clientFps)));
    }
    this.camera = new Camera(options.canvas.width, options.canvas.height);
    const aspect = options.canvas.height > 0 ? options.canvas.width / options.canvas.height : 1;
    this.camera.setPerspective(90, aspect, PLAY_NEAR, PLAY_FAR);
    this.audio = GameAudio.create(options.files, host);
    this.scene = new PlayScene(host, { audio: this.audio?.effects, bodies: options.bodies });
    const start = host.player?.angles;
    this.pitch = options.takeover?.angles.x ?? 0;
    this.yaw = start?.y ?? 0;
    if (options.replay) {
      this.replay = options.replay;
      this.replayActive = options.replay.frames.length > 0;
      this.replayIndex = 0;
      this.replayHashMismatch = Boolean(
        options.replay.metadata.mapHash && options.replay.metadata.mapHash !== mapHash,
      );
      if (options.replay.dm2) {
        try {
          const bytes = decodeDm2Base64(options.replay.dm2);
          this.replayDm2 = readDemo(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
          );
        } catch {
          this.replayDm2 = null;
        }
      }
    }
  }

  /** Loads the map, prepares and uploads its world, and spawns the player. Throws an Error saying what failed. */
  static async start(options: SessionOptions): Promise<GameSession> {
    const map = options.replay?.metadata.map ?? options.map ?? 'demo1';
    const bspBytes = await options.files.readFile(`maps/${map}.bsp`);
    const mapHash = hashBytesHex(bspBytes);
    const bsp = parseBsp(toArrayBuffer(bspBytes));
    const palette = await loadPalette(options.files);
    const rendererKind = parseRendererKind(options.renderer);
    const renderPreset = parseRenderQualityPreset(options.renderPreset);
    const backend = await createPlayRendererBackend(rendererKind, {
      canvas: options.canvas,
      files: options.files,
      map,
      bsp,
      bspBytes,
      palette,
      hiResTextures: options.hiResTextures,
      preset: renderPreset,
    });
    const effectiveRuleset: 'rerelease' | 'v321' = options.replay
      ? (options.replay.metadata.ruleset ?? 'rerelease')
      : (options.ruleset ?? 'rerelease');
    const source = options.replay?.metadata ?? options;
    // smart monsters' movement map for this level, if one was made for it
    const watch = options.replay ? 0 : Math.min(10, options.watch ?? 0);
    const bot = options.replay ? undefined : (options.bot ?? (watch ? 'regular' : undefined));
    const navigation = bot || source.smartMonsters || source.monsterSkills ? await loadNavigation(mapHash) : undefined;
    // whom the bots look like, and so what box each has
    const bodies = watch || bot ? await chooseBodies(options.bodies, options.files) : [];
    const host = new LocalHost({
      readFile: (path) => (path === `maps/${map}.bsp` ? bspBytes : undefined),
      plugins: options.plugins,
      seed: options.replay?.metadata.seed,
      skill: options.arena?.skill ?? options.replay?.metadata.skill,
      entityString: options.arena || bot ? withoutMonsters : undefined,
      deathmatch: bot ? true : options.replay?.metadata.deathmatch,
      bots: watch || (bot ? 1 : 0),
      playerHull: bodies.length ? (client) => BODY_HULLS[bodies[client % bodies.length]!] : undefined,
      ruleset: effectiveRuleset,
      smartMonsters: options.replay ? options.replay.metadata.smartMonsters : options.smartMonsters,
      monsterSkills: options.replay ? options.replay.metadata.monsterSkills : options.monsterSkills,
      navigation: (name) => (name === map ? navigation : undefined),
    });
    host.loadMap(map, { spawnpoint: options.spawnpoint });
    if (options.carry) applyCarryState(host, options.carry);
    if (options.replay) {
      const start = options.replay.metadata.start;
      if (start) {
        if (start.preserveDeltaAngles && host.player) {
          host.player.origin = { ...start.origin };
          host.player.old_origin = { ...start.origin };
          host.player.angles = { x: 0, y: start.yaw, z: 0 };
          host.map.world.link(host.player);
        } else {
          applyStartPose(host, start);
        }
      }
      if (options.replay.metadata.god && host.player) {
        host.player.flags |= 0x00000010;
      }
      if (options.replay.metadata.initialState) {
        applyReplayInitialState(host, options.replay.metadata.initialState);
      }
    } else if (options.arena) {
      // the arena places the player
    } else if (options.takeover) {
      applyDemoTakeover(host, options.takeover);
    } else if (options.start === 'random') {
      applyStartPose(host, findRandomValidStart(host));
    } else if (typeof options.start === 'string') {
      const parsed = parseStartPose(options.start);
      if (parsed) {
        const validOrigin = validateStartPosition(host.map.world, parsed.origin, host.player ?? null);
        if (validOrigin) applyStartPose(host, { origin: validOrigin, yaw: parsed.yaw });
      }
    } else if (options.start && isValidStartPose(options.start)) {
      const validOrigin = validateStartPosition(host.map.world, options.start.origin, host.player ?? null);
      if (validOrigin) applyStartPose(host, { origin: validOrigin, yaw: options.start.yaw });
    } else if (!bot) {
      // DM-only maps (such as AQ2's beach) have no info_player_start; place walkaround at the first DM spawn.
      applyDmFallbackSpawn(host, bsp);
    }
    let arena: Arena | null = null;
    if (options.arena) {
      const start = typeof options.start === 'string' ? parseStartPose(options.start) : (options.start ?? null);
      const valid = start && validateStartPosition(host.map.world, start.origin, host.player ?? null);
      arena = new Arena(host, options.arena, arenaSpots(bsp.entities.raw), valid ? { origin: valid, yaw: start.yaw } : null);
    }
    let duel: Duel | null = null;
    let melee: { fight: FreeForAll; director: Director; camera: Spectator } | null = null;
    if (bot && watch) {
      const fight = new FreeForAll(host, bot, arenaSpots(bsp.entities.raw), options.botArsenal ?? true, undefined, bodies);
      host.botCommand = (who, msec) => fight.command(who, msec);
      const director = new Director(host, () => fight.bots);
      director.aspect = options.canvas.width / options.canvas.height;
      melee = { fight, director, camera: new Spectator(host, director) };
    } else if (bot) {
      const chosen = typeof options.start === 'string' ? parseStartPose(options.start) : (options.start ?? null);
      const valid = chosen && validateStartPosition(host.map.world, chosen.origin, host.player ?? null);
      duel = new Duel(host, bot, arenaSpots(bsp.entities.raw), options.botArsenal, undefined, valid ? { origin: valid, yaw: chosen.yaw } : null, bodies[1 % bodies.length]);
      host.botCommand = (_, msec) => duel!.command(msec);
    }
    return new GameSession({ ...options, bodies }, backend, host, bsp, mapHash, effectiveRuleset, arena, duel, melee);
  }

  /** Which backend is drawing this session. */
  get rendererKind(): RendererKind {
    return this.backend.kind;
  }

  /** Frame rate and CPU time over the last second, or null before two frames are drawn. */
  stats(): FrameTimings | null {
    return this.timings.read();
  }

  /** What the last frame drew and where shots landed since the last call: the end-to-end tests' view of the game. */
  inspect(): FrameInspection {
    const names = new Map<unknown, string>();
    for (const [name, model] of this.scene.models) names.set(model, name);
    const impacts = this.impactsSinceInspect;
    this.impactsSinceInspect = [];
    return {
      viewProjection: Array.from(this.camera.viewProjectionMatrix),
      drawnModels: this.lastDrawn.map((e) => names.get(e.model) ?? '?'),
      impacts,
      sounds: this.audio?.takeStarted() ?? [],
      pitch: this.pitch,
      yaw: this.yaw,
    };
  }

  /** Lets the game make sound; a browser allows it only from a click or key press. */
  enableSound(): void {
    this.audio?.resume();
  }

  /** The AudioContext's state ("running" once a press has let the page make sound), or "none" without Web Audio. */
  audioState(): string {
    return this.audio?.state ?? 'none';
  }

  /** Lets go of what the session holds outside the page (its AudioContext and renderer); `run`'s stop does this too. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.backend.dispose();
    this.audio?.close();
  }

  /** Silences the game, or lets it be heard again. */
  setMuted(muted: boolean): void {
    this.audio?.setMuted(muted);
  }

  /** Starts the loop; returns a function that stops it. */
  run(): () => void {
    let stopped = false;
    const tick = (now: number) => {
      if (stopped) return;
      if (!this.last) this.last = now;
      const dt = now - this.last;
      const speed = this.replayActive ? (this.replayPaused ? 0 : this.replaySpeed) : 1;
      this.owed = Math.min(this.owed + dt * speed, FRAME_MS * MAX_CATCH_UP_FRAMES * Math.max(1, speed));
      this.last = now;
      const cpuStart = performance.now();
      while (true) {
        const stepMs =
          this.replayActive && this.replay
            ? (this.replay.frames[this.replayIndex]?.cmd.msec || this.replay.metadata.tickMs || FRAME_MS)
            : this.clientMsec;
        if (this.owed < stepMs) break;
        this.owed -= stepMs;
        if (this.replayActive && this.replay) {
          const rf = this.replay.frames[this.replayIndex];
          if (!rf) {
            if (this.replay.metadata.god && this.host.player) {
              this.host.player.flags &= ~0x00000010;
            }
            this.replayActive = false;
            this.syncAnglesFromPlayer();
            this.reportReplayStatus();
            break;
          }
          if (rf.commands) {
            for (const c of rf.commands) {
              try { this.host.command(c); } catch { /* ignore unknown replay cmd */ }
            }
          }
          this.host.stepClientCmd({ ...rf.cmd, msec: stepMs });
          this.replayIndex++;
          this.syncAnglesFromPlayer();
        } else {
          const cmd = this.command();
          const cmds = this.pendingCommands.length > 0 ? this.pendingCommands.splice(0) : undefined;
          this.host.stepClientCmd({ ...cmd, msec: stepMs });
          const wasDead = (this.host.player?.health ?? 1) <= 0;
          this.arena?.tick();
          this.duel?.tick();
          this.melee?.fight.tick();
          // a respawn turns the view to the new spot's
          if ((this.arena || this.duel) && wasDead && (this.host.player?.health ?? 0) > 0) this.syncAnglesFromPlayer();
          if (this.recordingSession) {
            const frameIdx = this.recordingSession.frames.length;
            addReplayFrame(
              this.recordingSession,
              { ...cmd, msec: stepMs, sequence: frameIdx, lightlevel: 0, impulse: 0 },
              frameIdx,
              this.recordStartTime,
              cmds,
            );
          }
        }
        const transition = this.takeNextLevel();
        if (transition) {
          const accepted = this.options.onChangeLevel?.(transition);
          if (transition.kind === 'endgame' || accepted !== false) {
            stopped = true;
            this.raf = 0;
            return;
          }
        }
      }
      this.draw();
      this.report();
      this.reportReplayStatus();
      this.timings.frame(now, performance.now() - cpuStart);
      if (!stopped) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.dispose();
    };
  }

  /** Starts demo1 again from the beginning, as `map demo1` does. */
  restart(): void {
    this.audio?.stopAll();
    this.host.command(`map ${this.options.map ?? 'demo1'}`);
    if (!this.arena && !this.duel && !this.melee) {
      applyDmFallbackSpawn(this.host, this.bsp);
    }
    this.scene.reset();
    this.yaw = this.host.player?.angles.y ?? 0;
    this.pitch = 0;
  }

  /**
   * Seamlessly hands control of the live server+client from replay playback to the player
   * at the exact current tick — zero reload, full entity/AI/door/RNG state preserved.
   */
  takeOver(): void {
    if (!this.replayActive) return;
    if (this.replay?.metadata.god && this.host.player) {
      this.host.player.flags &= ~0x00000010;
    }
    this.replayActive = false;
    this.replayPaused = false;
    this.replaySpeed = 1;
    this.syncAnglesFromPlayer();
    this.reportReplayStatus();
  }

  setReplayPaused(paused: boolean): void {
    this.replayPaused = paused;
    this.reportReplayStatus();
  }

  setReplaySpeed(speed: number): void {
    this.replaySpeed = Math.max(0.25, Math.min(8, speed));
    this.reportReplayStatus();
  }

  setClientFps(fps: number): void {
    this.clientMsec = Math.max(1, Math.min(FRAME_MS, Math.round(1000 / Math.max(1, fps))));
  }

  startRecording(): void {
    const player = this.host.player;
    this.recordStartTime = Date.now();
    this.pendingCommands.length = 0;

    let initialState: ReplayInitialState | undefined;
    if (player) {
      const state: ReplayInitialState = {};
      if (Math.hypot(player.velocity.x, player.velocity.y, player.velocity.z) > 0.01) {
        state.velocity = { x: player.velocity.x, y: player.velocity.y, z: player.velocity.z };
      }
      if (player.health > 0) state.health = player.health;
      const inv = player.client?.inventory;
      if (inv?.armor && inv.armor.armorCount > 0) {
        state.armor = inv.armor.armorCount;
        const aType = String(inv.armor.armorType ?? '').toLowerCase();
        if (aType.includes('body')) state.armorType = 'body';
        else if (aType.includes('combat')) state.armorType = 'combat';
        else state.armorType = 'jacket';
      }
      const weaponCmdMap: Record<string, string> = {
        blaster: 'use blaster',
        shotgun: 'use shotgun',
        super_shotgun: 'use super shotgun',
        machinegun: 'use machinegun',
        chaingun: 'use chaingun',
        grenade_launcher: 'use grenade launcher',
        hand_grenade: 'use grenades',
        rocket_launcher: 'use rocket launcher',
        hyperblaster: 'use hyperblaster',
        railgun: 'use railgun',
        bfg10k: 'use bfg10k',
      };
      if (inv?.currentWeapon) {
        const wCmd = weaponCmdMap[String(inv.currentWeapon).toLowerCase()];
        if (wCmd && wCmd !== 'use blaster') state.weaponCmd = wCmd;
      }
      if (inv?.ownedWeapons) {
        const giveItems: string[] = [];
        for (const w of inv.ownedWeapons) {
          const wCmd = weaponCmdMap[String(w).toLowerCase()];
          if (wCmd && wCmd !== 'use blaster' && wCmd !== state.weaponCmd) {
            giveItems.push(wCmd.replace(/^use\s+/i, ''));
          }
        }
        if (giveItems.length > 0) state.giveItems = giveItems.sort();
      }
      if (inv?.ammo?.counts) {
        const ammoNames: [AmmoType, string][] = [
          [AmmoType.Bullets, 'bullets'],
          [AmmoType.Shells, 'shells'],
          [AmmoType.Cells, 'cells'],
          [AmmoType.Grenades, 'grenades'],
          [AmmoType.Rockets, 'rockets'],
          [AmmoType.Slugs, 'slugs'],
        ];
        const ammo: Record<string, number> = {};
        for (const [type, name] of ammoNames) {
          const count = inv.ammo.counts[type];
          if (typeof count === 'number' && Number.isFinite(count)) ammo[name] = count;
        }
        if (Object.keys(ammo).length > 0) state.ammo = ammo;
      }
      const movedBrushes: ReplayMovedBrush[] = [];
      this.host.map?.game.entities.forEachEntity((ent) => {
        if (!ent.inUse || !ent.model || !ent.model.startsWith('*')) return;
        if (Math.hypot(ent.origin.x, ent.origin.y, ent.origin.z) > 1) {
          movedBrushes.push({ model: ent.model, origin: { ...ent.origin } });
        }
      });
      if (movedBrushes.length > 0) state.movedBrushes = movedBrushes;
      if (Object.keys(state).length > 0) initialState = state;
    }

    this.recordingSession = createReplaySession(this.options.map ?? 'demo1', 5489, {
      game: this.options.gameId ?? 'baseq2',
      mapHash: this.mapHash,
      skill: 1,
      deathmatch: false,
      tickMs: this.clientMsec,
      ...(this.effectiveRuleset !== 'rerelease' ? { ruleset: this.effectiveRuleset } : {}),
      source: 'recorded',
      ...(this.options.smartMonsters ? { smartMonsters: true } : {}),
      ...(this.options.monsterSkills ? { monsterSkills: this.options.monsterSkills } : {}),
      ...(player
        ? { start: { origin: { ...player.origin }, yaw: this.yaw, preserveDeltaAngles: true } }
        : {}),
      ...(initialState ? { initialState } : {}),
    });
    this.reportReplayStatus();
  }

  stopRecording(): ReplaySession | null {
    const out = this.recordingSession;
    this.recordingSession = null;
    this.pendingCommands.length = 0;
    this.reportReplayStatus();
    return out;
  }

  private syncAnglesFromPlayer(): void {
    const ps = this.host.player?.client?.ps;
    if (ps?.viewangles) {
      this.pitch = Math.max(-89, Math.min(89, ps.viewangles.x));
      this.yaw = ps.viewangles.y;
    } else if (this.host.player) {
      this.yaw = this.host.player.angles.y;
    }
  }

  private reportReplayStatus(): void {
    if (!this.options.onReplayStatus) return;
    let dm2DeltaUnits: number | undefined;
    if (this.replayActive && this.replayDm2 && this.host.player) {
      const tickSec = (this.replay?.metadata.tickMs ?? FRAME_MS) / 1000;
      const idx = Math.min(
        this.replayDm2.frames.length - 1,
        Math.max(0, Math.round((this.replayIndex * tickSec) / 0.1)),
      );
      const dm2P = this.replayDm2.frames[idx]?.player;
      if (dm2P) {
        const live = this.host.player.origin;
        dm2DeltaUnits = Math.hypot(live.x - dm2P.origin.x, live.y - dm2P.origin.y, live.z - dm2P.origin.z);
      }
    }
    const status: ReplayStatus = {
      active: this.replayActive,
      frame: this.replayIndex,
      totalFrames: this.replay?.frames.length ?? 0,
      paused: this.replayPaused,
      speed: this.replaySpeed,
      hashMismatch: this.replayHashMismatch,
      recording: this.recordingSession !== null,
      recordedFrames: this.recordingSession?.frames.length ?? 0,
      ...(dm2DeltaUnits !== undefined ? { dm2DeltaUnits } : {}),
    };
    const deltaKey = dm2DeltaUnits !== undefined ? dm2DeltaUnits.toFixed(1) : '';
    const key = `${status.active}:${status.frame}:${status.paused}:${status.speed}:${status.recording}:${status.recordedFrames}:${deltaKey}`;
    if (key === this.lastReplayStatusKey) return;
    this.lastReplayStatusKey = key;
    this.options.onReplayStatus(status);
  }

  /** Where the player stands and faces, for a link to the spot. */
  pose(): StartPose | null {
    const player = this.host.player;
    return player && !this.melee ? { origin: { ...player.origin }, yaw: this.yaw } : null;
  }

  /** The bot the viewer chose to follow, from 1, or null. */
  following(): number | null {
    const bot = this.melee?.director.following;
    return bot ? this.melee!.fight.bots.indexOf(bot) + 1 : null;
  }

  /** Watching bots: stay with bot `n` (from 1), or cut to the action again (null). */
  followBot(n: number | null): void {
    if (!this.melee) return;
    const bot = n === null ? null : this.melee.fight.bots[n - 1];
    if (bot !== undefined) this.melee.camera.follow(bot);
  }

  /** Watching bots: cut to the next one. */
  nextBot(): void {
    this.melee?.camera.next();
  }

  key(code: string, down: boolean): void {
    if (down) {
      const bound = KEY_COMMANDS[code];
      // watching, the keys steer the camera alone
      if (!this.replayActive && !this.melee && bound && !this.keys.has(code) && this.host.player) {
        this.host.command(bound);
        if (this.recordingSession) this.pendingCommands.push(bound);
      }
      this.keys.add(code);
      this.pressed.add(code);
    } else this.keys.delete(code);
  }

  fire(down: boolean): void {
    if (down && !this.attack) this.attackPressed = true;
    this.attack = down;
  }

  look(dx: number, dy: number): void {
    if (this.melee) return this.melee.camera.look(-dx * MOUSE_DEGREES_PER_PIXEL, dy * MOUSE_DEGREES_PER_PIXEL);
    this.yaw -= dx * MOUSE_DEGREES_PER_PIXEL;
    this.pitch = Math.max(-89, Math.min(89, this.pitch + dy * MOUSE_DEGREES_PER_PIXEL));
  }

  /** Lets go of every key, as when the pointer is released or the window loses focus. */
  releaseAll(): void {
    this.keys.clear();
    this.pressed.clear();
    this.attack = false;
    this.attackPressed = false;
  }

  resize(width: number, height: number): void {
    const canvas = this.options.canvas;
    const prevW = canvas.width;
    const prevH = canvas.height;
    this.backend.resize(width, height);
    if (canvas.width === prevW && canvas.height === prevH) return;
    this.camera.setAspectRatio(canvas.width / canvas.height);
    if (this.melee) this.melee.director.aspect = canvas.width / canvas.height;
  }

  private command() {
    // the watcher is out of the game: nothing they press reaches it
    if (this.melee) return toUserCommand({ keys: new Set(), attack: false, pitch: 0, yaw: 0 });
    const attack = this.attack || this.attackPressed;
    this.attackPressed = false;
    const keys = this.pressed.size ? new Set([...this.keys, ...this.pressed]) : this.keys;
    this.pressed.clear();
    const angles = this.host.look(this.pitch, this.yaw);
    return toUserCommand({ keys, attack, pitch: angles.x, yaw: angles.y });
  }

  /** Starts loading any model the game has named since the last frame (CS_MODELS grows as it precaches). */
  private loadNewModels(): void {
    const names = this.scene.newModels();
    if (names.length === 0) return;
    const isEnhanced = parseRenderQualityPreset(this.options.renderPreset) === 'enhanced';
    prepareModels(this.options.files, names, {
      hiResTextures: this.options.hiResTextures,
      loadEmissive: isEnhanced,
      hiResModels: this.options.hiResTextures !== false && isEnhanced,
    }).then(
      async (prepared) => {
        if (this.disposed) return;
        await this.backend.uploadModels(prepared, names);
        if (this.disposed) return;
        for (const [name, model] of prepared.models) this.scene.models.set(name, model);
        if (prepared.md3Models) {
          for (const [name, model] of prepared.md3Models) this.scene.md3Models.set(name, model);
        }
        if (prepared.md3Skins) {
          for (const [name, skins] of prepared.md3Skins) this.scene.md3Skins.set(name, skins);
        }
        for (const [name, sprite] of prepared.sprites) this.scene.sprites.set(name, sprite);
      },
      () => undefined, // a model that fails to load is not drawn; the game goes on
    );
  }

  private draw(): void {
    this.loadNewModels();
    // Game time now, between game frames: the 25 ms frames run so far plus the time owed to the next.
    // Everything animates on it (light styles, spinning items), as id's client does on cl.time.
    const nowMs = this.host.timeSeconds * 1000 + this.owed;
    const gameSeconds = nowMs / 1000;
    const deltaTime = this.lastDrawGameSeconds ? Math.max(0, Math.min(gameSeconds - this.lastDrawGameSeconds, 0.1)) : 0;
    this.lastDrawGameSeconds = gameSeconds;
    const frame = this.scene.build(gameSeconds, deltaTime, nowMs, { pitch: this.pitch, yaw: this.yaw }, this.watchView(gameSeconds));
    this.camera.setPosition(frame.view.origin.x, frame.view.origin.y, frame.view.origin.z);
    this.camera.setRotation(frame.view.angles.x, frame.view.angles.y, frame.view.angles.z);
    this.impactsSinceInspect = [...this.impactsSinceInspect, ...frame.impacts].slice(-32);
    this.lastDrawn = frame.entities;
    const underwater = Boolean(pointContents(frame.view.origin, this.host.map.model) & MASK_WATER);
    this.backend.render(frame, this.camera, deltaTime, underwater);
    const eye = this.camera.position;
    const look = this.camera.angles;
    this.audio?.frame([eye[0], eye[1], eye[2]], [look[0], look[1], look[2]]);
  }

  /** The watching camera for this frame. It moves on the viewer's clock, whatever the game's does. */
  private watchView(gameSeconds: number) {
    if (!this.melee) return undefined;
    const now = performance.now();
    const seconds = this.lastCameraMs ? Math.min((now - this.lastCameraMs) / 1000, 0.1) : 0;
    this.lastCameraMs = now;
    // a key tapped between two frames still counts
    const keys = new Set([...this.keys, ...this.pressed]);
    this.pressed.clear();
    return this.melee.camera.update(gameSeconds, seconds, keys);
  }

  private report(): void {
    const player = this.host.player;
    if (!player || !this.options.onStatus) return;
    const shares = G_GetHealthBars((player.client?.ps as { stats?: number[] } | undefined)?.stats ?? []);
    // a "$m_..." name is a key into the rerelease's string table, which the demo does not carry
    const named = this.host.configstring(ConfigStringIndex.HealthBarName);
    const status: PlayerStatus = {
      ...(shares.length ? { boss: { name: named && !named.startsWith('$') ? named : 'Boss', shares } } : {}),
      health: player.health,
      dead: player.health <= 0,
      map: this.host.map.name,
      ...(!this.melee ? { hud: readPlayerHud(this.host) } : {}),
      ...(this.melee
        ? { watch: { scores: this.melee.fight.scores(), watching: this.melee.fight.bots.indexOf(this.melee.director.subject!) + 1, mode: this.melee.camera.mode } }
        : {}),
      ...(this.arena ? { arena: { ...this.arena.score } } : this.duel ? { arena: { ...this.duel.score }, duel: true } : {}),
    };
    const key = JSON.stringify(status);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    this.options.onStatus(status);
  }

  /** Checks for a `gamemap`/`map` or `endgame` command emitted by an exit trigger. */
  private takeNextLevel(): LevelTransition | null {
    if (this.host.serverCommands.length === 0) return null;
    const commands = this.host.serverCommands.splice(0, this.host.serverCommands.length);
    for (const cmd of commands) {
      const trimmed = cmd.trim();
      const endMatch = trimmed.match(/^endgame(?:\s+"?([^"\s]+)"?)?/i);
      if (endMatch) {
        return { kind: 'endgame', cinematic: endMatch[1] };
      }
      const m = trimmed.match(/^(?:gamemap|map)\s+"?([^"\s]+)"?/i);
      if (!m) continue;
      // Preserve Quake 2's `*` (clear unit inventory/keys) prefix and `$target` (spawnpoint) suffix.
      const token = m[1];
      const clearUnit = token.startsWith('*');
      const withoutStar = clearUnit ? token.slice(1) : token;
      const [rawMap, rawSpawn] = withoutStar.split('$');
      const map = rawMap?.trim();
      const spawnpoint = rawSpawn?.trim() || undefined;
      if (map && map !== this.host.map.name) {
        return {
          kind: 'gamemap',
          map,
          spawnpoint,
          clearUnit,
          carry: captureCarryState(this.host, clearUnit),
        };
      }
    }
    return null;
  }
}

function captureCarryState(host: LocalHost, clearUnit: boolean): PlayerCarryState | undefined {
  const player = host.player;
  const client = player?.client;
  if (!player || !client) return undefined;
  const inv = client.inventory;
  return {
    health: Math.max(1, player.health),
    maxHealth: player.max_health,
    ownedWeapons: [...inv.ownedWeapons],
    currentWeapon: inv.currentWeapon,
    ammoCounts: [...inv.ammo.counts],
    ammoCaps: [...inv.ammo.caps],
    armor: inv.armor ? { armorType: inv.armor.armorType, armorCount: inv.armor.armorCount } : null,
    items: [...inv.items],
    keys: clearUnit ? [] : [...inv.keys],
    held: inv.held ? [...inv.held.entries()] : [],
    selectedItem: client.pers?.selected_item,
  };
}

function applyCarryState(host: LocalHost, carry: PlayerCarryState): void {
  const player = host.player;
  const client = player?.client;
  if (!player || !client) return;
  player.health = carry.health;
  player.max_health = carry.maxHealth;
  const inv = client.inventory;
  inv.ownedWeapons.clear();
  for (const w of carry.ownedWeapons) inv.ownedWeapons.add(w);
  for (let i = 0; i < carry.ammoCounts.length && i < inv.ammo.counts.length; i++) {
    inv.ammo.counts[i] = carry.ammoCounts[i]!;
  }
  for (let i = 0; i < carry.ammoCaps.length && i < inv.ammo.caps.length; i++) {
    (inv.ammo.caps as number[])[i] = carry.ammoCaps[i]!;
  }
  inv.armor = carry.armor ? { armorType: carry.armor.armorType, armorCount: carry.armor.armorCount } : null;
  inv.items.clear();
  for (const item of carry.items) inv.items.add(item);
  inv.keys.clear();
  for (const key of carry.keys) inv.keys.add(key);
  if (carry.held.length > 0) {
    inv.held = new Map(carry.held);
  }
  if (carry.currentWeapon && inv.ownedWeapons.has(carry.currentWeapon)) {
    inv.currentWeapon = carry.currentWeapon;
  }
  if (client.pers && carry.selectedItem !== undefined) {
    client.pers.selected_item = carry.selectedItem;
  }
}
