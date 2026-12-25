/**
 * The display half of the fuzzer: what the /play page draws for the effects the game sends,
 * against what id's client draws for them.
 *
 * The game half (compare.ts) holds the TS game to the rerelease's messages. This takes the
 * rerelease's own temp entities and muzzle flashes from a run and sends each one down both
 * client paths: /play's (LocalHost's tempEntityFields, the event as the game hands it over, then
 * id's effects as apps/explorer/src/play/scene.ts runs them) and id's (the message the rerelease
 * wrote, read as CL_ParseTEnt reads it, into `ClientEffects`, the port of cl_tent.c and cl_fx.c
 * that the demo lockstep holds to id's client particle for particle). Since /play runs id's
 * effects itself, what is left to differ is how each side reads the event's points. It compares what each gives the renderer: how many particles
 * and their colour (id's are palette indices, read through pics/colormap.pcx), and the dynamic
 * light's colour and radius. So a barrel shot with sparks that /play draws as blood, or a
 * splash drawn in the wrong colour, is a difference here even when the game sent the right event.
 */
import { existsSync, readFileSync } from 'node:fs';
import { ClientEffects, type FxHost, type TempEntityMessage } from '@quake2ts/client';
import { PakArchive, parsePcx } from '@quake2ts/engine';
import { tempEntityMessage } from '../../apps/explorer/src/play/scene';
import { tempEntityFields } from '../../packages/server/src/protocol/write';
import { Original, type TempEntity } from '@quake2ts/shared';
import type { Difference } from './compare';
import { FULL_PAK_PATH, PAK_PATH } from './oracle';
import type { GameEvent, Run } from './rgame';

type V3 = [number, number, number];
type RGB = [number, number, number];

type FileLoader = (name: string) => Uint8Array | null | undefined;
type PaletteFn = (index: number) => RGB;

let palette: Uint8Array | undefined;
function paletteRgb(index: number): RGB {
  if (!palette) {
    const buf = readFileSync(existsSync(FULL_PAK_PATH) ? FULL_PAK_PATH : PAK_PATH);
    const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const bytes = pak.readFile('pics/colormap.pcx');
    palette = parsePcx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).palette;
  }
  const i = (index & 0xff) * 3;
  return [palette[i]! / 255, palette[i + 1]! / 255, palette[i + 2]! / 255];
}

/** What a client gave the renderer for one event. */
interface Drawn {
  particles: number;
  /** The particles' mean colour, 0 to 1. */
  colour: RGB | undefined;
  /** The dynamic lights' colours and radii. */
  lights: { colour: RGB; radius: number }[];
}

const mean = (cs: RGB[]): RGB | undefined =>
  cs.length ? (cs.reduce((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]] as RGB, [0, 0, 0]).map((x) => x / cs.length) as RGB) : undefined;

const hex = (c: RGB | undefined) => (c ? `#${c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}` : 'none');

/** CL_ParseTEnt's reading of one temp entity, from the values the game wrote after the type. */
function message(type: number, w: unknown[]): TempEntityMessage {
  const vecs = w.filter((x): x is V3 => Array.isArray(x));
  const nums = w.filter((x): x is number => typeof x === 'number');
  const m: TempEntityMessage = { type, pos: vecs[0] ?? [0, 0, 0], pos2: [0, 0, 0], dir: [0, 0, 0] };
  // the second vector is a direction for impacts, a second point for trails and beams
  const second = vecs[1] ?? [0, 0, 0];
  if ([3, 11, 23, 27, 34, 37, 41].includes(type)) m.pos2 = second; // RAILTRAIL, BUBBLETRAIL, BFG_LASER, BLUEHYPERBLASTER, DEBUGTRAIL, FORCEWALL, BUBBLETRAIL2
  else m.dir = second;
  if ([10, 15, 25, 29].includes(type)) { // SPLASH, LASER_SPARKS, WELDING_SPARKS, TUNNEL_SPARKS: cnt first, colour last
    m.cnt = (nums[0] ?? 0) & 0xff;
    m.color = (nums[nums.length - 1] ?? 0) & 0xff;
  }
  return m;
}

/** What ClientEffects hands the renderer for one effect fired at time 1000 ms, or undefined if id's 3.21 client has no such effect. */
function draw(origin: (n: number) => { origin: V3; angles: V3 }, fire: (fx: ClientEffects) => void, rgbFor: PaletteFn = paletteRgb): Drawn | undefined {
  const lights: Drawn['lights'] = [];
  const host: FxHost = {
    time: 1000, frametime: 0.025, servertime: 1000, lerpfrac: 0, playernum: 0, vieworg: [0, 0, 0], footsteps: false,
    entity: (n) => ({ current: { ...origin(n), number: n } as never, trailcount: 0, fly_stoptime: 0, lerp_origin: origin(n).origin }),
    addEntity: () => {},
    addLight: (org, intensity, r, g, b) => void lights.push({ colour: [r, g, b], radius: intensity }),
    addParticle: () => {},
    startSound: () => {},
  };
  const fx = new ClientEffects(host, new Original.Rand());
  fx.registerModels((name) => name);
  try {
    fire(fx);
  } catch {
    return undefined; // an effect id's 3.21 client does not have (the rerelease's own): nothing to hold /play to
  }
  // what V_RenderView is handed: the dynamic lights (muzzle flashes, blaster impacts) and the
  // explosions' own lights, which CL_AddTEnts adds each frame
  fx.addDlights();
  fx.addTEnts();
  return { particles: fx.active.length, colour: mean(fx.active.map((p) => rgbFor(Math.trunc(p.color)))), lights };
}

/** id's client drawing one temp entity or muzzle flash, read from the message the rerelease wrote. */
function idDraws(ev: GameEvent, origin: (n: number) => { origin: V3; angles: V3 }, rgbFor: PaletteFn): Drawn | undefined {
  const w = ev[3] as unknown[];
  if (w[0] === 3) return draw(origin, (fx) => fx.tempEntity(message(w[1] as number, w.slice(2))), rgbFor);
  if (w[0] === 1) return draw(origin, (fx) => fx.muzzleFlash(w[1] as number, w[2] as number), rgbFor);
  if (w[0] === 2) return draw(origin, (fx) => fx.muzzleFlash2(w[1] as number, w[2] as number), rgbFor);
  return undefined;
}

/**
 * /play drawing the same event: LocalHost's reading of it (tempEntityFields, as the game hands it
 * over without a message in between), then id's effects as PlayScene runs them. So a temp entity
 * whose points LocalHost reads wrong draws wrong here.
 */
function playDraws(ev: GameEvent, origin: (n: number) => { origin: V3; angles: V3 }, rgbFor: PaletteFn): Drawn | undefined {
  const w = ev[3] as unknown[];
  if (w[0] !== 3) return idDraws(ev, origin, rgbFor); // a muzzle flash goes over as it came: the entity and its number
  const toVec = (v: V3) => ({ x: v[0], y: v[1], z: v[2] });
  const args = w.slice(2).map((x) => (Array.isArray(x) ? toVec(x as V3) : x));
  const fields = tempEntityFields(w[1] as TempEntity, args);
  if (!fields) return { particles: 0, colour: undefined, lights: [] };
  return draw(origin, (fx) => fx.tempEntity(tempEntityMessage({ type: w[1] as number, ...fields })), rgbFor) ?? { particles: 0, colour: undefined, lights: [] };
}

const far = (a: RGB | undefined, b: RGB | undefined) => (!a || !b ? a !== b : Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.2);

/**
 * The display differences for the effects in a run (the rerelease's): each kind of temp entity
 * and muzzle flash checked once, the first time it is sent.
 */
export function displayDifferences(c: Run, loadFile?: FileLoader): Difference[] {
  let customPalette: Uint8Array | undefined;
  const rgbFor: PaletteFn = loadFile
    ? (index: number): RGB => {
        if (!customPalette) {
          const bytes = loadFile('pics/colormap.pcx');
          if (!bytes) throw new Error('displayDifferences: pics/colormap.pcx not found in supplied asset loader');
          customPalette = parsePcx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).palette;
        }
        const i = (index & 0xff) * 3;
        return [customPalette[i]! / 255, customPalette[i + 1]! / 255, customPalette[i + 2]! / 255];
      }
    : paletteRgb;
  const out: Difference[] = [];
  const seen = new Set<string>();
  for (const tick of c.ticks) {
    const ents = new Map(tick.e.map((e) => [e.n, e]));
    const origin = (n: number) => {
      const e = ents.get(n);
      return { origin: (e?.origin ?? [0, 0, 0]) as V3, angles: (e?.angles ?? [0, 0, 0]) as V3 };
    };
    for (const ev of tick.ev ?? []) {
      if (ev[0] !== 'mc' && ev[0] !== 'uc') continue;
      const w = ev[3] as unknown[];
      const name = w[0] === 3 ? `te${w[1]}` : w[0] === 1 ? `mz${(w[2] as number) & 0x7f}` : w[0] === 2 ? `mz2_${w[2]}` : undefined;
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const id = idDraws(ev, origin, rgbFor);
      if (!id) continue;
      const play = playDraws(ev, origin, rgbFor)!;
      const rows: string[] = [];
      if (id.particles !== play.particles) rows.push(`${id.particles} particles, /play ${play.particles}`);
      if (id.particles && play.particles && far(id.colour, play.colour)) rows.push(`particle colour ${hex(id.colour)}, /play ${hex(play.colour)}`);
      if (id.lights.length !== play.lights.length) rows.push(`${id.lights.length} lights, /play ${play.lights.length}`);
      else
        id.lights.forEach((l, i) => {
          const p = play.lights[i]!;
          if (far(l.colour, p.colour)) rows.push(`light colour ${hex(l.colour)}, /play ${hex(p.colour)}`);
          if (Math.abs(l.radius - p.radius) > 32) rows.push(`light radius ${l.radius}, /play ${p.radius}`);
        });
      if (rows.length) out.push({ tick: tick.tick, key: `display.${name}`, row: `tick ${tick.tick} display ${name}: id's client draws ${rows.join('; ')}` });
    }
  }
  return out;
}
