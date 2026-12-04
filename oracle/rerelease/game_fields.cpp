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

/* A string as a JSON string's contents (map messages hold quotes, newlines and high bytes). */
static void json_text(FILE *out, const char *text) {
	for (const unsigned char *c = reinterpret_cast<const unsigned char *>(text ? text : ""); *c; c++) {
		if (*c == '"' || *c == '\\') fprintf(out, "\\%c", *c);
		else if (*c < 0x20 || *c >= 0x7f) fprintf(out, "\\u%04x", *c);
		else fputc(*c, out);
	}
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
	/* The rest of the game's state, per edict: who it is after, when it thinks next, its counters,
	 * the keys it was spawned with and, for a mover, where it is in its travel. */
	auto idx = [](const edict_t *x) { return x ? (int) (x - g_edicts) : -1; };
	fprintf(out, ",\"s\":{\"enemy\":%d,\"oldenemy\":%d,\"goal\":%d,\"movetarget\":%d,\"owner\":%d,\"activator\":%d,"
		"\"nextthink\":%lld,\"think\":%d,\"count\":%d,\"dmg\":%d,\"spawnflags\":%u,\"mass\":%d,\"gravity\":%.9g,"
		"\"speed\":%.9g,\"wait\":%.9g,\"delay\":%.9g,\"painDebounce\":%lld,\"airFinished\":%lld",
		idx(e->enemy), idx(e->oldenemy), idx(e->goalentity), idx(e->movetarget), idx(e->owner), idx(e->activator),
		(long long) e->nextthink.milliseconds(), e->think ? 1 : 0, e->count, e->dmg, (unsigned) e->spawnflags.value, e->mass,
		(double) e->gravity, (double) e->speed, (double) e->wait, (double) e->delay,
		(long long) e->pain_debounce_time.milliseconds(), (long long) e->air_finished.milliseconds());
	const char *keys[4][2] = { { "targetname", e->targetname }, { "target", e->target }, { "killtarget", e->killtarget }, { "message", e->message } };
	for (auto &kv : keys) {
		fprintf(out, ",\"%s\":\"", kv[0]);
		json_text(out, kv[1]);
		fputc('"', out);
	}
	if (e->svflags & SVF_MONSTER) {
		const monsterinfo_t &mi = e->monsterinfo;
		fprintf(out, ",\"aiflags\":%llu,\"powerArmor\":[%d,%d],\"mi\":{\"attack_state\":%d,\"attack_finished\":%lld,\"pausetime\":%lld,"
			"\"search_time\":%lld,\"trail_time\":%lld,\"idle_time\":%lld,\"melee_debounce\":%lld,\"random_change\":%lld,\"bad_move\":%lld,\"last_sighting\":[%.9g,%.9g,%.9g],\"ideal_yaw\":%.9g}",
			(unsigned long long) mi.aiflags, (int) mi.power_armor_type, mi.power_armor_power, (int) mi.attack_state,
			(long long) mi.attack_finished.milliseconds(), (long long) mi.pausetime.milliseconds(), (long long) mi.search_time.milliseconds(),
			(long long) mi.trail_time.milliseconds(), (long long) mi.idle_time.milliseconds(), (long long) mi.melee_debounce_time.milliseconds(), (long long) mi.random_change_time.milliseconds(), (long long) mi.bad_move_time.milliseconds(),
			(double) mi.last_sighting[0], (double) mi.last_sighting[1], (double) mi.last_sighting[2], (double) e->ideal_yaw);
	}
	if (e->movetype == MOVETYPE_PUSH || e->movetype == MOVETYPE_STOP) fprintf(out, ",\"moverState\":%d", (int) e->moveinfo.state);
	if (e->client) {
		const gclient_t *c = e->client;
		fprintf(out, ",\"client\":{\"weaponstate\":%d,"
			"\"quad\":%lld,\"invincible\":%lld,\"breather\":%lld,\"enviro\":%lld,\"silencer\":%d,\"mgshots\":%d,\"score\":%d,\"killerYaw\":%.9g}",
			(int) c->weaponstate,
			(long long) c->quad_time.milliseconds(), (long long) c->invincible_time.milliseconds(), (long long) c->breather_time.milliseconds(),
			(long long) c->enviro_time.milliseconds(), c->silencer_shots, c->machinegun_shots, c->resp.score, (double) c->killer_yaw);
	}
	fprintf(out, "}");
	fprintf(out, "}");
}

/* The level's own counters, once a tick, for host.cpp's dump: what the status bar and the
 * intermission read, and when the game thinks it is. */
extern "C" void rg_level(FILE *out) {
	fprintf(out, "{\"time\":%lld,\"killed_monsters\":%d,\"total_monsters\":%d,\"found_secrets\":%d,\"total_secrets\":%d,"
		"\"found_goals\":%d,\"total_goals\":%d,\"intermissiontime\":%lld,\"changemap\":\"%s\",\"exitintermission\":%d}",
		(long long) level.time.milliseconds(), level.killed_monsters, level.total_monsters, level.found_secrets, level.total_secrets,
		level.found_goals, level.total_goals, (long long) level.intermissiontime.milliseconds(), level.changemap ? level.changemap : "",
		level.exitintermission ? 1 : 0);
}
