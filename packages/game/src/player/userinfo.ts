/**
 * ClientUserinfoChanged, ported from the rerelease p_client.cpp: the player's name, skin, fov and
 * handedness from its userinfo, and the two configstrings that show the player to others
 * (CS_PLAYERSKINS + n, "name\skin\dogtag", and CONFIG_CTF_PLAYER_NAME + n, the name).
 *
 * Not ported: the CTF skin (CTFAssignSkin), the auto-switch, auto-shield and bob-skip settings, and
 * the KEX name token (G_EncodedPlayerName's "##P<n>", which the port's client does not decode, so
 * pers.netname keeps the name).
 */
import { ConfigStringIndex } from '@quake2ts/shared';
import type { Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';

/** What a client with no settings of its own sends: the rerelease's defaults for a new player. */
export const DEFAULT_USERINFO = '\\name\\player\\skin\\male/grunt\\hand\\0\\fov\\90';

/** CONFIG_CTF_PLAYER_NAME (bg_local.h): CS_GENERAL + 2. */
const CONFIG_CTF_PLAYER_NAME = ConfigStringIndex.General + 2;

const RIGHT_HANDED = 0;
const CENTER_HANDED = 2;

/** Info_ValueForKey: a key's value in a "\key\value\key\value" string, or undefined. */
export function infoValueForKey(info: string, key: string): string | undefined {
  const parts = (info.startsWith('\\') ? info.slice(1) : info).split('\\');
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i] === key) return parts[i + 1];
  return undefined;
}

/** atoi: the leading integer of a string, or 0. */
const atoi = (s: string | undefined) => {
  const n = Number.parseInt(s ?? '', 10);
  return Number.isNaN(n) ? 0 : n;
};

/** The fov a userinfo asks for, clamped to 1..160 (ClientUserinfoChanged, PutClientInServer). */
export function userinfoFov(userinfo: string): number {
  return Math.min(160, Math.max(1, atoi(infoValueForKey(userinfo, 'fov'))));
}

/** ClientUserinfoChanged */
export function ClientUserinfoChanged(ent: Entity, userinfo: string, sys: EntitySystem): void {
  const client = ent.client!;
  const pers = (client.pers ??= {} as typeof client.pers) as typeof client.pers & { hand?: number; userinfo?: string };

  // set name
  pers.netname = infoValueForKey(userinfo, 'name') ?? 'badinfo';

  // set spectator: spectators are only supported in deathmatch
  const spectator = infoValueForKey(userinfo, 'spectator') ?? '';
  pers.spectator = sys.deathmatch && spectator !== '' && spectator !== '0';

  // set skin
  const skin = infoValueForKey(userinfo, 'skin') ?? 'male/grunt';
  const playernum = ent.index - 1;

  // combine name and skin into a configstring
  const dogtag = infoValueForKey(userinfo, 'dogtag') ?? '';
  sys.imports.configstring(ConfigStringIndex.PlayerSkins + playernum, `${pers.netname}\\${skin}\\${dogtag}`);

  // set player name field (used in id_state view)
  sys.imports.configstring(CONFIG_CTF_PLAYER_NAME + playernum, pers.netname);

  // fov
  client.fov = userinfoFov(userinfo);

  // handedness
  const hand = infoValueForKey(userinfo, 'hand');
  pers.hand = hand !== undefined ? Math.min(CENTER_HANDED, Math.max(RIGHT_HANDED, atoi(hand))) : RIGHT_HANDED;

  // save off the userinfo in case we want to check something later
  pers.userinfo = userinfo;
}
