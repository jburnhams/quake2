#ifndef Q2_V321_COMPAT_H
#define Q2_V321_COMPAT_H

/* Functions used float arguments before their definitions in the original
 * v3.21 sources. Declare their real signatures instead of relying on the
 * host C compiler's implicit-declaration and promotion behavior. */
qboolean SV_StepDirection(edict_t *ent, float yaw, float dist);
qboolean SV_CloseEnough(edict_t *ent, edict_t *goal, float dist);
qboolean SV_movestep(edict_t *ent, vec3_t move, qboolean relink);
void SV_NewChaseDir(edict_t *actor, edict_t *enemy, float dist);
void M_MoveToGoal(edict_t *ent, float dist);
qboolean M_walkmove(edict_t *ent, float yaw, float dist);
qboolean M_CheckBottom(edict_t *ent);
void trace_replay_killed(edict_t *target);
void trace_replay_soldier_death(edict_t *self);
void trace_replay_stand_callback(edict_t *self);
void trace_replayed_use(edict_t *ent, const char *name);
void trace_nav_targets(void);

#endif
