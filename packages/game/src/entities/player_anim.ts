// =================================================================
// Quake II - Player Animation
// The frames are generated from the rerelease m_player.h (player_frames.ts); the priorities are
// g_local.h's anim_priority_t.
// =================================================================

export * from './player_frames.js';

/** anim_priority_t */
export const ANIM_BASIC = 0; // stand / run
export const ANIM_WAVE = 1;
export const ANIM_JUMP = 2;
export const ANIM_PAIN = 3;
export const ANIM_ATTACK = 4;
export const ANIM_DEATH = 5;
/** ANIM_REVERSED: a flag on the priority, the animation runs backwards. */
export const ANIM_REVERSED = 256;
export const ANIM_REVERSE = ANIM_REVERSED;
