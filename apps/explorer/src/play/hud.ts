// Reads Quake II's player HUD stats (STAT_*) and resolves their icon/string configstrings
// for /play's classic bottom status bar, matching packages/game/src/player/hud.ts.
import { ConfigStringIndex } from '@quake2ts/shared';
import type { LocalHost } from '@quake2ts/server';

const STAT_HEALTH_ICON = 0;
const STAT_HEALTH = 1;
const STAT_AMMO_ICON = 2;
const STAT_AMMO = 3;
const STAT_ARMOR_ICON = 4;
const STAT_ARMOR = 5;
const STAT_SELECTED_ICON = 6;
const STAT_PICKUP_ICON = 7;
const STAT_PICKUP_STRING = 8;
const STAT_TIMER_ICON = 9;
const STAT_TIMER = 10;
const STAT_FRAGS = 14;
const STAT_FLASHES = 15;
const STAT_KEY_A = 44;
const STAT_KEY_B = 45;
const STAT_KEY_C = 46;
const STAT_SELECTED_ITEM_NAME = 51;

export interface PlayerHudSnapshot {
  readonly health: number;
  readonly healthIcon?: string;
  readonly ammo: number;
  readonly ammoIcon?: string;
  readonly armor: number;
  readonly armorIcon?: string;
  readonly selectedIcon?: string;
  readonly selectedName?: string;
  readonly pickupIcon?: string;
  readonly pickupName?: string;
  readonly timer: number;
  readonly timerIcon?: string;
  readonly keys: readonly string[];
  readonly frags: number;
  readonly flashes: number;
}

export function readPlayerHud(host: LocalHost): PlayerHudSnapshot | undefined {
  const player = host.player;
  if (!player) return undefined;
  const stats = (player.client?.ps as { stats?: number[] } | undefined)?.stats ?? [];
  const imageAt = (statIdx: number): string | undefined => {
    const idx = stats[statIdx] ?? 0;
    return idx > 0 ? host.configstring(ConfigStringIndex.Images + idx) || undefined : undefined;
  };
  const stringAt = (statIdx: number): string | undefined => {
    const idx = stats[statIdx] ?? 0;
    if (idx <= 0) return undefined;
    const raw = host.configstring(idx);
    return raw && !raw.startsWith('$') ? raw : undefined;
  };

  const keys: string[] = [];
  for (const slot of [STAT_KEY_A, STAT_KEY_B, STAT_KEY_C]) {
    const icon = imageAt(slot);
    if (icon) keys.push(icon);
  }

  return {
    health: stats.length > STAT_HEALTH ? (stats[STAT_HEALTH] ?? 0) : Math.trunc(player.health),
    healthIcon: imageAt(STAT_HEALTH_ICON) ?? 'i_health',
    ammo: stats[STAT_AMMO] ?? 0,
    ammoIcon: imageAt(STAT_AMMO_ICON),
    armor: stats[STAT_ARMOR] ?? 0,
    armorIcon: imageAt(STAT_ARMOR_ICON),
    selectedIcon: imageAt(STAT_SELECTED_ICON),
    selectedName: stringAt(STAT_SELECTED_ITEM_NAME),
    pickupIcon: imageAt(STAT_PICKUP_ICON),
    pickupName: stringAt(STAT_PICKUP_STRING),
    timer: stats[STAT_TIMER] ?? 0,
    timerIcon: imageAt(STAT_TIMER_ICON),
    keys,
    frags: stats[STAT_FRAGS] ?? 0,
    flashes: stats[STAT_FLASHES] ?? 0,
  };
}

/** Converts a numeric HUD counter into Quake II `num_*` / `anum_*` sprite names, clamped to [-99, 999]. */
export function hudDigitNames(value: number, red: boolean): string[] {
  const clamped = Math.max(-99, Math.min(999, Math.trunc(Number.isFinite(value) ? value : 0)));
  const prefix = red ? 'anum_' : 'num_';
  const text = String(clamped);
  const out: string[] = [];
  for (const ch of text) {
    out.push(ch === '-' ? `${prefix}minus` : `${prefix}${ch}`);
  }
  return out;
}
