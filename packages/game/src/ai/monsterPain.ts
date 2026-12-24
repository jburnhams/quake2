/**
 * How a monster takes damage in the rerelease: T_Damage only queues it on the monster
 * (monsterinfo.damage_*) and M_ReactToDamage picks who to be angry at; the monster's next think
 * runs M_ProcessPain, which calls its pain or die once with the frame's total. Also M_CheckDodge,
 * the [Paril-KEX] look for projectiles about to hit. From g_monster.cpp and g_combat.cpp.
 *
 * Not ported: the Rogue tesla and medic bookkeeping (no tesla mines or medic heals yet), and
 * monster_death_use's item drop.
 */
import { dodges } from './traits.js';
import { MarkTeslaArea, TargetTesla } from './badarea.js';
import { brandom } from '../entities/monsters/support.js';
import { angleVectors, lengthVec3, normalizeVec3, type Vec3 } from '@quake2ts/shared';
import { Entity, EntityFlags, MoveType, ServerFlags, type PainCallback } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import type { DamageMod } from '../combat/damageMods.js';
import { AIFlags } from './constants.js';
import { findItemByClassname } from '../entities/items/spawnItem.js';
import { Drop_Item } from '../player/commands.js';
import { FoundTarget, visible } from './g_ai.js';
import { cleanupHealTarget } from './monster.js';

const SPAWNFLAG_MONSTER_DEAD = 1 << 16;

/** The fields the C keeps on every edict that the port's Entity does not declare. */
interface DeathTargets {
  healthtarget?: string;
  deathtarget?: string;
  oldenemy?: Entity | null;
}

/** G_MonsterKilled */
export function G_MonsterKilled(self: Entity, sys: EntitySystem): void {
  const level = sys.level as { killed_monsters?: number };
  level.killed_monsters = (level.killed_monsters ?? 0) + 1;
  if (sys.coop && self.enemy?.client) {
    const resp = (self.enemy.client as { resp?: { score?: number } }).resp;
    if (resp) resp.score = (resp.score ?? 0) + 1;
  }
}

/** ROGUE: a carrier's or widow's monster gives its slot back as it dies. */
function freeSpawnedSlots(e: Entity): void {
  const mi = e.monsterinfo;
  if (mi.aiflags & AIFlags.SpawnedCarrier) {
    const commander = mi.commander;
    if (commander?.inUse && commander.classname === 'monster_carrier')
      commander.monsterinfo.monster_slots = (commander.monsterinfo.monster_slots ?? 0) + 1;
    mi.commander = undefined;
  }
  if (mi.aiflags & AIFlags.SpawnedWidow) {
    const commander = mi.commander;
    if (commander?.inUse && commander.classname.startsWith('monster_widow')) {
      if ((commander.monsterinfo.monster_used ?? 0) > 0) commander.monsterinfo.monster_used!--;
      mi.commander = undefined;
    }
  }
}

/** monster_death_use: what a dying monster triggers. */
export function monster_death_use(self: Entity, sys: EntitySystem): void {
  const t = self as Entity & DeathTargets;
  self.flags &= ~(EntityFlags.Fly | EntityFlags.Swim);
  self.monsterinfo.aiflags &= AIFlags.GoodGuy | AIFlags.SpawnedCarrier | AIFlags.SpawnedMedicC | AIFlags.SpawnedWidow; // and AI_DOUBLE_TROUBLE, AI_STINKY, kept elsewhere

  if (self.item) {
    const item = findItemByClassname(self.item);
    if (item) {
      const dropped = Drop_Item(self, item, sys);
      if (self.itemtarget) {
        dropped.target = self.itemtarget;
        self.itemtarget = undefined;
      }
    }
    self.item = undefined;
  }

  if (t.deathtarget) self.target = t.deathtarget;
  if (self.target) sys.useTargets(self, self.enemy);

  // [Paril-KEX] fire health target
  if (t.healthtarget) {
    self.target = t.healthtarget;
    sys.useTargets(self, self.enemy);
  }
}

/** A medic that dies or turns on someone lets go of its patient. 3.21 keeps none on its patients. */
export function abandonPatient(medic: Entity, sys: EntitySystem): void {
  if (sys.ruleset !== 'v321' && medic.enemy?.inUse && medic.enemy.svflags & ServerFlags.Monster) cleanupHealTarget(medic.enemy, sys);
  medic.monsterinfo.aiflags &= ~AIFlags.Medic;
}

/** M_ProcessPain: the frame's damage, as one call to pain or die. */
export function M_ProcessPain(e: Entity, sys: EntitySystem): void {
  const mi = e.monsterinfo;
  if (!mi.damage_blood) return;

  const inflictor = mi.damage_inflictor ?? null;
  const attacker = mi.damage_attacker ?? null;
  const mod = (mi.damage_mod ?? 0) as DamageMod;
  const from = mi.damage_from ?? e.origin;

  if (e.health <= 0) {
    // ROGUE
    if (mi.aiflags & AIFlags.Medic) abandonPatient(e, sys);

    if (!e.deadflag) {
      e.enemy = attacker;
      if (sys.ruleset !== 'v321') freeSpawnedSlots(e);
      if (!(mi.aiflags & AIFlags.DoNotCount) && !(e.spawnflags & SPAWNFLAG_MONSTER_DEAD)) G_MonsterKilled(e, sys);
      e.touch = undefined;
      monster_death_use(e, sys);
    }

    e.die?.(e, inflictor, attacker, mi.damage_blood, from, mod);

    // [Paril-KEX] medic commander only gets his slots back once the monster is gibbed, since we can revive them
    if (sys.ruleset !== 'v321' && e.health <= (e.gib_health ?? 0) && mi.aiflags & AIFlags.SpawnedMedicC) {
      const commander = mi.commander;
      if (commander?.inUse && commander.classname === 'monster_medic_commander')
        commander.monsterinfo.monster_used = (commander.monsterinfo.monster_used ?? 0) - (mi.monster_slots ?? 0);
      mi.commander = undefined;
    }

    const move = mi.current_move;
    if (e.inUse && e.health > (e.gib_health ?? 0) && move && e.frame === move.lastframe) {
      e.frame -= sys.rng.irandomRange(1, 3);
      if (e.groundentity && e.movetype === MoveType.Toss && !(e.flags & EntityFlags.Stationary))
        e.angles = { ...e.angles, y: e.angles.y + (sys.rng.irandom(2) === 0 ? 4.5 : -4.5) };
    }
  } else {
    (e.pain as PainCallback | undefined)?.(e, attacker, mi.damage_knockback ?? 0, mi.damage_blood, mod);
  }

  if (!e.inUse) return;

  mi.setskin?.(e);

  mi.damage_blood = 0;
  mi.damage_knockback = 0;
  mi.damage_attacker = mi.damage_inflictor = null;

  // [Paril-KEX] fire health target
  const healthtarget = (e as Entity & DeathTargets).healthtarget;
  if (healthtarget) {
    const target = e.target;
    e.target = healthtarget;
    sys.useTargets(e, e.enemy);
    e.target = target;
  }
}

/** M_ReactToDamage: a monster that was hurt decides who to be angry at. */
export function M_ReactToDamage(targ: Entity, attacker: Entity, inflictor: Entity | null, sys: EntitySystem): void {
  const t = targ as Entity & DeathTargets;
  const mi = targ.monsterinfo;
  if (!attacker.client && !(attacker.svflags & ServerFlags.Monster)) return;

  // ROGUE: shocked by a tesla, mark its field as a bad area and, if it is new, go for the mine
  if (sys.ruleset !== 'v321' && inflictor?.classname === 'tesla_mine') {
    const newTesla = MarkTeslaArea(targ, inflictor, sys);
    if ((newTesla || brandom(sys)) && targ.enemy?.classname !== 'tesla_mine') TargetTesla(targ, inflictor, sys);
    return;
  }

  if (attacker === targ || attacker === targ.enemy) return;

  // if we are a good guy monster and our attacker is a player or another good guy, do not get mad at them
  if (mi.aiflags & AIFlags.GoodGuy && (attacker.client || attacker.monsterinfo.aiflags & AIFlags.GoodGuy)) return;

  // none of target_anger, the medic's patient or IgnoreShots is in 3.21's g_combat.c
  const v321 = sys.ruleset === 'v321';

  // PGM - if we're currently mad at something a target_anger made us mad at, ignore damage
  if (!v321 && targ.enemy && mi.aiflags & AIFlags.TargetAnger) {
    // make sure whatever we were pissed at is still around.
    if (targ.enemy.inUse && Math.fround(targ.health / targ.max_health) > Math.fround(0.33)) return;
    // remove the target anger flag
    mi.aiflags &= ~AIFlags.TargetAnger;
  }

  // we recently switched from reacting to damage, don't do it (rerelease only; absent in 3.21 g_combat.c)
  if (sys.ruleset !== 'v321' && (mi.react_to_damage_time ?? 0) > sys.timeSeconds) return;

  // PMM - if we're healing someone, do like above and try to stay with them
  if (!v321 && targ.enemy && mi.aiflags & AIFlags.Medic) {
    // ignore it some of the time
    if (targ.enemy.inUse && Math.fround(targ.health / targ.max_health) > 0.25) return;
    cleanupHealTarget(targ.enemy, sys);
    mi.aiflags &= ~AIFlags.Medic;
  }

  // we now know that we are not both good guys
  if (sys.ruleset !== 'v321') {
    mi.react_to_damage_time = Math.round(sys.timeSeconds * 1000 + sys.rng.randomTimeRange(3000, 5000)) / 1000;
  }

  const getMad = (enemy: Entity) => {
    if (!v321 && targ.svflags & ServerFlags.Monster && mi.aiflags & AIFlags.Medic) abandonPatient(targ, sys);
    if (targ.enemy?.client) t.oldenemy = targ.enemy;
    targ.enemy = enemy;
    if (!(mi.aiflags & AIFlags.Ducked)) FoundTarget(targ, sys);
  };

  // if attacker is a client, get mad at them because he's good and we're not
  if (attacker.client) {
    mi.aiflags &= ~AIFlags.SoundTarget;

    // this can only happen in coop (both new and old enemies are clients); only switch if can't see the current enemy
    if (targ.enemy !== attacker) {
      if (targ.enemy?.client) {
        if (visible(targ, targ.enemy, sys)) {
          t.oldenemy = attacker;
          return;
        }
        t.oldenemy = targ.enemy;
      }
      // [Paril-KEX]
      if (!v321 && targ.svflags & ServerFlags.Monster && mi.aiflags & AIFlags.Medic) abandonPatient(targ, sys);
      targ.enemy = attacker;
      if (!(mi.aiflags & AIFlags.Ducked)) FoundTarget(targ, sys);
    }
    return;
  }

  const sameBase = (targ.flags & (EntityFlags.Fly | EntityFlags.Swim)) === (attacker.flags & (EntityFlags.Fly | EntityFlags.Swim));
  // 3.21 names the four who spray too much to be worth turning on
  const worthAFight = v321
    ? !['monster_tank', 'monster_supertank', 'monster_makron', 'monster_jorg'].includes(attacker.classname)
    : !(attacker.monsterinfo.aiflags & AIFlags.IgnoreShots) && !(mi.aiflags & AIFlags.IgnoreShots);
  if (
    attacker.enemy === targ || // if they *meant* to shoot us, then shoot back
    // it's the same base (walk/swim/fly) type and both don't ignore shots, get mad at them
    (sameBase && targ.classname !== attacker.classname && worthAFight)
  ) {
    if (targ.enemy !== attacker) getMad(attacker);
  } else if (attacker.enemy && attacker.enemy !== targ && (sys.ruleset === 'v321' || targ.enemy !== attacker.enemy)) {
    // otherwise get mad at whoever they are mad at (help our buddy) unless it is us!
    getMad(attacker.enemy);
  }
}

/** projectile_infront */
function projectile_infront(self: Entity, other: Entity): boolean {
  const { forward } = angleVectors(self.angles);
  const v = normalizeVec3({ x: other.origin.x - self.origin.x, y: other.origin.y - self.origin.y, z: other.origin.z - self.origin.z });
  return v.x * forward.x + v.y * forward.y + v.z * forward.z > Math.fround(0.35);
}

/** [Paril-KEX] M_CheckDodge: dodge the first projectile in reach that will hit within a second. */
export function M_CheckDodge(self: Entity, sys: EntitySystem): void {
  // we recently made a valid dodge, don't try again for a bit
  if ((self.monsterinfo.dodge_time ?? 0) > sys.timeSeconds) return;

  const mins: Vec3 = { x: self.absmin.x - 512, y: self.absmin.y - 512, z: self.absmin.z - 512 };
  const maxs: Vec3 = { x: self.absmax.x + 512, y: self.absmax.y + 512, z: self.absmax.z + 512 };
  for (const ent of sys.findInBox(mins, maxs)) {
    // not a valid projectile
    if (!(ent.svflags & ServerFlags.Projectile) || !(ent.flags & EntityFlags.Dodge)) continue;
    // not moving
    const v = ent.velocity;
    if (v.x * v.x + v.y * v.y + v.z * v.z < 16) continue;
    // projectile is behind us, we can't see it
    if (!projectile_infront(self, ent)) continue;

    // will it hit us within 1 second? gives us enough time to dodge
    const end = { x: ent.origin.x + v.x, y: ent.origin.y + v.y, z: ent.origin.z + v.z };
    const tr = sys.trace(ent.origin, ent.mins, ent.maxs, end, ent, ent.clipmask);
    if (tr.ent === self) {
      const d = { x: tr.endpos.x - ent.origin.x, y: tr.endpos.y - ent.origin.y, z: tr.endpos.z - ent.origin.z };
      // gtime_t::from_sec: whole milliseconds
      const eta = Math.trunc((lengthVec3(d) / lengthVec3(v)) * 1000) / 1000;
      if (dodges(self, sys)) self.monsterinfo.dodge?.(self, ent.owner as Entity, eta, tr, ent.movetype === MoveType.Bounce || ent.movetype === MoveType.Toss);
      return;
    }
  }
}
