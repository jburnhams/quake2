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
  /** True when the recorded player is jumping (`PMF_JUMP_HELD` or strong upward impulse). */
  jumping?: boolean;
  /** True when the recorded player fired a weapon during the transition into this snapshot. */
  firing?: boolean;
  /** True when `BUTTON_ATTACK` should remain held through this frame (hand grenade pull/hold, rapid-fire bursts). */
  fireHold?: boolean;
  /** Quake II `use <weapon>` command executed during the transition into this snapshot. */
  weaponCmd?: string;
  /** Extra timed console commands (e.g. `use quad damage`, `use power shield`) executed during the transition into this snapshot. */
  extraCmds?: string[];
  /** Recorded viewmodel path (`STAT`/playerstate `gun_index`) on this snapshot. */
  gunModel?: string;
  /** Recorded viewmodel frame (`gun_frame`) on this snapshot. */
  gunFrame?: number;
  /** Recorded player health (`STAT_HEALTH`, stats[1]) on this 10 Hz snapshot. */
  health?: number;
  /** Recorded active-weapon ammo (`STAT_AMMO`, stats[3]) on this 10 Hz snapshot. */
  ammo?: number;
  /** Recorded player armor (`STAT_ARMOR`, stats[5]) on this 10 Hz snapshot. */
  armor?: number;
  /** True when the `.dm2` recorded an item pickup (`STAT_PICKUP_ICON`, stats[7] != 0) on this frame. */
  pickup?: boolean;
  /** Total origin displacement (Quake units) of tracked `*` brush entities moving into this frame. */
  moverDelta?: number;
  /** True when a tracked `*` brush entity transitions from stationary to moving into this frame. */
  moverActivated?: boolean;
  /** Inline brush model names (`*N`) of tracked brush entities transitioning from stationary to moving into this frame. */
  activatedMoverModels?: string[];
  /** True when vertical velocity in this frame suggests a double-jump or ramp-jump boost. */
  doubleJumpHint?: boolean;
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
const PM_FREEZE = 4;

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

const EF_QUAD = 0x00008000;
const EF_PENT = 0x00010000;
const CS_ITEMS = 1056;
const MZ_SILENCED = 128;
/** MZ_LOGIN (9), MZ_LOGOUT (10), MZ_RESPAWN (11), MZ_ITEMRESPAWN (15) are teleport/spawn flashes, not weapon fire. */
const NON_FIRING_MZ = new Set([9, 10, 11, 15]);
const RAPID_FIRE_RE = /v_machn|v_chain(?!f)|v_hyperb/i;

/** Q2 v3.21 VWep index order (`(s.skinnum >> 8) & 0xff`, `WEAP_*` in `g_local.h`). */
const VWEP_TO_VIEWMODEL: readonly (string | undefined)[] = [
  undefined,
  'v_blast', // 1 WEAP_BLASTER
  'v_shotg', // 2 WEAP_SHOTGUN
  'v_shotg2', // 3 WEAP_SUPERSHOTGUN
  'v_machn', // 4 WEAP_MACHINEGUN
  'v_chain', // 5 WEAP_CHAINGUN
  'v_handgr', // 6 WEAP_GRENADES
  'v_launch', // 7 WEAP_GRENADELAUNCHER
  'v_rocket', // 8 WEAP_ROCKETLAUNCHER
  'v_hyperb', // 9 WEAP_HYPERBLASTER
  'v_rail', // 10 WEAP_RAILGUN
  'v_bfg', // 11 WEAP_BFG
];

/** v3.21 `p_weapon.c` `Weapon_Generic` putaway start frame and frame count (`deactLast - deactFirst + 1`). */
const WEAPON_DEACTIVATE: readonly [RegExp, { deactFirst: number; deactLen: number }][] = [
  [/v_blast/i, { deactFirst: 53, deactLen: 3 }],
  [/v_shotg2/i, { deactFirst: 58, deactLen: 4 }],
  [/v_shotg/i, { deactFirst: 37, deactLen: 3 }],
  [/v_machn/i, { deactFirst: 46, deactLen: 4 }],
  [/v_chain(?!f)/i, { deactFirst: 62, deactLen: 3 }],
  [/v_handgr/i, { deactFirst: -1, deactLen: 0 }],
  [/v_launch/i, { deactFirst: 60, deactLen: 5 }],
  [/v_rocket/i, { deactFirst: 51, deactLen: 4 }],
  [/v_hyperb/i, { deactFirst: 50, deactLen: 4 }],
  [/v_rail/i, { deactFirst: 57, deactLen: 5 }],
  [/v_bfg/i, { deactFirst: 56, deactLen: 3 }],
];

const CANONICAL_VIEWMODELS: readonly RegExp[] = [
  /v_shotg2/i,
  /v_shotg/i,
  /v_machn/i,
  /v_chainf/i,
  /v_chain/i,
  /v_handgr/i,
  /v_launch/i,
  /v_rocket/i,
  /v_hyperb/i,
  /v_rail/i,
  /v_bfg/i,
  /v_blast/i,
];

function canonicalViewmodel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  for (const re of CANONICAL_VIEWMODELS) {
    const m = model.match(re);
    if (m) return m[0].toLowerCase();
  }
  return undefined;
}

function weaponDeactivateInfo(model: string | undefined): { deactFirst: number; deactLen: number } | undefined {
  if (!model) return undefined;
  for (const [re, info] of WEAPON_DEACTIVATE) {
    if (re.test(model)) return info;
  }
  return undefined;
}

function viewerVwepModel(frame: DemoTimeline['frames'][number], viewer: number): string | undefined {
  const ent = frame.entities?.get?.(viewer);
  if (!ent) return undefined;
  const idx = (ent.skinnum >> 8) & 0xff;
  return VWEP_TO_VIEWMODEL[idx];
}

/** Detects a level-stitch artifact on frame 0 (e.g. `biggun.dm2` f0..4) where `gun_index` disagrees with VWep. */
function detectInitialStitchEnd(frames: readonly DemoTimeline['frames'][number][], demo: DemoTimeline): { vwepModel?: string; stitchEnd: number } {
  const f0 = frames[0];
  if (!f0) return { stitchEnd: 0 };
  const vwep0 = viewerVwepModel(f0, demo.viewer);
  const gm0 = f0.player.gun_index > 0 ? demo.modelName(f0.player.gun_index) : undefined;
  const canon0 = canonicalViewmodel(gm0);
  if (!vwep0 || !canon0 || canon0 === vwep0) {
    return { stitchEnd: 0 };
  }
  const maxScan = Math.min(10, frames.length - 1);
  for (let j = 1; j <= maxScan; j++) {
    const mj = frames[j]!.player.gun_index > 0 ? demo.modelName(frames[j]!.player.gun_index) : undefined;
    if (canonicalViewmodel(mj) === vwep0) {
      return { vwepModel: vwep0, stitchEnd: j };
    }
  }
  return { vwepModel: vwep0, stitchEnd: 0 };
}

/** Trims trailing `PM_FREEZE` intermission frames (or a trailing `>800u` single-frame teleport on the last 1–2 frames). */
function trimIntermissionFrames(
  frames: readonly DemoTimeline['frames'][number][],
  protocol = 34,
): {
  activeFrames: readonly DemoTimeline['frames'][number][];
  exitsLevel: boolean;
} {
  // Rerelease protocol 2023 uses PmType.Freeze = 6 (4 is Dead); legacy Q2 protocols use PM_FREEZE = 4.
  const freezeType = protocol === 2023 ? 6 : PM_FREEZE;
  let trimmedLen = frames.length;
  let exitsLevel = false;
  while (trimmedLen > 1 && frames[trimmedLen - 1]!.player.pm_type === freezeType) {
    trimmedLen--;
    exitsLevel = true;
  }
  if (!exitsLevel && trimmedLen > 1) {
    for (let k = Math.max(1, trimmedLen - 2); k < trimmedLen; k++) {
      const a = frames[k - 1]!.player.origin;
      const b = frames[k]!.player.origin;
      if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 800) {
        trimmedLen = k;
        exitsLevel = true;
        break;
      }
    }
  }
  return { activeFrames: trimmedLen === frames.length ? frames : frames.slice(0, trimmedLen), exitsLevel };
}

const AMMO_BY_WEAPON_NAME: Record<string, string> = {
  shotgun: 'shells',
  'super shotgun': 'shells',
  machinegun: 'bullets',
  chaingun: 'bullets',
  grenades: 'grenades',
  'grenade launcher': 'grenades',
  'rocket launcher': 'rockets',
  hyperblaster: 'cells',
  railgun: 'slugs',
  bfg10k: 'cells',
};

const DEFAULT_AMMO_CAPS: ReadonlyArray<readonly [string, number]> = [
  ['bullets', 200],
  ['shells', 100],
  ['rockets', 50],
  ['grenades', 50],
  ['cells', 200],
  ['slugs', 50],
];

const BANDOLIER_AMMO_CAPS: ReadonlyArray<readonly [string, number]> = [
  ['bullets', 250],
  ['shells', 150],
  ['rockets', 50],
  ['grenades', 50],
  ['cells', 250],
  ['slugs', 75],
];

const CARRYOVER_SELECTED_ITEMS = new Set([
  'rebreather',
  'envirosuit',
  'environment suit',
  'quad damage',
  'invulnerability',
  'silencer',
  'power shield',
  'power screen',
  'adrenaline',
]);

const KEY_CLASSNAME_TO_ITEM: Record<string, string> = {
  key_power_cube: 'power cube',
  key_pyramid: 'pyramid key',
  key_pass: 'security pass',
  key_head: "commander's head",
  key_commander_head: "commander's head",
  key_data_spinner: 'data spinner',
  key_data_cd: 'data cd',
  key_blue_key: 'blue key',
  key_red_key: 'red key',
  key_airstrike_target: 'airstrike marker',
};

interface BspEntityDict {
  [key: string]: string;
}

function parseBspEntities(mapBytes: Uint8Array): BspEntityDict[] {
  if (mapBytes.byteLength < 16) return [];
  const view = new DataView(mapBytes.buffer, mapBytes.byteOffset, mapBytes.byteLength);
  const offset = view.getInt32(8, true);
  const len = view.getInt32(12, true);
  if (offset < 0 || len <= 0 || offset + len > mapBytes.byteLength) return [];
  const text = new TextDecoder('ascii').decode(mapBytes.subarray(offset, offset + len));
  const ents: BspEntityDict[] = [];
  for (const m of text.matchAll(/\{([^}]*)\}/g)) {
    const obj: BspEntityDict = {};
    for (const kv of m[1]!.matchAll(/"([^"]*)"\s*"([^"]*)"/g)) {
      obj[kv[1]!] = kv[2]!;
    }
    ents.push(obj);
  }
  return ents;
}

function parseBspModelBounds(
  mapBytes: Uint8Array,
): Array<{ mins: { x: number; y: number; z: number }; maxs: { x: number; y: number; z: number } }> {
  // IBSP header stores lump 13 (LUMP_MODELS) at offset 8 + 13 * 8 = 112; each dmodel_t is 48 bytes.
  if (mapBytes.byteLength < 120) return [];
  const view = new DataView(mapBytes.buffer, mapBytes.byteOffset, mapBytes.byteLength);
  const offset = view.getInt32(112, true);
  const len = view.getInt32(116, true);
  if (offset < 0 || len <= 0 || offset + len > mapBytes.byteLength) return [];
  const count = Math.floor(len / 48);
  const out: Array<{ mins: { x: number; y: number; z: number }; maxs: { x: number; y: number; z: number } }> = [];
  for (let i = 0; i < count; i++) {
    const base = offset + i * 48;
    out.push({
      mins: { x: view.getFloat32(base, true), y: view.getFloat32(base + 4, true), z: view.getFloat32(base + 8, true) },
      maxs: { x: view.getFloat32(base + 12, true), y: view.getFloat32(base + 16, true), z: view.getFloat32(base + 20, true) },
    });
  }
  return out;
}

function parseBspVec(s: string | undefined): { x: number; y: number; z: number } {
  if (!s) return { x: 0, y: 0, z: 0 };
  const p = s.trim().split(/\s+/).map(Number);
  return { x: p[0] || 0, y: p[1] || 0, z: p[2] || 0 };
}

function angleDeltaDeg(a: number, b: number): number {
  const d = (b - a) % 360;
  return d > 180 ? d - 360 : d < -180 ? d + 360 : d;
}

function pickupNameAtFrame(demo: DemoTimeline, fr: DemoTimeline['frames'][number]): string | undefined {
  const idx = fr.player.stats[8];
  if (!idx || !demo.itemName) return undefined;
  return demo.itemName(idx - CS_ITEMS)?.trim().toLowerCase() || undefined;
}

function computePowerupTimerSec(
  demo: DemoTimeline,
  frames: readonly DemoTimeline['frames'][number][],
  iconName: string,
): number | undefined {
  const f0 = frames[0];
  if (!f0 || !demo.imageName) return undefined;
  const ti0 = f0.player.stats[9] ? demo.imageName(f0.player.stats[9]) : undefined;
  if (ti0 !== iconName) return undefined;
  const base = f0.player.stats[10] ?? 0;
  const maxScan = Math.min(10, frames.length - 1);
  for (let k = 1; k <= maxScan; k++) {
    const fk = frames[k]!;
    const tik = fk.player.stats[9] ? demo.imageName(fk.player.stats[9]) : undefined;
    if (tik === iconName && (fk.player.stats[10] ?? 0) < base) {
      return Math.round((base + k * 0.1) * 10) / 10;
    }
  }
  return Math.round((base + 0.5) * 10) / 10;
}

/** Collects mid-demo timed item commands (`extraCmds`) indexed by 10 Hz timestamp bucket. */
function collectMidDemoExtraCmds(
  demo: DemoTimeline,
  frames: readonly DemoTimeline['frames'][number][],
  powerArmorOnFrame0: boolean,
): Map<number, string[]> {
  const extraCmdsByBucket = new Map<number, string[]>();
  const pushCmd = (bucket: number, cmd: string) => {
    if (bucket <= 0) return;
    let list = extraCmdsByBucket.get(bucket);
    if (!list) {
      list = [];
      extraCmdsByBucket.set(bucket, list);
    }
    if (!list.includes(cmd)) list.push(cmd);
  };

  const maxBucket = frames.length > 0 ? Math.round(frames[frames.length - 1]!.time * 10) : 0;
  const sounds = demo.sounds ?? [];
  const quadSoundFrames = new Set<number>();
  const pentSoundFrames = new Set<number>();
  const power1SoundFrames = new Set<number>();
  for (const s of sounds) {
    if (s.entity !== demo.viewer) continue;
    const fi = Math.round(s.time * 10);
    if (fi <= 0 || fi > maxBucket) continue;
    if (s.name === 'items/damage.wav') quadSoundFrames.add(fi);
    else if (s.name === 'items/protect.wav') pentSoundFrames.add(fi);
    else if (s.name === 'misc/power1.wav') power1SoundFrames.add(fi);
  }

  let prevEff = frames[0]?.entities?.get?.(demo.viewer)?.effects ?? 0;
  let lastQuadOn = (prevEff & EF_QUAD) !== 0 ? Math.round(frames[0]!.time * 10) : -100;
  let lastPentOn = (prevEff & EF_PENT) !== 0 ? Math.round(frames[0]!.time * 10) : -100;
  let prevTi = frames[0]?.player.stats[9] ? demo.imageName?.(frames[0].player.stats[9]) : undefined;
  let prevTimer = frames[0]?.player.stats[10] ?? 0;

  for (let i = 1; i < frames.length; i++) {
    const fr = frames[i]!;
    const bucket = Math.round(fr.time * 10);
    const eff = fr.entities?.get?.(demo.viewer)?.effects ?? 0;
    const ti = fr.player.stats[9] ? demo.imageName?.(fr.player.stats[9]) : undefined;
    const timer = fr.player.stats[10] ?? 0;

    // Detect sound/fresh-timer activations independently of 0->1 effect transitions so extensions are preserved.
    const freshQuadTimer = ti === 'p_quad' && (prevTi !== 'p_quad' || timer > prevTimer + 1);
    const quadEdge = (prevEff & EF_QUAD) === 0 && (eff & EF_QUAD) !== 0;
    if (quadSoundFrames.has(bucket) || freshQuadTimer || (quadEdge && bucket - lastQuadOn > 10)) {
      pushCmd(bucket, 'use quad damage');
    }
    const freshPentTimer = ti === 'p_invulnerability' && (prevTi !== 'p_invulnerability' || timer > prevTimer + 1);
    const pentEdge = (prevEff & EF_PENT) === 0 && (eff & EF_PENT) !== 0;
    if (pentSoundFrames.has(bucket) || freshPentTimer || (pentEdge && bucket - lastPentOn > 10)) {
      pushCmd(bucket, 'use invulnerability');
    }
    if (!powerArmorOnFrame0 && power1SoundFrames.has(bucket)) {
      pushCmd(bucket, 'use power shield');
    }

    if ((eff & EF_QUAD) !== 0) lastQuadOn = bucket;
    if ((eff & EF_PENT) !== 0) lastPentOn = bucket;
    prevEff = eff;
    prevTi = ti;
    prevTimer = timer;
  }

  return extraCmdsByBucket;
}

/** Derives known mid-level world and player state from a `.dm2` recording. */
export function extractInitialStateFromDemo(demo: DemoTimeline, mapBytes?: Uint8Array): ReplayInitialState | undefined {
  const { activeFrames } = trimIntermissionFrames(demo.frames, demo.protocol);
  const f0 = activeFrames[0];
  if (!f0) return undefined;
  const p = f0.player;
  const state: ReplayInitialState & {
    maxHealth?: number;
    powerArmor?: 'screen' | 'shield';
    quadSec?: number;
    invulnSec?: number;
    enviroSec?: number;
    breatherSec?: number;
  } = {};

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
  // Adrenaline raises max_health above 100 (typically 101..110) without Megahealth's -1 HP/sec decay.
  if (typeof health === 'number' && health > 100 && health <= 110) {
    const scanEnd = Math.min(15, activeFrames.length - 1);
    let decayed = false;
    let prevH = health;
    for (let k = 1; k <= scanEnd; k++) {
      const fk = activeFrames[k]!;
      const hk = fk.player.stats[1];
      if (typeof hk !== 'number') continue;
      const tookDamageFlash = ((fk.player.stats[15] ?? 0) & 1) !== 0;
      if (hk < prevH && !tookDamageFlash && hk >= health - 2 && prevH - hk <= 1) {
        decayed = true;
        break;
      }
      prevH = hk;
    }
    if (!decayed) {
      state.maxHealth = health;
    }
  }

  // Dual armor / Power Shield blink scan over frames[0..15] (stops on armor/cell/power pickup,
  // power-armor activation sound, or health drop).
  const initialPower1SoundBuckets = new Set<number>();
  for (const s of demo.sounds ?? []) {
    if (s.entity === demo.viewer && s.name === 'misc/power1.wav') {
      const b = Math.round(s.time * 10);
      if (b > 0) initialPower1SoundBuckets.add(b);
    }
  }
  let regularArmor: number | undefined;
  let armorType: 'jacket' | 'combat' | 'body' | undefined;
  let powerArmor: 'screen' | 'shield' | undefined;
  let cellsFromShield: number | undefined;
  let prevStats8 = p.stats[8] ?? 0;
  let prevScanHealth = p.stats[1];
  const armorScanEnd = Math.min(15, activeFrames.length - 1);
  for (let k = 0; k <= armorScanEnd; k++) {
    const pk = activeFrames[k]!.player;
    if (k > 0) {
      if (initialPower1SoundBuckets.has(Math.round(activeFrames[k]!.time * 10))) break;
      const hk = pk.stats[1];
      if (typeof hk === 'number' && typeof prevScanHealth === 'number' && hk < prevScanHealth) break;
      const s8 = pk.stats[8] ?? 0;
      if (s8 !== 0 && s8 !== prevStats8) {
        const pname = pickupNameAtFrame(demo, activeFrames[k]!);
        if (pname && /armor|cell|power|ammo pack|bandolier/i.test(pname)) break;
      }
      prevStats8 = s8;
      prevScanHealth = hk;
    }
    const count = pk.stats[5];
    const iconIdx = pk.stats[4];
    const icon = iconIdx && demo.imageName ? demo.imageName(iconIdx) : undefined;
    if (icon) {
      if (/powershield/i.test(icon)) {
        powerArmor = 'shield';
        if (cellsFromShield === undefined && typeof count === 'number' && count > 0) cellsFromShield = count;
      } else if (/powerscreen/i.test(icon)) {
        powerArmor = 'screen';
        if (cellsFromShield === undefined && typeof count === 'number' && count > 0) cellsFromShield = count;
      } else if (/body/i.test(icon)) {
        armorType = 'body';
        if (regularArmor === undefined && typeof count === 'number' && count > 0) regularArmor = count;
      } else if (/combat/i.test(icon)) {
        armorType = 'combat';
        if (regularArmor === undefined && typeof count === 'number' && count > 0) regularArmor = count;
      } else if (/jacket/i.test(icon)) {
        armorType = 'jacket';
        if (regularArmor === undefined && typeof count === 'number' && count > 0) regularArmor = count;
      }
    }
  }
  if (regularArmor !== undefined && regularArmor > 0) {
    state.armor = regularArmor;
    if (armorType) state.armorType = armorType;
  } else if (powerArmor === undefined && typeof p.stats[5] === 'number' && p.stats[5] > 0) {
    // Preserve legacy behavior for minimal mock timelines without imageName / power-armor icon.
    const f0Icon = p.stats[4] && demo.imageName ? demo.imageName(p.stats[4]) : undefined;
    if (!f0Icon || !/power(shield|screen)/i.test(f0Icon)) {
      state.armor = p.stats[5];
    }
  }
  if (powerArmor !== undefined) {
    state.powerArmor = powerArmor;
  }

  // `p_hud.c`: STAT_HELPICON shows the weapon icon when `fov <= 91` iff `hand == CENTER_HANDED` (2).
  if ((p.fov ?? 90) <= 91 && p.stats[11] && demo.imageName) {
    const helpIcon = demo.imageName(p.stats[11]);
    if (helpIcon && /^(w_|a_grenades)/i.test(helpIcon)) {
      state.hand = 2;
    }
  }

  // Active frame-0 powerup timers.
  const quadSec = computePowerupTimerSec(demo, activeFrames, 'p_quad');
  if (quadSec !== undefined) state.quadSec = quadSec;
  const invulnSec = computePowerupTimerSec(demo, activeFrames, 'p_invulnerability');
  if (invulnSec !== undefined) state.invulnSec = invulnSec;
  const enviroSec = computePowerupTimerSec(demo, activeFrames, 'p_envirosuit');
  if (enviroSec !== undefined) state.enviroSec = enviroSec;
  const breatherSec = computePowerupTimerSec(demo, activeFrames, 'p_rebreather');
  if (breatherSec !== undefined) state.breatherSec = breatherSec;

  // Handle masked EF_PENT when Quad masks STAT_TIMER_ICON (e.g. `mine4.dm2`).
  const viewerEnt0 = f0.entities?.get?.(demo.viewer);
  if (((viewerEnt0?.effects ?? 0) & EF_PENT) !== 0 && state.invulnSec === undefined) {
    let foundPent: number | undefined;
    for (let k = 1; k < activeFrames.length; k++) {
      const fk = activeFrames[k]!;
      const tik = fk.player.stats[9] ? demo.imageName?.(fk.player.stats[9]) : undefined;
      if (tik === 'p_invulnerability') {
        const base = fk.player.stats[10] ?? 0;
        let frac = 0.5;
        for (let m = k + 1; m <= Math.min(k + 10, activeFrames.length - 1); m++) {
          const tim = activeFrames[m]!.player.stats[9] ? demo.imageName?.(activeFrames[m]!.player.stats[9]) : undefined;
          if (tim === 'p_invulnerability' && (activeFrames[m]!.player.stats[10] ?? 0) < base) {
            frac = (m - k) * 0.1;
            break;
          }
        }
        foundPent = Math.round((base + frac + k * 0.1) * 10) / 10;
        break;
      }
      const effk = fk.entities?.get?.(demo.viewer)?.effects ?? 0;
      if ((effk & EF_PENT) === 0) {
        let staysOff = true;
        for (let m = k + 1; m <= Math.min(k + 8, activeFrames.length - 1); m++) {
          if (((activeFrames[m]!.entities?.get?.(demo.viewer)?.effects ?? 0) & EF_PENT) !== 0) {
            staysOff = false;
            break;
          }
        }
        if (staysOff) {
          foundPent = Math.round(k * 0.1 * 10) / 10;
          break;
        }
      }
    }
    state.invulnSec = foundPent ?? 30;
  }

  const { vwepModel, stitchEnd } = detectInitialStitchEnd(activeFrames, demo);
  const f0GunModel = vwepModel ?? (p.gun_index > 0 ? demo.modelName(p.gun_index) : undefined);
  const weaponCmd = useCmdForViewmodel(f0GunModel);
  if (weaponCmd && weaponCmd !== 'use blaster') {
    state.weaponCmd = weaponCmd;
  }
  if (p.delta_angles) {
    state.delta_angles = { ...p.delta_angles };
  }

  const sounds = demo.sounds ?? [];
  const f0PickupSounds = new Set<string>();
  const keyUseFrames: number[] = [];
  for (const s of sounds) {
    if (s.entity !== demo.viewer) continue;
    const fi = Math.round(s.time * 10);
    if (fi === 0 && /pkup\.wav$/i.test(s.name)) f0PickupSounds.add(s.name);
    if (s.name === 'misc/keyuse.wav' && fi >= 0 && fi < activeFrames.length) {
      keyUseFrames.push(fi);
    }
  }

  const extraCmdsByFrame = collectMidDemoExtraCmds(demo, activeFrames, powerArmor !== undefined);

  // Track pickups before each weapon's first wield frame so mid-demo pickups are not added to
  // initial carry-over weapons or initial ammo.
  const giveSet = new Set<string>();
  const ammo: Record<string, number> = {};
  const pickedUpItems = new Set<string>();
  const pickedUpAmmo = new Set<string>();
  const recordPickup = (name: string) => {
    pickedUpItems.add(name);
    if (KNOWN_AMMO_NAMES.has(name)) {
      pickedUpAmmo.add(name);
    } else if (name in AMMO_BY_WEAPON_NAME) {
      pickedUpAmmo.add(AMMO_BY_WEAPON_NAME[name]!);
    } else if (name === 'bandolier') {
      for (const a of ['bullets', 'shells', 'cells', 'slugs']) pickedUpAmmo.add(a);
    } else if (name === 'ammo pack') {
      for (const a of ['bullets', 'shells', 'grenades', 'rockets', 'cells', 'slugs']) pickedUpAmmo.add(a);
    }
  };

  let lastPkRaw = 0;
  for (let i = 0; i < activeFrames.length; i++) {
    const fr = activeFrames[i]!;
    const pkRaw = fr.player.stats[8] ?? 0;
    if (pkRaw !== 0 && ((i > 0 && pkRaw !== lastPkRaw) || (i === 0 && f0PickupSounds.size > 0))) {
      const pname = pickupNameAtFrame(demo, fr);
      if (pname) recordPickup(pname);
    }
    lastPkRaw = pkRaw;

    // Grant timed items activated mid-demo without a prior same-demo pickup.
    const extraCmds = extraCmdsByFrame.get(i);
    if (extraCmds) {
      for (const c of extraCmds) {
        const item = c.replace(/^use\s+/i, '').trim().toLowerCase();
        if (item && !pickedUpItems.has(item)) {
          giveSet.add(item);
        }
      }
    }

    // Skip initial movie-stitch frames (`biggun.dm2` f0..4) for carry-over weapon & ammo inference.
    if (i > 0 && i < stitchEnd) continue;
    const m = i === 0 && vwepModel
      ? vwepModel
      : fr.player.gun_index > 0
        ? demo.modelName(fr.player.gun_index)
        : undefined;
    const cmd = useCmdForViewmodel(m);
    const wName = cmd ? cmd.replace(/^use\s+/i, '').trim().toLowerCase() : undefined;
    if (wName && wName !== 'blaster' && !pickedUpItems.has(wName)) {
      giveSet.add(wName);
    }
    const ammoName = ammoNameForViewmodel(m);
    const count = fr.player.stats[3];
    if (i >= stitchEnd && ammoName && ammo[ammoName] === undefined && !pickedUpAmmo.has(ammoName) && typeof count === 'number' && count > 0) {
      ammo[ammoName] = count;
    }
  }

  // Carry-over selected usable item on frame 0 (e.g. rebreather, environment suit, quad damage, power shield).
  if (p.stats[12] && demo.itemName) {
    const selName = demo.itemName(p.stats[12])?.trim().toLowerCase();
    if (selName && CARRYOVER_SELECTED_ITEMS.has(selName) && !pickedUpItems.has(selName)) {
      giveSet.add(selName);
    }
  }

  if (cellsFromShield !== undefined && cellsFromShield > 0 && ammo.cells === undefined) {
    ammo.cells = cellsFromShield;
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

  // Add Bandolier or Ammo Pack when starting ammo exceeds default carrying caps.
  const exceedsCaps = (caps: ReadonlyArray<readonly [string, number]>) =>
    caps.some(([k, cap]) => (ammo[k] ?? 0) > cap);
  if (exceedsCaps(BANDOLIER_AMMO_CAPS)) {
    giveSet.add('ammo pack');
  } else if (exceedsCaps(DEFAULT_AMMO_CAPS)) {
    giveSet.add('bandolier');
  }

  const bspEnts = mapBytes ? parseBspEntities(mapBytes) : undefined;
  const bspModelBounds = mapBytes ? parseBspModelBounds(mapBytes) : [];
  const bspByModel = new Map<string, BspEntityDict>();
  const bspPathCornerByName = new Map<string, BspEntityDict>();
  const bspStarts: Array<{ x: number; y: number; z: number }> = [];
  if (bspEnts) {
    for (const e of bspEnts) {
      if (e.model && e.model.startsWith('*')) bspByModel.set(e.model, e);
      if (e.classname === 'info_player_start') bspStarts.push(parseBspVec(e.origin));
      if (e.classname === 'path_corner' && e.targetname && !bspPathCornerByName.has(e.targetname)) {
        bspPathCornerByName.set(e.targetname, e);
      }
    }

    // Detect cross-level keys from `misc/keyuse.wav` when the key was not picked up earlier in the demo.
    if (keyUseFrames.length > 0) {
      const pickedBeforeFrame = new Map<number, Set<string>>();
      const runningPicked = new Set<string>();
      const keySet = new Set(keyUseFrames);
      let pkPrev = 0;
      for (let i = 0; i < activeFrames.length; i++) {
        const pkRaw = activeFrames[i]!.player.stats[8] ?? 0;
        if (pkRaw !== 0 && ((i > 0 && pkRaw !== pkPrev) || (i === 0 && f0PickupSounds.size > 0))) {
          const pname = pickupNameAtFrame(demo, activeFrames[i]!);
          if (pname) runningPicked.add(pname);
        }
        pkPrev = pkRaw;
        if (keySet.has(i)) pickedBeforeFrame.set(i, new Set(runningPicked));
      }
      const keyTriggers = bspEnts.filter((e) => e.classname === 'trigger_key' && e.item && e.item in KEY_CLASSNAME_TO_ITEM);
      for (const fi of keyUseFrames) {
        const pos = activeFrames[fi]!.player.origin;
        let bestItem: string | undefined;
        let bestDist = 600;
        for (const trig of keyTriggers) {
          const to = parseBspVec(trig.origin);
          const dist = Math.hypot(to.x - pos.x, to.y - pos.y, to.z - pos.z);
          if (dist < bestDist) {
            bestDist = dist;
            bestItem = KEY_CLASSNAME_TO_ITEM[trig.item!];
          }
        }
        if (bestItem && !pickedBeforeFrame.get(fi)?.has(bestItem)) {
          giveSet.add(bestItem);
        }
      }
    }
  }

  if (weaponCmd && weaponCmd !== 'use blaster') {
    giveSet.delete(weaponCmd.replace(/^use\s+/i, '').trim().toLowerCase());
  }
  if (giveSet.size > 0) {
    state.giveItems = [...giveSet].sort();
  }
  if (Object.keys(ammo).length > 0) {
    state.ammo = ammo;
  }

  const movedBrushes: ReplayMovedBrush[] = [];
  const seenBrushModels = new Set<string>();
  const nextFrame = activeFrames.find((fr) => fr.serverFrame > f0.serverFrame);
  let f0HasStaticDisplacedDoor = false;
  for (const ent of f0.entities?.values?.() ?? []) {
    const model = ent.modelindex > 0 ? demo.modelName?.(ent.modelindex) : undefined;
    if (!model || !model.startsWith('*')) continue;
    seenBrushModels.add(model);
    const next = nextFrame?.entities?.get?.(ent.number);
    const dt = nextFrame && next ? nextFrame.time - f0.time : 0;
    const velocity = next && dt > 0
      ? { x: (next.origin.x - ent.origin.x) / dt, y: (next.origin.y - ent.origin.y) / dt, z: (next.origin.z - ent.origin.z) / dt }
      : undefined;
    const angularVelocity = next && dt > 0
      ? { x: angleDeltaDeg(ent.angles.x, next.angles.x) / dt, y: angleDeltaDeg(ent.angles.y, next.angles.y) / dt, z: angleDeltaDeg(ent.angles.z, next.angles.z) / dt }
      : undefined;
    const hasVel = !!velocity && Math.hypot(velocity.x, velocity.y, velocity.z) > 0.01;
    const hasAvel = !!angularVelocity && Math.hypot(angularVelocity.x, angularVelocity.y, angularVelocity.z) > 0.01;

    if (bspEnts) {
      const be = bspByModel.get(model);
      const cls = be?.classname;
      const sf = Number(be?.spawnflags ?? 0);
      const bspOrigin = parseBspVec(be?.origin);
      const bspAngles = parseBspVec(be?.angles);
      const dist = Math.hypot(ent.origin.x - bspOrigin.x, ent.origin.y - bspOrigin.y, ent.origin.z - bspOrigin.z);
      const maxAng = Math.max(
        Math.abs(angleDeltaDeg(ent.angles.x, bspAngles.x)),
        Math.abs(angleDeltaDeg(ent.angles.y, bspAngles.y)),
        Math.abs(angleDeltaDeg(ent.angles.z, bspAngles.z)),
      );
      if (!hasVel && !hasAvel) {
        // Skip stationary brushes matching BSP spawn (2 deg covers 8-bit demo angle quantization: 360/256 = 1.41 deg).
        if (dist <= 1 && maxAng <= 2) continue;
        // Compare func_plat and func_train against their class-specific spawn poses rather than skipping all stationary ones.
        const modelIdx = Number(model.slice(1));
        const bounds = Number.isInteger(modelIdx) && modelIdx > 0 ? bspModelBounds[modelIdx] : undefined;
        if (cls === 'func_plat' && bounds) {
          const lip = be?.lip !== undefined ? Number(be.lip) : 8;
          const height = be?.height !== undefined ? Number(be.height) : bounds.maxs.z - bounds.mins.z - lip;
          const spawnZ = bspOrigin.z - height;
          if (Math.hypot(ent.origin.x - bspOrigin.x, ent.origin.y - bspOrigin.y, ent.origin.z - spawnZ) <= 1) continue;
        } else if (cls === 'func_train' && bounds && be?.target) {
          const corner = bspPathCornerByName.get(be.target);
          if (corner) {
            const co = parseBspVec(corner.origin);
            const sx = co.x - bounds.mins.x;
            const sy = co.y - bounds.mins.y;
            const sz = co.z - bounds.mins.z;
            if (Math.hypot(ent.origin.x - sx, ent.origin.y - sy, ent.origin.z - sz) <= 1) continue;
          }
        }
        if ((cls === 'func_door' || cls === 'func_door_rotating') && (sf & 1) !== 0) continue;
        if ((cls === 'func_door' || cls === 'func_door_rotating') && (dist > 8 || maxAng > 15)) {
          f0HasStaticDisplacedDoor = true;
        }
      }
      const turned = maxAng > 0.01;
      movedBrushes.push({
        model,
        origin: { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z },
        ...(turned || hasAvel ? { angles: { ...ent.angles } } : {}),
        ...(hasVel ? { velocity } : {}),
        ...(hasAvel ? { angularVelocity } : {}),
      });
    } else {
      const moved = Math.hypot(ent.origin.x, ent.origin.y, ent.origin.z) > 1;
      const turned = Math.hypot(ent.angles.x, ent.angles.y, ent.angles.z) > 0.01;
      if (!moved && !turned && !hasVel && !hasAvel) continue;
      movedBrushes.push({
        model,
        origin: { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z },
        ...(turned || hasAvel ? { angles: { ...ent.angles } } : {}),
        ...(hasVel ? { velocity } : {}),
        ...(hasAvel ? { angularVelocity } : {}),
      });
    }
  }

  // Conservatively capture later-PVS pre-opened stationary doors ONLY on revisits.
  if (bspEnts) {
    const minStartDist = bspStarts.length > 0
      ? Math.min(...bspStarts.map((s) => Math.hypot(f0.player.origin.x - s.x, f0.player.origin.y - s.y, f0.player.origin.z - s.z)))
      : 0;
    const isRevisit = f0HasStaticDisplacedDoor || minStartDist > 128;
    if (isRevisit) {
      for (let i = 1; i < activeFrames.length - 1; i++) {
        const fr = activeFrames[i]!;
        const nxt = activeFrames[i + 1]!;
        const dt = nxt.time - fr.time;
        for (const ent of fr.entities?.values?.() ?? []) {
          const model = ent.modelindex > 0 ? demo.modelName?.(ent.modelindex) : undefined;
          if (!model || !model.startsWith('*') || seenBrushModels.has(model)) continue;
          seenBrushModels.add(model);
          const be = bspByModel.get(model);
          if (!be || (be.classname !== 'func_door' && be.classname !== 'func_door_rotating')) continue;
          if ((Number(be.spawnflags ?? 0) & 1) !== 0) continue;
          const ne = nxt.entities?.get?.(ent.number);
          if (!ne) continue;
          const vel = dt > 0 ? Math.hypot(ne.origin.x - ent.origin.x, ne.origin.y - ent.origin.y, ne.origin.z - ent.origin.z) / dt : 0;
          const avel = dt > 0
            ? Math.max(
                Math.abs(angleDeltaDeg(ent.angles.x, ne.angles.x)),
                Math.abs(angleDeltaDeg(ent.angles.y, ne.angles.y)),
                Math.abs(angleDeltaDeg(ent.angles.z, ne.angles.z)),
              ) / dt
            : 0;
          if (vel >= 0.1 || avel >= 0.1) continue;
          const bo = parseBspVec(be.origin);
          const ba = parseBspVec(be.angles);
          const dist = Math.hypot(ent.origin.x - bo.x, ent.origin.y - bo.y, ent.origin.z - bo.z);
          const maxAng = Math.max(
            Math.abs(angleDeltaDeg(ent.angles.x, ba.x)),
            Math.abs(angleDeltaDeg(ent.angles.y, ba.y)),
            Math.abs(angleDeltaDeg(ent.angles.z, ba.z)),
          );
          if (dist > 8 || maxAng > 15) {
            movedBrushes.push({
              model,
              origin: { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z },
              ...(maxAng > 0.01 ? { angles: { ...ent.angles } } : {}),
            });
          }
        }
      }
    }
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
export function demoPointsFromBuffer(buffer: ArrayBuffer, mapBytes?: Uint8Array): {
  protocol: number;
  map: string;
  mapPath: string;
  duration: number;
  points: DemoPoint[];
  initialState?: ReplayInitialState;
  exitsLevel?: boolean;
  demo: DemoTimeline;
} {
  const demo: DemoTimeline = readDemo(buffer);
  const map = demo.mapName.replace(/^maps\//i, '').replace(/\.bsp$/i, '');
  const { activeFrames, exitsLevel } = trimIntermissionFrames(demo.frames, demo.protocol);
  const { vwepModel, stitchEnd } = detectInitialStitchEnd(activeFrames, demo);
  const maxBucket = activeFrames.length > 0 ? Math.round(activeFrames[activeFrames.length - 1]!.time * 10) : 0;

  // Index player muzzle flash codes by 10 Hz timestamp bucket, filtering out non-firing flashes.
  const flashCodesByFrame = new Map<number, number[]>();
  for (const ev of demo.events ?? []) {
    if (ev.kind !== 'flash' || ev.monster || ev.entity !== demo.viewer) continue;
    const mz = ev.weapon & ~MZ_SILENCED;
    if (NON_FIRING_MZ.has(mz)) continue;
    const fi = Math.round(ev.time * 10);
    if (fi < 0 || fi > maxBucket) continue;
    let list = flashCodesByFrame.get(fi);
    if (!list) {
      list = [];
      flashCodesByFrame.set(fi, list);
    }
    list.push(mz);
  }

  // Index weapon pickup sounds (`misc/w_pkup.wav`) by 10 Hz timestamp bucket for auto-switch suppression.
  const weaponPickupFrames = new Set<number>();
  for (const s of demo.sounds ?? []) {
    if (s.entity === demo.viewer && s.name === 'misc/w_pkup.wav') {
      const fi = Math.round(s.time * 10);
      if (fi >= 0 && fi <= maxBucket) weaponPickupFrames.add(fi);
    }
  }

  const initialState = extractInitialStateFromDemo(demo, mapBytes);
  const powerArmorOnFrame0 = (initialState as { powerArmor?: string } | undefined)?.powerArmor !== undefined;
  const extraCmdsByFrame = collectMidDemoExtraCmds(demo, activeFrames, powerArmorOnFrame0);

  const gunModels: Array<string | undefined> = activeFrames.map((fr) =>
    fr.player.gun_index > 0 ? demo.modelName(fr.player.gun_index) : undefined,
  );
  const pickupChangedAt = activeFrames.map((fr, idx) => {
    if (idx === 0) return weaponPickupFrames.has(0) ? pickupNameAtFrame(demo, fr) : undefined;
    const prevRaw = activeFrames[idx - 1]!.player.stats[8] ?? 0;
    const curRaw = fr.player.stats[8] ?? 0;
    return curRaw !== 0 && curRaw !== prevRaw ? pickupNameAtFrame(demo, fr) : undefined;
  });

  // Precompute per-frame `*` brush-entity origin/angle deltas (guarded for minimal mocks).
  const brushDeltasByFrame: Array<Map<number, { model: string; dOrigin: number; dAngle: number }>> = activeFrames.map(() => new Map());
  for (let i = 1; i < activeFrames.length; i++) {
    const prevFr = activeFrames[i - 1]!;
    const curFr = activeFrames[i]!;
    if (
      typeof curFr.entities?.values !== 'function' ||
      typeof prevFr.entities?.get !== 'function' ||
      typeof demo.modelName !== 'function'
    ) {
      continue;
    }
    const frameMap = brushDeltasByFrame[i]!;
    for (const ent of curFr.entities.values()) {
      if (!ent || !ent.origin || ent.modelindex <= 0) continue;
      const model = demo.modelName(ent.modelindex);
      if (!model || !model.startsWith('*')) continue;
      const prevEnt = prevFr.entities.get(ent.number);
      if (!prevEnt || !prevEnt.origin || prevEnt.modelindex <= 0) continue;
      if (demo.modelName(prevEnt.modelindex) !== model) continue;
      const dOrigin = Math.hypot(
        ent.origin.x - prevEnt.origin.x,
        ent.origin.y - prevEnt.origin.y,
        ent.origin.z - prevEnt.origin.z,
      );
      const dAngle =
        ent.angles && prevEnt.angles
          ? Math.max(
              Math.abs(angleDeltaDeg(prevEnt.angles.x, ent.angles.x)),
              Math.abs(angleDeltaDeg(prevEnt.angles.y, ent.angles.y)),
              Math.abs(angleDeltaDeg(prevEnt.angles.z, ent.angles.z)),
            )
          : 0;
      frameMap.set(ent.number, { model, dOrigin, dAngle });
    }
  }

  const points: DemoPoint[] = activeFrames.map((fr, idx) => {
    const prevFr = idx > 0 ? activeFrames[idx - 1] : undefined;
    const nextFr = activeFrames[idx + 1];
    const ducked = (fr.player.pm_flags & PMF_DUCKED) !== 0 || fr.player.viewoffset.z < 10;
    const dzNext = nextFr ? nextFr.player.origin.z - fr.player.origin.z : 0;
    const jumping =
      (fr.player.pm_flags & PMF_JUMP_HELD) !== 0 ||
      fr.player.velocity.z > 180 ||
      (dzNext > 20 && fr.player.velocity.z > 80);

    let moverDelta = 0;
    let moverActivated = false;
    const activatedMoverModels: string[] = [];
    if (idx > 0) {
      const curDeltas = brushDeltasByFrame[idx]!;
      const prevDeltas = brushDeltasByFrame[idx - 1]!;
      for (const [entNum, cur] of curDeltas) {
        if (cur.dOrigin > 0.01) moverDelta += cur.dOrigin;
        const movingNow = cur.dOrigin > 0.5 || cur.dAngle > 2;
        if (movingNow) {
          const prev = prevDeltas.get(entNum);
          const wasMoving = prev ? prev.dOrigin > 0.5 || prev.dAngle > 2 : false;
          if (!wasMoving) {
            moverActivated = true;
            if (!activatedMoverModels.includes(cur.model)) {
              activatedMoverModels.push(cur.model);
            }
          }
        }
      }
    }

    const vz = fr.player.velocity?.z ?? 0;
    const prevVz = prevFr?.player.velocity?.z ?? 0;
    const dt = prevFr ? fr.time - prevFr.time : 0;
    const sameArea =
      prevFr && prevFr.player.origin && fr.player.origin
        ? Math.hypot(
            fr.player.origin.x - prevFr.player.origin.x,
            fr.player.origin.y - prevFr.player.origin.y,
            fr.player.origin.z - prevFr.player.origin.z,
          ) <= 256
        : false;
    const doubleJumpHint =
      vz > 290 ||
      (sameArea && dt > 0 && dt <= 0.25 && prevVz > 40 && vz > 200 && vz - prevVz > 60);

    const gunModel = gunModels[idx];
    const canonModel = canonicalViewmodel(gunModel);
    const gf = fr.player.gun_frame;
    const bucket = Math.round(fr.time * 10);
    const flashes = flashCodesByFrame.get(bucket);

    let firing = false;
    let fireHold = false;
    if (canonModel === 'v_handgr') {
      const prevCanon = idx > 0 ? canonicalViewmodel(gunModels[idx - 1]) : undefined;
      const prevGf = idx > 0 ? activeFrames[idx - 1]!.player.gun_frame : -1;
      if (gf === 1 || (idx > 0 && prevCanon === 'v_handgr' && prevGf === 11 && gf === 11)) {
        firing = true;
        fireHold = true;
      }
    } else if (flashes && flashes.length > 0) {
      const isChaingunWindDown =
        canonModel === 'v_chain' &&
        (gf === 22 || (gf >= 10 && gf <= 14 && flashes.every((mz) => mz === 3)));
      if (!isChaingunWindDown) {
        firing = true;
      }
    }

    const extraCmds = extraCmdsByFrame.get(bucket);
    return {
      time: fr.time,
      origin: { ...fr.player.origin },
      velocity: { ...fr.player.velocity },
      pitch: fr.player.viewangles.x,
      yaw: fr.player.viewangles.y,
      ducked,
      jumping,
      firing,
      ...(fireHold ? { fireHold } : {}),
      ...(gunModel ? { gunModel } : {}),
      ...(typeof gf === 'number' ? { gunFrame: gf } : {}),
      ...(extraCmds && extraCmds.length > 0 ? { extraCmds } : {}),
      health: fr.player.stats[1],
      ammo: fr.player.stats[3],
      armor: fr.player.stats[5],
      pickup: (fr.player.stats[7] ?? 0) !== 0,
      ...(moverDelta > 0 ? { moverDelta } : {}),
      ...(moverActivated ? { moverActivated } : {}),
      ...(activatedMoverModels.length > 0 ? { activatedMoverModels } : {}),
      ...(doubleJumpHint ? { doubleJumpHint } : {}),
    };
  });

  // Hand grenades starting with gf=1 on frame 0 cannot start mid-pull via `@weapon grenades` (gf=16);
  // fire+hold on transition into snapshot 1 so the pin pull actually starts.
  if (
    activeFrames.length > 1 &&
    canonicalViewmodel(gunModels[0]) === 'v_handgr' &&
    activeFrames[0]!.player.gun_frame === 1 &&
    canonicalViewmodel(gunModels[1]) === 'v_handgr' &&
    activeFrames[1]!.player.gun_frame === 2
  ) {
    points[1]!.firing = true;
    points[1]!.fireHold = true;
  }

  // Keep BUTTON_ATTACK held across consecutive firing frames for rapid-fire weapons.
  for (let i = 0; i < points.length - 1; i++) {
    const cur = points[i]!;
    if (!cur.firing || cur.fireHold) continue;
    if (RAPID_FIRE_RE.test(cur.gunModel ?? '') && points[i + 1]!.firing && cur.gunModel === points[i + 1]!.gunModel) {
      cur.fireHold = true;
    }
  }

  // Attach weapon-switch commands at the exact deactivate-start snapshot frame (`DEACTIVATE_FIRST` lead).
  const initialCmd = useCmdForViewmodel(vwepModel ?? gunModels[0]);
  let lastWeaponCmd = initialCmd;
  for (let i = 1; i < activeFrames.length; i++) {
    if (i <= stitchEnd) {
      const cmdAtI = useCmdForViewmodel(gunModels[i]);
      if (i === stitchEnd && cmdAtI) lastWeaponCmd = cmdAtI;
      continue;
    }
    const newModel = gunModels[i];
    const newCmd = useCmdForViewmodel(newModel);
    if (!newCmd || newCmd === lastWeaponCmd) continue;
    const oldModel = gunModels[i - 1];
    const oldCanon = canonicalViewmodel(oldModel);
    const deact = weaponDeactivateInfo(oldModel);
    let switchIdx = i;
    if (deact && deact.deactLen > 0) {
      let found = -1;
      for (let j = i - 1; j >= Math.max(1, i - deact.deactLen - 2); j--) {
        if (canonicalViewmodel(gunModels[j]) === oldCanon && activeFrames[j]!.player.gun_frame === deact.deactFirst) {
          found = j;
          break;
        }
      }
      switchIdx = found >= 1 ? found : i - deact.deactLen;
    }

    // Suppress manual `weaponCmd` when the switch was an auto-switch from picking up `newModel`.
    const newWeaponName = newCmd.replace(/^use\s+/i, '').trim().toLowerCase();
    let isPickupAutoSwitch = false;
    for (let j = Math.max(0, switchIdx - 1); j <= Math.min(activeFrames.length - 1, switchIdx); j++) {
      const jBucket = Math.round(activeFrames[j]!.time * 10);
      if (weaponPickupFrames.has(jBucket) || pickupChangedAt[j] === newWeaponName) {
        isPickupAutoSwitch = true;
        break;
      }
    }
    if (!isPickupAutoSwitch && switchIdx >= 1 && switchIdx < points.length && !points[switchIdx]!.weaponCmd) {
      points[switchIdx]!.weaponCmd = newCmd;
    }
    lastWeaponCmd = newCmd;
  }

  return {
    protocol: demo.protocol,
    map,
    mapPath: demo.mapName,
    duration: activeFrames.at(-1)?.time ?? demo.duration,
    points,
    ...(initialState ? { initialState } : {}),
    ...(exitsLevel ? { exitsLevel: true } : {}),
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
    const nextPt = frameIdx !== lastWeaponFrameIdx ? points[frameIdx + 1] : undefined;
    const frameCmds = [nextPt?.weaponCmd, ...(nextPt?.extraCmds ?? [])].filter((c): c is string => Boolean(c));
    lastWeaponFrameIdx = frameIdx;
    const baseLine = [cmdMsec, c.buttons, Math.fround(look.x), Math.fround(look.y), 0, c.forward, c.side, c.up].join(' ');
    const line = frameCmds.length > 0 ? `${baseLine} | ${frameCmds.join(' | ')}` : baseLine;
    lines.push(line);
    for (const cmd of frameCmds) {
      try {
        host.command(cmd);
      } catch {
        // ignore if player doesn't own the weapon/item yet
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
    ducked: b.ducked,
    jumping: b.jumping,
    firing: b.firing,
    fireHold: b.fireHold,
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

  const dx = ahead.origin.x - pos.x;
  const dy = ahead.origin.y - pos.y;
  const d = Math.hypot(dx, dy);
  const dm2Speed = Math.hypot(now.velocity.x, now.velocity.y);
  const liveSpeed = vel ? Math.hypot(vel.x, vel.y) : 0;
  let speed = Math.min(400, d > 1 ? Math.max(dm2Speed, d * 10) : d * 8);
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
  if (now.firing || now.fireHold) buttons |= BUTTON_ATTACK;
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
