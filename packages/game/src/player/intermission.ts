/**
 * The end of a level, ported from the rerelease: use_target_changelevel (g_target.cpp),
 * BeginIntermission and MoveClientToIntermission (p_hud.cpp) and ExitLevel (g_main.cpp).
 *
 * A single-player exit to an ordinary map has no intermission screen: BeginIntermission sets
 * level.exitintermission, and the next G_RunFrame calls ExitLevel instead of running the world, which
 * asks the server for the next map ("gamemap"). Deathmatch and unit exits move every client to an
 * info_player_intermission and wait there until a button is pressed after five seconds (ClientThink).
 *
 * Not ported: the end-of-unit screen and its level entries (G_EndOfUnitMessage, G_UpdateLevelEntry),
 * the achievement, the N64 fade, CTF's next map, the deathmatch scoreboard and match reports, and
 * CLEAR_INVENTORY's reset of the players' persistent state (the port keeps inventory outside pers).
 */
import { EntityEvent, PmType, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { MoveType, Solid, type Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { PlayerTrail_Destroy } from './trail.js';
import { viewState, type PlayerViewState } from './view.js';

/** SPAWNFLAG_CHANGELEVEL_* (g_local.h) */
const CHANGELEVEL_NO_END_OF_UNIT = 16;
const CHANGELEVEL_IMMEDIATE_LEAVE = 64;

/** SFL_CROSS_TRIGGER_MASK: every cross-level trigger bit but the editor's skill and mode bits. */
const SFL_CROSS_TRIGGER_MASK = (0xffffffff & ~0x0000ff00) >>> 0;

/** The level fields of the intermission (level_locals_t). */
export interface IntermissionLevel {
  intermissiontime?: number;
  exitintermission?: boolean;
  changemap?: string | null;
  intermission_eou?: boolean;
  level_intermission_set?: boolean;
  intermission_origin: Vec3;
  intermission_angle: Vec3;
}

const levelOf = (sys: EntitySystem) => sys.level as unknown as IntermissionLevel;

/** The players' entities in use, in client order (g_edicts + 1 + i). */
function clients(sys: EntitySystem): Entity[] {
  const out: Entity[] = [];
  for (let i = 1; i <= sys.maxClients; i++) {
    const ent = sys.getByIndex(i);
    if (ent?.inUse && ent.client) out.push(ent);
  }
  return out;
}

/** RotatePointAroundVector about an axis, for the landmark's relative position (q_vec3.h). */
function rotateAboutAxis(axis: 'x' | 'y' | 'z', p: Vec3, degrees: number): Vec3 {
  const r = (degrees * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  if (axis === 'x') return { x: p.x, y: p.y * c - p.z * s, z: p.y * s + p.z * c };
  if (axis === 'y') return { x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c };
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c, z: p.z };
}

/** use_target_changelevel */
export function useTargetChangelevel(self: Entity, other: Entity | null, activator: Entity | null, sys: EntitySystem): void {
  const level = levelOf(sys);
  if (level.intermissiontime) return; // already activated

  if (!sys.deathmatch && !sys.coop) {
    // g_edicts[1]: the single player, dead (or not there)
    const player = sys.getByIndex(1);
    if (!player?.client || player.health <= 0) return;
  }

  // if noexit, do a ton of damage to other
  const allowExit = false; // g_dm_allow_exit: the port has no cvars, so its default, 0
  if (sys.deathmatch && !allowExit && other && other !== sys.world) {
    T_Damage(other as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, ZERO_VEC3, other.origin, ZERO_VEC3,
      10 * other.max_health, 1000, DamageFlags.NONE, DamageMod.EXIT, sys.timeSeconds, undefined, undefined, sys);
    return;
  }

  // if multiplayer, let everyone know who hit the exit
  if (sys.deathmatch) {
    if (sys.timeSeconds < 10) return;
    // (the port has no broadcast print for "$g_exited_level")
  }

  // if going to a new unit, clear cross triggers
  if (self.map?.includes('*')) sys.crossLevelFlags = (sys.crossLevelFlags & ~SFL_CROSS_TRIGGER_MASK) >>> 0;

  // if map has a landmark, store position instead of using spawn next map
  if (activator?.client && !sys.deathmatch) {
    const client = activator.client;
    client.landmark_name = null;
    client.landmark_rel_pos = { ...ZERO_VEC3 };
    self.target_ent = self.target ? sys.pickTarget(self.target) : null;
    const mark = self.target_ent;
    if (mark) {
      client.landmark_name = mark.targetname ?? null;
      // get relative vector to landmark pos, and unrotate by the landmark angles in preparation to be
      // rotated by the next map
      const unrotate = (p: Vec3) =>
        rotateAboutAxis('z', rotateAboutAxis('y', rotateAboutAxis('x', p, -mark.angles.x), -mark.angles.z), -mark.angles.y);
      const rel = { x: activator.origin.x - mark.origin.x, y: activator.origin.y - mark.origin.y, z: activator.origin.z - mark.origin.z };
      client.landmark_rel_pos = unrotate(rel);
      client.oldvelocity = unrotate(client.oldvelocity ?? ZERO_VEC3);
      // unrotate our view angles for the next map too
      const view = (client.ps as { viewangles?: Vec3 } | undefined)?.viewangles ?? ZERO_VEC3;
      client.oldviewangles = { x: view.x - mark.angles.x, y: view.y - mark.angles.y, z: view.z - mark.angles.z };
    }
  }

  BeginIntermission(self, sys);
}

/** BeginIntermission */
export function BeginIntermission(targ: Entity, sys: EntitySystem): void {
  const level = levelOf(sys);
  if (level.intermissiontime) return; // already activated

  level.intermissiontime = sys.timeSeconds;

  // respawn any dead clients
  for (const client of clients(sys)) {
    if (client.health <= 0) sys.game?.respawn?.(client);
  }

  level.changemap = targ.map ?? null;
  level.intermission_eou = false;

  // destroy all player trails
  PlayerTrail_Destroy(null, sys);

  if (level.changemap?.includes('*')) {
    level.intermission_eou = true;
    // "no end of unit" maps handle intermission differently
    if (targ.spawnflags & CHANGELEVEL_NO_END_OF_UNIT && targ.spawnflags & CHANGELEVEL_IMMEDIATE_LEAVE && !sys.deathmatch) {
      level.exitintermission = true; // go immediately to the next level
      return;
    }
  } else if (!sys.deathmatch) {
    level.exitintermission = true; // go immediately to the next level
    return;
  }

  level.exitintermission = false;

  if (!level.level_intermission_set) {
    // find an intermission spot
    const spots = sys.findByClassname('info_player_intermission');
    let ent: Entity | undefined;
    if (!spots.length) {
      // the map creator forgot to put in an intermission point...
      ent = sys.findByClassname('info_player_start')[0] ?? sys.findByClassname('info_player_deathmatch')[0];
    } else {
      // choose one of four spots
      ent = spots[sys.rng.irandom(4) % spots.length];
    }
    if (ent) {
      level.intermission_origin = { ...ent.origin };
      level.intermission_angle = { ...ent.angles };
    }
  }

  // move all clients to the intermission point
  for (const client of clients(sys)) MoveClientToIntermission(client, sys);
}

/** MoveClientToIntermission */
export function MoveClientToIntermission(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client) return;
  const level = levelOf(sys);
  // [Paril-KEX]
  if (client.pm_type !== PmType.Freeze) ent.event = EntityEvent.OtherTeleport;
  ent.origin = { ...level.intermission_origin };
  const ps = viewState(client) as PlayerViewState & { damage_blend?: number[]; screen_blend?: number[] };
  ps.viewangles = { ...level.intermission_angle };
  // the port's snapshot sends the client v_angle as the view, so it follows the intermission view too
  client.v_angle = { ...level.intermission_angle };
  if (ps.damage_blend) ps.damage_blend[3] = 0;
  if (ps.screen_blend) ps.screen_blend[3] = 0;
  client.pm_type = PmType.Freeze;
  client.gunindex = 0;

  // clean up powerup info
  client.quad_time = 0;
  client.invincible_time = 0;
  client.breather_time = 0;
  client.enviro_time = 0;
  client.invisible_time = 0;
  client.grenade_blew_up = false;
  client.grenade_time = 0;
  client.showhelp = false;
  client.showscores = false;
  client.quadfire_time = 0;
  client.ir_time = 0;
  client.nuke_time = 0;
  client.double_time = 0;
  client.tracker_pain_time = 0;

  ent.viewheight = 0;
  ent.modelindex = 0;
  ent.modelindex2 = 0;
  ent.effects = 0;
  ent.sound = 0;
  ent.solid = Solid.Not;
  ent.movetype = MoveType.Noclip;

  sys.linkentity(ent);

  if (sys.deathmatch) client.showscores = true;
}

/**
 * ExitLevel: the players' last frame, then the server's next map. `endServerFrames` is
 * ClientEndServerFrames, which the game owns.
 */
export function ExitLevel(sys: EntitySystem, endServerFrames: () => void): void {
  const level = levelOf(sys);
  endServerFrames();

  level.exitintermission = false;
  level.intermissiontime = 0;

  const map = level.changemap;
  if (!map) throw new Error('Got null changemap when trying to exit level. Was a trigger_changelevel configured correctly?');

  // for N64 mainly, but if we're directly changing to "victorXXX.pcx" then end game
  const start = map[0] === '*' ? 1 : 0;
  if (map.length > 6 + start && map.slice(start, start + 6).toLowerCase() === 'victor' && map.slice(-4).toLowerCase() === '.pcx')
    sys.imports.serverCommand(`endgame "${map.slice(start)}"\n`);
  else sys.imports.serverCommand(`gamemap "${map}"\n`);

  level.changemap = null;
}
