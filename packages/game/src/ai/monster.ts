import type { Entity } from '../entities/entity.js';
import { ServerFlags } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { ATTN_NORM, EntityEffects, RenderFx } from '@quake2ts/shared';
import { FoundTarget } from './g_ai.js';
import { M_CheckDodge, M_ProcessPain } from './monsterPain.js';

/** HACKFLAG_ATTACK_PLAYER (rtest) */
const HACKFLAG_ATTACK_PLAYER = 1;
import { ItemId } from '../items/itemlist.js';
const POWER_SCREEN = ItemId.IT_ITEM_POWER_SCREEN;
const POWER_SHIELD = ItemId.IT_ITEM_POWER_SHIELD;
import { getClipMask } from '../physics/pusher.js';
import { AIFlags } from './constants.js';
import { M_CatagorizePosition, M_CheckGround, M_WorldEffects } from './monsterStart.js';

export { M_CheckAttack_Base, M_CheckAttack } from './g_ai.js';

/**
 * M_MoveFrame (rerelease g_monster.cpp). Monsters think every server frame (40 Hz) but step
 * animation frames and run frame thinkfuncs at 10 Hz; the frame's aifunc runs every server frame
 * with its distance spread over the 10 Hz frame.
 */
export function M_MoveFrame(self: Entity, context: EntitySystem): void {
  const mi = self.monsterinfo;
  let move = mi.current_move;
  const now = context.timeSeconds;
  const frameTime = context.frameTimeSeconds || 0.025;

  self.nextthink = now + frameTime;

  // time to run next 10hz move yet?
  let runFrame = (mi.next_move_time ?? 0) <= now;

  // we asked nicely to switch frames when the timer ran up
  if (runFrame && mi.next_move && mi.current_move !== mi.next_move) {
    mi.current_move = mi.next_move;
    mi.next_move = undefined;
    move = mi.current_move;
  }

  if (!move) return;

  // no, but maybe we were explicitly forced into another move (pain, death, etc)
  if (!runFrame) runFrame = self.frame < move.firstframe || self.frame > move.lastframe;

  if (runFrame) {
    // [Paril-KEX] allow next_move and nextframe to work properly after an endfunc
    let explicitFrame = false;

    if (mi.nextframe && mi.nextframe >= move.firstframe && mi.nextframe <= move.lastframe) {
      self.frame = mi.nextframe;
      mi.nextframe = 0;
    } else {
      if (self.frame === move.lastframe && move.endfunc) {
        move.endfunc(self, context);

        if (mi.next_move) {
          mi.current_move = mi.next_move;
          mi.next_move = undefined;
          if (mi.nextframe) {
            self.frame = mi.nextframe;
            mi.nextframe = 0;
            explicitFrame = true;
          }
        }

        // regrab move, endfunc is very likely to change it
        move = mi.current_move;
        if (!move) return;

        // check for death
        if (self.svflags & ServerFlags.DeadMonster) return;
      }

      if (self.frame < move.firstframe || self.frame > move.lastframe) {
        mi.aiflags &= ~AIFlags.HoldFrame;
        self.frame = move.firstframe;
      } else if (!explicitFrame) {
        if (!(mi.aiflags & AIFlags.HoldFrame)) {
          self.frame++;
          if (self.frame > move.lastframe) self.frame = move.firstframe;
        }
      }
    }

    mi.next_move_time = mi.high_tick_rate ? now : Math.round((now + 0.1) * 1000) / 1000;

    // 3.21 keeps a nextframe the move can't take, so a later attack can still start on it
    if (context.ruleset !== 'v321' && mi.nextframe && !(mi.nextframe >= move.firstframe && mi.nextframe <= move.lastframe)) mi.nextframe = 0;
  }

  // NB: frame thinkfunc can be called on the same frame as the animation changing
  const frame = move.frames[self.frame - move.firstframe];
  if (!frame) return;
  if (frame.ai) {
    if (!(mi.aiflags & AIFlags.HoldFrame)) {
      // float dist = frame.dist * scale; dist /= gi.tick_rate / 10 (whole numbers: 40 / 10 = 4)
      const ticksPerMonsterFrame = Math.trunc(Math.round(1 / frameTime) / 10);
      const dist = Math.fround(Math.fround(Math.fround(frame.dist) * Math.fround(mi.scale || 1)) / ticksPerMonsterFrame);
      frame.ai(self, dist, context);
    } else {
      frame.ai(self, 0, context);
    }
  }

  if (runFrame && frame.think) frame.think(self, context);

  if (frame.lerp_frame !== undefined && frame.lerp_frame !== -1) {
    self.renderfx |= RenderFx.OldFrameLerp;
    self.old_frame = frame.lerp_frame;
  }
}

/** The one monster_think closure per entity system, so `ent.think === monsterThinkFor(sys)` is the C's `think == monster_think`. */
const thinks = new WeakMap<EntitySystem, (self: Entity) => void>();
export function monsterThinkFor(sys: EntitySystem): (self: Entity) => void {
  let think = thinks.get(sys);
  if (!think) {
    think = (self: Entity) => monster_think(self, sys);
    thinks.set(sys, think);
  }
  return think;
}

/** cleanupHealTarget (rogue/g_rogue_combat.cpp): the patient a medic gives up on. */
export function cleanupHealTarget(ent: Entity, sys: EntitySystem): void {
  ent.monsterinfo.healer = undefined;
  ent.takedamage = true;
  ent.monsterinfo.aiflags &= ~AIFlags.Resurrecting;
  M_SetEffects(ent, sys);
}

/** M_SetEffects: the shells, sounds and shadow a monster shows this frame. */
export function M_SetEffects(ent: Entity, sys: EntitySystem): void {
  ent.effects &= ~(EntityEffects.ColorShell | EntityEffects.Powerscreen | EntityEffects.Double | EntityEffects.Quad | EntityEffects.Pent | EntityEffects.Flies);
  ent.renderfx &= ~(RenderFx.ShellRed | RenderFx.ShellGreen | RenderFx.ShellBlue | RenderFx.ShellDouble);

  ent.sound = 0;
  ent.loop_attenuation = 0;

  // we're gibbed
  if (ent.renderfx & RenderFx.LowPriority) return;

  const mi = ent.monsterinfo;
  if (mi.weapon_sound && ent.health > 0) {
    ent.sound = mi.weapon_sound;
    ent.loop_attenuation = ATTN_NORM;
  } else if (mi.engine_sound) {
    ent.sound = mi.engine_sound;
  }

  if (mi.aiflags & AIFlags.Resurrecting) {
    ent.effects |= EntityEffects.ColorShell;
    ent.renderfx |= RenderFx.ShellRed;
  }

  ent.renderfx |= RenderFx.DotShadow;

  // no power armor/powerup effects if we died
  if (ent.health <= 0) return;

  const now = sys.timeSeconds;
  if ((ent.powerarmor_time ?? 0) > now) {
    if (mi.power_armor_type === POWER_SCREEN) ent.effects |= EntityEffects.Powerscreen;
    else if (mi.power_armor_type === POWER_SHIELD) {
      ent.effects |= EntityEffects.ColorShell;
      ent.renderfx |= RenderFx.ShellGreen;
    }
  }

  // PMM - new monster powerups
  const expiring = (t: number) => {
    // G_PowerUpExpiring: steady until the last three seconds, then blinking every 400 ms
    const left = Math.round((t - now) * 1000);
    return left > 3000 || Math.trunc(left / 100) % 4 !== 0;
  };
  if ((mi.quad_time ?? 0) > now && expiring(mi.quad_time!)) ent.effects |= EntityEffects.Quad;
  if ((mi.double_time ?? 0) > now && expiring(mi.double_time!)) ent.effects |= EntityEffects.Double;
  if ((mi.invincible_time ?? 0) > now && expiring(mi.invincible_time!)) ent.effects |= EntityEffects.Pent;
}

/** monster_think (rerelease g_monster.cpp), without the debug kill path. */
export function monster_think(self: Entity, context: EntitySystem): void {
  // The port's freeze effect (not in the rerelease): hold still until it thaws.
  if (self.monsterinfo.freeze_time) {
    if (self.monsterinfo.freeze_time > context.timeSeconds) {
      self.renderfx |= RenderFx.ShellBlue | RenderFx.ShellGreen;
      self.nextthink = context.timeSeconds + (context.frameTimeSeconds || 0.025);
      return;
    }
    self.monsterinfo.freeze_time = 0;
    self.renderfx &= ~(RenderFx.ShellBlue | RenderFx.ShellGreen);
  }

  self.renderfx &= ~(RenderFx.StairStep | RenderFx.OldFrameLerp);

  // the C checks think == monster_think after the pain; here, that pain or die left the think it
  // was called through (which may be a monster's own wrapper around monster_think)
  const think = self.think;
  M_ProcessPain(self, context);

  // pain/die above freed us
  if (!self.inUse || self.think !== think) return;

  if (self.hackflags & HACKFLAG_ATTACK_PLAYER) {
    const player = context.getByIndex(1);
    if (!self.enemy && player?.inUse) {
      self.enemy = player;
      FoundTarget(self, context);
    }
  }

  // [Paril-KEX] per-frame projectile dodge check (3.21 uses g_weapon.c check_dodge on fire only).
  if (context.ruleset !== 'v321' && self.health > 0 && self.monsterinfo.dodge) M_CheckDodge(self, context);

  M_MoveFrame(self, context);
  if (self.linkcount !== self.monsterinfo.linkcount) {
    self.monsterinfo.linkcount = self.linkcount;
    M_CheckGround(self, getClipMask(self), context);
  }
  M_CatagorizePosition(self, self.origin, context);
  M_WorldEffects(self, context);
  M_SetEffects(self, context);
}
