// What the monsters lab puts in its arena, as a person would write it in a link: the monsters
// (each a kind, a place, a facing and the spawn keys a mapper would give it), the player, and the
// arena's own numbers. Everything here is plain data, so a setup can be read from and written to
// the URL and handed to the run (run.ts) without React.
import { BEASTS, beastClassname, type BeastSpec } from '@quake2ts/game';
import type { Vec } from '../orbit';

/** A kind of monster there is a model for (the demo's PAK, or beasts.pak), by its spawn classname. */
export interface MonsterKind {
  readonly id: string;
  readonly classname: string;
  /** What the person calls it: "Shotgun guard". */
  readonly label: string;
  readonly model: string;
  /**
   * `exact` when the port's code for it was rewritten from id's rerelease and checked frame for
   * frame against id's game DLL (the lockstep oracle); `older` when it is still the first port,
   * which has not been checked against id's code.
   */
  /** `ours` is not id's at all: a beast made from a strata-threedee animal (beasts.pak). */
  readonly port: 'exact' | 'older' | 'ours';
  /** What it fights with, in a few words. */
  readonly weapon: string;
}

const beastAttacks = (b: BeastSpec): string =>
  ['two blows', b.charge && 'a charge', b.leap && 'a leap', b.stomp && 'a ground stomp'].filter(Boolean).join(', ');

export const MONSTER_KINDS: readonly MonsterKind[] = [
  { id: 'light', classname: 'monster_soldier_light', label: 'Light guard', model: 'models/monsters/soldier/tris.md2', port: 'exact', weapon: 'blaster' },
  { id: 'soldier', classname: 'monster_soldier', label: 'Shotgun guard', model: 'models/monsters/soldier/tris.md2', port: 'exact', weapon: 'shotgun' },
  { id: 'ss', classname: 'monster_soldier_ss', label: 'Machine-gun guard', model: 'models/monsters/soldier/tris.md2', port: 'exact', weapon: 'machine gun' },
  { id: 'infantry', classname: 'monster_infantry', label: 'Enforcer', model: 'models/monsters/infantry/tris.md2', port: 'exact', weapon: 'chaingun and a club' },
  { id: 'gunner', classname: 'monster_gunner', label: 'Gunner', model: 'models/monsters/gunner/tris.md2', port: 'older', weapon: 'chaingun and grenades' },
  { id: 'berserk', classname: 'monster_berserk', label: 'Berserker', model: 'models/monsters/berserk/tris.md2', port: 'older', weapon: 'spike and hammer' },
  { id: 'parasite', classname: 'monster_parasite', label: 'Parasite', model: 'models/monsters/parasite/tris.md2', port: 'older', weapon: 'a draining tongue' },
  { id: 'flyer', classname: 'monster_flyer', label: 'Flyer', model: 'models/monsters/flyer/tris.md2', port: 'older', weapon: 'blasters and blades' },
  { id: 'tank', classname: 'monster_tank', label: 'Tank', model: 'models/monsters/tank/tris.md2', port: 'older', weapon: 'rockets, blaster and machine gun' },
  ...BEASTS.map((b): MonsterKind => ({ id: b.id, classname: beastClassname(b.id), label: b.label, model: `models/monsters/${b.id}/tris.md2`, port: 'ours', weapon: beastAttacks(b) })),
];

export const kindById = (id: string): MonsterKind | undefined => MONSTER_KINDS.find((k) => k.id === id);

/** One monster in the arena, with the keys a level would give it. */
export interface RosterMonster {
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  /** Its "angle" key: the way it faces, in degrees. */
  readonly yaw: number;
  /** health_multiplier: its health is its kind's times this. */
  readonly health: number;
  /** scale: its model and box, bigger or smaller (1 is as made). */
  readonly scale: number;
  /** Spawnflag 1, ambush: it waits, deaf to noises and with a narrower view, until it sees someone. */
  readonly ambush: boolean;
  /** Seconds into the run it appears (0: with the level). */
  readonly at: number;
}

export const MONSTER_DEFAULTS: Omit<RosterMonster, 'kind' | 'x' | 'y' | 'yaw'> = { health: 1, scale: 1, ambush: false, at: 0 };

export type PlayerMode = 'none' | 'stand' | 'fight' | 'circle';

export const PLAYER_MODES: readonly { value: PlayerMode; label: string; detail: string }[] = [
  { value: 'none', label: 'No player', detail: 'Only the monsters. With no one to find they stand or walk, until one hurts another.' },
  { value: 'stand', label: 'Stands still', detail: 'The player stands and never fires: watch the monsters find them and attack.' },
  { value: 'fight', label: 'Fights back', detail: 'The player turns to the nearest monster it can see and fires the blaster.' },
  { value: 'circle', label: 'Circles and fights', detail: 'The player runs round the nearest monster it can see, firing, so their aim has to lead.' },
];

export const parsePlayerMode = (v: string): PlayerMode | undefined => (PLAYER_MODES.some((m) => m.value === v) ? (v as PlayerMode) : undefined);

const KEYS = { h: 'health', s: 'scale', t: 'at' } as const;

/** One monster as a link writes it: kind,x,y,yaw then h1.5 (health ×), s1.2 (scale), t5 (arrives at 5 s), a (ambush). */
export function writeMonster(m: RosterMonster): string {
  const parts = [m.kind, String(Math.round(m.x)), String(Math.round(m.y)), String(Math.round(m.yaw))];
  if (m.health !== MONSTER_DEFAULTS.health) parts.push(`h${m.health}`);
  if (m.scale !== MONSTER_DEFAULTS.scale) parts.push(`s${m.scale}`);
  if (m.at !== MONSTER_DEFAULTS.at) parts.push(`t${m.at}`);
  if (m.ambush) parts.push('a');
  return parts.join(',');
}

/** Reads one monster; a part that is not understood leaves the whole monster out. */
export function readMonster(text: string): RosterMonster | undefined {
  const [kind, x, y, yaw, ...rest] = text.split(',');
  if (!kind || !kindById(kind)) return undefined;
  const nums = [x, y, yaw].map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const out: { -readonly [K in keyof RosterMonster]: RosterMonster[K] } = { kind, x: nums[0]!, y: nums[1]!, yaw: nums[2]!, ...MONSTER_DEFAULTS };
  for (const part of rest) {
    if (part === 'a') {
      out.ambush = true;
      continue;
    }
    const key = KEYS[part[0] as keyof typeof KEYS];
    const value = Number(part.slice(1));
    if (!key || !Number.isFinite(value) || value < 0) return undefined;
    out[key] = value;
  }
  if (out.health <= 0 || out.scale <= 0) return undefined;
  return out;
}

/** The roster as the `m` URL parameter: monsters joined by `~`. */
export const writeRoster = (roster: readonly RosterMonster[]): string => roster.map(writeMonster).join('~');

export function readRoster(text: string): RosterMonster[] {
  if (!text) return [];
  return text.split('~').flatMap((part) => {
    const m = readMonster(part);
    return m ? [m] : [];
  });
}

/** What the lab opens on: a light guard, a shotgun guard and an enforcer across from the player. */
export const DEFAULT_ROSTER: readonly RosterMonster[] = [
  { kind: 'light', x: -160, y: 520, yaw: 270, ...MONSTER_DEFAULTS },
  { kind: 'soldier', x: 0, y: 600, yaw: 270, ...MONSTER_DEFAULTS },
  { kind: 'infantry', x: 160, y: 520, yaw: 270, ...MONSTER_DEFAULTS },
];
export const DEFAULT_ROSTER_TEXT = writeRoster(DEFAULT_ROSTER);

/**
 * Where a new monster goes: round a circle about the middle, facing in, at the first of twelve
 * places no monster is near, then further out.
 */
export function nextPlace(roster: readonly RosterMonster[], arenaSize: number): { x: number; y: number; yaw: number } {
  const rings = [0.3, 0.42, 0.2].map((f) => f * arenaSize);
  for (const r of rings) {
    for (let i = 0; i < 12; i++) {
      const a = Math.PI / 2 + (i * Math.PI * 2) / 12;
      const x = Math.round(Math.cos(a) * r);
      const y = Math.round(Math.sin(a) * r);
      if (roster.every((m) => Math.hypot(m.x - x, m.y - y) > 96)) {
        return { x, y, yaw: Math.round(((((a * 180) / Math.PI + 180) % 360) + 360) % 360) };
      }
    }
  }
  return { x: 0, y: 0, yaw: 0 };
}

/** The number of each kind so far: "Shotgun guard 2". */
export function monsterNames(roster: readonly RosterMonster[]): string[] {
  const counts = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const m of roster) totals.set(m.kind, (totals.get(m.kind) ?? 0) + 1);
  return roster.map((m) => {
    const n = (counts.get(m.kind) ?? 0) + 1;
    counts.set(m.kind, n);
    const label = kindById(m.kind)?.label ?? m.kind;
    return totals.get(m.kind)! > 1 ? `${label} ${n}` : label;
  });
}

/** The player's setup. */
export interface PlayerSetup {
  readonly mode: PlayerMode;
  readonly x: number;
  readonly y: number;
  /** God mode: hurt but never killed. */
  readonly god: boolean;
}

export type { Vec };
