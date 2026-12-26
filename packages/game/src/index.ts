import { G_TouchProjectiles } from './physics/toss.js';
import { parseMonsterSkills } from './ai/traits.js';
import { NavGraph } from './ai/navGraph.js';
import { copyToBodyQue, postRespawn } from './player/bodyque.js';
import { dropScent } from './ai/smart.js';
import type {
  GameFrameResult,
  GameSimulation,
  FixedStepContext,
} from '@quake2ts/engine';
import type { Vec3 } from '@quake2ts/shared';
import { EntitySystem } from './entities/index.js';
import { GameFrameLoop, type GameFrameContext } from './loop.js';
export { type GameFrameContext };
import { LevelClock, type LevelFrameState } from './level.js';
import { createSaveFile, applySaveFile, GameSaveFile } from './save/index.js';
import { RandomGenerator } from '@quake2ts/shared';
import { Glibc321Random } from './random321.js';
export * from './entities/index.js';
export * from './entities/templates.js';
export { BEASTS, BEAST_FRAMES, beastClassname, type BeastSpec, type BeastBlow } from './entities/monsters/beastSpecs.js';
export * from './plugins/index.js';
export { ItemFlag, spawnItem, findItemByClassname } from './entities/items/spawnItem.js';
export { setMovedir } from './entities/utils.js';
export { doorHitTop, doorHitBottom } from './entities/doors.js';
export { moveCalc, angleMoveCalc } from './entities/movers.js';
export { funcTrainFind, trainUse, trainWait } from './entities/train.js';
export { walkmonster_start, flymonster_start, swimmonster_start } from './ai/monsterStart.js';
export { monster_fire_blaster, monster_fire_bullet, monster_fire_rocket, monster_fire_railgun, monster_fire_hit } from './entities/monsters/attack.js';
export { throwGibs } from './entities/gibs.js';
export { T_Damage, type Damageable } from './combat/damage.js';
export { T_RadiusDamage as T_EntityRadiusDamage } from './combat/radius.js';
export { DamageFlags } from './combat/damageFlags.js';
export { DamageMod } from './combat/damageMods.js';
export { FoundTarget } from './ai/g_ai.js';
export * from './ai/traits.js';
export * from './ai/navGraph.js';
export { dropScent, smellNear, smellTrail, type Scent } from './ai/smart.js';
export * from './ai/index.js';
import { PlayerNoise, PNOISE_SELF } from './ai/noise.js';
export * from './ai/noise.js';
export { visible as aiVisible, range_to } from './ai/g_ai.js';
import { resetAiStatics } from './ai/g_ai.js';

import { applyGameModPlugin, type GameModPlugin } from './plugins/index.js';

const ZERO_VEC3: Vec3 = { x: 0, y: 0, z: 0 } as const;

export interface GameCreateOptions {
  gravity: Vec3;
  deathmatch?: boolean;
  coop?: boolean;
  friendlyFire?: boolean;
  skill?: number;
  rogue?: boolean;
  xatrix?: boolean;
  random?: RandomGenerator;
  maxEntities?: number;
  /** Engine gameplay ruleset (`'rerelease'` default, or `'v321'` for classic v3.20/3.21 demos). */
  ruleset?: 'rerelease' | 'v321';
  /** This port's smarter monsters: they find their way to players and call each other (ai/smart.ts). */
  smartMonsters?: boolean;
  /** Monster skills and difficulty (ai/traits.ts), such as "veteran" or "rookie,aim:8". Implies smartMonsters. */
  monsterSkills?: string;
  /** The level's movement map, for smart monsters to find their way, drop and jump by. */
  navigation?: import('./ai/navGraph.js').NavData;
  /** Optional mod plugins (the TS equivalent of a mod's `gamex86.dll`). */
  plugins?: readonly GameModPlugin[];
}

import { ServerCommand, EntityState } from '@quake2ts/shared';
import { MulticastType, GameEngine } from './imports.js';
export { MulticastType, type GameEngine } from './imports.js'; // Export MulticastType

export interface GameStateSnapshot {
  readonly gravity: Vec3;
  readonly origin: Vec3;
  readonly velocity: Vec3;
  readonly viewangles: Vec3;
  readonly level: LevelFrameState;
  readonly entities: {
    readonly activeCount: number;
    readonly worldClassname: string;
  };
  readonly packetEntities: EntityState[];
  readonly pmFlags: number;
  readonly pmType: number;
  readonly waterlevel: number;
  readonly watertype: number; // Added for correct fluid effects
  readonly deltaAngles: Vec3;
  readonly client?: PlayerClient;
  readonly health: number;
  readonly armor: number;
  readonly ammo: number;
  readonly blend: [number, number, number, number];
  readonly pickupIcon?: string;
  readonly damageAlpha: number;
  readonly damageIndicators: any[];
  readonly stats: number[];
  readonly kick_angles: Vec3;
  readonly kick_origin: Vec3;
  readonly gunoffset: Vec3;
  readonly gunangles: Vec3;
  readonly gunindex: number;

  // New fields - using snake_case for consistency with Client/Protocol usage now
  readonly pm_time: number;
  readonly gun_frame: number;
  readonly rdflags: number;
  readonly fov: number;
  readonly renderfx: number;

  // Compatibility fields for snake_case protocol
  readonly pm_type: number;
  readonly pm_flags: number;
}

import { findPlayerStart, SelectSpawnPoint } from './entities/spawn.js';
import { player_die, player_think, player_pain } from './entities/player.js';
import { ClientCommand } from './player/commands.js';
import { WeaponStateEnum } from './combat/weapons/state.js';
import { fireFromUsercmd, latchButtons, weaponBeginServerFrame } from './combat/weapons/think.js';
import { finishChangeWeapon } from './combat/weapons/switching.js';
import { populatePlayerStats } from './entities/playerStats.js';

import { UserCommand, runPmove, PmType, PmFlag, PlayerButton, MASK_PLAYERSOLID, type PmoveState, type PlayerHull, type PmoveImports } from '@quake2ts/shared';
import { itemOfWeapon, STAT_HIT_MARKER } from './player/hud.js';
import { classicPmove } from './player/pmove321.js';
import { ClientUserinfoChanged, DEFAULT_USERINFO, userinfoFov } from './player/userinfo.js';
import { viewBlend, type Blend } from './player/feedback.js';
export { viewBlend } from './player/feedback.js';
export { itemCount, setItemCount } from './player/hud.js';
export { ITEMLIST, ItemId } from './items/itemlist.js';
import { ExitLevel, MoveClientToIntermission, type IntermissionLevel } from './player/intermission.js';
import { ClientEndServerFrame, P_AssignClientSkinnum, P_FallingDamage, MODELINDEX_PLAYER, createPlayerViewState, viewState, EV_LADDER_STEP, LADDER_SOUND_TIME_MS } from './player/view.js';
import { Entity, MoveType, Solid, EntityFlags, ServerFlags } from './entities/entity.js';
import { M_ProcessPain } from './ai/monsterPain.js';

import { GameTraceResult } from './imports.js';
import { throwGibs } from './entities/gibs.js';

import { CustomEntityRegistration } from './mod.js';
export type { CustomEntityRegistration, ModAPI } from './mod.js';

import { giveItem } from './inventory/index.js';
import { T_Damage, DamageFlags, DamageMod, Damageable } from './combat/index.js';

// Script hooks
import { ScriptHookRegistry, ScriptHooks } from './scripting/hooks.js';
export { ScriptHookRegistry, type ScriptHooks } from './scripting/hooks.js';
import { ModAPI } from './mod.js';

export interface GameExports extends GameSimulation<GameStateSnapshot>, CustomEntityRegistration {
  spawnWorld(): void;
  readonly entities: EntitySystem;
  sound(entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void;
  soundIndex(sound: string): number;
  centerprintf(entity: Entity, message: string): void;
  readonly time: number;
  readonly deathmatch: boolean;
  readonly skill: number;
  readonly rogue: boolean;
  readonly xatrix: boolean;
  readonly coop: boolean;
  readonly friendlyFire: boolean;
  readonly random: RandomGenerator;
  trace(start: Vec3, mins: Vec3 | null, maxs: Vec3 | null, end: Vec3, passent: Entity | null, contentmask: number): GameTraceResult;
  multicast(origin: Vec3, type: MulticastType, event: ServerCommand, ...args: any[]): void;
  unicast(ent: Entity, reliable: boolean, event: ServerCommand, ...args: any[]): void;
  configstring(index: number, value: string): void;
  serverCommand(cmd: string): void;
  setLagCompensation?(active: boolean, client?: Entity, lagMs?: number): void;
  createSave(mapName: string, difficulty: number, playtimeSeconds: number, options?: { checksum?: boolean }): GameSaveFile;
  loadSave(save: GameSaveFile): void;
  serialize(): SerializedGameState;
  loadState(state: SerializedGameState): void;
  clientConnect(ent: Entity | null, userInfo: string): string | true;
  clientBegin(client: PlayerClient): Entity;
  clientDisconnect(ent: Entity): void;
  clientThink(ent: Entity, cmd: UserCommand): void;
  /** ClientCommand: a client's console line (`use shotgun`, `give all`, `invnext`), split into words. */
  clientCommand(ent: Entity, args: readonly string[]): void;
  /** G_PrepFrame: after the frame has been sent, each entity's one-frame event is cleared. */
  prepFrame(): void;
  respawn(ent: Entity): void;

  // Admin/Cheat APIs
  setGodMode(enabled: boolean): void;
  setNoclip(enabled: boolean): void;
  setNotarget(enabled: boolean): void;
  giveItem(itemClassname: string): void;
  damage(amount: number): void;
  teleport(origin: Vec3): void;

  // Script Hooks
  registerHooks(hooks: ScriptHooks): () => void;
  hooks: ScriptHookRegistry;
  // Spectator Mode
  setSpectator(playernum: number, spectating: boolean): void;

  // Mod Initialization Hooks
  onModInit?: (modId: string, modApi: ModAPI) => void;
  onModShutdown?: (modId: string) => void;
}

export { hashGameState, hashEntitySystem } from './checksum.js';
export * from './save/index.js';
import { SerializedGameState, createSerializedGameState, applySerializedGameState } from './save/adapter.js';
export type { SerializedGameState };
export * from './demo/serializer.js';
export * from './combat/index.js';
export * from './inventory/index.js';
import { createPlayerInventory, PlayerClient, PowerupId, WeaponId } from './inventory/index.js';
import { KeyId } from './inventory/playerInventory.js';
import { createPlayerWeaponStates } from './combat/index.js';

// Export these for use in dedicated server
export { createPlayerInventory } from './inventory/index.js';
export { createPlayerWeaponStates } from './combat/index.js';

import { CollisionModel } from '@quake2ts/shared';

import { GameImports } from './imports.js';
export type { GameImports }; // Export GameImports type
import { checkPlayerFlagDrop } from './modes/ctf/integration.js';
import { createDefaultSpawnRegistry, registerDefaultSpawns, SpawnRegistry } from './entities/spawn.js';
import { bound } from './save/saveable.js';
import type { PainCallback } from './entities/entity.js';

/** A new client as a local player's ClientConnect makes it, before ClientBegin (single player, or the local host's deathmatch). */
export function createLocalPlayerClient(userinfo?: string): PlayerClient {
  const client: PlayerClient = {
    inventory: createPlayerInventory(),
    weaponStates: createPlayerWeaponStates(),
    buttons: 0,
    pm_type: 0,
    pm_time: 0,
    pm_flags: 0,
    gun_frame: 0,
    rdflags: 0,
    fov: 90,
    pers: {
      connected: true,
      inventory: [],
      health: 100,
      max_health: 100,
      savedFlags: 0,
      selected_item: 0
    }
  };
  if (userinfo) (client.pers as { userinfo?: string }).userinfo = userinfo;
  return client;
}

export function createGame(
  imports: Partial<GameImports>,
  engine: GameEngine,
  options: GameCreateOptions
): GameExports {
  // the C's file statics start at zero with each process; a game made in a running one starts over the same way
  resetAiStatics();
  const gravity = { ...options.gravity };
  const deathmatch = options.deathmatch ?? false;
  const coop = options.coop ?? false;
  const friendlyFire = options.friendlyFire ?? false;
  const skill = options.skill ?? 1;
  const rogue = options.rogue ?? false;
  const xatrix = options.xatrix ?? false;
  const levelClock = new LevelClock();
  const frameLoop = new GameFrameLoop();
  // Main game RNG; the 3.21 ruleset draws from the C library's rand(), as id's game does
  const rng = options.random ?? (options.ruleset === 'v321' ? new Glibc321Random() : new RandomGenerator());

  // Default trace function if not provided
  const trace = imports.trace || (() => ({
    allsolid: false,
    startsolid: false,
    fraction: 1,
    endpos: { x: 0, y: 0, z: 0 },
    plane: null,
    surfaceFlags: 0,
    contents: 0,
    ent: null,
  }));
  const pointcontents = imports.pointcontents || (() => 0);
  const multicast = imports.multicast || (() => {});
  const unicast = imports.unicast || (() => {});
  const configstring = imports.configstring || (() => {});
  const serverCommand = imports.serverCommand || (() => {});
  const linkentity = imports.linkentity; // optional, handled in wrappedLinkEntity

  const wrappedLinkEntity = (ent: Entity) => {
    // Game-side logic: update AABB from origin/mins/maxs
    if (ent.mins && ent.maxs && ent.origin) {
      // SV_LinkEdict: size = maxs - mins, in float32 like vec3_t.
      ent.size = {
        x: Math.fround(ent.maxs.x - ent.mins.x),
        y: Math.fround(ent.maxs.y - ent.mins.y),
        z: Math.fround(ent.maxs.z - ent.mins.z),
      };
      ent.absmin = {
        x: Math.fround(ent.origin.x + ent.mins.x),
        y: Math.fround(ent.origin.y + ent.mins.y),
        z: Math.fround(ent.origin.z + ent.mins.z),
      };
      ent.absmax = {
        x: Math.fround(ent.origin.x + ent.maxs.x),
        y: Math.fround(ent.origin.y + ent.maxs.y),
        z: Math.fround(ent.origin.z + ent.maxs.z),
      };
    }

    // Call engine linkentity if provided
    if (linkentity) {
        linkentity(ent);
    }
  };

  // Merge provided imports with defaults and our wrappers
  const systemImports: Partial<GameImports> = {
      ...imports,
      trace,
      pointcontents,
      linkentity: wrappedLinkEntity,
      multicast,
      unicast,
      configstring,
      serverCommand
  };

  const entities = new EntitySystem(
    engine,
    systemImports,
    gravity,
    options.maxEntities,
    undefined,
    deathmatch,
    skill,
    rng,
    coop,
    options.friendlyFire ?? false,
    options.ruleset ?? 'rerelease',
  );
  entities.monsterSkills = options.monsterSkills ? parseMonsterSkills(options.monsterSkills) : null;
  entities.smartMonsters = (options.smartMonsters ?? false) || entities.monsterSkills !== null;
  entities.navGraph = options.navigation ? new NavGraph(options.navigation) : null;
  (entities as any)._game = {
      // Lazy proxy or partial implementation of GameExports needed by EntitySystem consumers (like weapons)
      // This is circular, so we must be careful.
      // We will assign the full gameExports object later?
      // No, gameExports is const defined below.
      // We can use a getter or assign properties later.
  };
  frameLoop.addStage('prep', (context) => {
    levelClock.tick(context);
    entities.beginFrame(levelClock.current.timeSeconds);
  });
  frameLoop.addStage('simulate', ({ deltaSeconds }) => {
    velocity = {
      x: velocity.x + gravity.x * deltaSeconds,
      y: velocity.y + gravity.y * deltaSeconds,
      z: velocity.z + gravity.z * deltaSeconds,
    };

    origin = {
      x: origin.x + velocity.x * deltaSeconds,
      y: origin.y + velocity.y * deltaSeconds,
      z: origin.z + velocity.z * deltaSeconds,
    };

    // exit intermissions: the level is over, so nothing else runs (G_RunFrame)
    if ((entities.level as IntermissionLevel).exitintermission) {
      ExitLevel(entities, clientEndServerFrames);
      return;
    }

    entities.runFrame();
    clientEndServerFrames();

    // pain is processed for every monster at the end of the frame, so a corpse's queued damage
    // (it no longer runs monster_think) is not left for later (G_RunFrame)
    entities.forEachEntity((e) => {
      if (e.svflags & ServerFlags.Monster) M_ProcessPain(e, entities);
    });
  });

  /** ClientEndServerFrames: build each player's view after everything has moved. */
  function clientEndServerFrames(): void {
    entities.forEachEntity((ent) => {
      if (ent.client && ent.inUse) ClientEndServerFrame(ent, entities);
    });
  }

  let origin: Vec3 = { ...ZERO_VEC3 };
  let velocity: Vec3 = { ...ZERO_VEC3 };

  // The one blend the port's renderer draws: SV_CalcBlend's screen blend (powerups) with its
  // damage blend (damage, drowning) mixed over it, as the client draws them.
  const calculateBlend = (player: Entity | undefined, _time: number): [number, number, number, number] => {
      return viewBlend(player?.client?.ps as { screen_blend?: Blend; damage_blend?: Blend } | undefined);
  };

  const snapshot = (frame: number): GameFrameResult<GameStateSnapshot> => {
    const player = entities.find(e => e.classname === 'player');

    // Calculate pickup icon expiration
    let pickupIcon: string | undefined = undefined;
    if (player?.client?.inventory.pickupItem && player.client.inventory.pickupTime) {
        if (levelClock.current.timeSeconds * 1000 < player.client.inventory.pickupTime + 3000) {
            pickupIcon = player.client.inventory.pickupItem;
        }
    }

    // Collect packet entities
    const packetEntities: EntityState[] = [];
    entities.forEachEntity((ent) => {
        if (!ent.inUse || ent === player || (ent.svflags & ServerFlags.NoClient) !== 0) return; // Skip player (handled separately) and server-hidden entities
        // Usually player is sent as entity 1, but also has dedicated state.
        // For now let's include all non-player entities that have a model.
        if (ent.modelindex > 0 || ent.solid === Solid.Bsp) {
             packetEntities.push({
                 number: ent.index,
                 origin: { ...ent.origin },
                 oldOrigin: { ...ent.old_origin },
                 angles: { ...ent.angles },
                 modelIndex: ent.modelindex,
                 frame: ent.frame,
                 skinNum: ent.skin,
                 effects: ent.effects,
                 renderfx: ent.renderfx,
                 solid: ent.solid,
                 sound: ent.sound
             });
        }
    });

    // Copy and clear damage indicators
    const damageIndicators = player?.client?.damage_indicators ? [...player.client.damage_indicators] : [];
    // If we want transient behavior (only one frame), we clear them here.
    // If we want persistent behavior with fading, we clear them in player_think (or don't clear).
    // The client draws them with fade, but usually damage indicators are events (new hit).
    // If we send them every frame while they fade, we need to manage that.
    // Standard Q2: damage_* fields in player_state are instantaneous or smoothed on client?
    // "damage_from" vector is in player_state.
    // "damage_alpha" is in player_state.
    // If we use damageIndicators list, we should probably clear it after snapshot so we don't send duplicate hits.
    // Or we rely on client smoothing.
    // Given the HUD implementation draws ALL indicators in the list, if we keep them here, they will persist forever.
    // So we must clear them or manage their lifetime.
    // Let's clear them after snapshotting for now, assuming client side handles persistence or they are just flashes.
    // Wait, the client side HUD draws them. If we clear them, they disappear next frame.
    // So if they are just 1-frame flashes, that might be too fast.
    // However, existing HUD logic (Draw_Damage) doesn't have internal state/smoothing, it just draws what is in ps.damageIndicators.
    // So we need to manage the decay/lifetime in the SERVER/GAME side if we want them to fade out.
    //
    // Let's modify P_PlayerThink to decay indicators instead of clearing them here.
    // See player_think logic.
    //
    // But for snapshot, we just copy.

    return {
      frame,
      timeMs: frameLoop.time,
      state: {
        gravity: { ...gravity },
        origin: player ? { ...player.origin } : { ...origin },
        velocity: player ? { ...player.velocity } : { ...velocity },
        viewangles: player ? { ...(player.client?.v_angle ?? player.angles) } : { x:0, y:0, z:0 },
        level: { ...levelClock.current },
        entities: {
          activeCount: entities.activeCount,
          worldClassname: entities.world.classname,
        },
        packetEntities,
        pmFlags: player?.client?.pm_flags ?? 0,
        pmType: player?.client?.pm_type ?? 0,
        pm_time: player?.client?.pm_time ?? 0,
        waterlevel: player ? player.waterlevel : 0,
        watertype: player ? player.watertype : 0, // Populate watertype
        deltaAngles: { ...(player?.client?.delta_angles ?? ZERO_VEC3) },
        client: player?.client,
        health: player?.health ?? 0,
        armor: player?.client?.inventory.armor?.armorCount ?? 0,
        ammo: player?.client?.currentAmmoCount ?? 0,
        blend: calculateBlend(player, frameLoop.time),
        pickupIcon,
        damageAlpha: player?.client?.damage_alpha ?? 0,
        damageIndicators,

        stats: player ? populatePlayerStats(player, levelClock.current.timeSeconds) : [],
        kick_angles: player?.client?.ps?.kick_angles ?? ZERO_VEC3,
        // (the rerelease's view offset holds the weapon kick's origin)
        kick_origin: player?.client?.ps?.viewoffset ?? ZERO_VEC3,
        gunoffset: player?.client?.ps?.gunoffset ?? ZERO_VEC3,
        gunangles: player?.client?.ps?.gunangles ?? ZERO_VEC3,
        gunindex: 0,
        gun_frame: player?.client?.gun_frame ?? 0,
        rdflags: player?.client?.rdflags ?? 0,
        fov: player?.client?.fov ?? 90,
        renderfx: player?.renderfx ?? 0,

        // Populate new compatibility fields
        pm_type: player?.client?.pm_type ?? 0,
        pm_flags: player?.client?.pm_flags ?? 0
      },
    };
  };

  const resetState = (startTimeMs: number) => {
    frameLoop.reset(startTimeMs);
    levelClock.start(startTimeMs);
    origin = { ...ZERO_VEC3 };
    velocity = { ...ZERO_VEC3 };
    entities.beginFrame(startTimeMs / 1000);
    entities.runFrame();
  };

  // Initialize SpawnRegistry
  const spawnRegistry = new SpawnRegistry();

  // Initialize ScriptHookRegistry
  const hookRegistry = new ScriptHookRegistry();
    hookRegistries.set(entities, hookRegistry);

  /**
   * ClientThink (p_client.cpp): latch the buttons, run the player move from the client's pmove
   * state (gravity, jump, duck, step, slide, water, the view from the usercmd plus delta_angles),
   * take falling damage, touch what the move ran into, then fire from where the move ended.
   */
  const clientThink = (player: Entity, command: UserCommand) => {
    const client = player.client;
    latchButtons(player, command.buttons ?? 0);
    if (!client) return;

    // in intermission the player is frozen, and can leave once five seconds have passed
    const level = entities.level as IntermissionLevel;
    if (level.intermissiontime) {
      client.pm_type = PmType.Freeze;
      if (level.changemap && entities.timeSeconds > level.intermissiontime + 5 && (command.buttons ?? 0) & PlayerButton.Any)
        level.exitintermission = true;
      player.viewheight = 22;
      player.movetype = MoveType.Noclip;
      return;
    }

    // A box bigger than the marine's is only taken where it fits: a player who starts or is put
    // somewhere too tight for theirs moves with the marine's until there is room.
    const fittingHull = (e: Entity): PlayerHull | undefined => {
      const hull = e.client?.hull;
      if (!hull || (hull.half <= 16 && hull.height <= 56)) return hull;
      const min = { x: -hull.half, y: -hull.half, z: -24 };
      const max = { x: hull.half, y: hull.half, z: hull.height - 24 };
      return trace(e.origin, min, max, e.origin, e, MASK_PLAYERSOLID).startsolid ? undefined : hull;
    };

    // set up for pmove
    if (player.movetype === MoveType.Noclip) client.pm_type = PmType.NoClip;
    else if (player.modelindex !== MODELINDEX_PLAYER) client.pm_type = PmType.Gib;
    else if (player.deadflag) client.pm_type = PmType.Dead;
    else client.pm_type = PmType.Normal;

    // PGM trigger_gravity support
    const pmGravity = Math.trunc(-gravity.z * (player.gravity || 1));
    const delta = client.delta_angles ?? ZERO_VEC3;
    const pmoveKey = JSON.stringify([player.origin, player.velocity, client.pm_type, client.pm_flags, client.pm_time, pmGravity, delta, player.viewheight]);
    const state: PmoveState = {
      pmType: client.pm_type,
      pmFlags: client.pm_flags ?? 0,
      pmTime: client.pm_time ?? 0,
      origin: player.origin,
      velocity: player.velocity,
      angles: player.angles,
      viewAngles: command.angles,
      viewHeight: player.viewheight,
      waterlevel: player.waterlevel,
      watertype: player.watertype,
      cmd: {
        forwardmove: command.forwardmove,
        sidemove: command.sidemove,
        upmove: command.upmove,
        buttons: command.buttons,
        angles: command.angles,
        msec: command.msec,
      },
      delta_angles: delta,
      gravity: pmGravity,
      mins: player.mins,
      maxs: player.maxs,
      hull: fittingHull(player),
      // the state was changed since the last move (a spawn, a push, a teleport)
      snapInitial: client.old_pmove !== pmoveKey,
    };

    // perform a pmove
    const pmoveImports: PmoveImports = {
      // p_move.cpp passes its own mask for the ladder probe and the water checks.
      trace: (start, end, mins, maxs, mask) => {
        const result = trace(start, mins ?? player.mins, maxs ?? player.maxs, end, player, mask ?? MASK_PLAYERSOLID);
        return {
          fraction: result.fraction,
          endpos: result.endpos,
          allsolid: result.allsolid,
          startsolid: result.startsolid,
          planeNormal: result.plane?.normal,
          contents: result.contents,
          surfaceFlags: result.surfaceFlags,
          ent: result.ent ?? undefined,
        };
      },
      pointcontents: (point) => pointcontents(point),
    };
    // 3.21: the exact port of pmove.c, from the pmove_state_t the C would hold (see player/pmove321.ts)
    const classic = entities.ruleset === 'v321';
    const next = classic ? classicPmove(state, pmoveImports, entities.world, !!player.groundentity) : runPmove(state, pmoveImports);

    if (!classic) P_FallingDamage(player, next.impactDelta ?? 0, next.waterlevel, !!(next.pmFlags & PmFlag.OnLadder), entities, next.origin);
    if (!classic && client.landmark_free_fall && (next.onGround || next.groundEntity)) {
      client.landmark_free_fall = false;
      client.landmark_noise_time = Math.round((entities.timeSeconds + 0.1) * 1000) / 1000;
    }

    // [Paril-KEX] save old position for G_TouchProjectiles
    const oldOrigin = { ...player.origin };
    player.origin = next.origin;
    player.velocity = next.velocity;

    // [Paril-KEX] stepping onto or off a ladder restarts the step distance, and getting on sounds at once
    // (p_client.cpp ClientThink; rerelease only, and before pm_flags takes the new value)
    const onLadder = !!(next.pmFlags & PmFlag.OnLadder);
    if (!classic && onLadder !== !!(client.pm_flags & PmFlag.OnLadder)) {
      client.last_ladder_pos = { ...player.origin };
      const nowMs = Math.round(entities.timeSeconds * 1000);
      if (onLadder && !entities.deathmatch && Math.round((client.last_ladder_sound ?? 0) * 1000) < nowMs) {
        player.event = EV_LADDER_STEP;
        client.last_ladder_sound = (nowMs + LADDER_SOUND_TIME_MS) / 1000;
      }
    }

    // save results of pmove
    client.pm_flags = next.pmFlags;
    client.pm_type = next.pmType;
    client.pm_time = next.pmTime ?? 0;
    player.mins = next.mins;
    player.maxs = next.maxs;
    client.cmd_angles = { ...command.angles };

    if (entities.ruleset === 'v321') {
      // Preserve explicit 0 in recordings/oracle; default omitted live-client lightlevel to lit (128).
      player.light_level = command.lightlevel ?? 128;
    }

    if (next.jumpSound && !(next.pmFlags & PmFlag.OnLadder)) {
      entities.sound(player, 2, '*jump1.wav', 1, 1, 0); // CHAN_VOICE
      // 3.21 p_client.c:1655: jumping emits PNOISE_SELF so nearby monsters hear the player.
      if (entities.ruleset === 'v321') PlayerNoise(player, player.origin, PNOISE_SELF, entities);
    }

    player.viewheight = Math.trunc(next.viewHeight);
    player.waterlevel = next.waterlevel;
    player.watertype = next.watertype;
    player.groundentity = (next.groundEntity as Entity | undefined) ?? null;
    if (player.groundentity) player.groundentity_linkcount = player.groundentity.linkcount;

    const ps = viewState(client);
    if (player.deadflag) {
      ps.viewangles = { x: -15, y: client.killer_yaw ?? 0, z: 40 };
    } else {
      client.v_angle = { ...next.viewAngles };
      ps.viewangles = { ...next.viewAngles };
    }
    client.old_pmove = JSON.stringify([player.origin, player.velocity, client.pm_type, client.pm_flags, client.pm_time, pmGravity, delta, player.viewheight]);

    // Through the entity system, so its fallback grid moves with the player too.
    entities.linkentity(player);

    // PGM trigger_gravity support
    player.gravity = 1;

    if (player.movetype !== MoveType.Noclip) {
      entities.touchTriggers(player);
      G_TouchProjectiles(player, oldOrigin, entities);
    }

    // touch other objects
    for (const tr of next.touch ?? []) {
      const other = tr.ent as Entity | undefined;
      if (other && other.touch) other.touch(other, player, null, null, true);
    }

    // fire weapon from final position if needed
    fireFromUsercmd(player, entities);
    if (entities.smartMonsters) dropScent(player, entities);
  };
  entities.beginClientFrame = (ent) => weaponBeginServerFrame(ent, entities);
  // respawn: in single player, restart the entire server (the engine loads the last save)
  entities.respawnClient = (ent) => {
    if (deathmatch || entities.coop) {
      // respawn: the body stays behind, and the player arrives with a teleport's flash and pause
      if (entities.ruleset !== 'v321') copyToBodyQue(ent, entities);
      gameExports.respawn(ent);
      if (entities.ruleset !== 'v321') postRespawn(ent, entities);
    }
    else serverCommand('menu_loadgame\n');
  };

  const gameExports: GameExports = {
    // CustomEntityRegistration implementation
    registerEntitySpawn(classname: string, spawnFunc: (entity: Entity) => void): void {
      spawnRegistry.register(classname, (entity, context) => {
          spawnFunc(entity);
      });
    },

    unregisterEntitySpawn(classname: string): void {
      spawnRegistry.unregister(classname);
    },

    getCustomEntities(): string[] {
      return Array.from(spawnRegistry.keys());
    },

    // Script hook registration
    registerHooks(hooks: ScriptHooks): () => void {
      return hookRegistry.register(hooks);
    },
    hooks: hookRegistry,

    init(startTimeMs: number) {
      resetState(startTimeMs);
      return snapshot(0);
    },
    shutdown() {
      // Trigger onMapUnload hook
      hookRegistry.onMapUnload();
      if (options.plugins) {
        for (const plugin of options.plugins) {
          plugin.onShutdown?.(gameExports);
        }
      }
    },
    spawnWorld() {
      // Trigger onMapLoad hook
      // Using world message as map name if available
      const mapName = entities.world?.message || 'unknown';
      hookRegistry.onMapLoad(mapName);

      // In Q2, spawnWorld is called to load entities from map string.
      // Here it does player spawning too for the single player mode.
      // For multiplayer, we might just spawn world entities here.
      // For now, I'll keep the existing single-player logic but handle it gracefully if called.
      const playerStart = findPlayerStart(entities);
      // We don't necessarily want to spawn a player automatically in MP unless requested
      // But since this function is also used for SP bootstrap...

      // Let's defer player spawning to clientBegin in MP context
      // Or check if we are in deathmatch/server mode.
      // For now, preserving existing behavior for SP.
      if (!deathmatch) {
           // SP logic: clientBegin makes the player entity.
           this.clientBegin(createLocalPlayerClient());
      }
    },
    clientConnect(ent: Entity | null, userInfo: string): string | true {
        // Basic check
        return true;
    },
    clientBegin(client: PlayerClient): Entity {
       const player = entities.spawnClient();
       player.client = client;
       // ClientConnect's ClientUserinfoChanged: the name, skin, fov and hand
       ClientUserinfoChanged(player, (client.pers as { userinfo?: string } | undefined)?.userinfo ?? DEFAULT_USERINFO, entities);
       // InitClientPersistant: the compass in single player, the held weapon selected
       if (!deathmatch) client.inventory.items.add('item_compass');
       if (client.pers) client.pers.selected_item = itemOfWeapon(client.inventory.currentWeapon);
       // InitClientResp
       client.entertime = entities.timeSeconds;
       // [Paril-KEX] PutClientInServer from ClientBegin: one (1) free fall ticket, no fall noise until landed
       client.landmark_free_fall = true;
       // Initial spawn logic delegated to respawn (reusing code)
       this.respawn(player);

       player.die = createGame_die(entities);

       player.pain = createGame_pain(entities);

       player.think = createGame_think(entities);
       player.nextthink = entities.timeSeconds + 0.1;
       entities.scheduleThink(player, player.nextthink);

       // ClientBegin ends with the player's view built once.
       ClientEndServerFrame(player, entities);
       return player;
    },
    respawn(ent: Entity): void {
       if (!ent.client) return;

       // PutClientInServer: clear velocity, find a spawn point, then the entity and the view.
       ent.velocity = { x: 0, y: 0, z: 0 };
       const spawnPoint = SelectSpawnPoint(entities);
       // SelectSpawnPoint: a deathmatch spot is 9 units above its origin, a single-player one at it
       // (3.21's raises every spot by 9).
       const spawnOrigin = spawnPoint ? { ...spawnPoint.origin, z: spawnPoint.origin.z + (deathmatch || entities.ruleset === 'v321' ? 9 : 0) } : { x: 0, y: 0, z: 0 };
       const spawnAngles = spawnPoint ? { ...spawnPoint.angles } : { x: 0, y: 0, z: 0 };

       // clear everything but the persistant data (the port keeps the inventory on the client)
       const client = ent.client;
       client.ps = createPlayerViewState();
       client.kick = undefined;
       Object.assign(client, { showscores: false, menutime: 0, gunrate: 0 });
       client.bobtime = 0;
       client.fall_time = 0;
       client.fall_value = 0;
       client.v_dmg_time = 0;
       client.slow_view_angles = [0, 0, 0];
       client.anim_duck = false;
       client.anim_run = false;
       client.old_pmove = undefined;
       client.oldviewangles = { x: 0, y: 0, z: 0 };
       client.oldvelocity = { x: 0, y: 0, z: 0 };
       client.pm_flags = 0;
       client.pm_time = 0;
       client.pm_type = 0;
       client.cmd_angles ??= { x: 0, y: 0, z: 0 };
       // single player keeps none of client_respawn_t (PutClientInServer zeroes resp), so the time
       // the client entered reads as the level's start
       if (!deathmatch) client.entertime = 0;

       // clear entity values
       ent.groundentity = null;
       ent.takedamage = true;
       ent.movetype = MoveType.Walk;
       ent.viewheight = 22;
       ent.classname = 'player';
       ent.mass = 200;
       ent.solid = Solid.BoundingBox;
       ent.deadflag = 0; // Alive
       ent.air_finished = entities.timeSeconds + 12;
       ent.clipmask = MASK_PLAYERSOLID;
       ent.health = 100;
       // FetchClientEntData: the cap health pickups heal to (Pickup_Health refuses at or above it)
       ent.max_health = client.pers?.max_health || 100;
       ent.waterlevel = 0;
       ent.watertype = 0;
       // a corpse's knockback rules end with it
       ent.flags &= ~(EntityFlags.NoKnockback | EntityFlags.AliveKnockbackOnly | EntityFlags.NoDamageEffects);
       ent.svflags = (ent.svflags & ~ServerFlags.DeadMonster) | ServerFlags.Player;
       ent.mins = { x: -16, y: -16, z: -24 };
       ent.maxs = { x: 16, y: 16, z: 32 };
       // clear playerstate values: the fov is the userinfo's
       client.fov = userinfoFov((client.pers as { userinfo?: string } | undefined)?.userinfo ?? DEFAULT_USERINFO);

       // clear entity state values: the player model is the one the skin names
       ent.effects = 0;
       ent.modelindex = MODELINDEX_PLAYER;
       ent.modelindex2 = MODELINDEX_PLAYER; // custom gun model
       ent.frame = 0;

       // PutClientOnSpawnPoint
       ent.origin = { ...spawnOrigin, z: spawnOrigin.z + 1 }; // make sure off ground
       ent.old_origin = { ...ent.origin };
       // set the delta angle
       client.delta_angles = {
         x: spawnAngles.x - client.cmd_angles.x,
         y: spawnAngles.y - client.cmd_angles.y,
         z: spawnAngles.z - client.cmd_angles.z,
       };
       ent.angles = { ...spawnAngles, x: spawnAngles.x / 3 };
       client.ps.viewangles = { ...ent.angles };
       client.v_angle = { ...ent.angles };
       P_AssignClientSkinnum(ent);

       // Reset client state
       ent.client.damage_alpha = 0;
       ent.client.damage_blend = [0, 0, 0];
       ent.client.anim_priority = 0;
       ent.client.anim_end = 0;
       ent.client.anim_time = 0;
       ent.client.damage_indicators = []; // Clear indicators
       // PutClientInServer's ChangeWeapon: raise the held weapon from its first frame.
       ent.client.weaponstate = WeaponStateEnum.WEAPON_ACTIVATING;
       ent.client.gun_frame = 0;
       ent.client.weapon_think_time = 0;
       ent.client.weapon_fire_finished = 0;
       ent.client.weapon_fire_buffered = false;
       ent.client.weapon_thunk = false;
       ent.client.newWeapon = undefined;

       // Reset Inventory for Deathmatch (or initial spawn)
       if (deathmatch) {
           // In DM, reset inventory completely but give starting weapon
           ent.client.inventory = createPlayerInventory({
               weapons: [WeaponId.Blaster],
               currentWeapon: WeaponId.Blaster
           });
           // InitClientPersistant: the blaster selected. Preserve score
           if (ent.client.pers) ent.client.pers.selected_item = itemOfWeapon(WeaponId.Blaster);
       } else {
           // In SP, we might want to keep inventory if this was a level transition?
           // But if it's a respawn after death in SP (which is basically level restart usually),
           // we actually reset.
           // However, existing logic might rely on inventory being passed in clientBegin.
           // If we are calling respawn from clientBegin, the inventory is already set in ent.client.
           // If we are calling respawn from death, we should probably reset inventory or reload save?
           // For now, let's assume respawn resets inventory to defaults if it's a fresh spawn or DM.

           // TODO: SP Respawn usually loads last save game.
           // If we are here in SP, it might be the initial level start.
           // If it is initial start, clientBegin passed the inventory.
           // If it is death, we shouldn't be here in SP normally (we reload).
           // A co-op player who died put the weapon away (Think_Weapon): take back the one held
           // before, or the blaster, as the rerelease's coop respawn restores pers.weapon.
           const inv = ent.client.inventory;
           if (!inv.currentWeapon || !inv.ownedWeapons.has(inv.currentWeapon)) {
             const last = (ent.client.pers as { lastweapon?: WeaponId } | undefined)?.lastweapon;
             if (last !== undefined && inv.ownedWeapons.has(last)) {
               inv.currentWeapon = last;
             } else {
               inv.currentWeapon = WeaponId.Blaster;
               inv.ownedWeapons.add(WeaponId.Blaster);
             }
           }
       }

       // force the current weapon up (ChangeWeapon: the view model, frame 0, the body's pain3)
       ent.client.newWeapon = ent.client.inventory.currentWeapon ?? undefined;
       finishChangeWeapon(ent, entities);

       // Link
       entities.finalizeSpawn(ent);

       // a player who comes back during an intermission goes straight to its view (respawn)
       if ((entities.level as IntermissionLevel).intermissiontime) MoveClientToIntermission(ent, entities);

       // PutClientInServer's KillBox: whoever stands where the player spawns is telefragged
       entities.killBox(ent, true, DamageMod.TELEFRAG_SPAWN);

       // PutClientInServer (rerelease/p_client.cpp:2288-2293): ensure the player has the nuke key on rboss in SP/coop.
       if (!deathmatch && entities.ruleset !== 'v321' && entities.level.mapname?.toLowerCase() === 'rboss') {
           client.inventory.keys.add(KeyId.Nuke);
       }

       // Update global state for SP compatibility
       origin = { ...ent.origin };

       // Hook: onPlayerSpawn
       hookRegistry.onPlayerSpawn(ent);
    },
    clientDisconnect(ent: Entity): void {
        if (!ent || !ent.inUse) return;
        // ClientDisconnect: the client's edict is unlinked and left out of use, never freed.
        entities.unlink(ent);
        ent.modelindex = 0;
        ent.solid = Solid.Not;
        ent.inUse = false;
        ent.classname = 'disconnected';
    },
    clientThink(ent: Entity, cmd: UserCommand) {
        clientThink(ent, cmd);
    },
    clientCommand(ent: Entity, args: readonly string[]) {
        ClientCommand(ent, args, entities);
    },
    prepFrame() {
      entities.forEachEntity((ent) => {
        ent.event = 0;
        const stats = (ent.client?.ps as { stats?: number[] } | undefined)?.stats;
        if (stats) stats[STAT_HIT_MARKER] = 0;
      });
    },
    frame(step: FixedStepContext, command?: UserCommand) {
      const context = frameLoop.advance(step);
      // Note: In MP, we should iterate all players. For SP compatibility we find 'player'.
      const player = entities.find((e) => e.classname === 'player');
      if (command && player) {
        // ... SP movement logic ...
        // In MP, this logic moves to SV_ClientThink or similar.
        // If 'command' is passed, we apply it to 'player' (SP style).
        clientThink(player, command);
      }
      return snapshot(context.frame);
    },
    entities,
    sound(entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void {
      entities.sound(entity, channel, sound, volume, attenuation, timeofs);
    },
    soundIndex(sound: string): number {
        return entities.soundIndex(sound);
    },
    centerprintf(entity: Entity, message: string): void {
      engine.centerprintf?.(entity, message);
    },
    trace,
    deathmatch,
    skill,
    rogue,
    xatrix,
    coop,
    friendlyFire,
    multicast(origin: Vec3, type: MulticastType, event: ServerCommand, ...args: any[]): void {
      multicast(origin, type, event, ...args);
    },
    unicast(ent: Entity, reliable: boolean, event: ServerCommand, ...args: any[]): void {
      unicast(ent, reliable, event, ...args);
    },
    configstring(index: number, value: string): void {
      configstring(index, value);
    },
    serverCommand(cmd: string): void {
      serverCommand(cmd);
    },
    setLagCompensation(active: boolean, client?: Entity, lagMs?: number) {
        if (engine.setLagCompensation) {
            engine.setLagCompensation(active, client, lagMs);
        }
    },
    get time() {
      return levelClock.current.timeSeconds;
    },
    random: rng,
    createSave(mapName: string, difficulty: number, playtimeSeconds: number, options?: { checksum?: boolean }): GameSaveFile {
      const player = entities.find((e) => e.classname === 'player');
      return createSaveFile({
        map: mapName,
        difficulty,
        playtimeSeconds,
        checksum: options?.checksum,
        levelState: levelClock.snapshot(),
        entitySystem: entities,
        rngState: rng.getState(),
        player: player?.client?.inventory,
        gameState: {
          origin: { ...origin },
          velocity: { ...velocity },
        }
      });
    },
    loadSave(save: GameSaveFile): void {
      const player = entities.find((e) => e.classname === 'player');
      applySaveFile(save, {
        levelClock,
        entitySystem: entities,
        rng,
        player: player?.client?.inventory
      });
      // After load, sync engine state
      if (save.gameState && save.gameState.origin) {
        origin = { ...(save.gameState.origin as Vec3) };
      } else {
        origin = player ? { ...player.origin } : { ...ZERO_VEC3 };
      }

      if (save.gameState && save.gameState.velocity) {
        velocity = { ...(save.gameState.velocity as Vec3) };
      } else {
        velocity = player ? { ...player.velocity } : { ...ZERO_VEC3 };
      }
      frameLoop.reset(save.level.timeSeconds * 1000);
    },
    serialize(): SerializedGameState {
      return createSerializedGameState({
        entitySystem: entities,
        levelClock,
        random: rng
      });
    },
    loadState(state: SerializedGameState): void {
      applySerializedGameState(state, {
        entitySystem: entities,
        levelClock,
        random: rng
      });
      // Sync engine state
      const player = entities.find(e => e.classname === 'player');
      if (player) {
         origin = { ...player.origin };
         velocity = { ...player.velocity };
      } else {
         origin = { ...ZERO_VEC3 };
         velocity = { ...ZERO_VEC3 };
      }
      frameLoop.reset(state.time * 1000);
    },
    setGodMode(enabled: boolean): void {
      const player = entities.find(e => e.classname === 'player');
      if (player) {
        if (enabled) {
          player.flags |= EntityFlags.GodMode;
        } else {
          player.flags &= ~EntityFlags.GodMode;
        }
      }
    },
    setNoclip(enabled: boolean): void {
      const player = entities.find(e => e.classname === 'player');
      if (player) {
        if (enabled) {
          player.movetype = MoveType.Noclip;
        } else {
          player.movetype = MoveType.Walk;
        }
      }
    },
    setNotarget(enabled: boolean): void {
      const player = entities.find(e => e.classname === 'player');
      if (player) {
        if (enabled) {
          player.flags |= EntityFlags.NoTarget;
        } else {
          player.flags &= ~EntityFlags.NoTarget;
        }
      }
    },
    giveItem(itemClassname: string): void {
      const player = entities.find(e => e.classname === 'player');
      if (player) {
        giveItem(player, itemClassname);
      }
    },
    damage(amount: number): void {
      const player = entities.find(e => e.classname === 'player');
      if (player) {
        // Apply damage to player.
        // We act as if the world (null attacker) damaged the player.
        T_Damage(player as unknown as Damageable, null, null, ZERO_VEC3, player.origin, ZERO_VEC3, amount, 0, DamageFlags.NONE, DamageMod.UNKNOWN, levelClock.current.timeSeconds, undefined, { hooks: hookRegistry });
      }
    },
    teleport(origin: Vec3): void {
      const player = entities.find(e => e.classname === 'player');
      if (player) {
         entities.unlink(player);
         player.origin = { ...origin };
         player.velocity = { ...ZERO_VEC3 };
         entities.link(player);
         // Sync engine origin if strictly single player focused with global var
         // origin = { ...player.origin };
         // velocity = { ...player.velocity };
      }
    },
    setSpectator(playernum: number, spectating: boolean): void {
      // Find player entity. For now, assuming single player or looking up by playernum if we track it.
      // Since we don't have an explicit playernum map in this context, we'll try to find by index
      // or just grab the 'player' for SP compat.
      // In a real MP scenario, we would look up by `entities.get(playernum + 1)`.
      // Let's try that, falling back to finding the first player.
      let player = entities.getByIndex(playernum + 1);
      if (!player || player.classname !== 'player') {
          player = entities.find(e => e.classname === 'player');
      }

      if (player && player.client) {
          if (spectating) {
              player.movetype = MoveType.Noclip;
              player.solid = Solid.Not;
              player.client.pm_type = PmType.Spectator;
              player.modelindex = 0;
          } else {
              player.movetype = MoveType.Walk;
              player.solid = Solid.BoundingBox;
              player.client.pm_type = PmType.Normal;
              // PutClientOnSpawnPoint: a living player draws its skin through MODELINDEX_PLAYER
              // (255), which ClientThink also reads to tell a player from a gibbed head.
              player.modelindex = MODELINDEX_PLAYER;
              player.modelindex2 = MODELINDEX_PLAYER;
          }
      }
    },
    onModInit: undefined,
    onModShutdown: undefined
  };

  // Register default spawns synchronously now that gameExports is defined
  registerDefaultSpawns(spawnRegistry, gameExports);

  entities.setSpawnRegistry(spawnRegistry);

  // Patch the circular reference
  (entities as any)._game = gameExports;

  // Apply any configured mod plugins after default spawns so plugins can add or override classnames
  if (options.plugins) {
    for (const plugin of options.plugins) {
      applyGameModPlugin(plugin, spawnRegistry, gameExports);
    }
  }

  return gameExports;
}

// Callbacks entities hold, named so a save can restore them.
const createGame_pain = bound('index:createGame_pain', (entities: EntitySystem): PainCallback => (self, other, kick, damage) => {
           player_pain(self, other, kick, damage, entities.timeSeconds, entities);
       });
const createGame_think = bound('index:createGame_think', (entities: EntitySystem): NonNullable<Entity['think']> => (self) => {
           player_think(self, entities);
       });

const hookRegistries = new WeakMap<EntitySystem, ScriptHookRegistry>();
const createGame_die = bound('index:playerDie', (sys: EntitySystem): NonNullable<Entity['die']> => (self, inflictor, attacker, damage, point, mod) => {
  // Hook: onPlayerDeath
  hookRegistries.get(sys)?.onPlayerDeath(self, inflictor, attacker, damage);
  player_die(self, inflictor, attacker, damage, point, mod, sys);
});
