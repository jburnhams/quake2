#define _GNU_SOURCE
#include <dlfcn.h>
#include "g_local.h"
#include <stdio.h>
#include <stdlib.h>

#define v321_frame_actor level.current_entity

/* Opt-in original-v3.21 waypoint instrumentation. It is a passthrough without
 * Q2GAME321_DEBUG_EDICT, used to validate source-identical transition timing. */
extern void __real_soldier_die(edict_t *self, edict_t *inflictor, edict_t *attacker, int damage, vec3_t point);
void trace_replay_killed(edict_t *target) {
	const char *selected = getenv("Q2GAME321_TRACE_DAMAGE");
	if (!selected || atoi(selected) != target->s.number) return;
	fprintf(stderr, "KILLED_NATIVE t=%.5f entity=%d health=%d deadflag=%d callback=%p\n",
		level.time, target->s.number, target->health, target->deadflag, (void *)target->die);
}

void trace_replay_soldier_death(edict_t *self) {
	const char *selected = getenv("Q2GAME321_TRACE_DAMAGE");
	if (!selected || atoi(selected) != self->s.number) return;
	fprintf(stderr, "SOLDIER_DIE_NATIVE t=%.5f entity=%d health=%d flag=%d skin=%d frame=%d origin=%.4f,%.4f,%.4f\n",
		level.time, self->s.number, self->health, self->deadflag, self->s.skinnum, self->s.frame,
		self->s.origin[0], self->s.origin[1], self->s.origin[2]);
}

extern void __real_T_Damage(edict_t *targ, edict_t *inflictor, edict_t *attacker, vec3_t dir, vec3_t point, vec3_t normal, int damage, int knockback, int dflags, int mod);
void trace_replay_stand_callback(edict_t *self) {
	if (!getenv("Q2GAME321_TRACE_STAND")) return;
	int index = self ? (int)(self - g_edicts) : -1;
	if (index != 461 && index != 499) return;
	fprintf(stderr, "C_STAND_BODY t=%.4f ent=%d frame=%d move=%d currententity=%d\n", level.time, index, self->s.frame,
		self->monsterinfo.currentmove ? self->monsterinfo.currentmove->firstframe : -1,
		level.current_entity ? (int)(level.current_entity - g_edicts) : -1);
}

void __wrap_T_Damage(edict_t *targ, edict_t *inflictor, edict_t *attacker, vec3_t dir, vec3_t point, vec3_t normal, int damage, int knockback, int dflags, int mod) {
	const char *selected = getenv("Q2GAME321_TRACE_DAMAGE");
	const int before = targ->health;
	edict_t *prior_enemy = targ->enemy;
	__real_T_Damage(targ, inflictor, attacker, dir, point, normal, damage, knockback, dflags, mod);
	if (selected && atoi(selected) == targ - g_edicts) {
		fprintf(stderr, "DAMAGE t=%.5f target=%ld class=%s attacker=%d/%s inflictor=%ld damage=%d hp=%d->%d point=%.3f,%.3f,%.3f mod=%d prior_enemy=%ld\n",
			level.time, (long)(targ - g_edicts), targ->classname ? targ->classname : "",
			attacker ? (int)(attacker - g_edicts) : 0, attacker && attacker->classname ? attacker->classname : "environment",
			inflictor ? (long)(inflictor - g_edicts) : 0L, damage, before, targ->health,
			point ? point[0] : 0.0f, point ? point[1] : 0.0f, point ? point[2] : 0.0f, mod,
			prior_enemy ? (long)(prior_enemy - g_edicts) : 0L);
	}
}

extern void __real_G_FreeEdict(edict_t *ed);
void __wrap_G_FreeEdict(edict_t *ed) {
 if (getenv("Q2DUMP_DEATHS") && ed->classname && !strncmp(ed->classname, "monster_", 8))
   fprintf(stderr,"DEATH t=%.4f ent=%d class=%s name=%s hp=%d flags=%d target=%s\n",level.time,ed->s.number,ed->classname,ed->targetname?ed->targetname:"",ed->health,ed->monsterinfo.aiflags,ed->target?ed->target:"");
 __real_G_FreeEdict(ed);
}
extern qboolean __real_M_CheckAttack(edict_t *self);
extern void __real_soldier_run(edict_t *self);
extern void __real_soldier_fire(edict_t *self, int flash_number);
extern void __real_soldier_fire1(edict_t *self);
extern void __real_soldier_fire4(edict_t *self);
extern void __real_Cmd_Use_f(edict_t *ent);
extern void __real_ChangeWeapon(edict_t *ent);
extern void __real_Weapon_Grenade(edict_t *ent);
extern void __real_weapon_grenade_fire(edict_t *ent, qboolean held);
extern void __real_fire_grenade2(edict_t *self, vec3_t start, vec3_t aimdir,
	int damage, int speed, float timer, float damage_radius, qboolean held);
extern void __real_G_UseTargets(edict_t *self, edict_t *activator);
static int q2_required_target_fired;
int q2game_required_target_fired(void) { return q2_required_target_fired; }

void __wrap_G_UseTargets(edict_t *self, edict_t *activator) {
	qboolean relevant = false;
	if (getenv("Q2DUMP_TRIGGERS_ALL") && level.time >= 5.5f && level.time <= 9.2f) relevant = true;
	if (self->target && (!strcmp(self->target, "t73") || !strcmp(self->target, "t64") || !strcmp(self->target, "t71"))) relevant = true;
	if (getenv("Q2DUMP_TRIGGERS") && relevant) {
		fprintf(stderr, "TRIGGER t=%g class=%s target=%s name=%s activator=%s model=%s\n",
			level.time, self->classname, self->target, self->targetname ? self->targetname : "",
			activator ? activator->classname : "none", self->model ? self->model : "");
	}
	__real_G_UseTargets(self, activator);
	const char *required = getenv("Q2GAME321_TRACE_TARGET");
	if (required && self->target && !strcmp(self->target, required)) q2_required_target_fired = 1;
}

static qboolean grenade_trace_enabled(void) {
	return getenv("Q2GAME321_TRACE_GRENADE") != NULL;
}

void trace_nav_targets(void) {
	if (!getenv("Q2DUMP_NAV")) return;
	for (int i = 1; i < globals.num_edicts; i++) {
		const edict_t *e = &g_edicts[i];
		if (!e->inuse) continue;
		const char *target = e->target ? e->target : "";
		const char *name = e->targetname ? e->targetname : "";
		const char *model = e->model ? e->model : "";
		const int near_query = getenv("Q2DUMP_NAV_NEAR") != NULL;
		if (near_query) {
			if (e->absmax[0] < -1520 || e->absmin[0] > -1240 || e->absmax[1] < 1440 || e->absmin[1] > 1696 || e->absmax[2] < 230 || e->absmin[2] > 400) continue;
		} else if (strcmp(target, "t64") && strcmp(target, "t71") && strcmp(target, "t72") && strcmp(target, "t73") &&
			strcmp(name, "t64") && strcmp(name, "t71") && strcmp(name, "t72") && strcmp(name, "t73") && strcmp(model, "*135")) continue;
		fprintf(stderr, "NAV index=%d class=%s target=%s name=%s model=%s origin=%g,%g,%g absmin=%g,%g,%g absmax=%g,%g,%g flags=%x\n",
			i, e->classname, target, name, model,
			e->s.origin[0], e->s.origin[1], e->s.origin[2],
			e->absmin[0], e->absmin[1], e->absmin[2], e->absmax[0], e->absmax[1], e->absmax[2], e->spawnflags);
	}
}

void trace_replayed_use(edict_t *ent, const char *name) {
	if (!grenade_trace_enabled()) return;
	const gitem_t *item = FindItem((char *)name);
	fprintf(stderr, "USE_LOOKUP t=%g arg=<%s> num_items=%d item=%s count=%d\n",
		level.time, name, game.num_items, item ? item->classname : "MISSING",
		item && ent->client ? ent->client->pers.inventory[ITEM_INDEX(item)] : -1);
}

void __wrap_Cmd_Use_f(edict_t *ent) {
	if (grenade_trace_enabled()) fprintf(stderr, "USE t=%g item=%s\n", level.time, gi.args());
	__real_Cmd_Use_f(ent);
}

void __wrap_ChangeWeapon(edict_t *ent) {
	const gitem_t *old = ent->client->pers.weapon;
	old = old;
	if (grenade_trace_enabled()) fprintf(stderr, "CHANGE_WEAPON t=%g old=%s new=%s state=%d frame=%d\n", level.time, old ? old->classname : "none", ent->client->newweapon ? ent->client->newweapon->classname : "none", ent->client->weaponstate, ent->client->ps.gunframe);
	__real_ChangeWeapon(ent);
}

void __wrap_Weapon_Grenade(edict_t *ent) {
	if (grenade_trace_enabled()) fprintf(stderr,
		"GRENADE_STATE t=%g weapon=%s new=%s state=%d frame=%d buttons=%d latched=%d grenade_time=%g\n",
		level.time, ent->client->pers.weapon->classname,
		ent->client->newweapon ? ent->client->newweapon->classname : "none",
		ent->client->weaponstate, ent->client->ps.gunframe,
		ent->client->buttons, ent->client->latched_buttons, ent->client->grenade_time);
	__real_Weapon_Grenade(ent);
}

void __wrap_weapon_grenade_fire(edict_t *ent, qboolean held) {
	if (grenade_trace_enabled()) fprintf(stderr, "GRENADE_THROW t=%g grenade_time=%g health=%d angle=%g,%g,%g position=%g,%g,%g held=%d\n",
		level.time, ent->client->grenade_time, ent->health,
		ent->client->v_angle[0], ent->client->v_angle[1], ent->client->v_angle[2],
		ent->s.origin[0], ent->s.origin[1], ent->s.origin[2], held);
	__real_weapon_grenade_fire(ent, held);
}

void __wrap_fire_grenade2(edict_t *self, vec3_t start, vec3_t aimdir,
	int damage, int speed, float timer, float damage_radius, qboolean held) {
	if (grenade_trace_enabled()) fprintf(stderr,
		"GRENADE_SPAWN t=%g start=%g,%g,%g speed=%d timer=%g aimdir=%g,%g,%g held=%d\n",
		level.time, start[0], start[1], start[2], speed, timer,
		aimdir[0], aimdir[1], aimdir[2], held);
	__real_fire_grenade2(self, start, aimdir, damage, speed, timer, damage_radius, held);
}

extern void __real_T_RadiusDamage(edict_t *inflictor, edict_t *attacker, float damage, edict_t *ignore, float radius, int mod);
void __wrap_T_RadiusDamage(edict_t *inflictor, edict_t *attacker, float damage, edict_t *ignore, float radius, int mod) {
	if (grenade_trace_enabled()) {
		fprintf(stderr,
			"GRENADE_BLAST t=%.5f class=%.31s owner=%d radius=%g origin=%.4f,%.4f,%.4f damage=%g mod=%d\n",
			level.time, inflictor && inflictor->classname ? inflictor->classname : "unknown",
			attacker && attacker->owner ? (int)(attacker->owner - g_edicts) : 0,
			radius, inflictor ? inflictor->s.origin[0] : 0.0f,
			inflictor ? inflictor->s.origin[1] : 0.0f, inflictor ? inflictor->s.origin[2] : 0.0f,
			damage, mod);
	}
	__real_T_RadiusDamage(inflictor, attacker, damage, ignore, radius, mod);
}

extern int __real_rand(void);
static unsigned trace_rand_count;
static int last_rand_result = -1;
int __wrap_rand(void) {
	int result = __real_rand();
	last_rand_result = result;
	const char *path = getenv("Q2RNG_TRACE");
	if (path) {
		FILE *file = fopen(path, "a");
		if (file) {
			fprintf(file, "%u,%d\n", trace_rand_count++, result);
			fclose(file);
		}
	}
	const char *callTrace = getenv("Q2RNG_CALL_TRACE");
	if (callTrace) {
		Dl_info where;
		const char *caller = "unknown";
		if (dladdr(__builtin_return_address(0), &where) && where.dli_sname) caller = where.dli_sname;
		FILE *file = fopen(callTrace, "a");
		if (file) {
			fprintf(file, "%d,%s,%d,%.3f\n", result, caller,
				v321_frame_actor ? (int)(v321_frame_actor-g_edicts) : 0, level.time);
			fclose(file);
		}
	}
	return result;
}


static int trace_entity(edict_t *self) {
	const char *spec = getenv("Q2GAME321_DEBUG_EDICT");
	return spec && atoi(spec) == self - g_edicts;
}

static void trace_move(const char *what, edict_t *self, const char *phase) {
	if (!trace_entity(self)) return;
	const mmove_t *move = self->monsterinfo.currentmove;
	fprintf(stderr, "%s %s ent=%ld anim=%d hp=%d move=%d..%d flags=%d attack=%.5f\n",
		what, phase, (long)(self - g_edicts), self->s.frame, self->health,
		move ? move->firstframe : -1, move ? move->lastframe : -1,
		self->monsterinfo.aiflags, self->monsterinfo.attack_finished);
}

void __wrap_soldier_fire(edict_t *self, int flash_number) {
	if (trace_entity(self)) {
		const edict_t *enemy = self->enemy;
		fprintf(stderr, "C_SOLDIER_FIRE t=%.3f flash=%d flags=%d pause=%.3f enemy=%d inuse=%d health=%d\n",
			level.time, flash_number, self->monsterinfo.aiflags, self->monsterinfo.pausetime,
			enemy ? (int)(enemy-g_edicts) : 0, enemy ? enemy->inuse : 0, enemy ? enemy->health : 0);
	}
	__real_soldier_fire(self, flash_number);
}

void __wrap_soldier_fire1(edict_t *self) {
	trace_move("FIRE1", self, "before");
	__real_soldier_fire1(self);
	trace_move("FIRE1", self, "after");
}

void __wrap_soldier_fire4(edict_t *self) {
	trace_move("FIRE4", self, "before");
	__real_soldier_fire4(self);
	trace_move("FIRE4", self, "after");
}

qboolean __wrap_M_CheckAttack(edict_t *self) {
	trace_move("CHECK_ATTACK", self, "before");
	qboolean result = __real_M_CheckAttack(self);
	trace_move(result ? "CHECK_ATTACK true" : "CHECK_ATTACK false", self, "after");
	return result;
}

extern void __real_soldier_die(edict_t *self, edict_t *inflictor, edict_t *attacker, int damage, vec3_t point);
void __wrap_soldier_die(edict_t *self, edict_t *inflictor, edict_t *attacker, int damage, vec3_t point) {
	__real_soldier_die(self, inflictor, attacker, damage, point);
	if (trace_entity(self)) fprintf(stderr,
		"SOLDIER_DIED level=%.4f last_rand=%d choice=%d frame=%d health=%d skin=%d vz=%.4f point=%.4f\n",
		level.time, last_rand_result, last_rand_result % 5, self->s.frame, self->health,
		self->s.skinnum, self->velocity[2], point ? point[2] : 0.0f);
}

extern void __real_fire_bullet(edict_t *self, vec3_t start, vec3_t aimdir,
	int damage, int kick, int hspread, int vspread, int mod);
void __wrap_fire_bullet(edict_t *self, vec3_t start, vec3_t aimdir,
	int damage, int kick, int hspread, int vspread, int mod) {
	const char *trace_range = getenv("Q2GAME321_TRACE_BULLET_RANGE");
	if (trace_range && self->client && mod == MOD_MACHINEGUN) {
		float first = 0.0f, last = 0.0f;
		if (sscanf(trace_range, "%f,%f", &first, &last) == 2 && level.time >= first && level.time <= last) {
			fprintf(stderr, "PLAYER_MG t=%.5f start=%.6f,%.6f,%.6f aim=%.8f,%.8f,%.8f vangle=%.5f,%.5f kick=%.5f shots=%d hand=%d\n",
				level.time, start[0], start[1], start[2], aimdir[0], aimdir[1], aimdir[2],
				self->client->v_angle[0], self->client->v_angle[1], self->client->kick_angles[0],
				self->client->machinegun_shots, self->client->pers.hand);
		}
	}
	if (getenv("Q2GAME321_TRACE_BULLETS") && level.time >= 9.0f) fprintf(stderr,
		"FIRE_BULLET t=%.4f self=%ld enemy=%ld start=%.6f,%.6f,%.6f aim=%.6f,%.6f,%.6f\n",
		level.time, (long)(self-g_edicts), self->enemy ? (long)(self->enemy-g_edicts) : 0L,
		start[0], start[1], start[2], aimdir[0], aimdir[1], aimdir[2]);
	if (getenv("Q2GAME321_TRACE_BULLETS") && level.time >= 9.0f)
		fprintf(stderr, "FIRE_BULLET_SPREAD hspread=%d vspread=%d\n", hspread, vspread);
	__real_fire_bullet(self, start, aimdir, damage, kick, hspread, vspread, mod);
}

void __wrap_soldier_run(edict_t *self) {
	trace_move("SOLDIER_RUN", self, "begin");
	__real_soldier_run(self);
	trace_move("SOLDIER_RUN", self, "end");
}

void __wrap_soldier_stand(edict_t *self) {
	if (getenv("Q2GAME321_TRACE_STAND") && (self->s.number == 461 || self->s.number == 499)) {
		fprintf(stderr, "C_STAND t=%.4f ent=%d currententity=%d frame=%d before_move=%d\n", level.time, self->s.number,
			level.current_entity ? level.current_entity->s.number : -1, self->s.frame, self->monsterinfo.currentmove ? self->monsterinfo.currentmove->firstframe : -1);
	}
	__real_soldier_stand(self);
	if (getenv("Q2GAME321_TRACE_STAND") && (self->s.number == 461 || self->s.number == 499)) {
		fprintf(stderr, "C_STAND_END t=%.4f ent=%d currententity=%d frame=%d after_move=%d\n", level.time, self->s.number,
			level.current_entity ? level.current_entity->s.number : -1, self->s.frame, self->monsterinfo.currentmove ? self->monsterinfo.currentmove->firstframe : -1);
	}
}
void __wrap_soldier_idle(edict_t *self) {
	if (getenv("Q2GAME321_TRACE_STAND") && (self->s.number == 461 || self->s.number == 499)) fprintf(stderr, "C_IDLE t=%.4f ent=%d currententity=%d frame=%d\n", level.time, self->s.number, level.current_entity ? level.current_entity->s.number : -1, self->s.frame);
	__real_soldier_idle(self);
}

qboolean __real_visible(edict_t *self, edict_t *other);
qboolean __wrap_visible(edict_t *self, edict_t *other) {
	qboolean result = __real_visible(self, other);
	if (getenv("Q2GAME321_TRACE_VISIBLE") && self && other && trace_entity(self)) {
		fprintf(stderr, "C_VISIBLE t=%.4f ent=%d other=%d origin=%.6f,%.6f,%.6f yaw=%.4f enemy=%.6f,%.6f,%.6f result=%d move=%d goal=%d\n",
			level.time, self->s.number, other->s.number, self->s.origin[0], self->s.origin[1], self->s.origin[2], self->s.angles[1],
			other->s.origin[0], other->s.origin[1], other->s.origin[2], result,
			self->monsterinfo.currentmove ? self->monsterinfo.currentmove->firstframe : -1, self->goalentity ? self->goalentity->s.number : 0);
	}
	return result;
}

extern void __real_M_MoveToGoal(edict_t *ent, float dist);
extern qboolean __real_SV_StepDirection(edict_t *ent, float yaw, float dist);
extern void __real_SV_NewChaseDir(edict_t *actor, edict_t *enemy, float dist);
static int marker_chase_call(const edict_t *self) {
	return getenv("Q2GAME321_TRACE_MOVECALLS") && self && (self->s.number == 453 || self->s.number == 499 || self->s.number == 523 || self->s.number == 524);
}
void __wrap_M_MoveToGoal(edict_t *ent, float dist) {
	const edict_t *goal = ent->goalentity;
	if (marker_chase_call(ent)) fprintf(stderr, "C_MMOVE_BEGIN t=%.4f frame=%d dist=%.6f origin=%.6f,%.6f,%.6f yaw=%.6f ideal=%.6f goal=%d pos=%.6f,%.6f,%.6f enemy=%d\n",
		level.time, level.framenum, dist, ent->s.origin[0], ent->s.origin[1], ent->s.origin[2], ent->s.angles[1], ent->ideal_yaw,
		goal ? goal->s.number : -1, goal ? goal->s.origin[0] : 0, goal ? goal->s.origin[1] : 0, goal ? goal->s.origin[2] : 0, ent->enemy ? ent->enemy->s.number : -1);
	__real_M_MoveToGoal(ent, dist);
	if (marker_chase_call(ent)) fprintf(stderr, "C_MMOVE_END t=%.4f origin=%.6f,%.6f,%.6f yaw=%.6f ideal=%.6f goal=%d\n",
		level.time, ent->s.origin[0], ent->s.origin[1], ent->s.origin[2], ent->s.angles[1], ent->ideal_yaw, ent->goalentity ? ent->goalentity->s.number : -1);
}
qboolean __wrap_SV_StepDirection(edict_t *ent, float yaw, float dist) {
	const vec3_t before = { ent->s.origin[0], ent->s.origin[1], ent->s.origin[2] };
	qboolean result = __real_SV_StepDirection(ent, yaw, dist);
	if (marker_chase_call(ent)) fprintf(stderr, "C_STEP t=%.4f yaw=%.6f dist=%.6f result=%d before=%.6f,%.6f,%.6f after=%.6f,%.6f,%.6f ideal=%.6f\n",
		level.time, yaw, dist, result, before[0], before[1], before[2], ent->s.origin[0], ent->s.origin[1], ent->s.origin[2], ent->ideal_yaw);
	return result;
}
void __wrap_SV_NewChaseDir(edict_t *actor, edict_t *enemy, float dist) {
	if (marker_chase_call(actor)) fprintf(stderr, "C_NEWCHASE_BEGIN t=%.4f dist=%.6f ideal=%.6f goal=%d target=%.6f,%.6f,%.6f\n", level.time, dist, actor->ideal_yaw,
		enemy ? enemy->s.number : -1, enemy ? enemy->s.origin[0] : 0, enemy ? enemy->s.origin[1] : 0, enemy ? enemy->s.origin[2] : 0);
	__real_SV_NewChaseDir(actor, enemy, dist);
	if (marker_chase_call(actor)) fprintf(stderr, "C_NEWCHASE_END t=%.4f ideal=%.6f origin=%.6f,%.6f,%.6f\n", level.time, actor->ideal_yaw, actor->s.origin[0], actor->s.origin[1], actor->s.origin[2]);
}
