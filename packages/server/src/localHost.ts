/**
 * One in-process host for single player: the `map` command, the collision world and the
 * game module, with no network in between. This is the piece the old code never had, so
 * nothing loaded a map's entities or put a player into it outside tests.
 *
 * It follows the original server's map start (SV_SpawnServer): load the BSP's collision
 * model, reset the world, register "*N" submodels as the first models after the world,
 * spawn the entity lump, then let the player in.
 */
import type { NavData } from '@quake2ts/game';
import { collisionModelFromBsp, parseBsp, type BspMap } from '@quake2ts/engine';
import type { CollisionModel, GameRuleset, PlayerHull, UserCommand, Vec3 } from '@quake2ts/shared';
import { areasConnectedPoints, ConfigStringIndex, inPHS, inPVS, ServerCommand, setAreaPortalState, type TempEntity } from '@quake2ts/shared';
import {
  createGame,
  createLocalPlayerClient,
  spawnEntitiesFromText,
  spawnEntityFromDictionary,
  MulticastType,
  Solid,
  type Entity,
  type EntityOrderSnapshot,
  type GameEngine,
  type GameExports,
  type GameImports,
  type GameModPlugin,
  type GameStateSnapshot,
} from '@quake2ts/game';
import type { GameFrameResult } from '@quake2ts/engine';
import { AreaType, World, type WorldLinks } from './world.js';
import { tempEntityFields, type TempEntityFields } from './protocol/write.js';

/** Game frames run at 40 Hz, as the rerelease does. */
export const FRAME_MSEC = 25;

export interface LocalHostOptions {
  /** Reads a game file (for example "maps/demo1.bsp") from the mounted paks, or undefined if absent. */
  readonly readFile: (path: string) => Uint8Array | undefined;
  readonly skill?: number;
  /** Deterministic PRNG seed applied before map entities spawn and settle. */
  readonly seed?: number;
  /** Deathmatch rules (the deathmatch cvar): no monsters, DM spawn spots, items respawn. Default off. */
  readonly deathmatch?: boolean;
  /** The port's smarter monsters (GameCreateOptions.smartMonsters). Default off. */
  readonly smartMonsters?: boolean;
  /** Monster skills and difficulty (GameCreateOptions.monsterSkills). */
  readonly monsterSkills?: string;
  /** The box of client `n` (from 0; bots come after the local player) when it is not the marine's. */
  readonly playerHull?: (client: number) => PlayerHull | undefined;
  /** Players besides the local one, for a deathmatch against bots. */
  readonly bots?: number;
  /** A level's movement map by map name, where there is one (GameCreateOptions.navigation). */
  readonly navigation?: (map: string) => NavData | undefined;
  /** Engine gameplay ruleset (`'rerelease'` default, or `'v321'` for classic v3.20/3.21 demos). */
  readonly ruleset?: GameRuleset;
  /** Rewrites the map's entity string before it is spawned (an oracle uses it to leave entities out). */
  readonly entityString?: (raw: string) => string;
  /**
   * Runs once the game is made and before the map's entities spawn, so settings a lab changes on
   * the game (its AI senses, ai_movement_disabled) hold from the first frame.
   */
  readonly beforeSpawn?: (game: GameExports) => void;
  /**
   * Sees the game's imports and engine services before the game is made, to wrap or add any of
   * them: the C oracle's fuzzer records every multicast, unicast, sound and print through it.
   */
  readonly instrument?: (imports: Partial<GameImports>, engine: GameEngine) => void;
  readonly onWarning?: (message: string) => void;
  /** Optional mod plugins to activate for this host's game instance. */
  readonly plugins?: readonly GameModPlugin[];
}

/**
 * What the game showed this frame that is not an entity: a muzzle flash (svc_muzzleflash, the
 * entity that fired and its MZ_ number) or a temp entity (svc_temp_entity: an impact, an
 * explosion, a trail) with its points. A client draws them as effects.
 */
export type LocalEffectEvent =
  | { readonly kind: 'muzzleflash'; readonly entity: number; readonly weapon: number }
  /** A monster's flash (svc_muzzleflash2; the rerelease's svc_muzzleflash3 past 255): the monster and its MZ2_ number. */
  | { readonly kind: 'muzzleflash2'; readonly entity: number; readonly flash: number }
  | ({ readonly kind: 'tempEntity'; readonly type: TempEntity } & TempEntityFields);

/**
 * An entity's event in a frame (entity_state_t.event: EV_FOOTSTEP, EV_FALL, EV_ITEM_RESPAWN,
 * EV_PLAYER_TELEPORT...), with where the entity was. The game clears it the next frame
 * (G_PrepFrame), so a client sees each once, in the frame it was sent with (CL_FireEntityEvents).
 */
export interface LocalEntityEvent {
  readonly entity: number;
  readonly event: number;
  readonly origin: Vec3;
}

/**
 * A sound the game started this frame (gi.sound, gi.positioned_sound), as SV_StartSound sends it
 * in svc_sound: the entity it is on and its channel (channel & 7), the sound's name in CS_SOUNDS
 * ("weapons/blastf1a.wav", or "*jump1.wav" for the player model's own), volume 0 to 1, attenuation
 * (ATTN_*), the offset in seconds into the frame, and where it is. As 3.21's server does, the
 * origin is always sent: the point it was given, else a brush model's centre, else the entity's
 * origin; so a client plays it where it started.
 */
export interface LocalSoundEvent {
  readonly entity: number;
  readonly channel: number;
  readonly name: string;
  readonly volume: number;
  readonly attenuation: number;
  readonly timeofs: number;
  readonly origin: Vec3;
}

/** More than a client could hear in a frame: an unread queue stops growing here. */
const MAX_QUEUED_SOUNDS = 256;
const MAX_QUEUED_EVENTS = 1024;

export interface LoadedMap {
  readonly name: string;
  readonly bsp: BspMap;
  readonly model: CollisionModel;
  readonly world: World<Entity>;
  readonly game: GameExports;
  /** How many entities the entity lump spawned (the world included). */
  readonly spawned: number;
}

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** The host's half of a save (LocalHost.snapshotTiming). */
export interface HostSnapshot {
  readonly frameNumber: number;
  readonly timeMs: number;
  readonly clientMsecAccum: number;
  readonly sentFrame: boolean;
  readonly configstrings: readonly (readonly [number, string])[];
  readonly models: readonly string[];
  readonly sounds: readonly string[];
  readonly images: readonly string[];
  readonly portals: readonly number[];
}

/** What a save rebuilds in another order than it had (LocalHost.snapshotOrder). */
export interface HostOrderSnapshot {
  readonly world: WorldLinks;
  readonly entities: EntityOrderSnapshot;
  readonly serverCommands: readonly string[];
}

export class LocalHost {
  private current: LoadedMap | null = null;
  private frameNumber = 0;
  /** One server frame: 25 ms (40 Hz) for the rerelease, 100 ms (10 Hz) for id's 3.21 game. */
  private get frameMsec(): number { return this.options.ruleset === 'v321' ? 100 : FRAME_MSEC; }
  /** A frame has gone to the client since the map loaded, so the next one starts with G_PrepFrame. */
  private sentFrame = false;
  private settling = false;
  private timeMs = 0;
  private clientMsecAccum = 0;
  private readonly configstrings = new Map<number, string>();
  /** Model names by index; index 1 is the world, then the submodels, as SV_SpawnServer lays them out. */
  private models: string[] = [];
  private sounds: string[] = [];
  private images: string[] = [];
  /** Commands the game sent to the server (gi.AddCommandString), such as `gamemap "demo2"`. */
  readonly serverCommands: string[] = [];
  /** Effects the game multicast since the last takeEffects(), oldest first. */
  private effects: LocalEffectEvent[] = [];
  /** Sounds the game started since the last takeSounds(), oldest first. */
  private soundEvents: LocalSoundEvent[] = [];
  /** Entity events of the frames run since the last takeEntityEvents(), oldest first. */
  private entityEvents: LocalEntityEvent[] = [];

  /** Other players in the game (LocalHostOptions.bots), driven by `botCommand`. */
  readonly bots: Entity[] = [];
  /** A bot's usercmd for a frame; without one it stands still. */
  botCommand: ((bot: Entity, msec: number) => Partial<UserCommand>) | null = null;

  constructor(private readonly options: LocalHostOptions) {}

  get map(): LoadedMap {
    if (!this.current) throw new Error('No map loaded; run the map command first');
    return this.current;
  }

  /** Level time in seconds. */
  get timeSeconds(): number {
    return this.timeMs / 1000;
  }

  get loaded(): boolean {
    return this.current !== null;
  }

  /** The single-player player entity (client slot 1), once the map is up. */
  get player(): Entity | undefined {
    return this.current?.game.entities.find((e) => e.classname === 'player');
  }

  /**
   * Console commands: `map <name>` loads a map; anything else is the player's, handed to the game's
   * ClientCommand as the server hands a client's string command to it (`use shotgun`, `invnext`).
   */
  command(line: string): void {
    const words = tokenizeCommand(line);
    if (!words.length) return;
    const [cmd, ...args] = words;
    if (cmd === 'map') {
      if (!args[0]) throw new Error('usage: map <mapname>');
      this.loadMap(args[0]);
      return;
    }
    const player = this.player;
    if (!this.current || !player) throw new Error(`Unknown command: ${cmd}`);
    this.current.game.clientCommand(player, words);
  }

  /** SV_SpawnServer for a single-player game. */
  loadMap(name: string, options?: { spawnpoint?: string }): LoadedMap {
    this.current?.game.shutdown();
    this.current = null;

    const path = `maps/${name}.bsp`;
    const bytes = this.options.readFile(path);
    if (!bytes) throw new Error(`Map not found: ${path}`);
    const bsp = parseBsp(toArrayBuffer(bytes));
    const model = collisionModelFromBsp(bsp);

    this.configstrings.clear();
    this.models = ['', path];
    for (let i = 1; i < model.bmodels.length; i++) this.models.push(`*${i}`);
    this.sounds = [''];
    this.images = [''];
    this.serverCommands.length = 0;
    this.effects = [];
    this.soundEvents = [];
    this.entityEvents = [];
    this.frameNumber = 0;
    this.timeMs = 0;
    this.clientMsecAccum = 0;
    this.sentFrame = false;

    let game: GameExports | null = null;
    const world = new World<Entity>({
      model,
      classic: this.options.ruleset === 'v321',
      submodelHeadnode: (modelindex) => {
        const name = this.models[modelindex];
        return name?.startsWith('*') ? model.bmodels[Number(name.slice(1))]?.headnode : undefined;
      },
    });

    const imports: Partial<GameImports> = {
      trace: (start, mins, maxs, end, passent, contentmask) => {
        const t = world.trace(start, mins, maxs, end, passent, contentmask);
        return { ...t, surfaceFlags: t.surfaceFlags ?? 0, contents: t.contents ?? 0 };
      },
      pointcontents: (p) => world.pointContents(p),
      inPHS: (p1, p2) => inPHS(p1, p2, model),
      inPVS: (p1, p2) => inPVS(p1, p2, model),
      areasConnected: (p1, p2) => areasConnectedPoints(p1, p2, model),
      linkentity: (ent) => world.link(ent),
      unlinkentity: (ent) => world.unlink(ent),
      setmodel: (ent, modelName) => {
        ent.modelindex = this.modelIndex(modelName);
        if (modelName.startsWith('*')) {
          const sub = model.bmodels[Number(modelName.slice(1))];
          if (!sub) throw new Error(`setmodel: no submodel ${modelName}`);
          ent.mins = { ...sub.mins };
          ent.maxs = { ...sub.maxs };
        }
      },
      // The game's findInBox wants every non-Solid.Not entity, triggers included.
      areaEdicts: (mins, maxs) => world.areaEdictIndices(mins, maxs),
      configstring: (index, value) => this.configstrings.set(index, value),
      positioned_sound: (origin, ent, channel, soundindex, volume, attenuation, timeofs) =>
        this.startSound(ent, channel, this.sounds[soundindex] ?? '', volume, attenuation, timeofs, origin),
      serverCommand: (cmd) => {
        this.serverCommands.push(cmd.trim());
      },
      // SV_Multicast: the player gets what reaches where they stand (a far-off monster's shot and its
      // ricochet are not seen or heard through the walls between).
      multicast: (origin, type, event, ...args) => {
        if (!this.multicastReaches(type, origin)) return;
        this.received(event, args);
      },
      // gi.unicast: what is sent to one client (a railgun's trail, which fire_rail sends each player
      // that can see some of it); the player's own arrive as a multicast's do
      unicast: (ent, _reliable, event, ...args) => {
        if (ent === this.player) this.received(event, args);
      },
    };

    const engine: GameEngine = {
      trace: () => undefined,
      modelIndex: (n) => this.modelIndex(n),
      soundIndex: (n) => this.soundIndex(n),
      sound: (ent, channel, name, volume, attenuation, timeofs) => this.startSound(ent, channel, name, volume, attenuation, timeofs),
      imageIndex: (n) => this.imageIndex(n),
      configstring: (index, value) => this.configstrings.set(index, value),
      setAreaPortalState: (portalNum, open) => setAreaPortalState(model, portalNum, open),
    };
    this.options.instrument?.(imports, engine);
    game = createGame(
      imports,
      engine,
      {
        gravity: { x: 0, y: 0, z: -800 },
        deathmatch: this.options.deathmatch ?? false,
        skill: this.options.skill ?? 1,
        ruleset: this.options.ruleset ?? 'rerelease',
        smartMonsters: this.options.smartMonsters,
        monsterSkills: this.options.monsterSkills,
        navigation: this.options.navigation?.(name),
        plugins: this.options.plugins,
      },
    );
    // One client (maxclients 1), so the player is edict 1 and map entities follow it.
    game.entities.reserveClientSlots(1 + (this.options.bots ?? 0));
    game.init(0);
    world.setWorldEntity(game.entities.world);
    if (this.options.seed !== undefined) {
      game.random.seed(this.options.seed);
    }
    game.entities.level.mapname = name;
    this.options.beforeSpawn?.(game);

    const raw = this.options.entityString ? this.options.entityString(bsp.entities.raw) : bsp.entities.raw;
    const spawned = spawnEntitiesFromText(raw, {
      registry: { get: (classname: string) => game!.entities.getSpawnFunction(classname) } as never,
      entities: game.entities,
      onWarning: this.options.onWarning,
    });

    this.current = { name, bsp, model, world, game, spawned: spawned.length };

    // SV_SpawnServer: run two frames to allow everything to settle, before any client is in.
    this.settling = true;
    for (let i = 0; i < 2; i++) this.frame();
    this.settling = false;

    // Single player: the client connects and begins; spawnWorld puts the player at info_player_start.
    if (options?.spawnpoint) game.entities.spawnpoint = options.spawnpoint;
    game.spawnWorld();
    // Deathmatch: the local client connects and begins as a deathmatch player.
    if (this.options.deathmatch) game.clientBegin(createLocalPlayerClient());
    this.bots.length = 0;
    for (let i = 0; i < (this.options.bots ?? 0); i++) {
      const bot = game.clientBegin(createLocalPlayerClient());
      if (bot.client) bot.client.hull = this.options.playerHull?.(bot.index - 1);
      this.bots.push(bot);
    }
    return this.current;
  }

  /**
   * ED_CallSpawn for one entity in the running game, as the map's entities were spawned (a
   * monster dropped into the level part way through). Returns null when its classname has no
   * spawn function or the spawn function freed it.
   */
  spawn(dictionary: Readonly<Record<string, string>>): Entity | null {
    const { game } = this.map;
    return spawnEntityFromDictionary({ ...dictionary }, {
      registry: { get: (classname: string) => game.entities.getSpawnFunction(classname) } as never,
      entities: game.entities,
      onWarning: this.options.onWarning,
    });
  }

  /** The effect events since the last call, oldest first; the queue is emptied. */
  takeEffects(): LocalEffectEvent[] {
    const taken = this.effects;
    this.effects = [];
    return taken;
  }


  /** A multicast or unicast the local player gets: the effects /play draws (flashes, temp entities). */
  private received(event: ServerCommand, args: readonly unknown[]): void {
    if (event === ServerCommand.muzzleflash) {
      this.effects.push({ kind: 'muzzleflash', entity: args[0] as number, weapon: args[1] as number });
    } else if (event === ServerCommand.muzzleflash2 || event === ServerCommand.muzzleflash3) {
      this.effects.push({ kind: 'muzzleflash2', entity: args[0] as number, flash: args[1] as number });
    } else if (event === ServerCommand.temp_entity) {
      const type = args[0] as TempEntity;
      const fields = tempEntityFields(type, args.slice(1) as Parameters<typeof tempEntityFields>[1]);
      if (fields) this.effects.push({ kind: 'tempEntity', type, ...fields });
    }
  }
  /**
   * Whether a multicast from `origin` reaches the player, as SV_Multicast decides: MULTICAST_PVS
   * when the player's cluster is in the potentially visible set of the origin's, MULTICAST_PHS in
   * its potentially hearable set, MULTICAST_ALL always.
   */
  multicastReaches(type: MulticastType, origin: Vec3): boolean {
    const player = this.player;
    if (!player || !this.current || type === MulticastType.All) return true;
    const { model } = this.current;
    return type === MulticastType.Phs ? inPHS(origin, player.origin, model) : inPVS(origin, player.origin, model);
  }

  /** The entity events of the frames run since the last call, oldest first; the queue is emptied. */
  takeEntityEvents(): LocalEntityEvent[] {
    const taken = this.entityEvents;
    this.entityEvents = [];
    return taken;
  }

  /** The sounds the game started since the last call, oldest first; the queue is emptied. */
  takeSounds(): LocalSoundEvent[] {
    const taken = this.soundEvents;
    this.soundEvents = [];
    return taken;
  }

  /** SV_StartSound: no client hears the settle frames, and a sound with no name is not sent. */
  private startSound(ent: Entity, channel: number, name: string, volume: number, attenuation: number, timeofs: number, at?: Vec3): void {
    if (this.settling || !name || this.soundEvents.length >= MAX_QUEUED_SOUNDS) return;
    this.soundIndex(name);
    let origin: Vec3;
    if (at) origin = { ...at };
    else if (ent.solid === Solid.Bsp) {
      origin = {
        x: ent.origin.x + 0.5 * (ent.mins.x + ent.maxs.x),
        y: ent.origin.y + 0.5 * (ent.mins.y + ent.maxs.y),
        z: ent.origin.z + 0.5 * (ent.mins.z + ent.maxs.z),
      };
    } else origin = { ...ent.origin };
    this.soundEvents.push({ entity: ent.index, channel: channel & 7, name, volume, attenuation, timeofs, origin });
  }

  modelIndex(name: string): number {
    let i = this.models.indexOf(name);
    if (i < 0) {
      i = this.models.length;
      this.models.push(name);
    }
    return i;
  }

  /** The model name at an index ("maps/demo1.bsp", "*3", "models/monsters/soldier/tris.md2"), as CS_MODELS holds it. */
  modelName(index: number): string | undefined {
    return this.models[index] || undefined;
  }

  soundIndex(name: string): number {
    let i = this.sounds.indexOf(name);
    if (i < 0) {
      i = this.sounds.length;
      this.sounds.push(name);
    }
    return i;
  }

  imageIndex(name: string): number {
    let i = this.images.indexOf(name);
    if (i < 0) {
      i = this.images.length;
      this.images.push(name);
    }
    return i;
  }

  /** A configstring, the model, sound and image lists among them (CS_MODELS, CS_SOUNDS, CS_IMAGES). */
  configstring(index: number): string | undefined {
    if (index >= ConfigStringIndex.Models && index < ConfigStringIndex.Sounds) return this.models[index - ConfigStringIndex.Models] || undefined;
    if (index >= ConfigStringIndex.Sounds && index < ConfigStringIndex.Images) return this.sounds[index - ConfigStringIndex.Sounds] || undefined;
    if (index >= ConfigStringIndex.Images && index < ConfigStringIndex.Lights) return this.images[index - ConfigStringIndex.Images] || undefined;
    return this.configstrings.get(index);
  }

  /**
   * Runs one 25 ms server frame: the player's usercmd (ClientThink), then the game frame. With no
   * cmd the player still moves, with neutral input, as a connected client always sends one.
   * `beforeGameFrame` runs between the two (the oracle hurts the player there, as its C host does).
   */
  frame(cmd?: Partial<UserCommand>, beforeGameFrame?: () => void): GameFrameResult<GameStateSnapshot> {
    const { game } = this.map;
    this.frameNumber += 1;
    this.timeMs += this.frameMsec;
    const command = {
      msec: this.frameMsec,
      buttons: 0,
      // A client sends its own view angles, which the game turns into the world view by adding
      // delta_angles (ClientThink); with no cmd, keep the last ones sent.
      angles: this.player?.client?.cmd_angles ?? { x: 0, y: 0, z: 0 },
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      ...cmd,
    } as UserCommand;
    // The last frame has been sent, so its events are cleared (G_PrepFrame); then, as SV_Frame
    // does, the client's usercmds run (ClientThink) as its packets are read, then the game frame.
    // The settle frames of SV_SpawnServer are never sent, so the first frame keeps their events
    // (a monster's first footstep).
    if (this.sentFrame) game.prepFrame();
    const player = this.player;
    if (player) game.clientThink(player, command);
    this.thinkBots(this.frameMsec);
    beforeGameFrame?.();
    const result = game.frame({ frame: this.frameNumber, deltaMs: this.frameMsec, nowMs: this.timeMs });
    this.sentFrame = !this.settling;
    if (this.sentFrame) {
      game.entities.forEachEntity((e) => {
        if (e.inUse && e.event) this.entityEvents.push({ entity: e.index, event: e.event, origin: { ...e.origin } });
      });
      // a host nobody takes them from keeps the latest
      if (this.entityEvents.length > MAX_QUEUED_EVENTS) this.entityEvents.splice(0, this.entityEvents.length - MAX_QUEUED_EVENTS);
    }
    return result;
  }

  /** ClientThink for each bot, as their packets are read before the game frame. */
  private thinkBots(msec: number): void {
    for (const bot of this.bots) {
      const cmd = { msec, buttons: 0, angles: bot.client!.cmd_angles ?? { x: 0, y: 0, z: 0 }, forwardmove: 0, sidemove: 0, upmove: 0, ...this.botCommand?.(bot, msec) };
      this.map.game.clientThink(bot, cmd as UserCommand);
    }
  }

  /**
   * Executes one client `usercmd` (`ClientThink` / `Pmove`) using `cmd.msec` (supporting custom
   * `cl_maxfps` such as 60 / 90 / 120 / 125 Hz where `cmd.msec < 25`), advancing the 40 Hz server
   * world (`game.frame`) whenever accumulated client time reaches 25 ms.
   * At the default 40 Hz (`cmd.msec = 25`), this is identical to `frame(cmd)`.
   */
  stepClientCmd(cmd?: Partial<UserCommand>, beforeGameFrame?: () => void): GameFrameResult<GameStateSnapshot> | null {
    const msec = Math.max(1, Math.min(255, Math.round(cmd?.msec ?? this.frameMsec)));
    if (msec === this.frameMsec && this.clientMsecAccum === 0) {
      return this.frame(cmd, beforeGameFrame);
    }
    const { game } = this.map;
    const command = {
      buttons: 0,
      angles: this.player?.client?.cmd_angles ?? { x: 0, y: 0, z: 0 },
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      ...cmd,
      msec,
    } as UserCommand;
    if (this.sentFrame) {
      game.prepFrame();
      this.sentFrame = false;
    }
    const player = this.player;
    if (player) game.clientThink(player, command);
    this.clientMsecAccum += msec;

    let result: GameFrameResult<GameStateSnapshot> | null = null;
    while (this.clientMsecAccum >= this.frameMsec) {
      this.clientMsecAccum -= this.frameMsec;
      this.frameNumber += 1;
      this.timeMs += this.frameMsec;
      this.thinkBots(this.frameMsec);
      beforeGameFrame?.();
      result = game.frame({ frame: this.frameNumber, deltaMs: this.frameMsec, nowMs: this.timeMs });
      this.sentFrame = !this.settling;
      if (this.sentFrame) {
        game.entities.forEachEntity((e) => {
          if (e.inUse && e.event) this.entityEvents.push({ entity: e.index, event: e.event, origin: { ...e.origin } });
        });
        if (this.entityEvents.length > MAX_QUEUED_EVENTS) {
          this.entityEvents.splice(0, this.entityEvents.length - MAX_QUEUED_EVENTS);
        }
      }
    }
    return result;
  }

  /**
   * The usercmd angles that give the player a view in world space: the game adds the client's
   * delta_angles (set at spawn from the spot's facing), so a client sends the view minus them.
   */
  look(pitch: number, yaw: number, roll = 0): { x: number; y: number; z: number } {
    const delta = this.player?.client?.delta_angles ?? { x: 0, y: 0, z: 0 };
    return { x: pitch - delta.x, y: yaw - delta.y, z: roll - delta.z };
  }

  /** Runs frames for a span of game time. */
  run(seconds: number, cmd?: Partial<UserCommand>): void {
    const frames = Math.round((seconds * 1000) / this.frameMsec);
    for (let i = 0; i < frames; i++) this.frame(cmd);
  }

  /**
   * What `game.createSave()` leaves to the host, for a load that carries on exactly: the frame and
   * clock counters, the configstrings and name indices the saved numbers refer to, and which area
   * portals are open. Plain JSON.
   */
  snapshotTiming(): HostSnapshot {
    return {
      frameNumber: this.frameNumber,
      timeMs: this.timeMs,
      clientMsecAccum: this.clientMsecAccum,
      sentFrame: this.sentFrame,
      configstrings: [...this.configstrings],
      models: [...this.models],
      sounds: [...this.sounds],
      images: [...this.images],
      portals: [...(this.map.model.areaState?.portalOpen ?? [])],
    };
  }

  /** Restores what snapshotTiming() took, alongside `game.loadSave()` on the same map. */
  restoreTiming(t: HostSnapshot): void {
    this.frameNumber = t.frameNumber;
    this.timeMs = t.timeMs;
    this.clientMsecAccum = t.clientMsecAccum;
    this.sentFrame = t.sentFrame;
    this.configstrings.clear();
    for (const [index, value] of t.configstrings) this.configstrings.set(index, value);
    this.models = [...t.models];
    this.sounds = [...t.sounds];
    this.images = [...t.images];
    t.portals.forEach((open, portal) => setAreaPortalState(this.map.model, portal, open !== 0));
  }

  /**
   * With createSave() and snapshotTiming(), everything an in-memory snapshot needs to play on
   * exactly: link and target orders, which a load takes from entity indices as id's does, and the
   * server commands so far. restoreOrder() goes after loadSave() into the same host.
   */
  snapshotOrder(): HostOrderSnapshot {
    const { game, world } = this.map;
    return { world: world.snapshotLinks(), entities: game.entities.snapshotOrder(), serverCommands: [...this.serverCommands] };
  }

  restoreOrder(order: HostOrderSnapshot): void {
    const { game, world } = this.map;
    game.entities.restoreOrder(order.entities);
    world.restoreLinks(order.world, (index) => game.entities.getByIndex(index)!);
    this.serverCommands.length = 0;
    this.serverCommands.push(...order.serverCommands);
  }

  /** Where the player's feet are: origin plus mins.z. */
  playerFeet(): Vec3 | undefined {
    const p = this.player;
    return p ? { x: p.origin.x, y: p.origin.y, z: p.origin.z + p.mins.z } : undefined;
  }
}

/**
 * Cmd_TokenizeString / COM_Parse: words split on whitespace, a quoted string is one word (without
 * its quotes), and `//` ends the line.
 */
export function tokenizeCommand(line: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && line.charCodeAt(i) <= 32) i++;
    if (i >= line.length || line.startsWith('//', i)) break;
    if (line[i] === '"') {
      const end = line.indexOf('"', i + 1);
      words.push(line.slice(i + 1, end < 0 ? line.length : end));
      i = end < 0 ? line.length : end + 1;
      continue;
    }
    const start = i;
    while (i < line.length && line.charCodeAt(i) > 32) i++;
    words.push(line.slice(start, i));
  }
  return words;
}
