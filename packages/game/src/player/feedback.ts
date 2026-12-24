import { saveableMap } from '../save/saveable.js';
/**
 * P_DamageFeedback and SV_CalcBlend, ported from the rerelease p_view.cpp, with G_AddBlend from
 * q_std.h.
 *
 * T_Damage only adds up what a player took during the frame (client.damage_blood, damage_armor,
 * damage_parmor, damage_knockback, damage_from and the pending indicators). At the end of the frame
 * P_DamageFeedback turns the totals into the HUD flashes, the pain animation and sound, the red
 * blend's alpha and colour, and the view kick, then clears them. SV_CalcBlend then builds the two
 * blends the client draws: ps.screen_blend (powerups) and ps.damage_blend (damage and drowning),
 * and lets the damage alpha fade.
 *
 * The rerelease sends the indicators as svc_damage; the port hands them to the cgame as
 * client.damage_indicators (a direction to the source and a strength).
 * Not ported: the nuke flash's source (nuke_time is never set yet).
 */
import { ATTN_NORM, PmFlag, ServerCommand, SoundChannel, type Vec3 } from '@quake2ts/shared';
import { PlayerNoise, PNOISE_SELF } from '../ai/noise.js';
import { EntityDamageFlags } from '../combat/damageFlags.js';
import type { Entity } from '../entities/entity.js';
import {
  ANIM_PAIN,
  FRAME_crpain1,
  FRAME_crpain4,
  FRAME_pain101,
  FRAME_pain104,
  FRAME_pain201,
  FRAME_pain204,
  FRAME_pain301,
  FRAME_pain304,
} from '../entities/player_anim.js';
import type { EntitySystem } from '../entities/system.js';
import { STAT_FLASHES, playerStats } from './hud.js';
import { viewState } from './view.js';

/** MODELINDEX_PLAYER */
const MODELINDEX_PLAYER = 255;
/** gi.frame_time_s */
const FRAME_TIME_S = Math.fround(0.025);
/** DAMAGE_TIME(): 500 ms plus the slack for a 40 Hz frame. */
const DAMAGE_TIME_MS = 500 + (100 - 25);
/** RDF_IRGOGGLES */
const RDF_IRGOGGLES = 4;

const f = Math.fround;
const toMs = (seconds: number) => Math.round(seconds * 1000);
const fromMs = (ms: number) => ms / 1000;

export type Blend = [number, number, number, number];

/** G_AddBlend: mixes a colour into a blend, by alpha, in floats. */
export function G_AddBlend(r: number, g: number, b: number, a: number, v: Blend): void {
  if (a <= 0) return;
  const a2 = f(v[3] + f(f(1 - v[3]) * a)); // new total alpha
  const a3 = f(v[3] / a2); // fraction of color from old
  v[0] = f(f(v[0] * a3) + f(r * f(1 - a3)));
  v[1] = f(f(v[1] * a3) + f(g * f(1 - a3)));
  v[2] = f(f(v[2] * a3) + f(b * f(1 - a3)));
  v[3] = a2;
}

/**
 * The one screen blend 3.21's SV_CalcBlend sends in ps.blend: the rerelease's screen blend
 * (powerups, nuke, IR goggles; the rerelease leaves the pickup flash out) with its damage blend mixed over it.
 */
export function viewBlend(ps: { screen_blend?: readonly number[]; damage_blend?: readonly number[] } | undefined): Blend {
  const s = ps?.screen_blend;
  const blend: Blend = s ? [s[0] ?? 0, s[1] ?? 0, s[2] ?? 0, s[3] ?? 0] : [0, 0, 0, 0];
  const d = ps?.damage_blend;
  if (d) G_AddBlend(d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, d[3] ?? 0, blend);
  return blend;
}

/** vec3_t::normalized(), in floats. */
function normalizedF(v: Vec3): Vec3 {
  const len = f(Math.sqrt(f(f(f(v.x * v.x) + f(v.y * v.y)) + f(v.z * v.z))));
  if (!len) return { ...v };
  const inv = f(1 / len);
  return { x: f(v.x * inv), y: f(v.y * inv), z: f(v.z * inv) };
}

const dotF = (a: Vec3, b: Vec3) => f(f(f(a.x * b.x) + f(a.y * b.y)) + f(a.z * b.z));

const PAIN_SOUNDS = [
  '*pain25_1.wav',
  '*pain25_2.wav',
  '*pain50_1.wav',
  '*pain50_2.wav',
  '*pain75_1.wav',
  '*pain75_2.wav',
  '*pain100_1.wav',
  '*pain100_2.wav',
];

/**
 * P_DamageFeedback's `static int i`: which of the three pain animations was last. The C's lives as
 * long as the game DLL; here it lives as long as the game's entity system, so two games in one
 * process (the oracle's runs) each start from the first.
 */
const painAnims = saveableMap('painAnims', new WeakMap<EntitySystem, number>());

/** P_DamageFeedback: handles colour blends and view kicks. */
export function P_DamageFeedback(player: Entity, forward: Vec3, right: Vec3, sys: EntitySystem): void {
  const client = player.client!;
  const nowMs = toMs(sys.timeSeconds);
  const stats = playerStats(player);
  const godmode = (player.flags & EntityDamageFlags.GODMODE) !== 0;
  const invincible = toMs(client.invincible_time ?? 0) > nowMs;

  const blood = client.damage_blood ?? 0;
  const armor = client.damage_armor ?? 0;
  const parmor = client.damage_parmor ?? 0;

  // flash the backgrounds behind the status numbers
  let wantFlashes = 0;
  if (blood) wantFlashes |= 1;
  if (armor && !godmode && !invincible) wantFlashes |= 2;
  if (wantFlashes) {
    client.flash_time = fromMs(nowMs + 100);
    stats[STAT_FLASHES] = wantFlashes;
  } else if (toMs(client.flash_time ?? 0) < nowMs) {
    stats[STAT_FLASHES] = 0;
  }

  // total points of damage shot at the player this frame
  let count = f(blood + armor + parmor);
  if (count === 0) return; // didn't take any damage

  // start a pain animation if still in the player model
  if ((client.anim_priority ?? 0) < ANIM_PAIN && player.modelindex === MODELINDEX_PLAYER) {
    client.anim_priority = ANIM_PAIN;
    if (client.pm_flags & PmFlag.Ducked) {
      player.frame = FRAME_crpain1 - 1;
      client.anim_end = FRAME_crpain4;
    } else {
      const painAnim = ((painAnims.get(sys) ?? 0) + 1) % 3;
      painAnims.set(sys, painAnim);
      const [first, last] = [
        [FRAME_pain101, FRAME_pain104],
        [FRAME_pain201, FRAME_pain204],
        [FRAME_pain301, FRAME_pain304],
      ][painAnim]!;
      player.frame = first! - 1;
      client.anim_end = last!;
    }
    client.anim_time = 0;
  }

  const realcount = count;

  // if we took health damage, do a minimum clamp
  if (blood) {
    if (count < 10) count = 10; // always make a visible effect
  } else if (count > 2) {
    count = 2; // don't go too deep
  }

  // play an appropriate pain sound
  const canPlayPain = sys.ruleset === 'v321'
    ? f(sys.timeSeconds) > f(player.pain_debounce_time)
    : nowMs > toMs(player.pain_debounce_time);
  if (canPlayPain && !godmode && !invincible) {
    player.pain_debounce_time = sys.ruleset === 'v321'
      ? f(f(sys.timeSeconds) + f(0.7))
      : fromMs(nowMs + 700);
    let l = player.health < 25 ? 0 : player.health < 50 ? 2 : player.health < 75 ? 4 : 6;
    if (sys.rng.irandom(2) === 0) l |= 1;
    sys.sound(player, SoundChannel.Voice, PAIN_SOUNDS[l]!, 1, ATTN_NORM, 0);
    // Paril (rerelease): pain noises alert monsters (not in 3.21 p_view.c).
    if (sys.ruleset !== 'v321') PlayerNoise(player, player.origin, PNOISE_SELF, sys);
  }

  // the total alpha of the blend is always proportional to count
  let alpha = f(client.damage_alpha ?? 0);
  if (alpha < 0) alpha = 0;

  // [Paril-KEX] tweak the values to rely less on this and more on damage indicators
  const add = f(count * f(0.06));
  if (blood || f(alpha + add) < f(0.15)) {
    alpha = f(alpha + add);
    if (alpha < f(0.06)) alpha = f(0.06);
    if (alpha > f(0.4)) alpha = f(0.4); // don't go too saturated
  }
  client.damage_alpha = alpha;

  // mix in colors
  const v = [0, 0, 0];
  if (parmor) v[1] = f(v[1]! + f(parmor / realcount)); // power_color (0, 1, 0)
  if (blood) v[0] = f(v[0]! + Math.max(15, f(blood / realcount))); // bcolor (1, 0, 0)
  if (armor) {
    const s = f(armor / realcount); // armor_color (1, 1, 1)
    v[0] = f(v[0]! + s);
    v[1] = f(v[1]! + s);
    v[2] = f(v[2]! + s);
  }
  const n = normalizedF({ x: v[0]!, y: v[1]!, z: v[2]! });
  client.damage_blend = [n.x, n.y, n.z];

  // calculate view angle kicks
  let kick = f(Math.abs(client.damage_knockback ?? 0));
  if (kick && player.health > 0) {
    // kick of 0 means no view adjust at all
    kick = f(f(kick * 100) / player.health);
    if (kick < f(count * 0.5)) kick = f(count * 0.5);
    if (kick > 50) kick = 50;

    const from = client.damage_from ?? player.origin;
    const dir = normalizedF({ x: f(from.x - player.origin.x), y: f(from.y - player.origin.y), z: f(from.z - player.origin.z) });
    client.v_dmg_roll = f(f(kick * dotF(dir, right)) * f(0.3));
    client.v_dmg_pitch = f(f(kick * -dotF(dir, forward)) * f(0.3));
    client.v_dmg_time = fromMs(nowMs + DAMAGE_TIME_MS);
  }

  // [Paril-KEX] send view indicators: svc_damage to the player, and to the port's cgame as a
  // direction to each source
  const pending = client.pending_damage_indicators ?? [];
  if (pending.length) {
    // as gi.WriteByte(count), then each indicator's byte and gi.WriteDir
    const sent: (number | Vec3)[] = [pending.length];
    for (const indicator of pending) {
      // encode total damage into 5 bits, the types in the latter 3
      const total = Math.min(Math.max(Math.trunc((indicator.health + indicator.power + indicator.armor) / 3), 1), 0x1f);
      let encoded = total;
      if (indicator.health) encoded |= 0x20;
      if (indicator.armor) encoded |= 0x40;
      if (indicator.power) encoded |= 0x80;
      const from = indicator.from;
      sent.push(encoded, normalizedF({ x: f(player.origin.x - from.x), y: f(player.origin.y - from.y), z: f(player.origin.z - from.z) }));
      const toSource = normalizedF({ x: from.x - player.origin.x, y: from.y - player.origin.y, z: from.z - player.origin.z });
      (client.damage_indicators ??= []).push({ direction: toSource, strength: total / 0x1f });
    }
    sys.unicast(player, false, ServerCommand.damage, ...sent);
  }

  // clear totals
  client.damage_blood = 0;
  client.damage_armor = 0;
  client.damage_parmor = 0;
  client.damage_knockback = 0;
  client.pending_damage_indicators = [];
}

/** G_PowerUpExpiringRelative: on for the last 3 seconds' first half of each second. */
const expiring = (leftMs: number) => leftMs > 3000 || leftMs % 1000 < 500;

/** SV_CalcBlend: the full screen colour blends. */
export function SV_CalcBlend(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  const ps = viewState(client) as { screen_blend?: Blend; damage_blend?: Blend };
  const screen: Blend = [0, 0, 0, 0];
  const damage: Blend = [0, 0, 0, 0];
  ps.screen_blend = screen;
  ps.damage_blend = damage;
  const nowMs = toMs(sys.timeSeconds);

  // add for powerups
  const powerups: [number | undefined, string, Blend][] = [
    [client.quad_time, 'items/damage2.wav', [0, 0, 1, 0.08]],
    [client.quadfire_time, 'items/quadfire2.wav', [1, 0.2, 0.5, 0.08]],
    [client.double_time, 'misc/ddamage2.wav', [0.9, 0.7, 0, 0.08]],
    [client.invincible_time, 'items/protect2.wav', [1, 1, 0, 0.08]],
    [client.invisible_time, 'items/protect2.wav', [0.8, 0.8, 0.8, 0.08]],
    [client.enviro_time, 'items/airout.wav', [0, 1, 0, 0.08]],
    [client.breather_time, 'items/airout.wav', [0.4, 1, 0.4, 0.04]],
  ];
  for (const [time, sound, [r, g, b, a]] of powerups) {
    const remaining = toMs(time ?? 0) - nowMs;
    if (remaining <= 0) continue;
    if (remaining === 3000) sys.sound(ent, SoundChannel.Item, sound, 1, ATTN_NORM, 0); // beginning to fade
    if (expiring(remaining)) G_AddBlend(f(r), f(g), f(b), f(a), screen);
    break;
  }

  // PGM
  const nukeLeft = toMs(client.nuke_time ?? 0) - nowMs;
  if (nukeLeft > 0) G_AddBlend(1, 1, 1, f(f(nukeLeft / 1000) / 2), screen);
  const irLeft = toMs(client.ir_time ?? 0) - nowMs;
  if (irLeft > 0 && expiring(irLeft)) {
    client.rdflags |= RDF_IRGOGGLES;
    G_AddBlend(1, 0, 0, f(0.2), screen);
  } else {
    client.rdflags &= ~RDF_IRGOGGLES;
  }

  // add for damage
  const alpha = f(client.damage_alpha ?? 0);
  if (alpha > 0) {
    const [r, g, b] = client.damage_blend ?? [0, 0, 0];
    G_AddBlend(r, g, b, alpha, damage);
  }

  // [Paril-KEX] drowning visual indicator
  const airMs = toMs(ent.air_finished);
  if (airMs < nowMs + 9000) {
    const drown = airMs < nowMs ? 1 : f(1 - f(f(f(airMs - nowMs) / 1000) / f(9)));
    G_AddBlend(f(0.1), f(0.1), f(0.2), Math.min(drown, f(0.75)), damage);
  }

  // drop the damage value
  let next = f(alpha - f(FRAME_TIME_S * f(0.6)));
  if (next < 0) next = 0;
  client.damage_alpha = next;

  // drop the bonus value
  let bonus = f(f(client.bonus_alpha ?? 0) - FRAME_TIME_S);
  if (bonus < 0) bonus = 0;
  client.bonus_alpha = bonus;
}
