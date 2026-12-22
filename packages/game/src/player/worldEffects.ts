/**
 * P_WorldEffects, ported from the rerelease p_view.cpp: the player's water sounds, drowning and
 * the lava and slime sizzle, run at the end of every server frame from ClientEndServerFrame.
 *
 * The player's water level and type are pmove's (ClientThink), so the generic water check in
 * G_RunEntity leaves players out, as the rerelease has none.
 */
import { ATTN_NORM, CONTENTS_LAVA, CONTENTS_SLIME, CONTENTS_WATER, SoundChannel, ZERO_VEC3 } from '@quake2ts/shared';
import { PlayerNoise, PNOISE_SELF } from '../ai/noise.js';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { MoveType, type Entity } from '../entities/entity.js';
import { EntityFlags } from '../entities/enums.js';
import type { EntitySystem } from '../entities/system.js';

const WATER_UNDER = 3;

const toMs = (seconds: number) => Math.round(seconds * 1000);
const fromMs = (ms: number) => ms / 1000;

/** P_WorldEffects */
export function P_WorldEffects(player: Entity, sys: EntitySystem): void {
  const client = player.client!;
  const nowMs = toMs(sys.timeSeconds);

  if (player.movetype === MoveType.Noclip) {
    player.air_finished = fromMs(nowMs + 12000); // don't need air
    return;
  }

  const waterlevel = player.waterlevel;
  const oldWaterlevel = client.old_waterlevel ?? 0;
  client.old_waterlevel = waterlevel;

  const breather = toMs(client.breather_time ?? 0) > nowMs;
  const envirosuit = toMs(client.enviro_time ?? 0) > nowMs;
  const world = sys.world as unknown as Damageable;
  const damage = (dmg: number, dflags: number, mod: DamageMod) =>
    T_Damage(player as unknown as Damageable, world, world, ZERO_VEC3, player.origin, ZERO_VEC3, dmg, 0, dflags, mod, sys.timeSeconds, undefined, undefined, sys);

  // if just entered a water volume, play a sound
  if (!oldWaterlevel && waterlevel) {
    PlayerNoise(player, player.origin, PNOISE_SELF, sys);
    if (player.watertype & CONTENTS_LAVA) sys.sound(player, SoundChannel.Body, 'player/lava_in.wav', 1, ATTN_NORM, 0);
    else if (player.watertype & CONTENTS_SLIME) sys.sound(player, SoundChannel.Body, 'player/watr_in.wav', 1, ATTN_NORM, 0);
    else if (player.watertype & CONTENTS_WATER) sys.sound(player, SoundChannel.Body, 'player/watr_in.wav', 1, ATTN_NORM, 0);
    player.flags |= EntityFlags.InWater;
    // clear damage_debounce, so the pain sound will play immediately
    player.damage_debounce_time = fromMs(nowMs - 1000);
  }

  // if just completely exited a water volume, play a sound
  if (oldWaterlevel && !waterlevel) {
    PlayerNoise(player, player.origin, PNOISE_SELF, sys);
    sys.sound(player, SoundChannel.Body, 'player/watr_out.wav', 1, ATTN_NORM, 0);
    player.flags &= ~EntityFlags.InWater;
  }

  // check for head just going under water
  if (oldWaterlevel !== WATER_UNDER && waterlevel === WATER_UNDER) {
    sys.sound(player, SoundChannel.Body, 'player/watr_un.wav', 1, ATTN_NORM, 0);
  }

  const airMs = () => toMs(player.air_finished);

  // check for head just coming out of water
  if (player.health > 0 && oldWaterlevel === WATER_UNDER && waterlevel !== WATER_UNDER) {
    if (airMs() < nowMs) {
      // gasp for air
      sys.sound(player, SoundChannel.Voice, 'player/gasp1.wav', 1, ATTN_NORM, 0);
      PlayerNoise(player, player.origin, PNOISE_SELF, sys);
    } else if (airMs() < nowMs + 11000) {
      // just break surface
      sys.sound(player, SoundChannel.Voice, 'player/gasp2.wav', 1, ATTN_NORM, 0);
    }
  }

  // check for drowning
  if (waterlevel === WATER_UNDER) {
    // breather or envirosuit give air
    if (breather || envirosuit) {
      player.air_finished = fromMs(nowMs + 10000);
      if ((toMs(client.breather_time ?? 0) - nowMs) % 2500 === 0) {
        sys.sound(player, SoundChannel.Auto, client.breather_sound ? 'player/u_breath2.wav' : 'player/u_breath1.wav', 1, ATTN_NORM, 0);
        client.breather_sound = (client.breather_sound ?? 0) ^ 1;
        PlayerNoise(player, player.origin, PNOISE_SELF, sys);
      }
    }

    // if out of air, start drowning
    if (airMs() < nowMs) {
      // drown!
      if (toMs(client.next_drown_time ?? 0) < nowMs && player.health > 0) {
        client.next_drown_time = fromMs(nowMs + 1000);
        // take more damage the longer underwater
        player.dmg = Math.min(15, player.dmg + 2);
        // play a gurp sound instead of a normal pain sound
        if (player.health <= player.dmg) sys.sound(player, SoundChannel.Voice, '*drown1.wav', 1, ATTN_NORM, 0); // [Paril-KEX]
        else if (sys.rng.irandom(2) === 0) sys.sound(player, SoundChannel.Voice, '*gurp1.wav', 1, ATTN_NORM, 0);
        else sys.sound(player, SoundChannel.Voice, '*gurp2.wav', 1, ATTN_NORM, 0);
        player.pain_debounce_time = sys.timeSeconds;
        damage(player.dmg, DamageFlags.NO_ARMOR, DamageMod.WATER);
      }
    } else if (sys.ruleset !== 'v321' && airMs() <= nowMs + 3000) {
      // Paril: almost-drowning sounds (rerelease only: they also push next_drown_time, delaying the first 3.21 drown)
      if (toMs(client.next_drown_time ?? 0) < nowMs) {
        sys.sound(player, SoundChannel.Voice, `player/wade${1 + (Math.trunc(nowMs / 1000) % 3)}.wav`, 1, ATTN_NORM, 0);
        client.next_drown_time = fromMs(nowMs + 1000);
      }
    }
  } else {
    player.air_finished = fromMs(nowMs + 12000);
    player.dmg = 2;
  }

  // check for sizzle damage
  if (waterlevel && player.watertype & (CONTENTS_LAVA | CONTENTS_SLIME) && toMs(client.slime_debounce_time ?? 0) <= nowMs) {
    if (player.watertype & CONTENTS_LAVA) {
      if (player.health > 0 && toMs(player.pain_debounce_time) <= nowMs && toMs(client.invincible_time ?? 0) < nowMs) {
        sys.sound(player, SoundChannel.Voice, sys.rng.irandom(2) === 0 ? 'player/burn1.wav' : 'player/burn2.wav', 1, ATTN_NORM, 0);
        player.pain_debounce_time = fromMs(nowMs + 1000);
      }
      const dmg = (envirosuit ? 1 : 3) * waterlevel; // take 1/3 damage with envirosuit
      damage(dmg, 0, DamageMod.LAVA);
      client.slime_debounce_time = fromMs(nowMs + 100);
    }
    if (player.watertype & CONTENTS_SLIME) {
      if (!envirosuit) {
        // no damage from slime with envirosuit
        damage(waterlevel, 0, DamageMod.SLIME);
        client.slime_debounce_time = fromMs(nowMs + 100);
      }
    }
  }
}
