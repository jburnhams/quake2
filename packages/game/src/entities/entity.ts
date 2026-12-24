import type { Vec3, CollisionPlane } from '@quake2ts/shared';
import { ZERO_VEC3, RenderFx } from '@quake2ts/shared';
import { PlayerClient, hasItem } from '../inventory/playerInventory.js';
import type { EntitySystem } from './system.js';
import { DamageMod } from '../combat/damageMods.js';
import type { RegularArmorState, PowerArmorState } from '../combat/armor.js';
import { AmmoType } from '../inventory/ammo.js';
import { EntityFlags, EntityEffects, MuzzleFlash } from './enums.js';

export { RenderFx }; // Export RenderFx from shared for convenience if imported from entity.js
export { EntityFlags, EntityEffects, MuzzleFlash }; // Re-export for compatibility

export * from '../ai/constants.js';

export interface Reinforcement {
  classname: string;
  strength: number;
  mins: Vec3;
  maxs: Vec3;
}

// Changed to array to match medic.ts usage
export type ReinforcementList = Reinforcement[];

export enum MoveType {
  None = 0,
  Noclip = 1,
  Push = 2,
  Stop = 3,
  Walk = 4,
  Step = 5,
  Fly = 6,
  Toss = 7,
  FlyMissile = 8,
  Bounce = 9,
  WallBounce = 10,
}

export enum Solid {
  Not = 0,
  Trigger = 1,
  BoundingBox = 2,
  Bsp = 3,
}

export const SPAWNFLAG_NOT_EASY = 0x00000100;
export const SPAWNFLAG_NOT_MEDIUM = 0x00000200;
export const SPAWNFLAG_NOT_HARD = 0x00000400;
export const SPAWNFLAG_NOT_DEATHMATCH = 0x00000800;
export const SPAWNFLAG_NOT_COOP = 0x00001000;

export { DamageMod as ModId };
export type Mod = DamageMod;

export enum DamageFlags {
  None = 0,
  NoArmor = 1,
  Energy = 2,
  NoKnockback = 4,
  Bullet = 8,
  Radius = 16,
}

export enum GibType {
  Organic = 0,
  Metallic = 1,
}

export const SpawnFlag = {
    MonsterAmbush: 1,
};

export interface EntityState {
}

export enum ServerFlags {
  None = 0,
  NoClient = 1 << 0,
  DeadMonster = 1 << 1,
  Monster = 1 << 2,
  Player = 1 << 3,
  Bot = 1 << 4,
  NoBots = 1 << 5,
  Respawning = 1 << 6,
  Projectile = 1 << 7,
  Instanced = 1 << 8,
  Door = 1 << 9,
  NoCull = 1 << 10,
  Hull = 1 << 11,
}

export enum DeadFlag {
  Alive = 0,
  Dying = 1,
  Dead = 2,
  Respawnable = 3,
}

export interface CollisionSurface {
  name: string;
  flags: number;
  value: number;
}

export type ThinkCallback = (self: Entity, context: EntitySystem) => void;
// Replaced 'any' with specific types or explicitly kept 'any' where uncertain but documented
/** TOUCH: other_touching_self is true when other moved into self (G_Impact's second call, pmove's and the triggers' touches). */
export type TouchCallback = (
  self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null, otherTouchingSelf?: boolean,
  /** The trace that made the touch (the C's `const trace_t &tr`): where it ended, and whether it started inside. G_Impact passes it. */
  trace?: { endpos: Vec3; startsolid: boolean } | null,
) => void;
export type UseCallback = (self: Entity, other: Entity | null, activator?: Entity | null) => void;
export type BlockedCallback = (self: Entity, other: Entity | null, context?: EntitySystem) => void;
export type PainCallback = (self: Entity, other: Entity | null, kick: number, damage: number, mod: DamageMod) => void;
export type DieCallback = (
  self: Entity,
  inflictor: Entity | null,
  attacker: Entity | null,
  damage: number,
  point: Vec3,
  mod: DamageMod
) => void;

export type PlayerPainCallback = (self: Entity, damage: number) => void;

export type MonsterBlockedCallback = (self: Entity, dist: number, context: EntitySystem) => boolean | void;

export type EntityFieldType =
  | 'int'
  | 'float'
  | 'string'
  | 'vec3'
  | 'boolean'
  | 'entity'
  | 'inventory'
  | 'callback';

export interface EntityFieldDescriptor<K extends keyof Entity = keyof Entity> {
  readonly name: K;
  readonly type: EntityFieldType;
  readonly save: boolean;
}

const ZERO: Vec3 = { ...ZERO_VEC3 } as const;

function copyVec3(): Vec3 {
  return { ...ZERO };
}

export type MonsterAction = (self: Entity, context: EntitySystem) => void;
export type MonsterSightCallback = (self: Entity, enemy: Entity) => void;
export type AIAction = (self: Entity, dist: number, context: EntitySystem) => void;

export interface MonsterFrame {
  ai: AIAction | null;
  dist: number;
  think?: MonsterAction | null;
  /** [Paril-KEX] the frame the model lerps from on this one (RF_OLD_FRAME_LERP); none when absent. */
  lerp_frame?: number;
}

export interface MonsterMove {
  firstframe: number;
  lastframe: number;
  frames: MonsterFrame[];
  endfunc: MonsterAction | null;
  /** How far ai_charge's circle strafe moves, as a share of the frame's distance. */
  sidestep_scale?: number;
}

export interface MoveInfo {
  start_origin?: Vec3;
  start_angles?: Vec3;
  end_origin?: Vec3;
  end_angles?: Vec3;
  sound_start?: number;
  sound_middle?: number;
  sound_end?: number;
  accel?: number;
  speed?: number;
  decel?: number;
  distance?: number;
  wait?: number;
  state?: number;
  dir?: Vec3;
  current_speed?: number;
  move_speed?: number;
  next_speed?: number;
  remaining_distance?: number;
  decel_distance?: number;
  /** Move_Calc: where the move ends, and what runs when it does. */
  dest?: Vec3;
  endfunc?: ((ent: Entity) => void) | null;
  /** MOVEINFO_BLOCKED: called by the pusher physics when something stops the move. */
  blocked?: ((self: Entity, other: Entity) => void) | null;
  reversing?: boolean;
  end_angles_reversed?: Vec3;
  /** Think_AccelMove_New: the 10 Hz curve of distances, and where in it the move is. */
  curve_ref?: Vec3;
  curve_positions?: number[];
  curve_frame?: number;
  subframe?: number;
  num_subframes?: number;
  num_frames_done?: number;
}

// TODO: Define stricter types if needed
export interface NavPath {
    firstMovePoint: Vec3;
}

export interface MonsterInfo {
  /** This port's monster skills (ai/traits.ts), and the pace built up with them. */
  traits?: import('../ai/traits.js').MonsterTraits;
  toughened?: boolean;
  pace?: number;
  pace_time?: number;
  next_attack?: number;
  current_move?: MonsterMove;
  aiflags: number;
  last_sighting: Vec3;
  trail_time: number;
  pausetime: number;
  run?: MonsterAction;
  stand?: MonsterAction;
  /** [Paril-KEX] called when the monster lands or leaves the ground (SV_Physics_Step). */
  physics_change?: MonsterAction;
  /** The frame a spawned-dead monster rests on, when not the death move's last. */
  start_frame?: number;
  // g_ai.cpp / m_move.cpp state (rerelease monsterinfo_t)
  had_visibility?: boolean;
  checkattack_time?: number;
  strafe_check_time?: number;
  close_sight_tripped?: boolean;
  saved_goal?: Vec3;
  search_time?: number;
  idle_time?: number;
  last_player_enemy?: Entity | null;
  move_block_change_time?: number;
  move_block_counter?: number;
  path_blocked_counter?: number;
  path_wait_time?: number;
  /** AI_NO_PATH_FINDING: a path request found no nav data. */
  no_path_finding?: boolean;
  random_change_time?: number;
  bad_move_time?: number;
  bump_time?: number;
  next_move_time?: number;
  next_move?: MonsterMove;
  /** The linkcount monster_think last checked the ground at. */
  linkcount?: number;
  fly_position_time?: number;
  last_hint_time?: number;
  /** AI_FORGET_ENEMY and AI_REACHED_HOLD_COMBAT, which do not fit in the 32-bit aiflags. */
  forget_enemy?: boolean;
  /** AI_DOUBLE_TROUBLE (Jorg only): its health bar stays up, empty, for the Makron. */
  double_trouble?: boolean;
  reached_hold_combat?: boolean;
  /** AI_HIGH_TICK_RATE: not limited to 10 Hz frames. */
  high_tick_rate?: boolean;
  sight?: MonsterSightCallback;
  idle?: MonsterAction;
  search?: MonsterAction;
  attack?: MonsterAction;
  melee?: MonsterAction;
  walk?: MonsterAction;
  attack_machinegun?: MonsterMove;
  checkattack?: (self: Entity, context: EntitySystem) => boolean;
  attack_state?: number;
  lefty?: number;
  nextframe?: number;
  scale?: number;
  melee_debounce_time?: number;
  attack_finished?: number;
  power_armor_type?: number;
  power_armor_power?: number;
  armor_type?: number;
  armor_power?: number;
  blind_fire_target?: Vec3;
  blind_fire_delay?: number;
  fly_thrusters?: boolean;
  fly_acceleration?: number;
  fly_speed?: number;
  fly_min_distance?: number;
  fly_max_distance?: number;
  fly_buzzard?: boolean; // Added
  /** SV_alternate_flystep: hold fly_ideal_position (absolute) instead of circling the enemy. */
  fly_pinned?: boolean;
  /** Where to hover, relative to the enemy (or absolute while pinned). */
  fly_ideal_position?: Vec3;
  fly_recovery_time?: number;
  fly_recovery_dir?: Vec3;
  blindfire?: boolean;
  /** M_MonsterDodge and kin: tr is the projectile's trace into the monster, gravity whether it falls. */
  dodge?: (self: Entity, attacker: Entity, eta: number, tr?: { endpos: Vec3 } | null, gravity?: boolean) => void;
  unduck?: (self: Entity) => void;
  duck?: (self: Entity, eta: number) => boolean;
  sidestep?: (self: Entity) => boolean;
  /** [Paril-KEX] when the next dodge check may run, and the duck timers (seconds). */
  dodge_time?: number;
  duck_wait_time?: number;
  next_duck_time?: number;
  /** COMBAT_*: how the monster prefers to fight (0 unknown, 1 melee, 2 ranged, 3 mixed). */
  combat_style?: number;
  /** PMM: the monster's own powerups, until these times. */
  quad_time?: number;
  double_time?: number;
  invincible_time?: number;
  /** T_Damage's bonus for surprising a monster: the time it was last surprised (seconds, whole ms). */
  surprise_time?: number;
  /** The damage queued this frame for M_ProcessPain. */
  damage_blood?: number;
  damage_knockback?: number;
  damage_attacker?: Entity | null;
  damage_inflictor?: Entity | null;
  damage_from?: Vec3;
  damage_mod?: number;
  /** AI_STINKY and AI_STUNK, which do not fit in the 32-bit aiflags. */
  stinky?: boolean;
  stunk?: boolean;
  blocked?: MonsterBlockedCallback;
  setskin?: (self: Entity) => void;
  freeze_time?: number;

  jump_time?: number;
  jump_height?: number;
  drop_height?: number;
  can_jump?: boolean;

  monster_slots?: number;
  monster_used?: number;
  reinforcements?: ReinforcementList;
  chosen_reinforcements?: number[];
  badMedic1?: Entity;
  badMedic2?: Entity;
  healer?: Entity;
  medicTries?: number;
  commander?: Entity;
  fire_wait?: number;
  fly_above?: boolean;
  orig_yaw_speed?: number;
  base_height?: number;
  initial_power_armor_type?: number;
  max_power_armor_power?: number;
  base_health?: number;
  health_scaling?: number;
  react_to_damage_time?: number;
  weapon_sound?: number;
  engine_sound?: number;
  nav_path?: NavPath; // Added
}

const DEFAULT_MONSTER_INFO: MonsterInfo = Object.freeze({
  aiflags: 0,
  last_sighting: ZERO,
  trail_time: 0,
  pausetime: 0,
});

export class Entity {
  readonly index: number;

  linkcount = 0;
  inUse = false;
  freePending = false;
  /** When G_FreeEdict freed this slot (level seconds); G_Spawn skips a slot freed in the last half second. */
  freetime = 0;
  linkPrevious: Entity | null = null;
  linkNext: Entity | null = null;

  classname = '';
  spawnflags = 0;
  target?: string;
  targetname?: string;
  killtarget?: string;
  deathtarget?: string;
  healthtarget?: string;
  itemtarget?: string;
  team?: string;
  message?: string;
  pathtarget?: string;
  model?: string;
  item?: string;
  /** The itemlist entry an item entity is (ent->item in the rerelease). */
  gitem?: import('../items/itemlist.js').ItemDef;
  /** What touching the item does once it is on the floor (Touch_Item's place, for now the port's pickup). */
  itemTouch?: Entity['touch'];
  /** s.event: an impulse event (footstep, item respawn, teleport) sent for one frame; PrepFrame clears it. */
  event = 0;
  /** [Paril-KEX] s.old_frame: the frame RF_OLD_FRAME_LERP lerps from. */
  old_frame = 0;
  /** [Paril-KEX] s.loop_attenuation: how far the looping sound carries (0 is the default). */
  loop_attenuation = 0;
  /** When the power armour last showed (its effect is drawn until then). */
  powerarmor_time = 0;
  /** When it died (level.time). */
  dead_time = 0;
  map?: string;

  inventory: Record<string, number> = {};

  origin: Vec3 = copyVec3();
  old_origin: Vec3 = copyVec3();
  velocity: Vec3 = copyVec3();
  avelocity: Vec3 = copyVec3();
  angles: Vec3 = copyVec3();
  pos1: Vec3 = copyVec3();
  pos2: Vec3 = copyVec3();
  /** G_InitEdict: gravity pulls down. */
  gravityVector: Vec3 = { x: 0, y: 0, z: -1 };

  viewheight = 0;

  mins: Vec3 = copyVec3();
  maxs: Vec3 = copyVec3();
  absmin: Vec3 = copyVec3();
  absmax: Vec3 = copyVec3();
  size: Vec3 = copyVec3();
  mass = 0;
  /** The health at or below which a monster gibs (gib_health). */
  gib_health?: number;
  gravity = 1;
  bounce = 1;
  movetype: MoveType = MoveType.None;
  movedir: Vec3 = copyVec3();

  modelindex = 0;
  /** s.modelindex2: a second model drawn with the first (a player's weapon, 255 for the one its skin names). */
  modelindex2 = 0;
  frame = 0;
  skin = 0;
  effects = 0;
  renderfx = 0;

  health = 0;
  max_health = 0;
  spawn_count = 0;
  takedamage = false;
  dmg = 0;
  radius_dmg = 0;
  dmg_radius = 0;
  speed = 0;
  accel = 0;
  decel = 0;
  height = 0;
  deadflag: DeadFlag = DeadFlag.Alive;
  count = 0;
  wait = 0;
  delay = 0;
  random = 0;
  timestamp = 0;
  lip = 0;
  state = 0;
  style = 0;
  /** A switchable light's patterns when on and off (SP_light's style_on and style_off). */
  style_on?: string;
  style_off?: string;
  /** The parasite's proboscis tip (and the tip's segment, on the tip). */
  proboscus: Entity | null = null;
  /** move_origin: where a stuck proboscis sits, relative to what it sticks to (and turret attachment offset). */
  move_origin: Vec3 = copyVec3();
  /** move_angles: target aim angles for brush turrets / base angles for pendulums. */
  move_angles: Vec3 = copyVec3();
  sounds = 0;
  /** s.sound: the sound the entity loops (a sound index); `sounds` is the map's style key. */
  sound = 0;
  noise_index = 0;
  /** st.noise's sound, by name (the port's sound call takes the name). */
  noise_name?: string;
  /** moveinfo.sound_start/middle/end of a door, plat or button, by name. */
  mover_sounds?: { start?: string; middle?: string; end?: string };
  attenuation = 0;
  volume = 0;
  fly_sound_debounce_time = 0;
  last_move_time = 0;
  damage_debounce_time = 0;

  enemy: Entity | null = null;
  /** The enemy before this one, gone back to when this one dies. */
  oldenemy: Entity | null = null;
  /** When a player_noise was last placed (PlayerNoise), so stale sounds are forgotten. */
  teleport_time = 0;
  movetarget: Entity | null = null;
  target_ent: Entity | null = null;
  goalentity: Entity | null = null;
  ideal_yaw = 0;
  yaw_speed = 0;
  search_time = 0;
  attack_finished_time = 0;
  pain_finished_time = 0;
  pain_debounce_time = 0;
  /** When a monster runs out of air (M_WorldEffects). */
  air_finished = 0;
  trail_time = 0;

  groundentity: Entity | null = null;
  groundentity_linkcount = 0;
  waterlevel = 0;
  watertype = 0;

  nextthink = 0;
  think?: ThinkCallback;
  touch?: TouchCallback;
  use?: UseCallback;
  blocked?: BlockedCallback;
  pain?: PainCallback | PlayerPainCallback;
  die?: DieCallback;
  /** PRETHINK: runs before the entity's physics each frame. */
  prethink?: ThinkCallback;
  postthink?: ThinkCallback;
  activator: Entity | null = null;
  alpha = 0;
  /** s.scale: the model's scale (0 draws at 1). */
  scale = 0;

  solid: Solid = Solid.Not;
  clipmask = 0;
  flags = 0;
  svflags = 0;

  monsterinfo: MonsterInfo = { ...DEFAULT_MONSTER_INFO, last_sighting: copyVec3() };
  moveinfo?: MoveInfo;
  hackflags = 0;
  plat2flags = 0;

  fov = 0;

  get armor_type(): number {
    return this.monsterinfo.armor_type ?? 0;
  }
  set armor_type(value: number) {
    this.monsterinfo.armor_type = value;
  }

  get armor_power(): number {
    return this.monsterinfo.armor_power ?? 0;
  }
  set armor_power(value: number) {
    this.monsterinfo.armor_power = value;
  }

  combattarget?: string;
  show_hostile = 0;
  light_level = 0;

  owner: Entity | null = null;
  /** G_FindTeams: the next member of this entity's team, and the team's first member. */
  teamchain: Entity | null = null;
  teammaster: Entity | null = null;
  touch_debounce_time = 0;
  beam: Entity | null = null;
  beam2: Entity | null = null;
  chain: Entity | null = null;

  client?: PlayerClient;

  _regularArmor?: RegularArmorState;
  _powerArmor?: PowerArmorState;

  get regularArmor(): RegularArmorState | undefined {
    if (this.client?.inventory.armor) {
      const invArmor = this.client.inventory.armor;
      return {
        get armorType() { return invArmor.armorType; },
        get armorCount() { return invArmor.armorCount; },
        set armorCount(v) { invArmor.armorCount = v; }
      };
    }
    return this._regularArmor;
  }

  set regularArmor(v: RegularArmorState | undefined) {
      this._regularArmor = v;
  }

  get powerArmor(): PowerArmorState | undefined {
    if (this.client) {
        // PowerArmorType: none unless it is switched on (FL_POWER_ARMOR)
        if (!(this.flags & EntityFlags.PowerArmor)) return undefined;
        let type: 'screen' | 'shield' | null = null;
        if (hasItem(this.client.inventory, 'item_power_shield')) {
            type = 'shield';
        } else if (hasItem(this.client.inventory, 'item_power_screen')) {
            type = 'screen';
        }

        if (type) {
             const ammo = this.client.inventory.ammo;
             const angles = this.client.v_angle || this.angles;

             return {
                 type,
                 get cellCount() { return ammo.counts[AmmoType.Cells] || 0; },
                 set cellCount(v) { ammo.counts[AmmoType.Cells] = v; },
                 angles: angles,
                 origin: this.origin,
                 health: this.health
             };
        }
        return undefined;
    }
    return this._powerArmor;
  }

  set powerArmor(v: PowerArmorState | undefined) {
      this._powerArmor = v;
  }

  get worldBounds(): { min: Vec3; max: Vec3 } {
    return {
      min: this.absmin,
      max: this.absmax
    };
  }

  constructor(index: number) {
    this.index = index;
  }

  reset(): void {
    this.inUse = false;
    this.freePending = false;
    this.linkPrevious = null;
    this.linkNext = null;

    this.classname = '';
    this.spawnflags = 0;
    this.target = undefined;
    this.targetname = undefined;
    this.killtarget = undefined;
    this.deathtarget = undefined;
    this.healthtarget = undefined;
    this.itemtarget = undefined;
    this.team = undefined;
    this.message = undefined;
    this.pathtarget = undefined;
    this.model = undefined;
    this.item = undefined;
    this.gitem = undefined;
    this.itemTouch = undefined;
    this.event = 0;

    this.inventory = {};

    this.origin = copyVec3();
    this.old_origin = copyVec3();
    this.velocity = copyVec3();
    this.avelocity = copyVec3();
    this.angles = copyVec3();
    this.pos1 = copyVec3();
    this.pos2 = copyVec3();
    this.gravityVector = { x: 0, y: 0, z: -1 };
    this.viewheight = 0;

    this.mins = copyVec3();
    this.maxs = copyVec3();
    this.absmin = copyVec3();
    this.absmax = copyVec3();
    this.size = copyVec3();
    this.mass = 0;
    this.gravity = 1;
    this.bounce = 1;
    this.movetype = MoveType.None;
    this.movedir = copyVec3();

    this.modelindex = 0;
    this.modelindex2 = 0;
    this.frame = 0;
    this.skin = 0;
    this.effects = 0;
    this.renderfx = 0;

    this.health = 0;
    this.max_health = 0;
    this.spawn_count = 0;
    this.takedamage = false;
    this.dmg = 0;
    this.speed = 0;
    this.accel = 0;
    this.decel = 0;
    this.height = 0;
    this.deadflag = DeadFlag.Alive;
    this.count = 0;
    this.wait = 0;
    this.delay = 0;
    this.timestamp = 0;
    this.lip = 0;
    this.state = 0;
    this.sounds = 0;
    this.sound = 0;
    this.noise_index = 0;
    this.noise_name = undefined;
    this.mover_sounds = undefined;
    this.fly_sound_debounce_time = 0;
    this.last_move_time = 0;
    this.damage_debounce_time = 0;

    this.enemy = null;
    this.oldenemy = null;
    this.teleport_time = 0;
    this.movetarget = null;
    this.target_ent = null;
    this.goalentity = null;
    this.ideal_yaw = 0;
    this.yaw_speed = 0;
    this.search_time = 0;
    this.attack_finished_time = 0;
    this.pain_finished_time = 0;
    this.pain_debounce_time = 0;
    this.air_finished = 0;
    this.trail_time = 0;

    this.groundentity = null;
    this.groundentity_linkcount = 0;
    this.linkcount = 0; // G_FreeEdict's memset
    this.waterlevel = 0;
    this.watertype = 0;

    this.nextthink = 0;
    this.think = undefined;
    this.touch = undefined;
    this.use = undefined;
    this.blocked = undefined;
    this.pain = undefined;
    this.die = undefined;
    this.postthink = undefined;
    this.activator = null;
    this.alpha = 0;
    this.scale = 0;

    this.solid = Solid.Not;
    this.clipmask = 0;
    this.flags = 0;
    this.svflags = 0;

    this.monsterinfo = { ...DEFAULT_MONSTER_INFO, last_sighting: copyVec3() };
    this.moveinfo = undefined;
    this.hackflags = 0;

    // G_FreeEdict's memset also clears these, so a recycled slot starts clean (a parasite tip took the
    // style of the proboscis that used the slot before and never flew)
    this.old_frame = 0;
    this.loop_attenuation = 0;
    this.powerarmor_time = 0;
    this.dead_time = 0;
    this.map = undefined;
    this.gib_health = undefined;
    this.radius_dmg = 0;
    this.dmg_radius = 0;
    this.random = 0;
    this.style = 0;
    this.style_on = undefined;
    this.style_off = undefined;
    this.proboscus = null;
    this.move_origin = copyVec3();
    this.move_angles = copyVec3();
    this.attenuation = 0;
    this.volume = 0;
    this.prethink = undefined;
    this.plat2flags = 0;
    this.fov = 0;

    this.combattarget = undefined;
    this.show_hostile = 0;
    this.light_level = 0;

    this.owner = null;
    this.teamchain = null;
    this.teammaster = null;
    this.touch_debounce_time = 0;
    this.beam = null;
    this.beam2 = null;
    this.chain = null;

    this._regularArmor = undefined;
    this._powerArmor = undefined;
  }
}

export enum AiFlags {
  StandGround = 1 << 0,
  TempStandGround = 1 << 1,
  SoundTarget = 1 << 2,
  LostSight = 1 << 3,
  PursuitLastSeen = 1 << 4,
  PursueNext = 1 << 5,
  PursueTemp = 1 << 6,
  HoldFrame = 1 << 7,
  GoodGuy = 1 << 8,
  Brutal = 1 << 9,
  NoStep = 1 << 10,
  ManualSteering = 1 << 11,
  Ducked = 1 << 12,
  CombatPoint = 1 << 13,
  Medic = 1 << 14,
  Resurrecting = 1 << 15,
  SpawnedCarrier = 1 << 16,
  IgnoreShots = 1 << 17,
  AlternateFly = 1 << 18,
  Dodging = 1 << 19,
  /** AI_DO_NOT_COUNT: the same bit as ai/constants.ts AIFlags (it was an alias of NoStep, so the level counted monsters it should not). */
  DoNotCount = 1 << 21,
  SpawnedMedicC = 1 << 23,

  // Aliases for compatibility
  SightCover = LostSight,
  Chicken = PursuitLastSeen,
  Flee = PursueNext,
  Stand = PursueTemp,
  FixTarget = HoldFrame,
  BrtMove = Brutal,
  ManualTarget = ManualSteering,
}

export const ENTITY_FIELD_METADATA: readonly EntityFieldDescriptor[] = [
  { name: 'classname', type: 'string', save: true },
  { name: 'spawnflags', type: 'int', save: true },
  { name: 'target', type: 'string', save: true },
  { name: 'targetname', type: 'string', save: true },
  { name: 'killtarget', type: 'string', save: true },
  { name: 'deathtarget', type: 'string', save: true },
  { name: 'healthtarget', type: 'string', save: true },
  { name: 'itemtarget', type: 'string', save: true },
  { name: 'combattarget', type: 'string', save: true },
  { name: 'team', type: 'string', save: true },
  { name: 'message', type: 'string', save: true },
  { name: 'pathtarget', type: 'string', save: true },
  { name: 'model', type: 'string', save: true },
  { name: 'item', type: 'string', save: true },
  { name: 'map', type: 'string', save: true },
  { name: 'inventory', type: 'inventory', save: true },
  { name: 'origin', type: 'vec3', save: true },
  { name: 'old_origin', type: 'vec3', save: true },
  { name: 'velocity', type: 'vec3', save: true },
  { name: 'avelocity', type: 'vec3', save: true },
  { name: 'angles', type: 'vec3', save: true },
  { name: 'pos1', type: 'vec3', save: true },
  { name: 'pos2', type: 'vec3', save: true },
  { name: 'gravityVector', type: 'vec3', save: true },
  { name: 'viewheight', type: 'int', save: true },
  { name: 'mins', type: 'vec3', save: true },
  { name: 'maxs', type: 'vec3', save: true },
  { name: 'absmin', type: 'vec3', save: true },
  { name: 'absmax', type: 'vec3', save: true },
  { name: 'size', type: 'vec3', save: true },
  { name: 'mass', type: 'int', save: true },
  { name: 'gravity', type: 'float', save: true },
  { name: 'movetype', type: 'int', save: true },
  { name: 'movedir', type: 'vec3', save: true },
  { name: 'move_origin', type: 'vec3', save: true },
  { name: 'move_angles', type: 'vec3', save: true },
  { name: 'modelindex', type: 'int', save: true },
  { name: 'modelindex2', type: 'int', save: true },
  { name: 'frame', type: 'int', save: true },
  { name: 'skin', type: 'int', save: true },
  { name: 'effects', type: 'int', save: true },
  { name: 'renderfx', type: 'int', save: true },
  { name: 'health', type: 'int', save: true },
  { name: 'max_health', type: 'int', save: true },
  { name: 'spawn_count', type: 'int', save: true },
  { name: 'takedamage', type: 'boolean', save: true },
  { name: 'dmg', type: 'int', save: true },
  { name: 'speed', type: 'float', save: true },
  { name: 'accel', type: 'float', save: true },
  { name: 'decel', type: 'float', save: true },
  { name: 'height', type: 'float', save: true },
  { name: 'deadflag', type: 'int', save: true },
  { name: 'count', type: 'int', save: true },
  { name: 'wait', type: 'float', save: true },
  { name: 'delay', type: 'float', save: true },
  { name: 'random', type: 'float', save: true },
  { name: 'timestamp', type: 'float', save: true },
  { name: 'lip', type: 'int', save: true },
  { name: 'state', type: 'int', save: true },
  { name: 'style', type: 'int', save: true },
  { name: 'sounds', type: 'int', save: true },
  { name: 'sound', type: 'int', save: true },
  { name: 'noise_index', type: 'int', save: true },
  { name: 'attenuation', type: 'float', save: true },
  { name: 'volume', type: 'float', save: true },
  { name: 'fly_sound_debounce_time', type: 'float', save: true },
  { name: 'last_move_time', type: 'float', save: true },
  { name: 'damage_debounce_time', type: 'float', save: true },
  { name: 'enemy', type: 'entity', save: true },
  { name: 'oldenemy', type: 'entity', save: true },
  { name: 'teleport_time', type: 'float', save: true },
  { name: 'teamchain', type: 'entity', save: true },
  { name: 'teammaster', type: 'entity', save: true },
  { name: 'touch_debounce_time', type: 'float', save: true },
  { name: 'movetarget', type: 'entity', save: true },
  { name: 'target_ent', type: 'entity', save: true },
  { name: 'goalentity', type: 'entity', save: true },
  { name: 'ideal_yaw', type: 'float', save: true },
  { name: 'yaw_speed', type: 'float', save: true },
  { name: 'search_time', type: 'float', save: true },
  { name: 'attack_finished_time', type: 'float', save: true },
  { name: 'pain_finished_time', type: 'float', save: true },
  { name: 'pain_debounce_time', type: 'float', save: true },
  { name: 'air_finished', type: 'float', save: true },
  { name: 'trail_time', type: 'float', save: true },
  { name: 'groundentity', type: 'entity', save: true },
  { name: 'groundentity_linkcount', type: 'int', save: true },
  { name: 'waterlevel', type: 'int', save: true },
  { name: 'watertype', type: 'int', save: true },
  { name: 'nextthink', type: 'float', save: true },
  { name: 'solid', type: 'int', save: true },
  { name: 'flags', type: 'int', save: true },
  { name: 'svflags', type: 'int', save: true },
  { name: 'think', type: 'callback', save: false },
  { name: 'touch', type: 'callback', save: false },
  { name: 'use', type: 'callback', save: false },
  { name: 'blocked', type: 'callback', save: false },
  { name: 'pain', type: 'callback', save: false },
  { name: 'die', type: 'callback', save: false },
  { name: 'postthink', type: 'callback', save: false },
  { name: 'beam', type: 'entity', save: true },
  { name: 'beam2', type: 'entity', save: true },
  { name: 'chain', type: 'entity', save: true },
  { name: 'alpha', type: 'float', save: true },
  { name: 'scale', type: 'float', save: true },
  { name: 'hackflags', type: 'int', save: true },
  { name: 'plat2flags', type: 'int', save: true },
  { name: 'fov', type: 'float', save: true },
  { name: 'armor_type', type: 'int', save: true },
  { name: 'armor_power', type: 'int', save: true },
];

export interface Damageable {
  health: number;
  max_health: number;
  takedamage: boolean;
  deadflag: DeadFlag;
  die?: DieCallback;
  pain?: PainCallback | PlayerPainCallback;
  origin: Vec3;
}

export interface Monster extends Damageable {
   monsterinfo: MonsterInfo;
   enemy: Entity | null;
}
