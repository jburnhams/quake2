/**
 * The demo2 attract loop (demos/q2demo1.dm2 in the demo pak, 3.14, 63 s of the original player
 * walking and fighting through "Installation") as a path the fuzzer can follow. The recording has
 * the player's state a frame (10 Hz) but not the usercmds that made it, so a case steers the TS
 * game's player toward where the demo's player was at that time (followDemo) and keeps the usercmds
 * it sent: the route is the loop's, as far as the TS game lets the player walk it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PakArchive } from '@quake2ts/engine';
import { applyReplayInitialState, LocalHost } from '@quake2ts/server';
import type { ReplayInitialState, ReplayMovedBrush, UserCommand } from '@quake2ts/shared';
import { FULL_PAK_PATH, RETAIL_GAMEDIR, retailPakPath } from './oracle';
import { readDemo, type DemoTimeline } from '../../apps/explorer/src/labs/demo/timeline';

function parseRouteCmd(line: string, t: number): UserCommand {
  const [msec, buttons, pitch, yaw, roll, forwardmove, sidemove, upmove] = line
    .split('|')[0]!
    .trim()
    .split(/\s+/)
    .map(Number) as number[];
  return {
    msec,
    buttons,
    angles: { x: pitch, y: yaw, z: roll },
    forwardmove,
    sidemove,
    upmove,
    sequence: t,
    lightlevel: 0,
    impulse: 0,
  } as UserCommand;
}

export const ATTRACT_DEMO = 'demos/q2demo1.dm2';

export interface DemoPoint {
  /** Seconds from the first frame. */
  time: number;
  origin: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  /** Degrees. */
  pitch: number;
  yaw: number;
  /** True when the recorded player is crouching (`PMF_DUCKED` or low viewoffset). */
  ducked?: boolean;
  /** State of PMF_ON_GROUND in this exact recorded player snapshot. */
  onGround?: boolean;
  /** State of PMF_JUMP_HELD in this exact snapshot, not the historical button bits. */
  jumpHeld?: boolean;
  /** True when the recorded player jumped (`PMF_JUMP_HELD` or strong upward impulse). */
  jumping?: boolean;
  /** True when the recorded player fired a weapon during this frame. */
  firing?: boolean;
  /** A `use` command inferred from the visible weapon model; a real player's request may occur during the preceding model's drop. */
  weaponCmd?: string;
  /** Recorded model index, for matching original-C weapon transitions. */
  gunIndex?: number;
  /** True while the recorded hand grenade is shown, including its raise/drop beyond the hold itself. */
  handGrenadeViewModel?: boolean;
  /** Raw Quake II `ps.gunframe`; this is discrete weapon state, not interpolated motion. */
  gunFrame?: number;
  /** True while the recorded hand grenade is held/primed (gun frames 1–11). */
  handGrenadePriming?: boolean;
  /** Snapshot of the selected actor and its observed death state; hidden actors retain no origin. */
  contactActor?: { id: number; origin?: { x: number; y: number; z: number }; model?: string; dead?: boolean };
  secondaryContactActor?: { id: number; origin?: { x: number; y: number; z: number }; model?: string; dead?: boolean };
  /** Snapshot of the player's thrown hand-grenade brush, when visible in the demo. */
  grenadeOrigin?: { x: number; y: number; z: number };
  /** Recorded player health (`STAT_HEALTH`, stats[1]) on this 10 Hz snapshot. */
  health?: number;
  /** Recorded active-weapon ammo (`STAT_AMMO`, stats[3]) on this 10 Hz snapshot. */
  ammo?: number;
  /** Recorded player armor (`STAT_ARMOR`, stats[5]) on this 10 Hz snapshot. */
  armor?: number;
  /** True when the `.dm2` recorded an item pickup (`STAT_PICKUP_ICON`, stats[7] != 0) on this frame. */
  pickup?: boolean;
}

/** Estimate a replay-start velocity from two actual recorded server-frame positions. */
export function estimateActorVelocity(
  first: Readonly<{ origin: { x: number; y: number; z: number } }>,
  next: Readonly<{ origin: { x: number; y: number; z: number } }> | undefined,
  seconds: number,
): { x: number; y: number; z: number } | undefined {
  if (!next || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const velocity = {
    x: (next.origin.x - first.origin.x) / seconds,
    y: (next.origin.y - first.origin.y) / seconds,
    z: (next.origin.z - first.origin.z) / seconds,
  };
  if (!Number.isFinite(velocity.x) || !Number.isFinite(velocity.y) || !Number.isFinite(velocity.z)) return undefined;
  return velocity;
}

const VIEWMODEL_TO_USE_CMD: readonly [RegExp, string][] = [
  [/v_shotg2/i, 'use super shotgun'],
  [/v_shotg/i, 'use shotgun'],
  [/v_machn/i, 'use machinegun'],
  [/v_chainf/i, 'use chainfist'],
  [/v_chain/i, 'use chaingun'],
  [/v_launch/i, 'use grenade launcher'],
  [/v_handgr/i, 'use grenades'],
  [/v_rocket/i, 'use rocket launcher'],
  [/v_hyperb/i, 'use hyperblaster'],
  [/v_rail/i, 'use railgun'],
  [/v_bfg/i, 'use bfg10k'],
  [/v_boomer|v_ripper/i, 'use ionripper'],
  [/v_shotx/i, 'use phalanx'],
  [/v_etfrifle/i, 'use etf rifle'],
  [/v_beamer|v_plasma/i, 'use plasma beam'],
  [/v_plaunch|v_prox/i, 'use prox launcher'],
  [/v_dist|v_disint/i, 'use disruptor'],
  [/v_blast/i, 'use blaster'],
];

function useCmdForViewmodel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  for (const [re, cmd] of VIEWMODEL_TO_USE_CMD) {
    if (re.test(model)) return cmd;
  }
  return undefined;
}

const PMF_DUCKED = 1;
const PMF_JUMP_HELD = 2;

let loaded: DemoPoint[] | undefined;

const VIEWMODEL_TO_AMMO: readonly [RegExp, string][] = [
  [/v_shotx/i, 'magslugs'],
  [/v_shotg/i, 'shells'],
  [/v_machn/i, 'bullets'],
  [/v_chain(?!f)/i, 'bullets'],
  [/v_launch|v_handgr/i, 'grenades'],
  [/v_rocket/i, 'rockets'],
  [/v_hyperb|v_bfg|v_boomer|v_ripper|v_beamer|v_plasma/i, 'cells'],
  [/v_rail/i, 'slugs'],
  [/v_etfrifle/i, 'flechettes'],
  [/v_plaunch|v_prox/i, 'prox'],
  [/v_dist|v_disint/i, 'disruptor'],
];

function ammoNameForViewmodel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  for (const [re, ammo] of VIEWMODEL_TO_AMMO) {
    if (re.test(model)) return ammo;
  }
  return undefined;
}

const KNOWN_AMMO_NAMES = new Set([
  'bullets', 'shells', 'cells', 'grenades', 'rockets', 'slugs', 'magslugs', 'flechettes', 'prox', 'disruptor',
]);

/** Derives known mid-level world and player state from a `.dm2` recording. */
export function extractInitialStateFromDemo(demo: DemoTimeline): ReplayInitialState | undefined {
  const f0 = demo.frames[0];
  if (!f0) return undefined;
  const p = f0.player;
  const state: ReplayInitialState = {};

  if (Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z) > 1) {
    state.velocity = {
      x: Math.round(p.velocity.x * 8) / 8,
      y: Math.round(p.velocity.y * 8) / 8,
      z: Math.round(p.velocity.z * 8) / 8,
    };
  }
  const health = p.stats[1];
  if (typeof health === 'number' && health > 0 && health !== 100) {
    state.health = health;
  }
  const armor = p.stats[5];
  if (typeof armor === 'number' && armor > 0) {
    state.armor = armor;
    const armorIcon = p.stats[4] ? demo.imageName(p.stats[4]) : undefined;
    if (armorIcon) {
      if (/body/i.test(armorIcon)) state.armorType = 'body';
      else if (/combat/i.test(armorIcon)) state.armorType = 'combat';
      else if (/jacket/i.test(armorIcon)) state.armorType = 'jacket';
    }
  }
  const gunModel = p.gun_index > 0 ? demo.modelName(p.gun_index) : undefined;
  const weaponCmd = useCmdForViewmodel(gunModel);
  if (weaponCmd && weaponCmd !== 'use blaster') {
    state.weaponCmd = weaponCmd;
  }

  if (p.delta_angles) {
    state.delta_angles = { ...p.delta_angles };
  }

  // Collect any non-blaster weapons/grenades and first-seen ammo counts across the demo
  // so mid-campaign carry-overs are available in LocalHost from tick 0.
  const giveSet = new Set<string>();
  const ammo: Record<string, number> = {};
  for (const fr of demo.frames) {
    const m = fr.player.gun_index > 0 ? demo.modelName(fr.player.gun_index) : undefined;
    const cmd = useCmdForViewmodel(m);
    if (cmd && cmd !== 'use blaster') {
      giveSet.add(cmd.replace(/^use\s+/i, '').trim());
    }
    const ammoName = ammoNameForViewmodel(m);
    const count = fr.player.stats[3];
    if (ammoName && ammo[ammoName] === undefined && typeof count === 'number' && count > 0) {
      ammo[ammoName] = count;
    }
  }

  // Only use svc_inventory as authoritative initial state when captured on frame 0;
  // allow explicit 0 ammo counts on frame 0 to override later inferred ammo counts.
  if (demo.initialInventory && demo.initialInventory.serverFrame === f0.serverFrame) {
    const counts = demo.initialInventory.counts;
    for (let i = 0; i < counts.length; i++) {
      const count = counts[i]!;
      const itemName = demo.itemName(i)?.trim().toLowerCase();
      if (!itemName || itemName === 'blaster') continue;
      if (KNOWN_AMMO_NAMES.has(itemName)) {
        if (count >= 0) ammo[itemName] = count;
      } else if (
        count > 0 &&
        /shotgun|machinegun|chaingun|launcher|hyperblaster|railgun|bfg|ripper|phalanx|rifle|plasma|disruptor|chainfist/.test(itemName)
      ) {
        giveSet.add(itemName);
      }
    }
  }

  if (weaponCmd && weaponCmd !== 'use blaster') {
    giveSet.delete(weaponCmd.replace(/^use\s+/i, '').trim());
  }
  if (giveSet.size > 0) {
    state.giveItems = [...giveSet].sort();
  }
  if (Object.keys(ammo).length > 0) {
    state.ammo = ammo;
  }

  const movedBrushes: ReplayMovedBrush[] = [];
  for (const ent of f0.entities.values()) {
    const model = ent.modelindex > 0 ? demo.modelName(ent.modelindex) : undefined;
    if (!model || !model.startsWith('*')) continue;
    const moved = Math.hypot(ent.origin.x, ent.origin.y, ent.origin.z) > 1;
    const turned = Math.hypot(ent.angles.x, ent.angles.y, ent.angles.z) > 0.01;
    if (!moved && !turned) continue;
    const nextFrame = demo.frames.find((fr) => fr.serverFrame > f0.serverFrame);
    const next = nextFrame?.entities.get(ent.number);
    const dt = nextFrame && next ? nextFrame.time - f0.time : 0;
    const velocity = next && dt > 0
      ? { x: (next.origin.x - ent.origin.x) / dt, y: (next.origin.y - ent.origin.y) / dt, z: (next.origin.z - ent.origin.z) / dt }
      : undefined;
    const angleDelta = (a: number, b: number) => {
      const d = (b - a) % 360;
      return d > 180 ? d - 360 : d < -180 ? d + 360 : d;
    };
    const angularVelocity = next && dt > 0
      ? { x: angleDelta(ent.angles.x, next.angles.x) / dt, y: angleDelta(ent.angles.y, next.angles.y) / dt, z: angleDelta(ent.angles.z, next.angles.z) / dt }
      : undefined;
    movedBrushes.push({
      model,
      origin: { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z },
      angles: { ...ent.angles },
      ...(velocity && Math.hypot(velocity.x, velocity.y, velocity.z) > 0.01 ? { velocity } : {}),
      ...(angularVelocity && Math.hypot(angularVelocity.x, angularVelocity.y, angularVelocity.z) > 0.01 ? { angularVelocity } : {}),
    });
  }
  if (movedBrushes.length > 0) {
    movedBrushes.sort((a, b) => a.model.localeCompare(b.model));
    state.movedBrushes = movedBrushes;
  }

  return Object.keys(state).length > 0 ? state : undefined;
}

/**
 * Detects map-spawned monsters along the `.dm2` player's path that were already cleared/absent
 * in the `.dm2` recording (for mid-level demo starts like `xatrix-xdemo1` and `zaero-zdemo2`).
 */
export function detectRemovedMonstersForDemo(
  demo: DemoTimeline,
  host: LocalHost,
): Array<{ x: number; y: number; z: number }> {
  const dm2Monsters: Array<{ time: number; x: number; y: number; z: number }> = [];
  for (const fr of demo.frames) {
    for (const ent of fr.entities.values()) {
      const m = ent.modelindex > 0 ? demo.modelName(ent.modelindex) : undefined;
      if (!m || !m.includes('models/monsters/')) continue;
      dm2Monsters.push({ time: fr.time, x: ent.origin.x, y: ent.origin.y, z: ent.origin.z });
    }
  }

  const removed: Array<{ x: number; y: number; z: number }> = [];
  host.map.game.entities.forEachEntity((ent) => {
    if (!ent.inUse || !ent.classname?.startsWith('monster_')) return;
    // Only consider monsters whose spawn point the .dm2 player actually walks near (<256u)
    let nearTime = -1;
    for (const fr of demo.frames) {
      const p = fr.player.origin;
      if (Math.hypot(p.x - ent.origin.x, p.y - ent.origin.y, p.z - ent.origin.z) < 256) {
        nearTime = fr.time;
        break;
      }
    }
    if (nearTime < 0) return;

    // Check if any .dm2 monster was present within 96u of this spawn before or when the player arrived
    const seenInDm2 = dm2Monsters.some(
      (m) =>
        m.time <= nearTime + 0.5 &&
        Math.hypot(m.x - ent.origin.x, m.y - ent.origin.y, m.z - ent.origin.z) < 96,
    );
    if (!seenInDm2) {
      removed.push({
        x: Math.round(ent.origin.x),
        y: Math.round(ent.origin.y),
        z: Math.round(ent.origin.z),
      });
    }
  });

  return removed;
}

/** Extracts player trajectory points and metadata from any supported .dm2 buffer (protocols 25–36). */
export function demoPointsFromBuffer(buffer: ArrayBuffer): {
  protocol: number;
  map: string;
  mapPath: string;
  duration: number;
  points: DemoPoint[];
  initialState?: ReplayInitialState;
  demo: DemoTimeline;
} {
  const demo: DemoTimeline = readDemo(buffer);
  const rawActorId = process.env.Q2GAME321_TRACE_ACTOR?.trim();
  let selectedActorId: number | undefined;
  if (rawActorId) {
    selectedActorId = Number(rawActorId);
    if (!Number.isInteger(selectedActorId) || selectedActorId <= 0) {
      throw new Error(`Q2GAME321_TRACE_ACTOR must be a positive integer, got ${rawActorId}`);
    }
  }
  const selectedActorDeath = selectedActorId === undefined ? undefined : demo.sounds.find(
    (sound) => sound.entity === selectedActorId && /\/(?:soldeth|udeath)\d*\.wav$/i.test(sound.name),
  )?.time;
  const rawSecondaryActorId = process.env.Q2GAME321_TRACE_SECONDARY_ACTOR?.trim();
  let secondaryActorId: number | undefined;
  if (rawSecondaryActorId) {
    secondaryActorId = Number(rawSecondaryActorId);
    if (!Number.isInteger(secondaryActorId) || secondaryActorId <= 0) {
      throw new Error(`Q2GAME321_TRACE_SECONDARY_ACTOR must be a positive integer, got ${rawSecondaryActorId}`);
    }
    if (secondaryActorId === selectedActorId) secondaryActorId = undefined;
  }
  const secondaryActorDeath = secondaryActorId === undefined ? undefined : demo.sounds.find(
    (sound) => sound.entity === secondaryActorId && /\/(?:soldeth|udeath)\d*\.wav$/i.test(sound.name),
  )?.time;
  const map = demo.mapName.replace(/^maps\//i, '').replace(/\.bsp$/i, '');

  // Index player muzzle flashes by frame time (10 Hz buckets) so we can emit BUTTON_ATTACK.
  const fireTimes = new Set<number>();
  for (const ev of demo.events) {
    if (ev.kind === 'flash' && !ev.monster && ev.entity === demo.viewer) {
      fireTimes.add(Math.round(ev.time * 10));
    }
  }

  let lastWeaponCmd: string | undefined;
  const points: DemoPoint[] = demo.frames.map((fr, idx) => {
    const nextFr = demo.frames[idx + 1];
    const ducked = (fr.player.pm_flags & PMF_DUCKED) !== 0;
    const dzNext = nextFr ? nextFr.player.origin.z - fr.player.origin.z : 0;
    const jumping =
      (fr.player.pm_flags & PMF_JUMP_HELD) !== 0 ||
      fr.player.velocity.z > 180 ||
      (dzNext > 20 && fr.player.velocity.z > 80);
    const firing = fireTimes.has(Math.round(fr.time * 10));
    const gunModel = fr.player.gun_index > 0 ? demo.modelName(fr.player.gun_index) : undefined;
    let grenadeOrigin: DemoPoint['grenadeOrigin'];
    for (const entity of fr.entities.values()) {
      if (demo.modelName(entity.modelindex)?.includes('objects/grenade')) {
        grenadeOrigin = { ...entity.origin };
        break;
      }
    }
    const cmd = useCmdForViewmodel(gunModel);
    let weaponCmd: string | undefined;
    if (cmd && cmd !== lastWeaponCmd) {
      if (lastWeaponCmd !== undefined) weaponCmd = cmd;
      lastWeaponCmd = cmd;
    }
    return {
      time: fr.time,
      origin: { ...fr.player.origin },
      velocity: { ...fr.player.velocity },
      pitch: fr.player.viewangles.x,
      yaw: fr.player.viewangles.y,
      ducked,
      onGround: (fr.player.pm_flags & 4) !== 0,
      jumpHeld: (fr.player.pm_flags & 2) !== 0,
      jumping,
      firing,
      handGrenadePriming: gunModel?.includes('/v_handgr') && fr.player.gun_frame >= 1 && fr.player.gun_frame <= 11,
      ...(grenadeOrigin ? { grenadeOrigin } : {}),
      ...(() => {
        const actor = selectedActorId ? fr.entities.get(selectedActorId) : undefined;
        if (!actor || selectedActorId === undefined) return {};
        return { contactActor: {
          id: selectedActorId,
          origin: { ...actor.origin },
          model: demo.modelName(actor.modelindex),
          ...(selectedActorDeath !== undefined ? { dead: fr.time + 1e-6 >= selectedActorDeath } : {}),
        }};
      })(),
      ...(() => {
        const actor = secondaryActorId ? fr.entities.get(secondaryActorId) : undefined;
        if (!actor || secondaryActorId === undefined) return {};
        return { secondaryContactActor: {
          id: secondaryActorId,
          origin: { ...actor.origin },
          model: demo.modelName(actor.modelindex),
          ...(secondaryActorDeath !== undefined ? { dead: fr.time + 1e-6 >= secondaryActorDeath } : {}),
        }};
      })(),
      health: fr.player.stats[1],
      ammo: fr.player.stats[3],
      armor: fr.player.stats[5],
      pickup: (fr.player.stats[7] ?? 0) !== 0,
      ...(fr.player.gun_index > 0 ? { gunIndex: fr.player.gun_index, gunFrame: fr.player.gun_frame } : {}),
      ...(gunModel?.includes('/v_handgr') ? { handGrenadeViewModel: true } : {}),
      ...(weaponCmd ? { weaponCmd } : {}),
    };
  });
  const firstRecordedActorFrame = selectedActorId === undefined ? undefined :
    demo.frames.find((frame) => frame.entities.has(selectedActorId));
  const firstRecordedActor = selectedActorId === undefined ? undefined : firstRecordedActorFrame?.entities.get(selectedActorId);
  const initialState = extractInitialStateFromDemo(demo);
  let actorVelocity: { x: number; y: number; z: number } | undefined;
  if (firstRecordedActor && firstRecordedActorFrame && selectedActorId !== undefined) {
    const anchorIndex = demo.frames.indexOf(firstRecordedActorFrame);
    const nextFrame = demo.frames[anchorIndex + 1];
    const nextActor = selectedActorId ? nextFrame?.entities.get(selectedActorId) : undefined;
    actorVelocity = estimateActorVelocity(firstRecordedActor, nextActor, nextFrame && nextActor ? nextFrame.time - firstRecordedActorFrame.time : 0.1);
    if (!actorVelocity && firstRecordedActor.old_origin) {
      actorVelocity = estimateActorVelocity({ origin: firstRecordedActor.old_origin }, firstRecordedActor, 0.1);
    }
  }
  const secondaryObservedActor = secondaryActorId === undefined ? undefined : (() => {
    const frame = demo.frames.find((candidate) => candidate.entities.has(secondaryActorId!));
    const actor = frame?.entities.get(secondaryActorId);
    if (!frame || !actor) return undefined;
    const nextFrame = demo.frames[demo.frames.indexOf(frame) + 1];
    const nextActor = nextFrame?.entities.get(secondaryActorId);
    const velocity = estimateActorVelocity(actor, nextActor, nextFrame && nextActor ? nextFrame.time - frame.time : 0.1)
      ?? (actor.old_origin ? estimateActorVelocity({ origin: actor.old_origin }, actor, 0.1) : undefined);
    return { id: secondaryActorId, origin: { ...actor.origin }, angles: { ...actor.angles }, frame: actor.frame,
      ...(velocity ? { velocity } : {}) };
  })();
  const initialStateWithActor = (firstRecordedActor && selectedActorId !== undefined) || secondaryObservedActor ? {
    ...initialState,
    initialActors: [
      ...(initialState?.initialActors ?? []),
      ...(firstRecordedActor && selectedActorId !== undefined ? [{
        id: selectedActorId,
        origin: { ...firstRecordedActor.origin },
        angles: { ...firstRecordedActor.angles },
        frame: firstRecordedActor.frame,
        ...(actorVelocity ? { velocity: actorVelocity } : {}),
      }] : []),
      ...(secondaryObservedActor && !initialState?.initialActors?.some((actor) => actor.id === secondaryObservedActor.id) ? [secondaryObservedActor] : []),
    ],
  } : initialState;
  return {
    protocol: demo.protocol,
    map,
    mapPath: demo.mapName,
    duration: demo.duration,
    points,
    ...(initialStateWithActor ? { initialState: initialStateWithActor } : {}),
    demo,
  };
}

/** The attract loop's player, a point a frame. */
export function attractLoop(): DemoPoint[] {
  if (loaded) return loaded;
  const buf = readFileSync(FULL_PAK_PATH);
  const pak = PakArchive.fromArrayBuffer('pak0.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const bytes = pak.readFile(ATTRACT_DEMO);
  loaded = demoPointsFromBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).points;
  return loaded;
}

export interface RetailDemoSpec {
  readonly id: string;
  readonly game: string;
  readonly demoPath: string;
  readonly readDemoBytes: () => Uint8Array;
  readonly readMapBytes: (mapPath: string) => Uint8Array | undefined;
}

const RETAIL_DEMO_PAKS: readonly [game: string, pak: string][] = [
  ['baseq2', 'pak0.pak'],
  ['xatrix', 'pak0.pak'],
  ['rogue', 'pak0.pak'],
  ['zaero', 'pak0.pak'],
];

const sharedPakCache = new Map<string, PakArchive>();

function loadCachedPak(filePath: string): PakArchive | undefined {
  if (!existsSync(filePath)) return undefined;
  let pak = sharedPakCache.get(filePath);
  if (!pak) {
    const buf = readFileSync(filePath);
    pak = PakArchive.fromArrayBuffer(filePath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    sharedPakCache.set(filePath, pak);
  }
  return pak;
}

/**
 * Resolve a map BSP from `RETAIL_GAMEDIR` using a single precedence order shared
 * between route generation and replay: loose file in `<game>/<mapPath>`, then
 * optional extra pak, then `<game>/pak0.pak`, then `baseq2/pak0.pak`.
 */
export function readRetailMapBytes(game: string, mapPath: string, extraPakPath?: string): Uint8Array | undefined {
  const loosePath = join(RETAIL_GAMEDIR, game, mapPath);
  if (existsSync(loosePath)) return new Uint8Array(readFileSync(loosePath));

  const tryPak = (filePath: string): Uint8Array | undefined => {
    const pak = loadCachedPak(filePath);
    if (!pak) return undefined;
    try {
      return pak.readFile(mapPath);
    } catch {
      return undefined;
    }
  };

  if (extraPakPath) {
    const fromExtra = tryPak(extraPakPath);
    if (fromExtra) return fromExtra;
  }
  const fromGamePak = tryPak(retailPakPath(game, 'pak0.pak'));
  if (fromGamePak) return fromGamePak;
  if (game !== 'baseq2') {
    return tryPak(retailPakPath('baseq2', 'pak0.pak'));
  }
  return undefined;
}

/** Discovers all .dm2 demos in RETAIL_GAMEDIR (~/.local/share/quake2), both inside PAKs and loose (e.g. jugfull). */
export function discoverRetailDemos(): RetailDemoSpec[] {
  const specs: RetailDemoSpec[] = [];

  for (const [game, pakName] of RETAIL_DEMO_PAKS) {
    const pakPath = retailPakPath(game, pakName);
    const pak = loadCachedPak(pakPath);
    if (!pak) continue;
    for (const entry of pak.listEntries()) {
      if (!entry.name.toLowerCase().endsWith('.dm2')) continue;
      const baseName = entry.name.replace(/^demos\//i, '').replace(/\.dm2$/i, '');
      specs.push({
        id: `${game}-${baseName}`,
        game,
        demoPath: entry.name,
        readDemoBytes: () => pak.readFile(entry.name),
        readMapBytes: (mapPath) => readRetailMapBytes(game, mapPath, pakPath),
      });
    }
  }

  // Loose demos (e.g. jugfull/demos/demo1.dm2, demo2.dm2)
  const jugDemos = ['demos/demo1.dm2', 'demos/demo2.dm2'];
  for (const rel of jugDemos) {
    const full = join(RETAIL_GAMEDIR, 'jugfull', rel);
    if (!existsSync(full)) continue;
    const baseName = rel.replace(/^demos\//i, '').replace(/\.dm2$/i, '');
    specs.push({
      id: `jugfull-${baseName}`,
      game: 'jugfull',
      demoPath: rel,
      readDemoBytes: () => new Uint8Array(readFileSync(full)),
      readMapBytes: (mapPath) => readRetailMapBytes('jugfull', mapPath),
    });
  }

  return specs;
}

export interface RecordedDemoRoute {
  readonly id: string;
  readonly game: string;
  readonly map: string;
  readonly protocol: number;
  readonly start: string;
  readonly lines: string[];
  readonly medianError: number;
  readonly maxError: number;
  readonly tickMs?: number;
  readonly ruleset?: 'rerelease' | 'v321';
  readonly skill?: number;
  readonly initialState?: ReplayInitialState;
}

/**
 * Generates usercmd route lines (40 Hz default, or custom `clFps` such as 60/90/120/125 Hz)
 * by steering a LocalHost player along a recorded demo's trajectory using `followDemo`.
 */
export function recordDemoUsercmds(opts: {
  id: string;
  game: string;
  map: string;
  protocol: number;
  mapBytes: Uint8Array;
  points: DemoPoint[];
  maxTicks?: number;
  god?: boolean;
  initialState?: ReplayInitialState;
  /** Optional parsed DemoTimeline used to detect already-cleared monsters in mid-level demos. */
  demo?: DemoTimeline;
  /** Client command rate in Hz (default 40 -> 25 ms; e.g. 125 -> 8 ms for classic Q2 physics). */
  clFps?: number;
  skill?: number;
  /** Engine gameplay ruleset (`'rerelease'` default, or `'v321'` for classic v3.20/3.21 demos). */
  ruleset?: 'rerelease' | 'v321';
}): RecordedDemoRoute {
  const { id, game, map, protocol, mapBytes, points } = opts;
  let initialState = opts.initialState ? { ...opts.initialState } : undefined;
  const cmdMsec = opts.clFps && opts.clFps > 0 ? Math.max(1, Math.min(25, Math.round(1000 / opts.clFps))) : 25;
  const stepSec = cmdMsec / 1000;
  const p0 = points[0]!;
  const startOrigin = { x: Math.round(p0.origin.x), y: Math.round(p0.origin.y), z: Math.round(p0.origin.z) };
  const startYaw = Math.round(p0.yaw);
  const start = `${startOrigin.x},${startOrigin.y},${startOrigin.z},${startYaw}`;
  const mapPath = `maps/${map}.bsp`;

  const host = new LocalHost({
    readFile: (p) => (p === mapPath ? mapBytes : undefined),
    seed: 5489,
    skill: opts.skill,
    ruleset: opts.ruleset,
  });
  host.loadMap(map);
  const player0 = host.player!;
  player0.origin = { ...startOrigin };
  player0.angles = { x: 0, y: startYaw, z: 0 };
  if (opts.god !== false) player0.flags |= 0x00000010; // FL_GODMODE
  host.map.world.link(player0);
  if (opts.demo) {
    const removedMonsters = detectRemovedMonstersForDemo(opts.demo, host);
    if (removedMonsters.length > 0) {
      initialState = { ...(initialState ?? {}), removedMonsters };
    }
  }
  if (initialState) {
    applyReplayInitialState(host, initialState);
  }

  const durationTicks = Math.max(1, Math.floor((points.at(-1)!.time || 0) / stepSec));
  const ticks = Math.min(opts.maxTicks ?? durationTicks, durationTicks);
  const lines: string[] = [];
  const errors: number[] = [];

  let lastWeaponFrameIdx = -1;
  const sampleEvery = Math.max(1, Math.round(0.5 / stepSec));
  for (let t = 0; t < ticks; t++) {
    const player = host.player!;
    const time = t * stepSec;
    const jumpHeld = ((player.client?.pm_flags ?? 0) & PMF_JUMP_HELD) !== 0;
    const c = followDemo(points, time, player.origin, !!player.groundentity, player.velocity, jumpHeld, cmdMsec, player.waterlevel ?? 0);
    const look = host.look(c.pitch, c.yaw);
    const frameIdx = Math.min(points.length - 1, Math.floor(time / 0.1));
    const wpnCmd = frameIdx !== lastWeaponFrameIdx ? points[frameIdx]?.weaponCmd : undefined;
    lastWeaponFrameIdx = frameIdx;
    const baseLine = [cmdMsec, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, c.up].join(' ');
    const line = wpnCmd ? `${baseLine} | ${wpnCmd}` : baseLine;
    lines.push(line);
    if (wpnCmd) {
      try {
        host.command(wpnCmd);
      } catch {
        // ignore if player doesn't own the weapon yet
      }
    }
    host.stepClientCmd(parseRouteCmd(line, t));
    if ((t + 1) % sampleEvery === 0) {
      const target = demoAt(points, (t + 1) * stepSec);
      const now = host.player!.origin;
      errors.push(Math.hypot(now.x - target.origin.x, now.y - target.origin.y));
    }
  }

  host.map.game.shutdown();
  const sorted = [...errors].sort((a, b) => a - b);
  const medianError = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const maxError = sorted[sorted.length - 1] ?? 0;

  return {
    id,
    game,
    map,
    protocol,
    start,
    lines,
    medianError,
    maxError,
    ...(cmdMsec !== 25 ? { tickMs: cmdMsec } : {}),
    ...(opts.ruleset && opts.ruleset !== 'rerelease' ? { ruleset: opts.ruleset } : {}),
    ...(opts.skill !== undefined ? { skill: opts.skill } : {}),
    ...(initialState ? { initialState } : {}),
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpYaw = (a: number, b: number, t: number) => {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return a + d * t;
};

/** Where the demo's player is at `time` seconds (clamped to the loop), lerped between frames. */
export function demoAt(points: DemoPoint[], time: number): DemoPoint {
  const t = Math.max(0, Math.min(points.at(-1)!.time, time));
  let i = points.findIndex((p) => p.time > t) - 1;
  if (i < 0) i = t >= points.at(-1)!.time ? points.length - 2 : 0;
  const a = points[i]!;
  const b = points[i + 1] ?? a;
  const k = b.time > a.time ? (t - a.time) / (b.time - a.time) : 0;
  // a jump of more than 256 units between frames is a teleport: no lerp
  const far = Math.hypot(b.origin.x - a.origin.x, b.origin.y - a.origin.y) > 256;
  const m = far ? 0 : k;
  return {
    time: t,
    origin: { x: lerp(a.origin.x, b.origin.x, m), y: lerp(a.origin.y, b.origin.y, m), z: lerp(a.origin.z, b.origin.z, m) },
    velocity: { x: lerp(a.velocity.x, b.velocity.x, k), y: lerp(a.velocity.y, b.velocity.y, k), z: lerp(a.velocity.z, b.velocity.z, k) },
    pitch: lerp(a.pitch, b.pitch, k),
    yaw: lerpYaw(a.yaw, b.yaw, k),
    ducked: a.ducked || b.ducked,
    onGround: a === b ? a.onGround : b.time - t < 1e-9 ? b.onGround : a.onGround,
    jumping: a.jumping,
    firing: a.firing,
    ...(a.grenadeOrigin && b.grenadeOrigin ? { grenadeOrigin: {
      x: lerp(a.grenadeOrigin.x, b.grenadeOrigin.x, m),
      y: lerp(a.grenadeOrigin.y, b.grenadeOrigin.y, m),
      z: lerp(a.grenadeOrigin.z, b.grenadeOrigin.z, m),
    } } : {}),
    handGrenadePriming: a === b ? a.handGrenadePriming : b.time - t < 1e-9 ? b.handGrenadePriming : a.handGrenadePriming ?? b.handGrenadePriming,
    handGrenadeViewModel: a === b ? a.handGrenadeViewModel : b.time - t < 1e-9 ? b.handGrenadeViewModel : a.handGrenadeViewModel ?? b.handGrenadeViewModel,
    gunFrame: a === b ? a.gunFrame : b.time - t < 1e-9 ? b.gunFrame : a.gunFrame,
    gunIndex: a === b ? a.gunIndex : b.time - t < 1e-9 ? b.gunIndex : a.gunIndex,
  };
}

const BUTTON_ATTACK = 1 << 0;
const BUTTON_JUMP = 1 << 3;
const BUTTON_CROUCH = 1 << 4;

function normalizeAngleRad(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Computes the 40 Hz usercmd that steers a player at `pos` along the recorded `.dm2` trajectory
 * using lookahead pursuit, optimal Quake II air-strafing (`cos(θ) = (300 - 7.5) / |vel|`),
 * frame-exact `BUTTON_JUMP` release for bunny-hopping & double-jumps, `BUTTON_CROUCH`,
 * `upmove` for swimming/ladders, and `BUTTON_ATTACK` firing.
 */
export function followDemo(
  points: DemoPoint[],
  time: number,
  pos: { x: number; y: number; z: number },
  onGround: boolean,
  vel?: { x: number; y: number; z: number },
  jumpHeld = false,
  cmdMsec = 25,
  waterlevel = 0,
): { forward: number; side: number; up: number; buttons: number; pitch: number; yaw: number } {
  const now = demoAt(points, time);
  const ahead = demoAt(points, time + 0.15);
  const grenadePriming = now.handGrenadePriming === true;

  const dx = ahead.origin.x - pos.x;
  const dy = ahead.origin.y - pos.y;
  const d = Math.hypot(dx, dy);
  const dm2Speed = Math.hypot(now.velocity.x, now.velocity.y);
  const liveSpeed = vel ? Math.hypot(vel.x, vel.y) : 0;
  let speed = Math.min(400, d * 8);
  let moveYaw = Math.atan2(dy, dx);
  const aimYaw = (now.yaw * Math.PI) / 180;

  // Optimal Quake II air-strafe: when airborne and the demo runner is actually strafe-jumping
  // well above normal 300 u/s run speed (>330 u/s), angle wishdir at cos(θ) = (300 - accelspeed) / |vel|.
  if (!onGround && vel && dm2Speed > 330 && liveSpeed > 150 && liveSpeed < dm2Speed - 5) {
    const velYaw = Math.atan2(vel.y, vel.x);
    const desiredTurn = normalizeAngleRad(moveYaw - velYaw);
    if (Math.abs(desiredTurn) < 1.6) {
      const accelSpeed = (cmdMsec / 1000) * 300;
      const cosOpt = Math.min(1, Math.max(0, (300 - accelSpeed) / liveSpeed));
      const thetaOpt = Math.acos(cosOpt);
      const sign = desiredTurn >= 0 ? 1 : -1;
      const strafeAngle = Math.max(thetaOpt, Math.min(Math.abs(desiredTurn), Math.PI * 0.5));
      moveYaw = velYaw + sign * strafeAngle;
      speed = 400;
    }
  }

  const rel = moveYaw - aimYaw;
  const wantCrouch = !!now.ducked;

  // Frame-exact jump & double-jump: only press BUTTON_JUMP when on ground & JumpHeld is clear
  // (or swimming/climbing a ladder), and release immediately in mid-air so JumpHeld resets before landing/ledge contact.
  const wantGroundJump = onGround && !jumpHeld && (now.jumping || now.origin.z - pos.z > 20);
  const onLadder = vel !== undefined && !onGround && liveSpeed < 100 && dm2Speed < 120;
  const wantSwimUp = (waterlevel > 0 || onLadder) && !onGround && now.velocity.z > 80 && pos.z < now.origin.z - 8;
  const wantJump = !wantCrouch && (wantGroundJump || wantSwimUp);

  let buttons = 0;
  if (now.firing || grenadePriming) buttons |= BUTTON_ATTACK;
  if (wantJump) buttons |= BUTTON_JUMP;
  if (wantCrouch) buttons |= BUTTON_CROUCH;

  let up = 0;
  if (wantCrouch) {
    up = -200;
  } else if (wantJump) {
    up = 200;
  } else if ((waterlevel > 0 || onLadder) && !onGround && now.velocity.z < -80 && pos.z > now.origin.z + 8) {
    up = -200;
  }

  return {
    forward: Math.round(speed * Math.cos(rel)),
    side: Math.round(-speed * Math.sin(rel)),
    up,
    buttons,
    pitch: now.pitch,
    yaw: now.yaw,
  };
}
