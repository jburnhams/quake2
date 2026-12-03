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

/* The game's own fields of an edict for host.cpp's dump, as JSON members after a comma: health,
 * life and movement for every edict, and for a client its inventory by item classname and the
 * weapon in hand (oracle/tests/rgame.ts Edict.g). */
extern "C" void rg_fields(const void *p, FILE *out) {
	const edict_t *e = static_cast<const edict_t *>(p);
	fprintf(out, ",\"g\":{\"health\":%d,\"max_health\":%d,\"deadflag\":%d,\"takedamage\":%d,\"movetype\":%d,"
		"\"velocity\":[%.9g,%.9g,%.9g],\"avelocity\":[%.9g,%.9g,%.9g],\"ground\":%d,\"waterlevel\":%d,\"watertype\":%d,\"flags\":%llu",
		e->health, e->max_health, e->deadflag ? 1 : 0, e->takedamage ? 1 : 0, (int) e->movetype,
		(double) e->velocity[0], (double) e->velocity[1], (double) e->velocity[2],
		(double) e->avelocity[0], (double) e->avelocity[1], (double) e->avelocity[2],
		e->groundentity ? (int) (e->groundentity - g_edicts) : -1, (int) e->waterlevel, (int) e->watertype,
		(unsigned long long) e->flags);
	if (e->client) {
		const client_persistant_t &pers = e->client->pers;
		fprintf(out, ",\"weapon\":\"%s\",\"inv\":{", pers.weapon && pers.weapon->classname ? pers.weapon->classname : "");
		bool first = true;
		for (int i = 0; i < IT_TOTAL; i++) {
			if (!pers.inventory[i] || !itemlist[i].classname) continue;
			fprintf(out, "%s\"%s\":%d", first ? "" : ",", itemlist[i].classname, pers.inventory[i]);
			first = false;
		}
		fprintf(out, "}");
	}
	fprintf(out, "}");
}
