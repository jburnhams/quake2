// What /play hands the renderer each frame, with no GPU calls: the view, the models (monsters,
// items, gibs, explosions, the weapon in the player's hands), the brush models (doors, lifts), the
// dynamic lights, the light styles' patterns, the particles and the sounds the effects start.
// session.ts draws it; the game fuzzer (oracle/tests/scene.ts) builds the same frame headless and
// holds it to the refdef id's client (the OriginalClient port, gated against the C) builds from the
// same game.
//
// The effects are id's own: `ClientEffects`, the port of client/cl_fx.c and cl_tent.c that the demo
// lockstep holds to id's client particle for particle. What a client parses from the server (temp
// entities, muzzle flashes, entity events) goes in as LocalHost hands it over, and each frame the
// effects add what CL_AddEntities adds: trails and lights for entities with effects, the explosion
// models, the particles and the dynamic lights.
import {
  FrameLerpTracker,
  RF,
  aliasModelTransform,
  animatedFrame,
  brushModelsFromEntities,
  frameBlend,
  modelEntitiesFromEntities,
  spriteEntitiesFromEntities,
  spriteFrame,
  viewWeaponEntity,
  type BrushModelInstance,
  type DLight,
  type Md2Model,
  type Md3Model,
  type RenderableEntity,
  type SceneEntitySource,
  type SceneSprite,
  type SoftEntityInput,
  type SpriteModel,
} from '@quake2ts/engine';
import { ClientEffects, Rand, originalTables, type FxEntity, type FxHost, type RefEntity, type TempEntityMessage } from '@quake2ts/client';
import type { LocalHost } from '@quake2ts/server';
import { ConfigStringIndex, MAX_LIGHTSTYLES, Original, type PlayerHull } from '@quake2ts/shared';
import { viewBlend } from '@quake2ts/game';
import type { EffectAudio } from './audio';
import { FramePvs } from './pvs';
import { BodyOwners } from './bodies';

type Vec = { x: number; y: number; z: number };
type V3 = [number, number, number];
type Xyz = { x: number; y: number; z: number };
/** The rerelease's player_state_t view fields the game fills in ClientEndServerFrame. */
type ViewState = { viewoffset?: Xyz; viewangles?: Xyz; kick_angles?: Xyz; gunoffset?: Xyz; gunangles?: Xyz; screen_blend?: number[]; damage_blend?: number[] };
const ZERO: Xyz = { x: 0, y: 0, z: 0 };
const add = (a: Xyz, b: Xyz | undefined): Xyz => (b ? { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z } : a);
type EntityState = FxEntity['current'];
type RenderableMd2 = Extract<RenderableEntity, { type: 'md2' }>;

const PLAYER_MODEL = 'players/male/tris.md2';
/** The animals in beasts.pak that have player models. */
export const BEAST_BODIES: readonly string[] = ['cow', 'wolf', 'raptor', 'deer', 'bull'];
/** KayKit's adventurers in people.pak: what the other players look like where the game has no marine. */
export const PEOPLE_BODIES: readonly string[] = ['knight', 'barbarian', 'mage', 'rogue', 'hooded'];
/** The bodies to draw: those asked for, else the people if the files hold them and no player model. */
export async function chooseBodies(asked: readonly string[] | undefined, files: { readFile(path: string): Promise<unknown> }): Promise<readonly string[]> {
  if (asked?.length) return asked;
  const has = (path: string) => files.readFile(path).then(() => true, () => false);
  return !(await has(PLAYER_MODEL)) && (await has(bodyModel(PEOPLE_BODIES[0]!))) ? PEOPLE_BODIES : [];
}
/**
 * Each animal's box as a player: the marine's is 16 half-wide and 56 tall. Wider than 24 would not
 * get through the levels' narrower ways.
 */
export const BODY_HULLS: Readonly<Record<string, PlayerHull>> = {
  cow: { half: 24, height: 56 },
  wolf: { half: 16, height: 40 },
  raptor: { half: 20, height: 52 },
  deer: { half: 16, height: 56 },
  bull: { half: 24, height: 56 },
};
/** `?body=cow,knight`: the models the other players are drawn as, unknown names left out. */
export const parseBodies = (text: string): string[] => text.split(',').filter((b) => BEAST_BODIES.includes(b) || PEOPLE_BODIES.includes(b));
const bodyModel = (body: string) => `players/${body}/tris.md2`;

/** One particle as CL_AddParticles hands it to the renderer: where, its palette index and alpha. */
export interface SceneParticle {
  readonly origin: V3;
  readonly color: number;
  readonly alpha: number;
}

/** A beam as CL_AddPacketEntities and CL_AddLasers give it to the renderer. */
export interface SceneBeam {
  readonly start: V3;
  readonly end: V3;
  readonly diameter: number;
  /** A palette index. */
  readonly color: number;
  readonly alpha: number;
}

/** One frame of /play, as the renderer gets it. */
export interface SceneFrame {
  /** The eye and view angles, the field of view, and the screen blend (none: /play draws no blend). */
  readonly view: { origin: Vec; angles: Vec; fov: number; blend: readonly [number, number, number, number] };
  /** MD2 models: the entities', then the effects' (explosions, smoke; no `id`), the view weapon last (isViewModel). */
  readonly entities: RenderableEntity[];
  /** Unified entity list for the ref_soft software renderer (brush models, MD2s, sprites, beams, view weapon). */
  readonly softEntities: SoftEntityInput[];
  readonly brushModels: BrushModelInstance[];
  readonly dlights: DLight[];
  /** The effects' particles (palette indices: pics/colormap.pcx turns them into colours). */
  readonly particles: SceneParticle[];
  /** Lasers (R_DrawBeam): from origin to oldorigin, `diameter` across, a palette colour at an alpha. */
  readonly beams: SceneBeam[];
  /** Sprites (R_DrawSpriteModel): the entities' (the BFG ball) and the effects' (its explosions). */
  readonly sprites: SceneSprite[];
  /** Each light style's pattern (CS_LIGHTS), null where the game set none. */
  readonly lightStyles: readonly (string | null)[];
  /** The clock the renderer animates with (light styles, spinning items), in seconds. */
  readonly timeSeconds: number;
  /** Impacts and explosions the game sent since the last frame. */
  readonly impacts: { type: number; pos: Vec; dir?: Vec }[];
}

export interface PlaySceneOptions {
  readonly bodies?: readonly string[];
  /** Where the effects' sounds go (GameAudio.effects); left out, they make none. */
  readonly audio?: EffectAudio;
  /** Seeds the effects' random numbers (rand(), as id's client draws them). */
  readonly seed?: number;
}

const v3 = (v: Vec): V3 => [v.x, v.y, v.z];

/** svc_temp_entity as CL_ParseTEnt reads it, from the temp entity LocalHost handed over. */
export function tempEntityMessage(effect: { type: number; pos: Vec; pos2?: Vec; dir?: Vec; cnt?: number; color?: number; ent?: number }): TempEntityMessage {
  const zero = { x: 0, y: 0, z: 0 };
  return {
    type: effect.type,
    pos: v3(effect.pos),
    // TE_BLUEHYPERBLASTER's second vector is a point for CL_ParseTEnt (protocol 32 on), a direction for LocalHost
    pos2: v3(effect.pos2 ?? (effect.type === BLUEHYPERBLASTER ? effect.dir : undefined) ?? zero),
    dir: v3(effect.dir ?? zero),
    cnt: effect.cnt,
    color: effect.color,
    ent: effect.ent,
  };
}
const vec = (v: readonly number[]): Vec => ({ x: v[0]!, y: v[1]!, z: v[2]! });

/** Past every configstring's model index: BODY + a client number is that player drawn as an animal. */
const BODY = 0x10000;
const SVF_NOCLIENT = 1;
const RF_TRANSLUCENT = 32;
const RF_BEAM = 128;
const EF_ROTATE = 1;
const EF_BFG = 0x80;
const EF_TELEPORTER = 0x00020000;
const EF_PLASMA = 0x01000000;
const EF_SPHERETRANS = 0x10000000;
const EF_TRACKERTRAIL = 0x80000000;
const EV_OTHER_TELEPORT = 7;
const MAX_PARTICLES = 4096;
const BLUEHYPERBLASTER = 27;

export class PlayScene {
  /** MD2s loaded so far by name, and every model name already asked for. */
  readonly models = new Map<string, Md2Model>();
  /** Optional HD MD3 overrides keyed by the original `.md2` path they replace. */
  readonly md3Models = new Map<string, Md3Model>();
  /** Per-MD3 surface-name -> resolved skin path map, keyed by original `.md2` path. */
  readonly md3Skins = new Map<string, ReadonlyMap<string, string>>();
  /** Sprites (`.sp2`) loaded so far by name. */
  readonly sprites = new Map<string, SpriteModel>();
  private readonly requested = new Set<string>();
  /** Blends each model from its last frame to its current one over the 100 ms animation step. */
  private readonly frameLerp = new FrameLerpTracker();
  /** id's client effects (cl_fx.c, cl_tent.c). */
  readonly fx: ClientEffects;
  /** The models the effects draw (CL_RegisterTEntModels), for `newModels`. */
  private readonly fxModels: string[] = [];
  /** The rand() that picks each laser's colour in a frame (the client's own, apart from the effects'). */
  private readonly beamRand = new Rand(2);
  /** centity_t for each entity: its trail state and where its trail last reached. */
  private readonly centities = new Map<number, FxEntity & { seen: number }>();
  private builds = 0;
  private lastServerTime = -1;
  /** The client frame being built: cl.time, cls.frametime, the eye, and what the effects add. */
  private now = 0;
  private frametime = 0;
  private eye: V3 = [0, 0, 0];
  /** cl.v_forward, v_right, v_up and the gun offset, for the heat beam. */
  private viewAxes?: { forward: V3; right: V3; up: V3; gunoffset: V3; gunlerp: V3 };
  private added: { models: RefEntity[]; lights: DLight[]; particles: SceneParticle[] } = { models: [], lights: [], particles: [] };
  private readonly audio?: EffectAudio;
  /** The animals the other players are drawn as (BEAST_BODIES); none leaves them the marine. */
  private readonly bodies: readonly string[];

  private readonly owners: BodyOwners;

  constructor(
    private readonly host: LocalHost,
    options: PlaySceneOptions = {},
  ) {
    this.audio = options.audio;
    this.owners = new BodyOwners(() => host.map.game.entities.clientSlots);
    this.bodies = options.bodies ?? [];
    const scene = this;
    const fxHost: FxHost = {
      get time() { return scene.now; },
      get frametime() { return scene.frametime; },
      get servertime() { return host.timeSeconds * 1000; },
      // /play draws each entity where the game last left it
      lerpfrac: 1,
      get playernum() { return (host.player?.index ?? 1) - 1; },
      get vieworg() { return scene.eye; },
      get view() { return scene.viewAxes; },
      footsteps: true,
      entity: (n) => this.centity(n),
      addEntity: (e) => void this.added.models.push({ ...e, origin: [...e.origin], oldorigin: [...e.oldorigin], angles: [...e.angles] }),
      addLight: (org, intensity, r, g, b) => void this.added.lights.push({ origin: vec(org), color: { x: r, y: g, z: b }, intensity, die: Infinity }),
      addParticle: (org, color, alpha) => {
        if (this.added.particles.length < MAX_PARTICLES) this.added.particles.push({ origin: [org[0], org[1], org[2]], color, alpha });
      },
      startSound: (origin, ent, channel, name, volume, attenuation, timeofs) => this.startSound(origin, ent, channel, name, volume, attenuation, timeofs),
    };
    this.fx = new ClientEffects(fxHost, new Rand(options.seed ?? 1));
    this.fx.registerModels((name) => {
      this.fxModels.push(name);
      return name;
    });
  }

  /**
   * A new map (`map`, a restart): game time starts again, so what the effects hold (particles,
   * explosions, lights, trails) and what the old map left queued are cleared, as CL_ClearState does.
   */
  reset(): void {
    this.fx.clear();
    this.owners.clear();
    this.centities.clear();
    this.lastServerTime = -1;
    this.host.takeEffects();
    this.host.takeEntityEvents();
  }

  /** The MD2 and sprite names the game (CS_MODELS grows as it precaches) and the effects have named since the last call, for the caller to load into `models` and `sprites`. */
  newModels(): string[] {
    const names: string[] = [];
    const want = (name: string) => {
      if (!this.requested.has(name) && (name.endsWith('.md2') || name.endsWith('.sp2')) && !names.includes(name)) names.push(name);
    };
    for (let i = 1; ; i++) {
      const name = this.host.modelName(i);
      if (name === undefined) break;
      want(name);
    }
    for (const name of this.fxModels) want(name);
    if (this.host.bots.length) {
      want(PLAYER_MODEL);
      for (const body of this.bodies) want(bodyModel(body));
    }
    for (const name of names) this.requested.add(name);
    return names;
  }

  /** S_StartSound from the effects: at a point (a temp entity's), or on an entity (a muzzle flash, a footstep). */
  private startSound(origin: V3 | null, ent: number, channel: number, name: string, volume: number, attenuation: number, timeofs: number): void {
    const audio = this.audio;
    if (!audio) return;
    const index = audio.soundindex(name);
    if (origin) audio.positioned_sound(vec(origin), index, volume, attenuation);
    else audio.sound(ent, channel, index, volume, attenuation, timeofs);
  }

  /** The game entity as entity_state_t. */
  private state(n: number): EntityState {
    const e = this.host.map.game.entities.getByIndex(n);
    const zero = { x: 0, y: 0, z: 0 };
    return {
      number: n,
      origin: v3(e?.origin ?? zero),
      angles: v3(e?.angles ?? zero),
      old_origin: v3(e?.old_origin ?? e?.origin ?? zero),
      modelindex: e?.modelindex ?? 0,
      modelindex2: e?.modelindex2 ?? 0,
      modelindex3: 0,
      modelindex4: 0,
      frame: e?.frame ?? 0,
      skinnum: e?.skin ?? 0,
      effects: (e?.effects ?? 0) >>> 0,
      renderfx: e?.renderfx ?? 0,
      solid: 0,
      sound: e?.sound ?? 0,
      event: e?.event ?? 0,
    };
  }

  /**
   * cl_entities[n], its state read from the game now. As CL_DeltaEntity does, an entity that was
   * not in the last frame (or changed model) starts its trail afresh from its old origin.
   */
  private centity(n: number): FxEntity {
    const current = this.state(n);
    let cent = this.centities.get(n);
    // CL_DeltaEntity's new-entity test: a model change, or a move of more than 512 on any axis
    // (a slot reused by another entity), also starts the trail afresh
    const far = (i: number) =>
      !!cent && Math.abs(Math.trunc(Math.fround(current.origin[i] - cent.current.origin[i]))) > 512;
    if (
      !cent ||
      cent.current.modelindex !== current.modelindex ||
      cent.current.modelindex2 !== current.modelindex2 ||
      far(0) ||
      far(1) ||
      far(2) ||
      cent.seen < this.builds - 1
    ) {
      cent = { current, trailcount: 1024, fly_stoptime: 0, lerp_origin: [...current.old_origin], seen: this.builds };
      this.centities.set(n, cent);
    }
    cent.current = current;
    cent.seen = this.builds;
    return cent;
  }

  /**
   * The frame at `timeSeconds` (the renderer's clock), `deltaTime` after the last; `nowMs` is game
   * time between game frames, for the animation blend. `look` is the view when the player has none.
   */
  build(timeSeconds: number, deltaTime: number, nowMs: number, look: { pitch: number; yaw: number }, camera?: { origin: { x: number; y: number; z: number }; angles: { x: number; y: number; z: number } }): SceneFrame {
    const host = this.host;
    // watching from a camera of its own, the player is not the eye: no view weapon, kick or blend
    const player = camera ? undefined : host.player;
    // CL_CalcViewValues: the eye is the origin plus the view offset (the view height, a landing's
    // dip, the bob's lift), the view turned by the kick; the screen blend is ps.blend
    const ps = player?.client?.ps as ViewState | undefined;
    const vo = ps?.viewoffset ?? ZERO;
    const kick = ps?.kick_angles ?? ZERO;
    const origin = camera
      ? camera.origin
      : player
        ? { x: player.origin.x + vo.x, y: player.origin.y + vo.y, z: player.origin.z + vo.z + (player.viewheight ?? 0) }
        : { x: 0, y: 0, z: 0 };
    const v = ps?.viewangles ?? player?.client?.v_angle ?? { x: look.pitch, y: look.yaw, z: 0 };
    const angles = camera ? camera.angles : { x: v.x + kick.x, y: v.y + kick.y, z: v.z + kick.z };
    const blend = viewBlend(ps);
    this.builds++;
    this.now = nowMs;
    this.frametime = deltaTime;
    this.eye = v3(origin);
    {
      const axes = Original.angleVectors([angles.x, angles.y, angles.z]);
      const go = ps?.gunoffset ?? ZERO;
      this.viewAxes = { forward: axes.forward as V3, right: axes.right as V3, up: axes.up as V3, gunoffset: [go.x, go.y, go.z], gunlerp: [0, 0, 0] };
    }
    this.added = { models: [], lights: [], particles: [] };
    const fx = this.fx;
    // Run an effect as id's client would; one the 3.21 client does not have (the rerelease's own,
    // the Rogue pack's, which the port throws for) draws nothing.
    const attempt = (run: () => void) => {
      try {
        run();
      } catch {
        // not drawn
      }
    };

    // What the client parsed since the last frame: CL_ParseFrame fires the entity events, then the
    // multicasts that follow it in the packet (svc_muzzleflash, svc_muzzleflash2, svc_temp_entity).
    // only the entities a server would send: those the eye's fat PVS takes in
    const pvs = new FramePvs(host.map.model, origin);
    const inFrame = (n: number) => {
      const e = host.map.game.entities.getByIndex(n);
      return !e || e === player || pvs.touches(e);
    };
    for (const ev of host.takeEntityEvents()) {
      // a corpse is laid with a teleport event, and whose it is must be noted even out of sight
      if (ev.event === EV_OTHER_TELEPORT) this.owners.corpse(ev.entity, ev.origin);
      if (!inFrame(ev.entity)) continue;
      if (ev.event === EV_OTHER_TELEPORT) {
        this.centities.delete(ev.entity); // no trail across the jump
      }
      attempt(() => fx.entityEvent({ ...this.state(ev.entity), origin: v3(ev.origin), event: ev.event }));
    }
    const impacts: SceneFrame['impacts'] = [];
    for (const effect of host.takeEffects()) {
      if (effect.kind === 'muzzleflash') attempt(() => fx.muzzleFlash(effect.entity, effect.weapon));
      else if (effect.kind === 'muzzleflash2') {
        if (effect.flash < originalTables.monsterFlashOffset.length) attempt(() => fx.muzzleFlash2(effect.entity, effect.flash));
      } else {
        attempt(() => fx.tempEntity(tempEntityMessage(effect)));
        impacts.push({
          type: effect.type,
          pos: { ...effect.pos },
          ...(effect.dir ? { dir: { ...effect.dir } } : {}),
        });
      }
    }

    const entities: SceneEntitySource[] = [];
    let viewer: SceneEntitySource | undefined;
    const withEffects: number[] = [];
    const beams: SceneBeam[] = [];
    host.map.game.entities.forEachEntity((entity) => {
      const source: SceneEntitySource = {
        modelindex: entity.modelindex === 255 && this.bodies.length ? BODY + this.owners.of(entity.index, entity.origin) : entity.modelindex,
        origin: entity.origin,
        angles: entity.angles,
        svflags: entity.svflags,
        inUse: entity.inUse,
        frame: entity.frame,
        skin: entity.skin,
        effects: entity.effects,
        renderfx: entity.renderfx,
        ...(entity.modelindex ? this.frameLerp.sample(entity.index, entity.modelindex, entity.frame ?? 0, nowMs) : {}),
      };
      if (entity === player) viewer = source;
      entities.push(source);
      if (entity.inUse && entity.effects && !((entity.svflags ?? 0) & SVF_NOCLIENT) && (entity === player || pvs.touches(entity))) withEffects.push(entity.index);
      // CL_AddPacketEntities: a laser's four colours are the four bytes of its skinnum, one picked
      // by rand() each frame; it is drawn from its origin to its old origin, its frame wide
      if (entity.inUse && (entity.renderfx ?? 0) & RF_BEAM && !((entity.svflags ?? 0) & SVF_NOCLIENT) && pvs.touchesPhs(entity)) {
        beams.push({
          start: v3(entity.origin),
          end: v3(entity.old_origin ?? entity.origin),
          diameter: entity.frame ?? 0,
          color: ((entity.skin ?? 0) >>> ((this.beamRand.rand() % 4) * 8)) & 0xff,
          alpha: 0.3,
        });
      }
    });
    // a player's model is not a configstring's: 255 stands for the client's own choice of one
    // past BODY, a client number: which of the chosen bodies it is drawn as
    const modelName = (i: number) =>
      i === 255 ? PLAYER_MODEL : i > BODY ? bodyModel(this.bodies[(i - BODY) % this.bodies.length]!) : host.modelName(i);
    const drawn: RenderableEntity[] = modelEntitiesFromEntities(entities, modelName, {
      models: this.models,
      md3Models: this.md3Models,
      md3Skins: this.md3Skins,
      timeSeconds,
      viewer,
    });
    const sprites: SceneSprite[] = spriteEntitiesFromEntities(entities, modelName, { sprites: this.sprites, timeSeconds, viewer });
    const softEntities: SoftEntityInput[] = [];
    for (const entity of entities) {
      if (entity.inUse === false || !entity.modelindex) continue;
      if ((entity.svflags ?? 0) & SVF_NOCLIENT) continue;
      const name = modelName(entity.modelindex);
      if (!name) continue;
      if (name.startsWith('*')) {
        softEntities.push({
          model: name,
          origin: v3(entity.origin),
          angles: v3(entity.angles),
          frame: animatedFrame(entity.effects ?? 0, entity.frame ?? 0, timeSeconds),
        });
      } else if (entity !== viewer && (name.endsWith('.md2') || name.endsWith('.sp2'))) {
        const effects = entity.effects ?? 0;
        const renderfx = entity.renderfx ?? 0;
        const angles: V3 = effects & EF_ROTATE ? [0, (timeSeconds * 100) % 360, 0] : v3(entity.angles);
        const frame = animatedFrame(effects, entity.frame ?? 0, timeSeconds);
        const sameFrame = frame === (entity.frame ?? 0);
        const oldframe = sameFrame && entity.oldFrame !== undefined ? entity.oldFrame : frame;
        const backlerp = sameFrame && entity.frameLerp !== undefined ? Math.max(0, Math.min(1, 1 - entity.frameLerp)) : 0;
        let flags = renderfx;
        let alpha = 0;
        if (renderfx === RF.TRANSLUCENT) alpha = 0.7;
        if (effects & EF_BFG) {
          flags |= RF.TRANSLUCENT;
          alpha = 0.3;
        }
        if (effects & EF_PLASMA) {
          flags |= RF.TRANSLUCENT;
          alpha = 0.6;
        }
        if (effects & EF_SPHERETRANS) {
          flags |= RF.TRANSLUCENT;
          alpha = effects & EF_TRACKERTRAIL ? 0.6 : 0.3;
        }
        softEntities.push({
          model: name,
          origin: v3(entity.origin),
          oldorigin: v3(entity.origin),
          angles,
          frame,
          oldframe,
          backlerp,
          skinnum: entity.skin ?? 0,
          flags,
          alpha,
        });
      }
    }

    // CL_AddPacketEntities: the trails and lights of a blaster bolt, a rocket, a grenade, a gib
    const serverTime = host.timeSeconds;
    const isNewServerFrame = serverTime !== this.lastServerTime;
    this.lastServerTime = serverTime;
    for (const n of withEffects) {
      const cent = this.centity(n);
      const s1 = cent.current;
      if (n === player?.index) continue; // the viewer's own lights are the CTF flags'
      if (!s1.modelindex) continue;
      const ent: RefEntity = {
        model: null, angles: [...s1.angles], origin: [...s1.origin], frame: s1.frame, oldorigin: [...s1.origin], oldframe: s1.frame,
        backlerp: 0, skinnum: s1.skinnum, lightstyle: 0, alpha: 0, skin: null, flags: 0,
      };
      attempt(() => fx.entityEffects(cent, s1, s1.effects, ent));
      if (isNewServerFrame && (s1.effects & EF_TELEPORTER)) attempt(() => fx.teleporterParticles(s1));
      cent.lerp_origin = [...ent.origin];
    }
    // the entities with no effects start their trail afresh when they get one
    for (const n of [...this.centities.keys()]) if (this.centities.get(n)!.seen < this.builds - 1) this.centities.delete(n);

    // CL_AddTEnts, CL_AddParticles, CL_AddDLights
    attempt(() => fx.addTEnts());
    attempt(() => fx.addParticles());
    attempt(() => fx.addDlights());
    for (const e of this.added.models) {
      // CL_AddLasers, the parasite's and medic's cables: R_DrawBeam from origin to oldorigin
      if (e.flags & RF_BEAM) {
        beams.push({ start: [...e.origin], end: [...e.oldorigin], diameter: e.frame, color: e.skinnum & 0xff, alpha: e.alpha });
      } else if (e.model) {
        softEntities.push({
          model: e.model,
          origin: [...e.origin],
          oldorigin: [...e.oldorigin],
          angles: [...e.angles],
          frame: e.frame,
          oldframe: e.oldframe,
          backlerp: e.backlerp,
          skinnum: e.skinnum,
          flags: e.flags,
          alpha: e.alpha,
        });
      }
      const sprite = this.effectSprite(e);
      if (sprite) sprites.push(sprite);
      const m = this.effectModel(e);
      if (m) drawn.push(m);
    }

    for (const b of beams) {
      softEntities.push({
        model: null,
        origin: [...b.start],
        oldorigin: [...b.end],
        frame: b.diameter,
        skinnum: b.color & 0xff,
        flags: RF.BEAM | RF.TRANSLUCENT,
        alpha: b.alpha,
      });
    }

    const gunindex = player?.client?.gunindex ?? 0;
    const gunFrame = player?.client?.gun_frame ?? 0;
    const gunBlend = gunindex ? this.frameLerp.sample(-1, gunindex, gunFrame, nowMs) : undefined;
    this.frameLerp.endFrame();
    const gunModel = player && gunindex ? host.modelName(gunindex) : undefined;
    if (player && gunindex && gunModel) {
      const gunOrg = add(origin, ps?.gunoffset);
      const gunAng = add(angles, ps?.gunangles);
      softEntities.push({
        model: gunModel,
        origin: v3(gunOrg),
        oldorigin: v3(gunOrg),
        angles: v3(gunAng),
        frame: gunFrame,
        oldframe: gunBlend?.oldFrame ?? gunFrame,
        backlerp: gunBlend?.frameLerp !== undefined ? Math.max(0, Math.min(1, 1 - gunBlend.frameLerp)) : 0,
        skinnum: 0,
        flags: RF.MINLIGHT | RF.DEPTHHACK | RF.WEAPONMODEL,
      });
    }
    const weapon = player && gunindex
      ? viewWeaponEntity({
          ...gunBlend,
          origin: add(origin, ps?.gunoffset),
          angles: add(angles, ps?.gunangles),
          model: gunModel,
          frame: gunFrame,
          models: this.models,
          md3Models: this.md3Models,
          md3Skins: this.md3Skins,
        })
      : undefined;
    if (weapon) drawn.push(weapon);

    const lightStyles: (string | null)[] = [];
    for (let i = 0; i < MAX_LIGHTSTYLES; i++) lightStyles.push(host.configstring(ConfigStringIndex.Lights + i) ?? null);

    const frame: SceneFrame = {
      view: { origin, angles, fov: 90, blend },
      entities: drawn,
      softEntities,
      brushModels: brushModelsFromEntities(entities, modelName, timeSeconds),
      dlights: this.added.lights,
      particles: this.added.particles,
      beams,
      sprites,
      lightStyles,
      timeSeconds,
      impacts,
    };
    // advance local effects for next frame (CL_RunDLights)
    fx.runDlights();
    return frame;
  }

  /** A sprite the effects add (the BFG's explosions), as R_DrawSpriteModel draws it. */
  private effectSprite(e: RefEntity): SceneSprite | undefined {
    const sprite = e.model ? this.sprites.get(e.model) : undefined;
    if (!e.model || !sprite) return undefined;
    return spriteFrame(sprite, e.model, vec(e.origin), e.frame, e.flags & RF_TRANSLUCENT ? e.alpha : 1);
  }

  /** An explosion, smoke puff or flash the effects add, as the renderer draws an alias model. */
  private effectModel(e: RefEntity): RenderableMd2 | undefined {
    if (!e.model || e.flags & RF_BEAM) return undefined; // beams are drawn as beams
    const model = this.models.get(e.model);
    if (!model) return undefined;
    return {
      type: 'md2',
      model,
      blend: frameBlend(model, e.frame, e.oldframe, 1 - e.backlerp),
      transform: aliasModelTransform(vec(e.origin), vec(e.angles)),
      skin: (model.skins[e.skinnum] ?? model.skins[0])?.name,
      ...(e.flags ? { flags: e.flags } : {}),
      ...(e.flags & RF_TRANSLUCENT ? { alpha: e.alpha } : {}),
    };
  }
}
