import { playerStats, STAT_HIT_MARKER } from '../player/hud.js';
import { addVec3, closestPointToBox, lengthVec3, normalizeVec3, scaleVec3, subtractVec3, type Vec3 } from '@quake2ts/shared';
import { applyPowerArmor, applyRegularArmor, type PowerArmorState, type RegularArmorState } from './armor.js';
import { DamageFlags, EntityDamageFlags, hasAnyDamageFlag, hasImmortalFlag } from './damageFlags.js';
import { DamageMod } from './damageMods.js';
import { EntityFlags, MoveType, ServerFlags, type Entity } from '../entities/entity.js';
import { fadd, fnormalized, fscale } from '../fvec.js';
import { M_ReactToDamage } from '../ai/monsterPain.js';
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
): Vec3 {
  const hasNoKnockback =
    hasAnyDamageFlag(dflags, DamageFlags.NO_KNOCKBACK) || ((targ.flags ?? 0) & EntityDamageFlags.NO_KNOCKBACK) !== 0;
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

function applyProtection(
  targ: Damageable,
  point: Vec3,
  normal: Vec3,
  damage: number,
  dflags: number,
): [number, number, number, number?, number?] {
  let take = damage;
  let psave = 0;
  let asave = 0;
  let remainingCells: number | undefined;
  let remainingArmor: number | undefined;

  if (targ.powerArmor) {
    const result = applyPowerArmor(damage, dflags, point, normal, targ.powerArmor);
    psave = result.saved;
    remainingCells = result.remainingCells;
    take -= psave;
  }

  if (targ.regularArmor) {
    const result = applyRegularArmor(take, dflags, targ.regularArmor);
    asave = result.saved;
    remainingArmor = result.remainingArmor;
    take -= asave;
  }

  return [Math.max(0, take), psave, asave, remainingCells, remainingArmor];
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
  mi.damage_from = { ...point };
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

  // god mode, and the invulnerability powerup (a client's invincible_time; T_Damage's own sound for
  // it is not ported)
  const invincible = ((targ as { client?: { invincible_time?: number } }).client?.invincible_time ?? 0) > time;
  const protectedByGod =
    !hasAnyDamageFlag(dflags, DamageFlags.NO_PROTECTION) && (((targ.flags ?? 0) & EntityDamageFlags.GODMODE) !== 0 || invincible) && modifiedDamage > 0;

  const knocked = applyKnockback(targ, attacker, dir, modifiedKnockback, dflags);

  // god mode and invulnerability take nothing, and count it all as saved by armor
  let take: number, psave: number, asave: number, remainingCells: number | undefined, remainingArmor: number | undefined;
  // SpawnDamage's temp entity for what struck something that does not bleed (and armor's saves)
  const teSparks = hasAnyDamageFlag(dflags, DamageFlags.BULLET) ? TempEntity.BULLET_SPARKS : TempEntity.SPARKS;
  const spawnDamage = (type: TempEntity) => multicast?.(point, MulticastType.Pvs, ServerCommand.temp_entity, type, point, normal);
  const godMode = ((targ.flags ?? 0) & EntityDamageFlags.GODMODE) !== 0 && !hasAnyDamageFlag(dflags, DamageFlags.NO_PROTECTION);
  if (godMode) spawnDamage(teSparks); // T_Damage: god mode saves it all, and shows where it struck
  if (protectedByGod) {
    if (invincible && sys && (targ as Entity).pain_debounce_time < time) {
      sys.sound(targ as Entity, SoundChannel.Item, 'items/protect4.wav', 1, ATTN_NORM, 0);
      (targ as Entity).pain_debounce_time = Math.round((time + 2) * 1000) / 1000;
    }
    [take, psave, asave] = [0, 0, modifiedDamage];
  } else {
    [take, psave, asave, remainingCells, remainingArmor] = applyProtection(targ, point, normal, modifiedDamage, dflags);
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

  if (targ.powerArmor && remainingCells !== undefined) {
    (targ.powerArmor as PowerArmorState).cellCount = remainingCells;

    // Visual effect for power armor
    if (psave > 0 && multicast) {
        if (targ.powerArmor.type === 'screen') {
            multicast(point, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SCREEN_SPARKS, point, normal);
            // TE_SCREEN_SPARKS plays misc/power2.wav on client
        } else if (targ.powerArmor.type === 'shield') {
            multicast(point, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SHIELD_SPARKS, point, normal);
             // TE_SHIELD_SPARKS plays misc/power2.wav on client
        }
    }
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
      stats[STAT_HIT_MARKER] = stats[STAT_HIT_MARKER]! + take + psave + asave;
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
  const killed = targ.health <= 0;
  if (killed && hasImmortalFlag(targ.flags)) {
    targ.health = Math.max(1, targ.health);
  } else if (killed) {
    if (isMonster || client) {
      ent.flags |= EntityFlags.AliveKnockbackOnly;
      ent.dead_time = time;
    }
    if (isMonster) queueMonsterDamage(ent, inflictor as Entity | null, attacker as Entity | null, actualTake, knockback, point, currentMod);
    // Killed: [Paril-KEX] monsters call die in their damage handler (M_ProcessPain)
    if (targ.health < -999) targ.health = -999;
    if (ent.monsterinfo) ent.enemy = (attacker as Entity | null) ?? null;
    if (!isMonster) {
      targ.die?.(targ, inflictor, attacker, actualTake, point, currentMod);
      ent.monsterinfo?.setskin?.(ent);
    }
  } else if (isMonster) {
    // the rerelease queues a monster's pain for its next think (M_ProcessPain)
    if (damage > 0) {
      if (attacker && sys) M_ReactToDamage(ent, attacker as Entity, inflictor as Entity | null, sys);
      queueMonsterDamage(ent, inflictor as Entity | null, attacker as Entity | null, actualTake, knockback, point, currentMod);
    }
    ent.monsterinfo.setskin?.(ent);
  } else if (actualTake > 0 && targ.pain) {
    targ.pain(targ, attacker, knockback, actualTake, currentMod);
  }

  // add to the damage inflicted on a player this frame; the total is turned into screen blends
  // and view angle kicks at the end of the frame (P_DamageFeedback). A killing blow returns first.
  if (client && targ.health > 0) {
    const knock = ((targ.flags ?? 0) & EntityDamageFlags.NO_KNOCKBACK) !== 0 ? 0 : modifiedKnockback;
    client.damage_parmor = (client.damage_parmor ?? 0) + psave;
    client.damage_armor = (client.damage_armor ?? 0) + asave;
    client.damage_blood = (client.damage_blood ?? 0) + actualTake;
    client.damage_knockback = (client.damage_knockback ?? 0) + knock;
    client.damage_from = { ...point };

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

  return { take: actualTake, psave, asave, knocked, killed, remainingCells, remainingArmor };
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

    const entCenter = ent.mins && ent.maxs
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
    const adjustedKnockback = adjustedDamage;

    const dir = normalizeVec3(subtractVec3(ent.origin, inflictorCenter));

    // Pass hooks from options if present
    const damageOptions: DamageOptions = {
        ...options,
        hooks: options.hooks
    };

    const result = T_Damage(ent, inflictor as Damageable | null, attacker, dir, entCenter, dir, adjustedDamage, adjustedKnockback, dflags | DamageFlags.RADIUS, mod, time, multicast, damageOptions);
    hits.push({ target: ent, result, appliedDamage: adjustedDamage });
  }

  return hits;
}
