export const RANGE_MELEE = 20; // bboxes basically touching
export const RANGE_NEAR = 440;
export const RANGE_MID = 940;

/**
 * The numbers a monster's senses are made of (g_ai.cpp), kept per game so a lab can change them
 * one at a time. The defaults are id's: in id's code each is a literal, so a game that never
 * touches them plays exactly as the rerelease does.
 */
export interface AiSenses {
  /** G_MonsterSourceVisible: a player further than this is never seen (RANGE_MID). */
  sightRange: number;
  /** G_MonsterSourceVisible: a player who fired (show_hostile) wakes monsters this close without being seen (RANGE_NEAR). */
  alertRange: number;
  /** infront: the cosine a target must be above to be in front; -0.3 is a cone about 215 degrees wide. */
  frontDot: number;
  /** infront: the same for an ambush monster that has not had an enemy yet (a narrower cone). */
  ambushFrontDot: number;
  /** FindTarget: a noise further than this is not heard ("too far to hear"). */
  hearingRange: number;
}

/** id's values: every monster in the rerelease senses with these. */
export const ID_AI_SENSES: Readonly<AiSenses> = {
  sightRange: RANGE_MID,
  alertRange: RANGE_NEAR,
  frontDot: -0.3,
  ambushFrontDot: 0.15,
  hearingRange: 1000,
};

export const FL_NOTARGET = 1 << 5;
export const FL_NOVISIBLE = 1 << 24; // super invisibility
export const SPAWNFLAG_MONSTER_AMBUSH = 1 << 0;

export enum AIFlags {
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
  ThirdEye = 1 << 20,
  /** AI_DO_NOT_COUNT: not counted in the level's monster total. */
  DoNotCount = 1 << 21,
  /** AI_CHARGING: runs straight at its enemy. */
  Charging = 1 << 22,
  SpawnedMedicC = 1 << 23,
  HintPath = 1 << 24, // Added based on m_move.cpp
  Blocked = 1 << 25, // Added AI_BLOCKED
  /** [Paril-KEX] for spawning dead */
  SpawnedAlive = 1 << 26,
  SpawnedDead = 1 << 27,
  /** AI_TARGET_ANGER: angry at a target_anger's target. */
  TargetAnger = 1 << 28,
  /** AI_TEMP_MELEE_COMBAT: temporarily switch to the melee combat style. */
  TempMeleeCombat = 1 << 29,
  Pathing = 1 << 30, // Custom?
  /** AI_SPAWNED_WIDOW: put in by a Black Widow (bit 31; aiflags is only ever tested with bit ops). */
  SpawnedWidow = 1 << 31,
}

export enum AttackState {
  Straight = 0,
  Sliding = 1,
  Melee = 2,
  Missile = 3,
  Blind = 4,
}

// Alias for convenience/porting
export const MonsterAttackState = AttackState;

export enum TraceMask {
  Opaque = 1 << 0,
  Window = 1 << 1,
}

export const BOTTOM_EMPTY = 0;
export const BOTTOM_SOLID = 1;
export const BOTTOM_WATER = 2;
export const BOTTOM_SLIME = 3;
export const BOTTOM_LAVA = 4;
