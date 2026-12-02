/* Game-side fields of an edict for host.cpp's dump: this file sees the game's whole edict_t
 * (g_local.h), which host.cpp, as the engine, does not. */
#include "rerelease/g_local.h"

extern "C" const char *rg_classname(const void *e) {
	const char *c = static_cast<const edict_t *>(e)->classname;
	return c ? c : "";
}

/* T_Damage on an edict from the world: `dir` the push, the hit `off` the edict's origin (host.cpp's
 * scripted damage, oracle/tests/rgame.ts DAMAGE_SCRIPT). */
extern "C" void rg_damage(void *e, const float *dir, const float *off, int damage, int knockback, int dflags) {
	edict_t *targ = static_cast<edict_t *>(e);
	const vec3_t point = targ->s.origin + vec3_t{ off[0], off[1], off[2] };
	T_Damage(targ, world, world, vec3_t{ dir[0], dir[1], dir[2] }, point, vec3_origin, damage, knockback, (damageflags_t) dflags, MOD_UNKNOWN);
}

/* hunt=1: the player cannot be hurt (FL_GODMODE), so every monster can attack for the whole script. */
extern "C" void rg_god(void *e) {
	static_cast<edict_t *>(e)->flags |= FL_GODMODE;
}
