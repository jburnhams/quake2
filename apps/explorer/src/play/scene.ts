// What /play hands the renderer each frame, with no GPU calls: the view, the models (monsters,
// items, gibs, the weapon in the player's hands), the brush models (doors, lifts), the dynamic
// lights, the light styles' patterns and the particles the effects spawned. session.ts draws it;
// the game fuzzer (oracle/tests/scene.ts) builds the same frame headless and holds it to the
// refdef id's client (the OriginalClient port, gated against the C) builds from the same game.
import {
  DynamicLightManager,
  FrameLerpTracker,
  brushModelsFromEntities,
  modelEntitiesFromEntities,
  viewWeaponEntity,
  type BrushModelInstance,
  type DLight,
  type EngineImports,
  type EntityState,
  type Md2Model,
  type RenderableEntity,
  type SceneEntitySource,
} from '@quake2ts/engine';
import { ClientEffectSystem, processEntityEffects } from '@quake2ts/client';
import type { LocalHost } from '@quake2ts/server';
import { ConfigStringIndex, MAX_LIGHTSTYLES } from '@quake2ts/shared';
import type { EffectAudio } from './audio';

type Vec = { x: number; y: number; z: number };

/** The particle system the effects spawn into (the renderer's, or a test's own). */
export interface SceneParticles {
  readonly rng: unknown;
  spawn(options: unknown): unknown;
}

/** One frame of /play, as the renderer gets it. */
export interface SceneFrame {
  /** The eye and view angles, the field of view, and the screen blend (none: /play draws no blend). */
  readonly view: { origin: Vec; angles: Vec; fov: number; blend: readonly [number, number, number, number] };
  /** MD2 models, the view weapon last (isViewModel). */
  readonly entities: RenderableEntity[];
  readonly brushModels: BrushModelInstance[];
  readonly dlights: DLight[];
  /** Each light style's pattern (CS_LIGHTS), null where the game set none. */
  readonly lightStyles: readonly (string | null)[];
  /** The clock the renderer animates with (light styles, spinning items), in seconds. */
  readonly timeSeconds: number;
  /** Impacts and explosions the game sent since the last frame. */
  readonly impacts: { type: number; pos: Vec }[];
}

export interface PlaySceneOptions {
  readonly particles: SceneParticles;
  /** Where the effects' sounds go (GameAudio.effects); left out, they make none. */
  readonly audio?: EffectAudio;
}

export class PlayScene {
  /** MD2s loaded so far by name, and every model name already asked for. */
  readonly models = new Map<string, Md2Model>();
  private readonly requested = new Set<string>();
  /** Blends each model from its last frame to its current one over the 100 ms animation step. */
  private readonly frameLerp = new FrameLerpTracker();
  /** Muzzle flashes, impacts and explosions, read as the client reads svc_muzzleflash and svc_temp_entity. */
  readonly dlights = new DynamicLightManager();
  private readonly effects: ClientEffectSystem;

  constructor(
    private readonly host: LocalHost,
    options: PlaySceneOptions,
  ) {
    // The effects read the entity that fired (its origin and angles), spawn into the particles and
    // play their sounds (a weapon's report, a ricochet) through the game's mixer.
    const engine = { renderer: { particleSystem: options.particles }, audio: options.audio } as unknown as EngineImports;
    this.effects = new ClientEffectSystem(this.dlights, engine, {
      getEntity: (n) => host.map.game.entities.getByIndex(n) as unknown as EntityState | undefined,
      getPlayerNum: () => (host.player?.index ?? 1) - 1,
    });
  }

  /** The MD2 names the game has named since the last call (CS_MODELS grows as it precaches), for the caller to load into `models`. */
  newModels(): string[] {
    const names: string[] = [];
    for (let i = 1; ; i++) {
      const name = this.host.modelName(i);
      if (name === undefined) break;
      if (!this.requested.has(name) && name.endsWith('.md2')) names.push(name);
    }
    for (const name of names) this.requested.add(name);
    return names;
  }

  /**
   * The frame at `timeSeconds` (the renderer's clock), `deltaTime` after the last; `nowMs` is game
   * time between game frames, for the animation blend. `look` is the view when the player has none.
   */
  build(timeSeconds: number, deltaTime: number, nowMs: number, look: { pitch: number; yaw: number }): SceneFrame {
    const host = this.host;
    const player = host.player;
    const origin = player ? { x: player.origin.x, y: player.origin.y, z: player.origin.z + (player.viewheight || 22) } : { x: 0, y: 0, z: 0 };
    const v = player?.client?.v_angle ?? { x: look.pitch, y: look.yaw, z: 0 };
    const angles = { x: v.x, y: v.y, z: v.z };

    const gameSeconds = host.timeSeconds;
    const impacts: SceneFrame['impacts'] = [];
    for (const effect of host.takeEffects()) {
      if (effect.kind === 'muzzleflash') this.effects.onMuzzleFlash(effect.entity, effect.weapon, gameSeconds);
      else {
        this.effects.onTempEntity(effect.type, effect.pos, gameSeconds, effect.dir, effect.pos2);
        impacts.push({ type: effect.type, pos: { ...effect.pos } });
      }
    }
    this.dlights.update(gameSeconds, deltaTime);

    const entities: SceneEntitySource[] = [];
    const entityLights: DLight[] = [];
    let viewer: SceneEntitySource | undefined;
    host.map.game.entities.forEachEntity((entity) => {
      const source: SceneEntitySource = {
        modelindex: entity.modelindex,
        origin: entity.origin,
        angles: entity.angles,
        svflags: entity.svflags,
        inUse: entity.inUse,
        frame: entity.frame,
        skin: entity.skin,
        effects: entity.effects,
        ...(entity.modelindex ? this.frameLerp.sample(entity.index, entity.modelindex, entity.frame ?? 0, nowMs) : {}),
      };
      if (entity === player) viewer = source;
      entities.push(source);
      // CL_AddPacketEntities: a blaster bolt, rocket or grenade carries its own light.
      if (entity.inUse && entity.effects) {
        processEntityEffects({ effects: entity.effects, renderfx: entity.renderfx ?? 0, origin: entity.origin }, entityLights, gameSeconds);
      }
    });
    const modelName = (i: number) => host.modelName(i);
    const drawn: RenderableEntity[] = modelEntitiesFromEntities(entities, modelName, { models: this.models, timeSeconds, viewer });
    const gunindex = player?.client?.gunindex ?? 0;
    const gunFrame = player?.client?.gun_frame ?? 0;
    const gunBlend = gunindex ? this.frameLerp.sample(-1, gunindex, gunFrame, nowMs) : undefined;
    this.frameLerp.endFrame();
    const weapon = player && gunindex
      ? viewWeaponEntity({ ...gunBlend, origin, angles, model: host.modelName(gunindex), frame: gunFrame, models: this.models })
      : undefined;
    if (weapon) drawn.push(weapon);

    const lightStyles: (string | null)[] = [];
    for (let i = 0; i < MAX_LIGHTSTYLES; i++) lightStyles.push(host.configstring(ConfigStringIndex.Lights + i) ?? null);

    return {
      view: { origin, angles, fov: 90, blend: [0, 0, 0, 0] },
      entities: drawn,
      brushModels: brushModelsFromEntities(entities, modelName),
      dlights: [...this.dlights.getActiveLights(), ...entityLights],
      lightStyles,
      timeSeconds,
      impacts,
    };
  }
}
