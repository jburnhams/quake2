/**
 * Turns the game's entities into what the renderer draws, with no GPU calls, so the client, the
 * explorer's /play page and tests share one reading of an entity: brush models (doors, lifts,
 * buttons, trains), MD2 models (monsters, items, gibs) and the first-person weapon.
 *
 * It takes the fields every entity source has (a game entity in single player, an entity_state_t
 * from a demo or server), and a function from model index to model name, because the index only
 * means something through the server's model configstrings.
 */
import type { Md2Model } from '../assets/md2.js';
import type { Md3Model } from '../assets/md3.js';
import type { SpriteModel } from '../assets/sprite.js';
import type { WorldSprite } from './worldSprite.js';
import type { RenderableEntity, RenderableMd2, RenderableMd3 } from './scene.js';
import type { Md2FrameBlend } from './md2Pipeline.js';
import { rotateForEntity, type BrushModelInstance } from './worldDrawList.js';

type Vec = { readonly x: number; readonly y: number; readonly z: number };

/** The entity fields the renderer reads. */
export interface SceneEntitySource {
  readonly modelindex: number;
  readonly origin: Vec;
  readonly angles: Vec;
  /** SVF_ flags; an entity with SVF_NOCLIENT (1) is never sent to clients, so it is not drawn. */
  readonly svflags?: number;
  /** False for a free entity slot. */
  readonly inUse?: boolean;
  /** Animation frame and skin number of an MD2. */
  readonly frame?: number;
  /**
   * The frame to blend from and how far toward `frame` (0 to 1), as entity_t's oldframe and
   * 1 - backlerp. Left out, the current frame is drawn as it is.
   */
  readonly oldFrame?: number;
  readonly frameLerp?: number;
  readonly skin?: number;
  /** EF_ flags; EF_ROTATE (1) spins items in place. */
  readonly effects?: number;
  /** s.scale: the model drawn bigger or smaller about its origin; 0 or left out draws it as it is. */
  readonly scale?: number;
  /** s.renderfx: RF_ flags the game set (RF_GLOW on items, RF_TRANSLUCENT, RF_FULLBRIGHT...). */
  readonly renderfx?: number;
}

/** The RF_ flags (q_shared.h). */
export const RF = {
  MINLIGHT: 1,
  VIEWERMODEL: 2,
  WEAPONMODEL: 4,
  FULLBRIGHT: 8,
  DEPTHHACK: 16,
  TRANSLUCENT: 32,
  FRAMELERP: 64,
  BEAM: 128,
  CUSTOMSKIN: 256,
  GLOW: 512,
  SHELL_RED: 1024,
  SHELL_GREEN: 2048,
  SHELL_BLUE: 4096,
  SHELL_DOUBLE: 0x10000,
  SHELL_HALF_DAM: 0x20000,
} as const;

const EF_ANIM01 = 0x400;
const EF_ANIM23 = 0x800;
const EF_ANIM_ALL = 0x1000;
const EF_ANIM_ALLFAST = 0x2000;
const EF_BFG = 0x80;
const EF_PLASMA = 0x01000000;
const EF_SPHERETRANS = 0x10000000;
const EF_TRACKERTRAIL = 0x80000000;

/**
 * The frame CL_AddPacketEntities draws: the EF_ANIM effects step a model (or a brush model's
 * textures) on the client's clock, 2 frames a second (EF_ANIM01 between 0 and 1, EF_ANIM23
 * between 2 and 3, EF_ANIM_ALL through all) or 10 (EF_ANIM_ALLFAST); otherwise the entity's own.
 */
export function animatedFrame(effects: number, frame: number, timeSeconds: number): number {
  const autoanim = Math.floor(timeSeconds * 2);
  if (effects & EF_ANIM01) return autoanim & 1;
  if (effects & EF_ANIM23) return 2 + (autoanim & 1);
  if (effects & EF_ANIM_ALL) return autoanim;
  if (effects & EF_ANIM_ALLFAST) return Math.floor(timeSeconds * 10);
  return frame;
}

/**
 * An alias model's light as R_DrawAliasModel shades it: RF_FULLBRIGHT draws it at full light,
 * RF_MINLIGHT keeps it at 0.1 at least (the view weapon in the dark), RF_GLOW pulses it by 0.1 at
 * 7 radians a second, never under 0.8 of its light (items on the floor).
 */
export function aliasModelLight(light: number, flags: number, timeSeconds: number): number {
  if (flags & RF.FULLBRIGHT) return 1;
  let shade = light;
  if (flags & RF.MINLIGHT && shade <= 0.1) shade = 0.1;
  if (flags & RF.GLOW) {
    const min = shade * 0.8;
    shade += 0.1 * Math.sin(timeSeconds * 7);
    if (shade < min) shade = min;
  }
  return shade;
}

/**
 * The flags and alpha CL_AddPacketEntities draws an entity with: its renderfx (none when a colour
 * shell is drawn over it, which is not drawn yet), translucent for the BFG ball, plasma and spheres.
 */
function entityLook(effects: number, renderfx: number): { flags: number; alpha?: number } {
  let flags = renderfx;
  let alpha: number | undefined;
  if (renderfx === RF.TRANSLUCENT) alpha = 0.7; // "only used for black hole model right now"
  if (effects & EF_BFG) { flags |= RF.TRANSLUCENT; alpha = 0.3; }
  if (effects & EF_PLASMA) { flags |= RF.TRANSLUCENT; alpha = 0.6; }
  if (effects & EF_SPHERETRANS) { flags |= RF.TRANSLUCENT; alpha = effects & EF_TRACKERTRAIL ? 0.6 : 0.3; }
  return { flags, alpha: flags & RF.TRANSLUCENT ? alpha ?? 1 : undefined };
}

const SVF_NOCLIENT = 1;

/**
 * The brush models to draw: every entity in use whose model is a BSP submodel ("*3"), at its
 * origin and angles, as CL_AddPacketEntities hands them to R_DrawBrushModel.
 */
export function brushModelsFromEntities(
  entities: Iterable<SceneEntitySource>,
  modelName: (index: number) => string | undefined,
  timeSeconds = 0
): BrushModelInstance[] {
  const instances: BrushModelInstance[] = [];
  for (const entity of entities) {
    if (entity.inUse === false || !entity.modelindex) continue;
    if ((entity.svflags ?? 0) & SVF_NOCLIENT) continue;
    const name = modelName(entity.modelindex);
    if (!name?.startsWith('*')) continue;
    const model = Number(name.slice(1));
    if (!Number.isInteger(model) || model <= 0) continue;
    // R_TextureAnimation steps a brush model's animated textures by the entity's frame (a button
    // lit when pressed), or by the EF_ANIM clock
    const frame = animatedFrame(entity.effects ?? 0, entity.frame ?? 0, timeSeconds);
    instances.push({ model, origin: entity.origin, angles: entity.angles, frame });
  }
  return instances;
}

const EF_ROTATE = 1;

/**
 * The renderer's blend: frame0 is the old frame, frame1 the current one, lerp how far from the
 * old to the current (GL_DrawAliasFrameLerp's frontlerp). As R_DrawAliasModel draws them: a frame or old frame the model does not have ("no such frame", a
 * rerelease animation on a 3.21 model) draws frames 0 and 0.
 */
export function frameBlend(model: { readonly frames: { readonly length: number } }, frame: number, oldFrame?: number, frameLerp?: number): Md2FrameBlend {
  const count = model.frames.length;
  const missing = (f: number) => f < 0 || f >= count;
  const old = oldFrame === undefined || frameLerp === undefined || frameLerp >= 1 ? frame : oldFrame;
  if (missing(frame) || missing(old)) return { frame0: 0, frame1: 0, lerp: 0, noSuchFrame: true };
  if (old === frame) return { frame0: frame, frame1: frame, lerp: 0 };
  return { frame0: old, frame1: frame, lerp: Math.max(0, frameLerp!) };
}

/**
 * An alias model's matrix, as R_DrawAliasModel builds it: R_RotateForEntity with only the pitch
 * negated first ("sigh."), so pitch turns the model like the view and roll keeps the negation.
 */
export function aliasModelTransform(origin: Vec, angles: Vec, scale = 0): Float32Array {
  const m = rotateForEntity(origin, { x: -angles.x, y: angles.y, z: angles.z });
  // The rerelease's client scales the model's axes by s.scale (0 means 1).
  if (scale && scale !== 1) for (let i = 0; i < 12; i++) if (i % 4 !== 3) m[i] *= scale;
  return m;
}

export interface ModelEntitiesOptions {
  /** Loaded models by name, from prepareModels. */
  readonly models: ReadonlyMap<string, Md2Model>;
  /** Optional HD MD3 overrides keyed by original `.md2` path. */
  readonly md3Models?: ReadonlyMap<string, Md3Model>;
  /** Per-MD3 surface-name -> resolved skin path map, keyed by original `.md2` path. */
  readonly md3Skins?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Seconds, for items that spin (EF_ROTATE turns them 100 degrees a second). */
  readonly timeSeconds?: number;
  /** The entity the view is from: the player is not drawn in first person. */
  readonly viewer?: SceneEntitySource;
}

/**
 * The MD2 (or HD MD3 override) models to draw: monsters, items, weapons on the floor, gibs.
 */
export function modelEntitiesFromEntities(
  entities: Iterable<SceneEntitySource>,
  modelName: (index: number) => string | undefined,
  options: ModelEntitiesOptions & { readonly md3Models?: undefined },
): RenderableMd2[];
export function modelEntitiesFromEntities(
  entities: Iterable<SceneEntitySource>,
  modelName: (index: number) => string | undefined,
  options: ModelEntitiesOptions,
): RenderableEntity[];
export function modelEntitiesFromEntities(
  entities: Iterable<SceneEntitySource>,
  modelName: (index: number) => string | undefined,
  options: ModelEntitiesOptions,
): RenderableEntity[] {
  const drawn: RenderableEntity[] = [];
  let id = 0;
  for (const entity of entities) {
    id++;
    if (entity === options.viewer || entity.inUse === false || !entity.modelindex) continue;
    if ((entity.svflags ?? 0) & SVF_NOCLIENT) continue;
    const name = modelName(entity.modelindex);
    if (!name) continue;
    const angles = (entity.effects ?? 0) & EF_ROTATE
      ? { x: 0, y: ((options.timeSeconds ?? 0) * 100) % 360, z: 0 }
      : entity.angles;
    const effects = entity.effects ?? 0;
    const look = entityLook(effects, entity.renderfx ?? 0);
    const frame = animatedFrame(effects, entity.frame ?? 0, options.timeSeconds ?? 0);

    const md3Model = options.md3Models?.get(name);
    if (md3Model) {
      const surfaceMap = options.md3Skins?.get(name);
      drawn.push({
        type: 'md3',
        model: md3Model,
        blend: frameBlend(md3Model, frame, entity.oldFrame, entity.frameLerp),
        transform: aliasModelTransform(entity.origin, angles, entity.scale),
        ...(surfaceMap ? { skins: new Map(surfaceMap) } : {}),
        id,
        ...(look.flags ? { flags: look.flags } : {}),
        ...(look.alpha !== undefined ? { alpha: look.alpha } : {}),
      } satisfies RenderableMd3);
      continue;
    }

    const model = options.models.get(name);
    if (!model) continue;
    const skin = model.skins[entity.skin ?? 0] ?? model.skins[0];
    drawn.push({
      type: 'md2',
      model,
      blend: frame === (entity.frame ?? 0) ? frameBlend(model, frame, entity.oldFrame, entity.frameLerp) : frameBlend(model, frame, undefined, undefined),
      transform: aliasModelTransform(entity.origin, angles, entity.scale),
      skin: skin?.name,
      id,
      ...(look.flags ? { flags: look.flags } : {}),
      ...(look.alpha !== undefined ? { alpha: look.alpha } : {}),
    });
  }
  return drawn;
}

/** A sprite entity as drawn: the WorldSprite, with its model, frame (after the modulo) and entity id. */
export interface SceneSprite extends WorldSprite {
  readonly model: string;
  readonly frame: number;
  /** As modelEntitiesFromEntities numbers its models: the entity's place in the list, from 1. */
  readonly id?: number;
}

/**
 * The frame of a sprite R_DrawSpriteModel draws (`e->frame %= numframes`, C's remainder, so a
 * negative frame stays negative and has no picture) as a WorldSprite, or undefined when the sprite
 * has no such frame.
 */
export function spriteFrame(sprite: SpriteModel, name: string, origin: Vec, frame: number, alpha: number, id?: number): SceneSprite | undefined {
  if (!sprite.frames.length) return undefined;
  const f = frame % sprite.frames.length;
  const pic = sprite.frames[f];
  if (!pic) return undefined;
  return {
    origin: { x: origin.x, y: origin.y, z: origin.z },
    width: pic.width,
    height: pic.height,
    originX: pic.originX,
    originY: pic.originY,
    texture: pic.name,
    alpha,
    model: name,
    frame: f,
    ...(id !== undefined ? { id } : {}),
  };
}

/**
 * The sprite entities to draw (`.sp2` models: the BFG's ball), as modelEntitiesFromEntities picks
 * its models: in use, sent to clients, not the viewer, at the frame its effects animate it to, at
 * the alpha CL_AddPacketEntities gives it (0.3 for the BFG ball).
 */
export function spriteEntitiesFromEntities(
  entities: Iterable<SceneEntitySource>,
  modelName: (index: number) => string | undefined,
  options: { readonly sprites: ReadonlyMap<string, SpriteModel>; readonly timeSeconds?: number; readonly viewer?: SceneEntitySource }
): SceneSprite[] {
  const drawn: SceneSprite[] = [];
  let id = 0;
  for (const entity of entities) {
    id++;
    if (entity === options.viewer || entity.inUse === false || !entity.modelindex) continue;
    if ((entity.svflags ?? 0) & SVF_NOCLIENT) continue;
    const name = modelName(entity.modelindex);
    const sprite = name ? options.sprites.get(name) : undefined;
    if (!name || !sprite) continue;
    const effects = entity.effects ?? 0;
    const look = entityLook(effects, entity.renderfx ?? 0);
    const frame = animatedFrame(effects, entity.frame ?? 0, options.timeSeconds ?? 0);
    const s = spriteFrame(sprite, name, entity.origin, frame, look.alpha ?? 1, id);
    if (s) drawn.push(s);
  }
  return drawn;
}

export interface ViewWeaponOptions {
  /** The eye position and view angles the frame is drawn from. */
  readonly origin: Vec;
  readonly angles: Vec;
  /** The weapon's model name ("models/weapons/v_blast/tris.md2") and its frame. */
  readonly model: string | undefined;
  readonly frame: number;
  /** The frame to blend from and how far toward `frame`, as for an entity. */
  readonly oldFrame?: number;
  readonly frameLerp?: number;
  readonly models: ReadonlyMap<string, Md2Model>;
  /** Optional HD MD3 overrides keyed by original `.md2` path. */
  readonly md3Models?: ReadonlyMap<string, Md3Model>;
  /** Per-MD3 surface-name -> resolved skin path map, keyed by original `.md2` path. */
  readonly md3Skins?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/** The first-person weapon, as CL_AddViewWeapon places it: at the eye, turned with the view. */
export function viewWeaponEntity(options: ViewWeaponOptions & { readonly md3Models?: undefined }): RenderableMd2 | undefined;
export function viewWeaponEntity(options: ViewWeaponOptions): RenderableEntity | undefined;
export function viewWeaponEntity(options: ViewWeaponOptions): RenderableEntity | undefined {
  if (!options.model) return undefined;
  const md3Model = options.md3Models?.get(options.model);
  if (md3Model) {
    const surfaceMap = options.md3Skins?.get(options.model);
    return {
      type: 'md3',
      model: md3Model,
      blend: frameBlend(md3Model, options.frame, options.oldFrame, options.frameLerp),
      transform: aliasModelTransform(options.origin, options.angles),
      ...(surfaceMap ? { skins: new Map(surfaceMap) } : {}),
      isViewModel: true,
      flags: RF.MINLIGHT | RF.DEPTHHACK | RF.WEAPONMODEL,
    } satisfies RenderableMd3;
  }
  const model = options.models.get(options.model);
  if (!model) return undefined;
  return {
    type: 'md2',
    model,
    blend: frameBlend(model, options.frame, options.oldFrame, options.frameLerp),
    transform: aliasModelTransform(options.origin, options.angles),
    skin: model.skins[0]?.name,
    isViewModel: true,
    // CL_AddViewWeapon
    flags: RF.MINLIGHT | RF.DEPTHHACK | RF.WEAPONMODEL,
  };
}
