import { playerStats, STAT_HIT_MARKER } from '../player/hud.js';
import { abandonPatient } from '../ai/monsterPain.js';
import { addVec3, closestPointToBox, lengthVec3, normalizeVec3, scaleVec3, subtractVec3, type Vec3 } from '@quake2ts/shared';
import { applyRegularArmor, type PowerArmorState, type RegularArmorState } from './armor.js';
import { DamageFlags, EntityDamageFlags, hasAnyDamageFlag, hasImmortalFlag } from './damageFlags.js';
import { DamageMod } from './damageMods.js';
import { EntityFlags, MoveType, ServerFlags, type Entity } from '../entities/entity.js';
import { fAngleVectors, fadd, fdot, fnormalized, fscale, fsub } from '../fvec.js';
import { ItemId } from '../items/itemlist.js';
import { G_CheckPowerArmor } from '../player/commands.js';
import { G_MonsterKilled, M_ReactToDamage, monster_death_use } from '../ai/monsterPain.js';
import { AIFlags } from '../ai/constants.js';
import type { EntitySystem } from '../entities/system.js';
import { ATTN_NORM, ServerCommand, SoundChannel, TempEntity, ZERO_VEC3 } from '@quake2ts/shared';
import { MulticastType } from '../imports.js';
import type { ScriptHookRegistry } from '../scripting/hooks.js';

export interface DamageOptions {
  /** If true, check if attacker and target are on same team and apply rules. */
  checkFriendlyFire?: boolean;
  /** If true (and checkFriendlyFire is on), damage is 0 for teammates. */
  noFriendlyFire?: boolean;
  /** Hooks registry to trigger onDamage event */
  hooks?: ScriptHookRegistry;
  /** The game, when the caller has no `sys` argument to pass (a projectile's touch, radius damage). */
  sys?: EntitySystem;
}

function onSameTeam(ent1: Entity, ent2: Entity): boolean {
  if (!ent1.client || !ent2.client) {
    return false;
  }
  // TODO: Add team check when teams are implemented (e.g., CTF).
  // For now, in Coop, all players are on the same team.
  return true;
}

export interface DamageableCallbacks {
  pain?: (self: Damageable, attacker: Damageable | null, knockback: number, take: number, mod: DamageMod) => void;
  die?: (self: Damageable, inflictor: Damageable | null, attacker: Damageable | null, take: number, point: Vec3, mod: DamageMod) => void;
}

export interface Damageable extends DamageableCallbacks {
  readonly id?: string;
  takedamage: boolean;
  health: number;
  readonly maxHealth?: number;
  readonly mass?: number;
  velocity: Vec3;
  readonly origin: Vec3;
  readonly mins?: Vec3;
  readonly maxs?: Vec3;
  readonly flags?: EntityDamageFlags;
  readonly regularArmor?: RegularArmorState;
  readonly powerArmor?: PowerArmorState;
}

export { EntityDamageFlags };

export interface DamageApplicationResult {
  readonly take: number;
  readonly psave: number;
  readonly asave: number;
  readonly knocked: Vec3;
  readonly killed: boolean;
  readonly remainingArmor?: number;
  readonly remainingCells?: number;
}

export interface DamageSource {
  readonly origin: Vec3;
  readonly mins?: Vec3;
  readonly maxs?: Vec3;
}

export interface RadiusDamageHit {
  readonly target: Damageable;
  readonly result: DamageApplicationResult | null;
  readonly appliedDamage: number;
}

export interface RadiusDamageOptions extends DamageOptions {
  readonly canDamage?: (ent: Damageable, inflictor: DamageSource) => boolean;
}

function applyKnockback(
  targ: Damageable,
  attacker: Damageable | null,
  dir: Vec3,
  knockback: number,
  dflags: number,
  time: number,
): Vec3 {
  // FL_ALIVE_KNOCKBACK_ONLY: a monster that has died is pushed only by the shot that killed it
  const e = targ as unknown as Entity;
  const aliveOnly = ((targ.flags ?? 0) & EntityFlags.AliveKnockbackOnly) !== 0 && (!e.deadflag || e.dead_time !== time);
  const hasNoKnockback =
    hasAnyDamageFlag(dflags, DamageFlags.NO_KNOCKBACK) || ((targ.flags ?? 0) & EntityDamageFlags.NO_KNOCKBACK) !== 0 || aliveOnly;
  if (hasNoKnockback || knockback === 0) {
    return { x: 0, y: 0, z: 0 };
  }

  // only things that move take the push
  const movetype = (targ as unknown as Entity).movetype;
  if (movetype === MoveType.None || movetype === MoveType.Bounce || movetype === MoveType.Push || movetype === MoveType.Stop) {
    return { x: 0, y: 0, z: 0 };
  }

  // float, as the C: normalized * (500.0f * knockback / mass)
  const f = Math.fround;
  const mass = (targ.mass ?? 200) < 50 ? 50 : f(targ.mass ?? 200);
  const normalized = fnormalized(dir);
  const scale = (targ as unknown as Entity).client && attacker === targ ? 1600 : 500; // the rocket jump hack...
  const delta = fscale(normalized, f(f(scale * knockback) / mass));
  targ.velocity = fadd(targ.velocity, delta);
  return delta;
}

/**
 * CheckPowerArmor (rerelease g_combat.cpp): a client's switched-on screen or shield (cells from its
 * inventory) or a monster's monsterinfo.power_armor_type (power_armor_power). The screen only stops
 * what strikes its front; both show TE_SCREEN_SPARKS and light up for 200 ms. A monster whose power
 * runs out says so (misc/mon_power2.wav and TE_POWER_SPLASH); a client's goes through G_CheckPowerArmor.
 */
function CheckPowerArmor(
  targ: Damageable,
  point: Vec3,
  normal: Vec3,
  damageIn: number,
  dflags: number,
  sys: EntitySystem | undefined,
  spawnDamage: (type: TempEntity) => void,
): number {
  const ent = targ as unknown as Entity;
  let damage = damageIn;
  if (targ.health <= 0) return 0;
  if (!damage) return 0;
  if (hasAnyDamageFlag(dflags, DamageFlags.NO_ARMOR | DamageFlags.NO_POWER_ARMOR)) return 0;

  let type: number;
  let getPower: () => number;
  let setPower: (v: number) => void;
  const client = (ent as { client?: unknown }).client;
  if (client) {
    const pa = targ.powerArmor;
    type = !pa ? ItemId.IT_NULL : pa.type === 'shield' ? ItemId.IT_ITEM_POWER_SHIELD : ItemId.IT_ITEM_POWER_SCREEN;
    getPower = () => pa?.cellCount ?? 0;
    setPower = (v) => {
      if (pa) (pa as PowerArmorState).cellCount = v;
    };
  } else if ((ent.svflags ?? 0) & ServerFlags.Monster && ent.monsterinfo) {
    const mi = ent.monsterinfo;
    type = mi.power_armor_type ?? ItemId.IT_NULL;
    getPower = () => mi.power_armor_power ?? 0;
    setPower = (v) => {
      mi.power_armor_power = v;
    };
  } else return 0;

  if (type === ItemId.IT_NULL) return 0;
  const power = getPower();
  if (!power) return 0;

  const f = Math.fround;
  let damagePerCell: number;
  if (type === ItemId.IT_ITEM_POWER_SCREEN) {
    // only works if damage point is in front
    const { forward } = fAngleVectors(ent.angles);
    const vec = fnormalized(fsub(point, ent.origin));
    const dot = fdot(vec, forward);
    if (dot <= f(0.3)) return 0;
    damagePerCell = 1;
    damage = Math.trunc(damage / 3);
  } else {
    damagePerCell = 2; // 1 in CTF
    damage = Math.trunc((2 * damage) / 3);
  }

  const isV321 = sys?.ruleset === 'v321';

  // Paril: fix small amounts of damage not being absorbed
  if (!isV321) damage = Math.max(1, damage);

  let save = power * damagePerCell;
  if (!save) return 0;

  // [Paril-KEX] energy damage should do more to power armor, not ETF Rifle shots.
  if (!isV321 && hasAnyDamageFlag(dflags, DamageFlags.ENERGY)) save = Math.max(1, Math.trunc(save / 2));

  if (save > damage) save = damage;

  // 3.21 g_combat.c:227-233 uses SHIELD_SPARKS for power shield; rerelease g_combat.cpp:209,218 uses SCREEN_SPARKS for both.
  spawnDamage(isV321 && type === ItemId.IT_ITEM_POWER_SHIELD ? TempEntity.SHIELD_SPARKS : TempEntity.SCREEN_SPARKS);
  if (sys) ent.powerarmor_time = Math.round((sys.timeSeconds + 0.2) * 1000) / 1000;

  let power_used = !isV321 && hasAnyDamageFlag(dflags, DamageFlags.ENERGY) ? Math.trunc(save / damagePerCell) * 2 : Math.trunc(save / damagePerCell);
  if (!isV321) power_used = Math.max(1, power_used);

  // Paril: adjustment so that power armor always uses damagePerCell even if it does only a single point of damage
  const left = isV321 ? power - power_used : Math.max(0, power - Math.max(damagePerCell, power_used));
  setPower(left);

  // check power armor turn-off states
  if (client) {
    if (sys) G_CheckPowerArmor(ent, sys);
  } else if (!left && sys) {
    sys.sound(ent, SoundChannel.Auto, 'misc/mon_power2.wav', 1, ATTN_NORM, 0);
    sys.multicast(ent.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.POWER_SPLASH, ent, type === ItemId.IT_ITEM_POWER_SCREEN ? 1 : 0);
  }

  return save;
}

function applyProtection(
  targ: Damageable,
  point: Vec3,
  normal: Vec3,
  damage: number,
  dflags: number,
  sys: EntitySystem | undefined,
  spawnDamage: (type: TempEntity) => void,
): [number, number, number, number?] {
  let take = damage;
  let asave = 0;
  let remainingArmor: number | undefined;

  const psave = CheckPowerArmor(targ, point, normal, take, dflags, sys, spawnDamage);
  take -= psave;

  if (targ.regularArmor) {
    const result = applyRegularArmor(take, dflags, targ.regularArmor);
    asave = result.saved;
    remainingArmor = result.remainingArmor;
    take -= asave;
  } else if (take > 0 && !hasAnyDamageFlag(dflags, DamageFlags.NO_ARMOR | DamageFlags.NO_REG_ARMOR)) {
    // CheckArmor for monsters (g_combat.cpp): monsterinfo.armor_type / armor_power
    const mi = (targ as Entity).monsterinfo;
    const armorType = mi?.armor_type ?? 0;
    const armorPower = mi?.armor_power ?? 0;
    if (armorType && armorPower > 0) {
      let prot = 0;
      const energy = hasAnyDamageFlag(dflags, DamageFlags.ENERGY);
      if (armorType === ItemId.IT_ARMOR_JACKET) prot = energy ? 0.0 : 0.3;
      else if (armorType === ItemId.IT_ARMOR_COMBAT) prot = energy ? 0.3 : 0.6;
      else if (armorType === ItemId.IT_ARMOR_BODY) prot = energy ? 0.6 : 0.8;
      if (prot > 0) {
        const wholeTake = Math.trunc(take);
        let save = Math.ceil(Math.fround(Math.fround(prot) * wholeTake));
        if (save > wholeTake) save = wholeTake;
        if (save >= armorPower) save = armorPower;
        if (save > 0) {
          asave = save;
          mi!.armor_power = armorPower - save;
          if (!mi!.armor_power) mi!.armor_type = ItemId.IT_NULL;
          take -= save;
        }
      }
    }
  }

  return [Math.max(0, take), psave, asave, remainingArmor];
}

function targetCenter(ent: DamageSource | Damageable): Vec3 {
  if (ent.mins && ent.maxs) {
    return {
      x: ent.origin.x + (ent.mins.x + ent.maxs.x) * 0.5,
      y: ent.origin.y + (ent.mins.y + ent.maxs.y) * 0.5,
      z: ent.origin.z + (ent.mins.z + ent.maxs.z) * 0.5,
    };
  }
  return ent.origin;
}

/** The damage a monster takes this frame, for its next M_ProcessPain. */
function queueMonsterDamage(
  ent: Entity, inflictor: Entity | null, attacker: Entity | null, take: number, knockback: number, point: Vec3, mod: DamageMod,
): void {
  const mi = ent.monsterinfo;
  mi.damage_attacker = attacker;
  mi.damage_inflictor = inflictor;
  mi.damage_blood = (mi.damage_blood ?? 0) + take;
  mi.damage_from = { x: Math.fround(point.x), y: Math.fround(point.y), z: Math.fround(point.z) }; // a vec3_t is floats
  mi.damage_mod = mod;
  mi.damage_knockback = (mi.damage_knockback ?? 0) + knockback;
}

/** MAX_DAMAGE_INDICATORS (g_local.h) */
const MAX_DAMAGE_INDICATORS = 4;

export function T_Damage(
  targ: Damageable,
  inflictor: Damageable | null,
  attacker: Damageable | null,
  dir: Vec3,
  point: Vec3,
  normal: Vec3,
  damage: number,
  knockback: number,
  dflags: number,
  mod: DamageMod,
  time: number,
  multicast?: (origin: Vec3, type: MulticastType, event: ServerCommand, ...args: any[]) => void,
  options?: DamageOptions,
  sysArg?: EntitySystem
): DamageApplicationResult | null {
  const sys = sysArg ?? options?.sys;
  // Trigger hook if present
  // the game's script hooks, when a caller passes none (the C has no options: every hit is seen)
  const hookRegistry = options?.hooks ?? sys?.scriptHooks;
  if (hookRegistry) {
     // We cast targ, inflictor, attacker to Entity because ScriptHooks expects Entity.
     // T_Damage uses Damageable which is a subset/interface of Entity.
     // In practice they are Entities.
     hookRegistry.onDamage(targ as Entity, inflictor as Entity | null, attacker as Entity | null, damage, dflags, mod);
  }

  if (!targ.takedamage) {
    return null;
  }

  // Friendly fire check
  let currentMod = mod;
  let currentDamage = damage;
  // friendly fire avoidance: in coop every player is on one team, and with g_friendly_fire off a
  // teammate's hit does no damage. Like the C it needs no option from the caller (the game's own
  // coop and friendly fire settings); an option still overrides them.
  const checkFriendlyFire = options?.checkFriendlyFire ?? !!sys?.coop;
  const noFriendlyFire = options?.noFriendlyFire ?? !sys?.friendlyFire;
  if (checkFriendlyFire && attacker && targ !== attacker && (targ as any).client && (attacker as any).client) {
    if (onSameTeam(targ as Entity, attacker as Entity)) {
      if (noFriendlyFire) {
        currentDamage = 0;
      } else {
        currentMod = DamageMod.FRIENDLY_FIRE;
      }
    }
  }

  const client = (targ as Entity).client;

  // easy mode takes half damage
  if (sys && sys.skill === 0 && !sys.deathmatch && client && currentDamage) {
    currentDamage = Math.trunc(currentDamage / 2) || 1;
  }
  // ai_damage_scale and g_damage_scale (whole numbers, as the C reads them with ->integer)
  if (sys) currentDamage *= ((targ as Entity).svflags ?? 0) & ServerFlags.Monster ? Math.trunc(sys.aiDamageScale ?? 1) : Math.trunc(sys.damageScale ?? 1);

  // bonus damage for surprising a monster: a player's non-radius hit on one with no enemy does
  // double; rerelease also doubles hits on one already surprised this frame (v3.21 checks only !enemy)
  {
    const t = targ as Entity;
    const isV321 = sys?.ruleset === 'v321';
    const frameTime = Math.round(time * 1000) / 1000;
    if (!hasAnyDamageFlag(dflags, DamageFlags.RADIUS) && (t.svflags ?? 0) & ServerFlags.Monster && t.monsterinfo
      && (attacker as Entity | null)?.client && (!t.enemy || (!isV321 && t.monsterinfo.surprise_time === frameTime)) && targ.health > 0) {
      currentDamage *= 2;
      if (!isV321) t.monsterinfo.surprise_time = frameTime;
    }
  }

  // Check for Environment Suit protection
  if (client && client.enviro_time && client.enviro_time > time) {
      if (mod === DamageMod.SLIME || mod === DamageMod.LAVA) {
          return {
              take: 0,
              psave: 0,
              asave: 0,
              knocked: { x: 0, y: 0, z: 0 },
              killed: false,
          };
      }
  }

  // the quad's multiplier is the weapon's, applied when the shot is made (P_DamageModifier)
  const modifiedDamage = currentDamage;
  const modifiedKnockback = knockback;

  // god mode, and invulnerability: the powerup's, or a monster's copy of it (the widows)
  const t = targ as { client?: { invincible_time?: number }; svflags?: number; monsterinfo?: { invincible_time?: number } };
  const invincible = (t.client?.invincible_time ?? 0) > time ||
    (!!((t.svflags ?? 0) & ServerFlags.Monster) && (t.monsterinfo?.invincible_time ?? 0) > time);
  const protectedByGod =
    !hasAnyDamageFlag(dflags, DamageFlags.NO_PROTECTION) && (((targ.flags ?? 0) & EntityDamageFlags.GODMODE) !== 0 || invincible) && modifiedDamage > 0;

  const knocked = applyKnockback(targ, attacker, dir, modifiedKnockback, dflags, time);

  // god mode and invulnerability take nothing, and count it all as saved by armor
  let take: number, psave: number, asave: number, remainingArmor: number | undefined;
  // SpawnDamage's temp entity for what struck something that does not bleed (and armor's saves)
  const teSparks = hasAnyDamageFlag(dflags, DamageFlags.BULLET) ? TempEntity.BULLET_SPARKS : TempEntity.SPARKS;
  // gi.multicast: a caller that passes no sender (the oracle's scripted damage) sends through the game's own
  const send = multicast ?? (sys ? (origin: Vec3, type: MulticastType, event: ServerCommand, ...args: unknown[]) => sys.multicast(origin, type, event, ...args) : undefined);
  const spawnDamage = (type: TempEntity) => send?.(point, MulticastType.Pvs, ServerCommand.temp_entity, type, point, normal);
  const godMode = ((targ.flags ?? 0) & EntityDamageFlags.GODMODE) !== 0 && !hasAnyDamageFlag(dflags, DamageFlags.NO_PROTECTION);
  if (godMode) spawnDamage(teSparks); // T_Damage: god mode saves it all, and shows where it struck
  if (protectedByGod) {
    if (invincible && sys && (targ as Entity).pain_debounce_time < time) {
      sys.sound(targ as Entity, SoundChannel.Item, 'items/protect4.wav', 1, ATTN_NORM, 0);
      (targ as Entity).pain_debounce_time = Math.round((time + 2) * 1000) / 1000;
    }
    [take, psave, asave] = [0, 0, modifiedDamage];
  } else {
    [take, psave, asave, remainingArmor] = applyProtection(targ, point, normal, modifiedDamage, dflags, sys, spawnDamage);
  }

  // Freeze Shatter Override
  if ((targ as any).monsterinfo && (targ as any).monsterinfo.freeze_time > time && modifiedDamage > 0) {
       // If frozen, any damage destroys it.
       take = targ.health + 100;
       psave = 0;
       asave = 0;

       // Visual effect?
       // We can trigger glass shatter sound/particles here via multicast if we had sys?
       // We will rely on die() to handle visual gibs.
  }

  if (targ.regularArmor) {
    (targ.regularArmor as RegularArmorState).armorCount = remainingArmor ?? targ.regularArmor.armorCount;
  }
  // CheckArmor: what the armor saved shows as sparks where it struck
  if (!protectedByGod && asave > 0) spawnDamage(teSparks);

  let actualTake = take;

  // [Paril-KEX] player hit markers
  {
    const t = targ as Entity;
    const a = attacker as Entity | null;
    if (t !== a && a?.client && targ.health > 0 && !((t.svflags ?? 0) & ServerFlags.DeadMonster || ((targ.flags ?? 0) & EntityDamageFlags.NO_DAMAGE_EFFECTS))
      && mod !== DamageMod.TARGET_LASER) {
      const stats = playerStats(a);
      // ps.stats are int16 (the trap deals 100000)
      stats[STAT_HIT_MARKER] = ((stats[STAT_HIT_MARKER]! + take + psave + asave) << 16) >> 16;
    }
  }

  if (actualTake > 0) {
    targ.health -= actualTake;

    // T_Damage's effect for the damage taken: blood from monsters and players (a dead monster
    // keeps SVF_MONSTER), sparks from everything else (a barrel, a corpse prop), unless the
    // entity has FL_NO_DAMAGE_EFFECTS
    if (!(((targ.flags ?? 0) & EntityDamageFlags.NO_DAMAGE_EFFECTS) !== 0 || hasAnyDamageFlag(dflags, DamageFlags.NO_DAMAGE_EFFECTS))) {
      if (((targ.flags ?? 0) & EntityFlags.Mechanical) !== 0) spawnDamage(TempEntity.ELECTRIC_SPARKS);
      else if ((((targ as Entity).svflags ?? 0) & ServerFlags.Monster) !== 0 || (targ as Entity).client) {
        if ((targ as Entity).classname === 'monster_gekk') spawnDamage(TempEntity.GREENBLOOD);
        else if (mod === DamageMod.CHAINFIST) spawnDamage(TempEntity.MOREBLOOD);
        else spawnDamage(TempEntity.BLOOD);
      } else spawnDamage(teSparks);
    }
  }

  const ent = targ as Entity;
  const isMonster = !!(ent.svflags & ServerFlags.Monster) && !!ent.monsterinfo;
  const v321 = sys?.ruleset === 'v321';
  // Killed() sits inside id's `if (take)` (both games): damage the armor or god mode takes whole does not
  // run die() again on a corpse, and a dead player still accumulates it below (kick, blend, pain sound).
  const killed = actualTake > 0 && targ.health <= 0;
  if (killed && hasImmortalFlag(targ.flags)) {
    targ.health = Math.max(1, targ.health);
  } else if (killed) {
    if (isMonster || client) {
      ent.flags |= v321 ? EntityFlags.NoKnockback : EntityFlags.AliveKnockbackOnly;
      ent.dead_time = time;
    }
    if (targ.health < -999) targ.health = -999;
    // [Paril-KEX] a dying medic lets go of its patient, while it is still its enemy
    if (!v321 && sys && isMonster && ent.monsterinfo.aiflags & AIFlags.Medic) abandonPatient(ent, sys);
    ent.enemy = (attacker as Entity | null) ?? null; // Killed(): every victim, not only monsters
    if (isMonster && v321) {
      // 3.21 g_combat.c Killed(): call die() immediately instead of deferring to M_ProcessPain.
      if (!ent.deadflag) {
        if (!(ent.monsterinfo.aiflags & AIFlags.GoodGuy) && sys) {
          G_MonsterKilled(ent, sys);
          // medics won't heal monsters that they kill themselves
          const killer = attacker as Entity | null;
          if (killer?.classname === 'monster_medic') ent.owner = killer;
        }
        ent.touch = undefined;
        if (sys) monster_death_use(ent, sys);
      }
      targ.die?.(targ, inflictor, attacker, actualTake, point, currentMod);
      ent.monsterinfo?.setskin?.(ent);
    } else if (isMonster) {
      queueMonsterDamage(ent, inflictor as Entity | null, attacker as Entity | null, actualTake, knockback, point, currentMod);
    } else {
      targ.die?.(targ, inflictor, attacker, actualTake, point, currentMod);
      ent.monsterinfo?.setskin?.(ent);
    }
  } else if (isMonster) {
    if (v321) {
      // 3.21 g_combat.c T_Damage: react and call pain() immediately (no M_ProcessPain deferral).
      if (attacker && sys) M_ReactToDamage(ent, attacker as Entity, inflictor as Entity | null, sys);
      if (!(ent.monsterinfo.aiflags & AIFlags.Ducked) && actualTake > 0) {
        if (targ.pain) {
          // Classic monsters update their low-health skin at the top of pain(), so ducked
          // or zero-damage hits skip it while non-ducked hits apply it even under pain debounce.
          ent.monsterinfo.setskin?.(ent);
          targ.pain(targ, attacker, knockback, actualTake, currentMod);
        }
        if (sys && sys.skill === 3) ent.pain_debounce_time = sys.timeSeconds + 5;
      }
    } else {
      // The rerelease updates low-health skins before queuing a surviving monster's pain.
      ent.monsterinfo.setskin?.(ent);
      if (damage > 0) {
        if (attacker && sys) M_ReactToDamage(ent, attacker as Entity, inflictor as Entity | null, sys);
        queueMonsterDamage(ent, inflictor as Entity | null, attacker as Entity | null, actualTake, knockback, point, currentMod);
      }
    }
  } else if (actualTake > 0 && targ.pain) {
    targ.pain(targ, attacker, knockback, actualTake, currentMod);
  }

  // add to the damage inflicted on a player this frame; the total is turned into screen blends
  // and view angle kicks at the end of the frame (P_DamageFeedback). A killing blow returns first.
  if (client && (targ.health > 0 || !killed)) {
    const knock = ((targ.flags ?? 0) & EntityDamageFlags.NO_KNOCKBACK) !== 0 ? 0 : modifiedKnockback;
    client.damage_parmor = (client.damage_parmor ?? 0) + psave;
    client.damage_armor = (client.damage_armor ?? 0) + asave;
    client.damage_blood = (client.damage_blood ?? 0) + actualTake;
    client.damage_knockback = (client.damage_knockback ?? 0) + knock;
    client.damage_from = { x: Math.fround(point.x), y: Math.fround(point.y), z: Math.fround(point.z) }; // a vec3_t is floats

    const isWorld = (e: Damageable) => (e as Entity).classname === 'worldspawn';
    if (!hasAnyDamageFlag(dflags, DamageFlags.NO_INDICATOR) && inflictor && attacker && !isWorld(inflictor) && !isWorld(attacker) && (actualTake || psave || asave)) {
      const list = (client.pending_damage_indicators ??= []);
      let indicator = list.find((i) => lengthVec3(subtractVec3(point, i.from)) < 32);
      if (!indicator && list.length !== MAX_DAMAGE_INDICATORS) {
        // for projectile direct hits, use the attacker; otherwise the inflictor (rocket splash
        // should point to the rocket)
        const from = hasAnyDamageFlag(dflags, DamageFlags.RADIUS) ? inflictor.origin : attacker.origin;
        indicator = { from: { ...from }, health: 0, armor: 0, power: 0 };
        list.push(indicator);
      }
      if (indicator) {
        indicator.health += actualTake;
        indicator.power += psave;
        indicator.armor += asave;
      }
    }
  }

  return { take: actualTake, psave, asave, knocked, killed, remainingCells: targ.powerArmor?.cellCount, remainingArmor };
}

export function T_RadiusDamage(
  entities: readonly Damageable[],
  inflictor: DamageSource,
  attacker: Damageable | null,
  damage: number,
  ignore: Damageable | null,
  radius: number,
  dflags: number,
  mod: DamageMod,
  time: number,
  options: RadiusDamageOptions = {},
  multicast?: (origin: Vec3, type: MulticastType, event: ServerCommand, ...args: any[]) => void
): RadiusDamageHit[] {
  const hits: RadiusDamageHit[] = [];
  const inflictorCenter = targetCenter(inflictor);
  const canDamage = options.canDamage ?? (() => true);

  for (const ent of entities) {
    if (ent === ignore || !ent.takedamage || !canDamage(ent, inflictor)) {
      continue;
    }

    const entCenter = options.sys?.ruleset === 'v321'
      ? targetCenter(ent)
      : ent.mins && ent.maxs
        ? closestPointToBox(inflictorCenter, addVec3(ent.origin, ent.mins), addVec3(ent.origin, ent.maxs))
        : targetCenter(ent);
    const toTarget = subtractVec3(inflictorCenter, entCenter);
    const distance = lengthVec3(toTarget);
    if (radius > 0 && distance > radius) {
      continue;
    }

    const points = damage - 0.5 * distance;
    if (points <= 0) {
      continue;
    }

    let adjustedDamage = points;

    // In Quake 2, T_RadiusDamage halves 'points' (which is both damage and knockback)
    // for self-damage. g_combat.c:
    // if (ent == attacker) points = points * 0.5;
    if (ent === attacker) {
      adjustedDamage = points * 0.5;
    }

    // Since points was halved, both damage and knockback are halved.
    let adjustedKnockback = adjustedDamage;
    // 3.21 g_combat.c:571 truncates (int)points before T_Damage (matches combat/radius.ts:95).
    // Rerelease callers keep float behavior here so existing unit tests expecting fractional self-damage stay intact.
    if (options.sys?.ruleset === 'v321') {
      adjustedDamage = Math.trunc(adjustedDamage);
      adjustedKnockback = Math.trunc(adjustedKnockback);
    }

    const dir = normalizeVec3(subtractVec3(ent.origin, inflictorCenter));

    // Pass hooks from options if present
    const damageOptions: DamageOptions = {
        ...options,
        hooks: options.hooks
    };

    const result = T_Damage(ent, inflictor as Damageable | null, attacker, dir,
      options.sys?.ruleset === 'v321' ? inflictor.origin : entCenter,
      dir, adjustedDamage, adjustedKnockback, dflags | DamageFlags.RADIUS, mod, time, multicast, damageOptions);
    hits.push({ target: ent, result, appliedDamage: adjustedDamage });
  }

  return hits;
}
