// A lab's 3D stage: a map drawn by the engine's own WebGPU renderer (prepareWorld, uploadWorld,
// renderFrame, as /play does), with whatever the lab draws in it as lines and boxes through the
// renderer's collisionVis. The canvas, the camera's controls (drag, touch, keys, wheel, Reset) and a
// reset are strata-react's SceneViewport, the same as every other app's 3D view; Quake's own
// part is here: its axes, the camera kept out of walls, and following a player. It draws only when
// something changes (the drawing, the camera or the size, or the time a lab gives it); nothing moves
// on its own, so there is no animation loop: a lab that animates passes a new `timeSeconds`. Without
// WebGPU it says so, and the lab's figures carry the same facts.
// A lab that plays a recording (the demo player) also gives it `entities` (brush models and MD2s,
// as /play draws them, with the first-person weapon) and `follow`: the camera's target (and, for a
// camera that turns with the player, their angles) moves with the recording while the person's own
// drag and zoom are kept on top of it, so they can look round while it plays.
import * as React from 'react';
import { Alert, Skeleton } from 'strata-react';
import { SceneViewport, type OrbitCamera, type SceneFrame, type SceneViewportHandle } from 'strata-react/scene';
import {
  Camera,
  brushModelsFromEntities,
  createWebGPURenderer,
  modelEntitiesFromEntities,
  prepareModels,
  ParticleSystem,
  prepareWorld,
  viewWeaponEntity,
  type DLight,
  type Md2Model,
  type SceneEntitySource,
  type WorldRenderState,
} from '@quake2ts/engine';
import { RandomGenerator } from '@quake2ts/shared';
import type { BspMap } from '@quake2ts/formats/bsp';
import { traceBox, type CollisionModel } from '@quake2ts/shared/bsp/collision';
import { MASK_SOLID } from '@quake2ts/shared/bsp/contents';
import { useLibrary } from '../library/context';
import { MAX_DISTANCE, MIN_DISTANCE, clipEye, describeOrbit, following, fromCamera, ownTurn, toCamera, type LabFollow, type Orbit, type Vec } from './orbit';

export type { LabFollow } from './orbit';

/** A colour for the lab's lines, 0 to 1 per channel. */
export type LineColour = { r: number; g: number; b: number; a: number };

/** What a lab draws with: lines and boxes in world units. */
export interface Lines {
  line(from: Vec, to: Vec, colour: LineColour): void;
  box(mins: Vec, maxs: Vec, colour: LineColour): void;
}

/** A warm colour that stands out on Quake's browns and greys: the thing the lab changes. */
export const AMBER: LineColour = { r: 1, g: 0.72, b: 0.16, a: 1 };
/** Pale grey: what the game does, or what the lab compares against. */
export const GREY: LineColour = { r: 0.85, g: 0.88, b: 0.92, a: 0.85 };
/** Pale blue: a direction, such as a plane's normal. */
export const BLUE: LineColour = { r: 0.45, g: 0.75, b: 1, a: 1 };

/** What a recording puts in the world: its entities, and the weapon in the player's hand. */
export interface LabEntities {
  /** The MD2s the entities use, loaded once for each list. Keep it stable (useMemo). */
  readonly models: readonly string[];
  readonly sources: readonly SceneEntitySource[];
  /** What a modelindex names ("*3", "models/monsters/soldier/tris.md2"). */
  readonly modelName: (index: number) => string | undefined;
  /** The first-person weapon, drawn at its world origin/angles (or the camera when omitted). */
  readonly weapon?: {
    readonly model: string;
    readonly frame: number;
    readonly oldFrame?: number;
    readonly frameLerp?: number;
    /** World position and angles of the player holding the weapon (keeps the gun locked to their aim when the viewer looks round). */
    readonly origin?: Vec;
    readonly angles?: Vec;
    /** Added to the position and angles, as CL_AddViewWeapon adds gun_offset and gun_angles to the view's. */
    readonly offset?: Vec;
    readonly angleOffset?: Vec;
  };
}

const NO_MD2S: ReadonlyMap<string, Md2Model> = new Map();

const NO_PORTALS: ReadonlyArray<readonly [number, boolean]> = [];
const NO_STYLES: ReadonlyArray<readonly [number, string | null]> = [];

/** A particle as the client hands it to the renderer: a point, its colour and alpha (0 to 1). */
export interface SceneParticle {
  readonly origin: Vec;
  readonly colour: readonly [number, number, number, number];
}

/** A dynamic light as V_AddLight makes one: a point, a colour (0 to 1) and a radius. */
export interface SceneLight {
  readonly origin: Vec;
  readonly colour: Vec;
  readonly intensity: number;
}

/** How the world's surfaces are lit: textures times lightmaps (as the game draws), the lightmaps alone, or the textures alone. */
export type SceneLook = 'lit' | 'lightmap' | 'fullbright';

/** The camera's own small box, so it stops a little short of a wall rather than in it. */
const CAMERA_BOX = { mins: { x: -4, y: -4, z: -4 }, maxs: { x: 4, y: 4, z: 4 } };

type PreparedWorld = Awaited<ReturnType<typeof prepareWorld>>;
type PreparedModels = Awaited<ReturnType<typeof prepareModels>>;
type SceneState = { status: 'loading' } | { status: 'ready'; prepared: PreparedWorld } | { status: 'failed'; reason: string };
type Renderer = Awaited<ReturnType<typeof createWebGPURenderer>>;
/** What lives on one GPU device: made again for another map, or if the device is lost. */
type Scene = { prepared: PreparedWorld; models: PreparedModels | null; renderer: Renderer; world: WorldRenderState; camera: Camera; particles: ParticleSystem };

// Extended past id's 1997 zFar=4096 so large outdoor maps (5,000-8,000+ units) do not clip distant geometry.
const FOV = 75;
const NEAR = 1;
const FAR = 16384;
/** World units a second the free camera flies, about as fast as a player runs; Shift is three times that. */
const FLY_SPEED = 320;

// `surface` draws; the viewport asks for a `render` all the same.
const noWebGl = () => {};

const failed = (e: unknown): SceneState => ({ status: 'failed', reason: `The map could not be drawn: ${e instanceof Error ? e.message : String(e)}.` });

export interface LabSceneProps {
  /** Names the stage: "The runs in 3D". */
  label: string;
  /** What is drawn, in words, for the canvas's accessible name. */
  shows: string;
  /** The key under the view: "Amber: this run. Grey: the game's values." */
  legend: React.ReactNode;
  map: BspMap;
  /** The map's collision, which keeps the camera inside the level. */
  model: CollisionModel;
  /** Where the camera starts and what 0 returns to. A new value moves the camera there. */
  home: Orbit;
  /** Draws the lab's lines. A new function draws again, so keep it stable (useCallback) between changes. */
  draw: (lines: Lines) => void;
  /**
   * Stand the camera at the target and look out from it, instead of orbiting round it: the
   * renderer then culls from that very point, as the game's does from the player's eye. Dragging
   * and the arrow keys turn the head; zoom does nothing.
   */
  standAt?: boolean;
  /** Area portals to open or close before drawing (renderer.setAreaPortalState), as [number, open]. */
  portals?: ReadonlyArray<readonly [number, boolean]>;
  /** Light style patterns to play (renderer.setLightStyle), as [style, pattern]; null puts a style back to full. */
  lightStyles?: ReadonlyArray<readonly [number, string | null]>;
  /** The time the light styles are played at. */
  timeSeconds?: number;
  look?: SceneLook;
  /** Entities to draw in the world (a recording's). */
  entities?: LabEntities;
  /**
   * Keeps the camera on a moving target: the orbit's target is replaced by it, and its yaw and
   * pitch are added to the orbit's, so `home` holds the person's own turn (0 is none).
   */
  follow?: LabFollow;
  /** Particles to draw this frame (the client's, which the lab moves itself), held still. */
  particles?: readonly SceneParticle[];
  /** Dynamic lights to light the world with this frame. */
  lights?: readonly SceneLight[];
  /**
   * A free camera (with standAt): W, A, S, D, Q and E fly the eye through the level, on top of
   * dragging and the arrow keys to look round.
   */
  fly?: boolean;
  /** Told of every turn of the camera (a drag, a key, a new home), so a lab can show the way it faces elsewhere. */
  onTurn?: (orbit: Orbit) => void;
}

export function LabScene({ label, shows, legend, map, model, home, draw, standAt = false, portals = NO_PORTALS, lightStyles = NO_STYLES, timeSeconds = 0, look = 'lit', entities, follow, particles, lights, fly = false, onTurn }: LabSceneProps) {
  const { library } = useLibrary();
  const [state, setState] = React.useState<SceneState>({ status: 'loading' });
  const [orbit, setOrbit] = React.useState<Orbit>(home);
  const [models, setModels] = React.useState<PreparedModels | null>(null);
  const scene = React.useRef<Scene | null>(null);

  // Read the world's files once per map; its GPU side is made below, on the viewport's canvas.
  React.useEffect(() => {
    let cancelled = false;
    const files = {
      hasFile: (path: string) => library.vfs.hasFile(path),
      readFile: async (path: string) => new Uint8Array(await library.read(path)),
    };
    prepareWorld(map, files).then(
      (prepared) => {
        if (!cancelled) setState({ status: 'ready', prepared });
      },
      (e: unknown) => {
        if (!cancelled) setState(failed(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [map, library]);

  // Load the entities' models; one that fails to load is left undrawn.
  const wanted = entities?.models;
  React.useEffect(() => {
    if (!wanted?.length) return;
    let cancelled = false;
    const files = {
      hasFile: (path: string) => library.vfs.hasFile(path),
      readFile: async (path: string) => new Uint8Array(await library.read(path)),
    };
    prepareModels(files, wanted).then(
      (prepared) => {
        if (!cancelled) setModels(prepared);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [wanted, library]);

  React.useEffect(() => setOrbit(home), [home]);

  // The latest onTurn, so a new function each render does not count as a turn.
  const turned = React.useRef(onTurn);
  turned.current = onTurn;
  React.useEffect(() => turned.current?.(orbit), [orbit]);

  // The camera the viewport shows is the person's own orbit moved onto what it follows, and what they do
  // to it goes back to their own part.
  const camera = React.useMemo(() => toCamera(following(orbit, follow), standAt), [orbit, follow, standAt]);
  const homeCamera = React.useMemo(() => toCamera(following(home, follow), standAt), [home, follow, standAt]);

  const viewport = React.useRef<SceneViewportHandle>(null);
  const canvas = React.useRef<HTMLCanvasElement | null>(null);
  // Bumped when a device is ready, which makes `render` new and the viewport draw again.
  const [device, setDevice] = React.useState(0);
  const making = React.useRef<PreparedWorld | null>(null);
  React.useEffect(() => () => {
    scene.current?.renderer.dispose();
    scene.current = null;
    making.current = null;
  }, []);

  const make = (target: HTMLCanvasElement, prepared: PreparedWorld) => {
    if (making.current === prepared) return;
    making.current = prepared;
    createWebGPURenderer(target).then(
      (renderer) => {
        // Unmounted, or another map came while the device was asked for.
        if (making.current !== prepared) return renderer.dispose();
        try {
          scene.current?.renderer.dispose();
          // The lab's own particles: it places every one each frame, so nothing here moves them.
          const own = new ParticleSystem(4096, new RandomGenerator({ seed: 1 }));
          scene.current = { prepared, models: null, renderer, world: renderer.uploadWorld(prepared), camera: new Camera(target.width, target.height), particles: own };
          setDevice((n) => n + 1);
          viewport.current?.invalidate();
        } catch (e) {
          setState(failed(e));
        }
      },
      (e: unknown) => setState(failed(e)),
    );
  };

  // A new function when anything drawn changes, which is what makes the viewport draw again.
  const render = React.useCallback((target: HTMLCanvasElement, frame: SceneFrame) => {
    if (state.status !== 'ready') return;
    canvas.current = target;
    const resized = target.width !== frame.width || target.height !== frame.height;
    if (resized) {
      target.width = frame.width;
      target.height = frame.height;
    }
    const made = scene.current;
    if (!made || made.prepared !== state.prepared) return make(target, state.prepared);
    const { renderer, world, camera } = made;
    if (resized) renderer.resize(frame.width, frame.height);
    if (models && made.models !== models) {
      renderer.uploadModels(world, models);
      made.models = models;
    }
    camera.setPerspective(FOV, frame.width / frame.height, NEAR, FAR);
    const view = fromCamera(frame.camera);
    // The camera stays inside the level (see clipEye): the renderer draws only what its cluster sees.
    const eye = standAt
      ? view.target
      : clipEye(view.target, { x: frame.eye[0], y: frame.eye[1], z: frame.eye[2] }, (from, to) =>
          traceBox({ model, start: from, end: to, mins: CAMERA_BOX.mins, maxs: CAMERA_BOX.maxs, contentMask: MASK_SOLID }).fraction,
        );
    for (const [number, open] of portals) renderer.setAreaPortalState(number, open);
    for (const [style, pattern] of lightStyles) renderer.setLightStyle(style, pattern);
    renderer.setFullbright(look === 'fullbright');
    camera.setPosition(eye.x, eye.y, eye.z);
    camera.setRotation(view.pitch, view.yaw, 0);
    draw({
      line: (from, to, colour) => renderer.collisionVis.addLine(from, to, colour),
      box: (mins, maxs, colour) => renderer.collisionVis.addBBox(mins, maxs, colour),
    });
    let own: ParticleSystem | undefined;
    if (particles) {
      own = made.particles;
      own.killAll();
      for (const p of particles) own.spawn({ position: p.origin, color: p.colour, size: 2, lifetime: 1, gravity: 0, fade: false });
    }
    const dlights: DLight[] | undefined = lights?.map((l) => ({ origin: l.origin, color: l.colour, intensity: l.intensity, die: Infinity }));
    const drawn = entities ? modelEntitiesFromEntities(entities.sources, entities.modelName, { models: models?.models ?? NO_MD2S, timeSeconds }) : [];
    const weapon = entities?.weapon
      ? viewWeaponEntity({
          ...entities.weapon,
          origin: {
            x: (entities.weapon.origin?.x ?? camera.position[0]) + (entities.weapon.offset?.x ?? 0),
            y: (entities.weapon.origin?.y ?? camera.position[1]) + (entities.weapon.offset?.y ?? 0),
            z: (entities.weapon.origin?.z ?? camera.position[2]) + (entities.weapon.offset?.z ?? 0),
          },
          angles: {
            x: (entities.weapon.angles?.x ?? camera.angles[0]) + (entities.weapon.angleOffset?.x ?? 0),
            y: (entities.weapon.angles?.y ?? camera.angles[1]) + (entities.weapon.angleOffset?.y ?? 0),
            z: (entities.weapon.angles?.z ?? camera.angles[2]) + (entities.weapon.angleOffset?.z ?? 0),
          },
          models: models?.models ?? NO_MD2S,
        })
      : undefined;
    if (weapon) drawn.push(weapon);
    const brushModels = entities ? brushModelsFromEntities(entities.sources, entities.modelName) : undefined;
    renderer.renderFrame({ camera, world, clearColor: [0, 0, 0, 1], timeSeconds, brushModels, particles: own, dlights, lightmapOnly: look === 'lightmap' } as Parameters<typeof renderer.renderFrame>[0], drawn);
  }, [device, state, draw, model, standAt, portals, lightStyles, timeSeconds, look, entities, models, particles, lights]);

  const describe = (c: OrbitCamera) => describeOrbit(fromCamera(c), standAt);
  const keys = fly
    ? 'W, A, S and D fly, Q and E go down and up, Shift goes faster; drag or the arrow keys look around, 0 to go back.'
    : standAt
      ? 'Drag or use the arrow keys to look around, 0 to go back.'
      : 'Drag or use the arrow keys to turn, Shift with them to move, Control and the wheel or plus and minus to zoom, 0 to go back.';

  return (
    <section aria-label={label} aria-busy={state.status === 'loading'} className="grid gap-2">
      <p className="sr-only">
        {shows} {keys}
      </p>
      {state.status === 'failed' ? (
        <Alert tone="info" title="No 3D view">
          {state.reason}
        </Alert>
      ) : (
        <div className="relative">
          <SceneViewport
            handle={viewport}
            label={label}
            camera={camera}
            onCameraChange={(next) => setOrbit((own) => ownTurn(fromCamera(next, standAt ? own.distance : next.distance), follow, own))}
            home={homeCamera}
            surface={render}
            render={noWebGl}
            mode={fly ? 'fly' : standAt ? 'look' : 'orbit'}
            up="z"
            describe={describe}
            fov={FOV}
            near={NEAR}
            far={FAR}
            limits={standAt ? undefined : { minDistance: MIN_DISTANCE, maxDistance: MAX_DISTANCE }}
            flySpeed={FLY_SPEED}
          />
          {state.status === 'loading' ? <Skeleton className="pointer-events-none absolute inset-0 h-full w-full" /> : null}
        </div>
      )}
      {state.status === 'ready' ? <div className="type-body-sm text-muted-foreground">{legend}</div> : null}
    </section>
  );
}
