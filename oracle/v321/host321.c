/*
 * Headless host for unmodified Quake II v3.21 game (GetGameAPI from .id-source/full/game/*.c)
 * + v3.21 qcommon/pmove.c + v3.21 cmodel.c (via world_shim.c).
 *
 * Usage:
 *   q2game321 <bsp_path> <mapname> <ticks> <out.jsonl> [route=<file>] [god=1] [start=x,y,z,yaw] [nomonsters=1] [skill=N] [deathmatch=N]
 *
 * Unlike the 40 Hz rerelease (q2rgame), v3.21 runs the server game loop at 10 Hz (FRAMETIME = 0.1s,
 * 100 ms per ge->RunFrame()), while running ge->ClientThink(player, &cmd) on every client usercmd
 * (supporting 1..25 ms commands such as 125 Hz / 8 ms speedrun inputs).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <math.h>
#include <sys/wait.h>
#include <unistd.h>
#include <ctype.h>

#include "g_local.h"
#include "cm_shim.h"
#include "world_shim.h"

extern void Pmove(pmove_t *pmove);
extern game_export_t *GetGameAPI(game_import_t *import);

/* ---- Game API pointers ---- */
static game_import_t gi_local;
static game_export_t *ge = NULL;
static unsigned int q2_trace_usercmd_sequence = 0;

#define EDICT(n) ((edict_t *)((byte *)ge->edicts + (size_t)(n) * (size_t)ge->edict_size))
#define EDICT_NUM(e) ((int)(((byte *)(e) - (byte *)ge->edicts) / (size_t)ge->edict_size))

/* ---- Tag allocator ---- */
typedef struct tag_block_s {
	int tag;
	struct tag_block_s *prev, *next;
} tag_block_t;

static tag_block_t *tag_head = NULL;

static void *PF_TagMalloc(int size, int tag) {
	tag_block_t *b = (tag_block_t *)calloc(1, sizeof(tag_block_t) + (size_t)size);
	if (!b) { fprintf(stderr, "PF_TagMalloc OOM (%d)\n", size); exit(3); }
	b->tag = tag;
	b->next = tag_head;
	if (tag_head) tag_head->prev = b;
	tag_head = b;
	return (void *)(b + 1);
}

static void PF_TagFree(void *block) {
	if (!block) return;
	tag_block_t *b = ((tag_block_t *)block) - 1;
	if (b->prev) b->prev->next = b->next;
	else tag_head = b->next;
	if (b->next) b->next->prev = b->prev;
	free(b);
}

static void PF_FreeTags(int tag) {
	tag_block_t *b = tag_head;
	while (b) {
		tag_block_t *next = b->next;
		if (b->tag == tag) {
			if (b->prev) b->prev->next = b->next;
			else tag_head = b->next;
			if (b->next) b->next->prev = b->prev;
			free(b);
		}
		b = next;
	}
}

/* ---- Cvars ---- */
#define MAX_CVARS 128
static cvar_t cvars[MAX_CVARS];
static int num_cvars = 0;

static cvar_t *PF_cvar(char *var_name, char *value, int flags) {
	for (int i = 0; i < num_cvars; i++) {
		if (!strcmp(cvars[i].name, var_name)) return &cvars[i];
	}
	if (num_cvars >= MAX_CVARS) { fprintf(stderr, "MAX_CVARS exceeded\n"); exit(3); }
	cvar_t *c = &cvars[num_cvars++];
	memset(c, 0, sizeof(*c));
	c->name = strdup(var_name);
	c->string = strdup(value ? value : "");
	c->value = value ? (float)atof(value) : 0.0f;
	c->flags = flags;
	return c;
}

static cvar_t *PF_cvar_set(char *var_name, char *value) {
	cvar_t *c = PF_cvar(var_name, value, 0);
	free(c->string);
	c->string = strdup(value ? value : "");
	c->value = value ? (float)atof(value) : 0.0f;
	c->modified = true;
	return c;
}

/* ---- Configstrings & precache tables ---- */
static char configstrings[MAX_CONFIGSTRINGS][MAX_QPATH];

static void PF_configstring(int index, char *val) {
	if (index < 0 || index >= MAX_CONFIGSTRINGS) return;
	strncpy(configstrings[index], val ? val : "", MAX_QPATH - 1);
	configstrings[index][MAX_QPATH - 1] = '\0';
}

static int find_index(const char *name, int start, int max) {
	if (!name || !name[0]) return 0;
	for (int i = 1; i < max; i++) {
		if (!configstrings[start + i][0]) {
			strncpy(configstrings[start + i], name, MAX_QPATH - 1);
			configstrings[start + i][MAX_QPATH - 1] = '\0';
			return i;
		}
		if (!strcmp(configstrings[start + i], name)) return i;
	}
	return 0;
}

static int PF_modelindex(char *name) { return find_index(name, CS_MODELS, MAX_MODELS); }
static int PF_soundindex(char *name) { return find_index(name, CS_SOUNDS, MAX_SOUNDS); }
static int PF_imageindex(char *name) { return find_index(name, CS_IMAGES, MAX_IMAGES); }

/* ---- Inline models & world entity table ---- */
#define MAX_INLINE_MODELS 256
typedef struct {
	vec3_t mins, maxs;
	int headnode;
} inline_model_t;

static inline_model_t inline_models[MAX_INLINE_MODELS];
static int num_inline_models = 0;

static qboolean linked_flag[MAX_EDICTS];
static int linked_areatype[MAX_EDICTS];

static void PF_linkentity(edict_t *ent);

static void PF_setmodel(edict_t *ent, char *name) {
	if (!name) return;
	ent->s.modelindex = PF_modelindex(name);
	if (name[0] == '*') {
		int idx = atoi(name + 1);
		if (idx > 0 && idx < num_inline_models) {
			VectorCopy(inline_models[idx].mins, ent->mins);
			VectorCopy(inline_models[idx].maxs, ent->maxs);
			PF_linkentity(ent);
		}
	}
}

static void PF_unlinkentity(edict_t *ent) {
	int n = EDICT_NUM(ent);
	if (n >= 0 && n < MAX_EDICTS) {
		linked_flag[n] = false;
		linked_areatype[n] = 0;
	}
	ent->area.prev = ent->area.next = NULL;
}

static void PF_linkentity(edict_t *ent) {
	int n = EDICT_NUM(ent);
	if (n < 0 || n >= MAX_EDICTS) return;
	if (ent == EDICT(0)) return;

	VectorSubtract(ent->maxs, ent->mins, ent->size);

	if (ent->solid == SOLID_BSP && (ent->s.angles[0] || ent->s.angles[1] || ent->s.angles[2])) {
		float max = 0;
		for (int i = 0; i < 3; i++) {
			float v = fabsf(ent->mins[i]);
			if (v > max) max = v;
			v = fabsf(ent->maxs[i]);
			if (v > max) max = v;
		}
		for (int i = 0; i < 3; i++) {
			ent->absmin[i] = ent->s.origin[i] - max;
			ent->absmax[i] = ent->s.origin[i] + max;
		}
	} else {
		VectorAdd(ent->s.origin, ent->mins, ent->absmin);
		VectorAdd(ent->s.origin, ent->maxs, ent->absmax);
	}

	ent->absmin[0] -= 1; ent->absmin[1] -= 1; ent->absmin[2] -= 1;
	ent->absmax[0] += 1; ent->absmax[1] += 1; ent->absmax[2] += 1;

	ent->num_clusters = 0;
	ent->areanum = 0;
	ent->areanum2 = 0;

	int leafs[128], topnode = 0;
	int num_leafs = ws_box_leafnums(ent->absmin, ent->absmax, leafs, 128, &topnode);
	for (int i = 0; i < num_leafs; i++) {
		int area = ws_leaf_area(leafs[i]);
		if (area) {
			if (ent->areanum && ent->areanum != area) ent->areanum2 = area;
			else ent->areanum = area;
		}
	}
	if (num_leafs >= 128) {
		ent->num_clusters = -1;
		ent->headnode = topnode;
	} else {
		ent->num_clusters = 0;
		for (int i = 0; i < num_leafs; i++) {
			int cluster = ws_leaf_cluster(leafs[i]);
			if (cluster == -1) continue;
			int j;
			for (j = 0; j < ent->num_clusters; j++) {
				if (ent->clusternums[j] == cluster) break;
			}
			if (j == ent->num_clusters) {
				if (ent->num_clusters == MAX_ENT_CLUSTERS) {
					ent->num_clusters = -1;
					ent->headnode = topnode;
					break;
				}
				ent->clusternums[ent->num_clusters++] = cluster;
			}
		}
	}

	if (!ent->linkcount) {
		VectorCopy(ent->s.origin, ent->s.old_origin);
	}
	ent->linkcount++;

	if (ent->solid == SOLID_NOT) {
		linked_flag[n] = false;
		linked_areatype[n] = 0;
		return;
	}
	linked_flag[n] = true;
	linked_areatype[n] = (ent->solid == SOLID_TRIGGER) ? AREA_TRIGGERS : AREA_SOLID;
	ent->area.prev = (link_t *)1; /* non-NULL sentinel for linked check */
}

static int PF_BoxEdicts(vec3_t mins, vec3_t maxs, edict_t **list, int maxcount, int areatype) {
	int count = 0;
	for (int i = 1; i < ge->num_edicts && count < maxcount; i++) {
		if (!linked_flag[i] || linked_areatype[i] != areatype) continue;
		edict_t *e = EDICT(i);
		if (!e->inuse || e->solid == SOLID_NOT) continue; /* SV_AreaEdicts_r: deactivated */
		if (e->absmin[0] > maxs[0] || e->absmin[1] > maxs[1] || e->absmin[2] > maxs[2] ||
		    e->absmax[0] < mins[0] || e->absmax[1] < mins[1] || e->absmax[2] < mins[2])
			continue;
		list[count++] = e;
	}
	return count;
}

static int headnode_for_entity(edict_t *ent) {
	if (ent->solid == SOLID_BSP) {
		const char *m = configstrings[CS_MODELS + ent->s.modelindex];
		if (m[0] == '*') {
			int idx = atoi(m + 1);
			if (idx > 0 && idx < num_inline_models) return inline_models[idx].headnode;
		}
	}
	/* 3.21 SV_HullForEntity: CM_HeadnodeForBox, whose box is always CONTENTS_MONSTER (the rerelease uses CONTENTS_SOLID for non-monsters) */
	return ws_headnode_for_box(ent->mins, ent->maxs, CONTENTS_MONSTER);
}

static trace_t shim_to_trace(const shim_trace_t *st, edict_t *ent) {
	static csurface_t surfs[256];
	static int surf_idx = 0;
	csurface_t *s = &surfs[(surf_idx++) & 255];
	memset(s, 0, sizeof(*s));
	s->flags = st->surfaceFlags;
	s->value = st->surfaceValue;

	trace_t tr;
	memset(&tr, 0, sizeof(tr));
	tr.allsolid = st->allsolid ? true : false;
	tr.startsolid = st->startsolid ? true : false;
	tr.fraction = st->fraction;
	VectorCopy(st->endpos, tr.endpos);
	VectorCopy(st->normal, tr.plane.normal);
	tr.plane.dist = st->dist;
	tr.plane.type = (byte)st->type;
	tr.plane.signbits = (byte)st->signbits;
	tr.surface = s;
	tr.contents = st->contents;
	tr.ent = ent;
	return tr;
}

static trace_t PF_trace(vec3_t start, vec3_t mins, vec3_t maxs, vec3_t end, edict_t *passedict, int contentmask) {
	vec3_t zero = {0, 0, 0};
	if (!mins) mins = zero;
	if (!maxs) maxs = zero;

	shim_trace_t st;
	ws_trace(start, end, mins, maxs, 0, contentmask, NULL, NULL, &st);
	trace_t clip = shim_to_trace(&st, EDICT(0));
	if (clip.fraction == 0.0f) {
		return clip;
	}

	vec3_t boxmins, boxmaxs;
	for (int i = 0; i < 3; i++) {
		if (end[i] > start[i]) {
			boxmins[i] = start[i] + mins[i] - 1;
			boxmaxs[i] = end[i] + maxs[i] + 1;
		} else {
			boxmins[i] = end[i] + mins[i] - 1;
			boxmaxs[i] = start[i] + maxs[i] + 1;
		}
	}

	edict_t *touchlist[MAX_EDICTS];
	int num = PF_BoxEdicts(boxmins, boxmaxs, touchlist, MAX_EDICTS, AREA_SOLID);
	for (int i = 0; i < num; i++) {
		edict_t *touch = touchlist[i];
		if (touch->solid == SOLID_NOT) continue;
		if (touch == passedict) continue;
		if (clip.allsolid) return clip;
		if (passedict) {
			if (touch->owner == passedict) continue;
			if (passedict->owner == touch) continue;
		}
		if (getenv("Q2GAME321_TRACE_STEP") && touch->s.number == 453 && level.time >= 3.1f && level.time <= 3.3f) {
			fprintf(stderr, "STEP_ENTITY id=453 svflags=%d solid=%d dead=%d frame=%d origin=%.4f,%.4f,%.4f mins=%.4f,%.4f,%.4f maxs=%.4f,%.4f,%.4f mask=%x skip_dead=%d\n",
				touch->svflags, touch->solid, touch->deadflag, touch->s.frame,
				touch->s.origin[0], touch->s.origin[1], touch->s.origin[2], touch->mins[0], touch->mins[1], touch->mins[2],
				touch->maxs[0], touch->maxs[1], touch->maxs[2], contentmask,
				(!(contentmask & CONTENTS_DEADMONSTER) && (touch->svflags & SVF_DEADMONSTER)) ? 1 : 0);
		}
		if (!(contentmask & CONTENTS_DEADMONSTER) && (touch->svflags & SVF_DEADMONSTER)) continue;

		int headnode = headnode_for_entity(touch);
		const float *angles = (touch->solid == SOLID_BSP) ? touch->s.angles : zero;
		shim_trace_t est;
		ws_trace(start, end, mins, maxs, headnode, contentmask, touch->s.origin, angles, &est);
		if (est.allsolid || est.startsolid || est.fraction < clip.fraction) {
			qboolean had_startsolid = clip.startsolid;
			clip = shim_to_trace(&est, touch);
			if (had_startsolid) clip.startsolid = true;
		}
	}
	if (getenv("Q2GAME321_TRACE_VISIBLE") && passedict && (passedict->s.number == 453 || passedict->s.number == 499) && contentmask == MASK_OPAQUE && mins[0] == 0.0f && mins[1] == 0.0f && mins[2] == 0.0f && maxs[0] == 0.0f && maxs[1] == 0.0f && maxs[2] == 0.0f) {
		fprintf(stderr, "C_TRACE_VISIBLE t=%.4f ent=%d start=%.6f,%.6f,%.6f end=%.6f,%.6f,%.6f fraction=%.6f hit=%ld goal=%d\n",
			level.time, passedict->s.number, start[0], start[1], start[2], end[0], end[1], end[2], clip.fraction,
			clip.ent ? (long)(clip.ent - g_edicts) : -2L, passedict->goalentity ? passedict->goalentity->s.number : 0);
	}
	if (getenv("Q2GAME321_TRACE_MONSTERS") && passedict && passedict->s.number == 499 && level.time >= 1.1 && level.time <= 1.5) {
		fprintf(stderr, "C_MONSTEP t=%.4f start=%.6f,%.6f,%.6f end=%.6f,%.6f,%.6f hull=%.3f,%.3f,%.3f/%.3f,%.3f,%.3f mask=%d frac=%.9f endpos=%.6f,%.6f,%.6f normalz=%.6f hit=%d all=%d begins=%d\n",
			level.time, start[0], start[1], start[2], end[0], end[1], end[2], mins[0], mins[1], mins[2], maxs[0], maxs[1], maxs[2], contentmask, clip.fraction,
			clip.endpos[0], clip.endpos[1], clip.endpos[2], clip.plane.normal[2], clip.ent ? clip.ent->s.number : -2, clip.allsolid, clip.startsolid);
	}
	if (getenv("Q2GAME321_TRACE_CORRIDOR") && clip.fraction < 1.0f && level.time >= 7.0f && level.time < 9.2f && start[0] > 100.0f && start[0] <= 200.0f && start[1] > -365.0f && start[1] < 0.0f && start[2] < 110.0f) {
		fprintf(stderr, "CORRIDOR t=%g start=%g,%g,%g -> %g,%g,%g fraction=%g ent=%s model=%s\n",
			level.time, start[0], start[1], start[2], end[0], end[1], end[2],
			clip.fraction, clip.ent ? clip.ent->classname : "none", clip.ent && clip.ent->model ? clip.ent->model : "none");
	}
	if (getenv("Q2GAME321_TRACE_CONTACT") && passedict && passedict->client && level.time >= 5.9f && level.time <= 6.5f && start[0] < -1320 && start[0] > -1390 && start[1] > 1510 && start[1] < 1620) {
		fprintf(stderr, "PTRACE t=%.4f frac=%.6f from=%.3f,%.3f,%.3f to=%.3f,%.3f,%.3f ent=%s model=%s normal=%.4f,%.4f,%.4f dist=%.4f endpos=%.3f,%.3f,%.3f\n",
			level.time, clip.fraction, start[0], start[1], start[2], end[0], end[1], end[2],
			clip.ent ? clip.ent->classname : "none", clip.ent && clip.ent->model ? clip.ent->model : "", clip.plane.normal[0], clip.plane.normal[1], clip.plane.normal[2], clip.plane.dist,
			clip.endpos[0], clip.endpos[1], clip.endpos[2]);
	}
	if (getenv("Q2GAME321_TRACE_BULLETS") && fabsf(start[0]-112.310196f) < .01f && fabsf(start[1]+410.087097f) < .01f) fprintf(stderr,
		"C_SHOT_TRACE start=%.6f,%.6f,%.6f end=%.6f,%.6f,%.6f mask=%x fraction=%.8f out=%.6f,%.6f,%.6f ent=%ld entpos=%.6f,%.6f,%.6f entminz=%.4f entmaxz=%.4f\n",
		start[0], start[1], start[2], end[0], end[1], end[2], contentmask, clip.fraction,
		clip.endpos[0], clip.endpos[1], clip.endpos[2], clip.ent ? (long)(clip.ent-g_edicts) : 0L,
		clip.ent ? clip.ent->s.origin[0] : 0.0f, clip.ent ? clip.ent->s.origin[1] : 0.0f, clip.ent ? clip.ent->s.origin[2] : 0.0f,
		clip.ent ? clip.ent->mins[2] : 0.0f, clip.ent ? clip.ent->maxs[2] : 0.0f);
	if (getenv("Q2GAME321_TRACE_STEP") && passedict && passedict->client && level.time >= 2.7f && level.time <= 3.3f && start[0] >= 230.0f && start[0] <= 320.0f && start[1] >= -1160.0f && start[1] <= -1090.0f && start[2] >= -110.0f && start[2] <= -10.0f) {
		fprintf(stderr, "STEP_TRACE start=%.6f,%.6f,%.6f end=%.6f,%.6f,%.6f mask=%x fraction=%.9f endpos=%.6f,%.6f,%.6f normal=%.6f,%.6f,%.6f ent=%ld all=%d start_solid=%d\n",
			start[0], start[1], start[2], end[0], end[1], end[2], contentmask, clip.fraction,
			clip.endpos[0], clip.endpos[1], clip.endpos[2], clip.plane.normal[0], clip.plane.normal[1], clip.plane.normal[2],
			clip.ent ? (long)EDICT_NUM(clip.ent) : -1L, clip.allsolid, clip.startsolid);
	}
	if (getenv("Q2GAME321_TRACE_CORRIDOR") && clip.fraction < 1.0f && clip.fraction > 0.0f && clip.ent && clip.ent->model && strcmp(clip.ent->model, "*135") == 0) {
		fprintf(stderr, "C_DOOR_INFO t=%g entity=%d class=%s origin=%g,%g,%g angles=%g,%g,%g targetname=%s target=%s pathtarget=%s state=%d nextthink=%g\n",
			level.time, clip.ent->s.number, clip.ent->classname,
			clip.ent->s.origin[0], clip.ent->s.origin[1], clip.ent->s.origin[2],
			clip.ent->s.angles[0], clip.ent->s.angles[1], clip.ent->s.angles[2],
			clip.ent->targetname ? clip.ent->targetname : "", clip.ent->target ? clip.ent->target : "", clip.ent->pathtarget ? clip.ent->pathtarget : "", clip.ent->moveinfo.state, clip.ent->nextthink);
	}
	return clip;
}

static int PF_pointcontents(vec3_t p) {
	vec3_t zero = {0, 0, 0};
	int contents = ws_point_contents(p, 0, NULL, NULL);
	edict_t *touch[MAX_EDICTS];
	int num = PF_BoxEdicts(p, p, touch, MAX_EDICTS, AREA_SOLID);
	for (int i = 0; i < num; i++) {
		edict_t *hit = touch[i];
		int headnode = headnode_for_entity(hit);
		const float *angles = (hit->solid == SOLID_BSP) ? hit->s.angles : zero;
		contents |= ws_point_contents(p, headnode, hit->s.origin, angles);
	}
	return contents;
}

static qboolean PF_inPVS(vec3_t p1, vec3_t p2) { return ws_in_pvs(p1, p2, 1) ? true : false; }
static qboolean PF_inPHS(vec3_t p1, vec3_t p2) { return ws_in_phs(p1, p2, 1) ? true : false; }
static void PF_SetAreaPortalState(int portalnum, qboolean open) { ws_set_area_portal(portalnum, open ? 1 : 0); }
static qboolean PF_AreasConnected(int area1, int area2) { return ws_areas_connected(area1, area2) ? true : false; }

/* ---- Network message capture (TE_* temp entities) ---- */
#define MAX_FRAME_TE 64
typedef struct {
	int type;
	float pos[3];
	float from[3];
	float angles[3];
} te_event_t;

static te_event_t frame_te[MAX_FRAME_TE];
static te_event_t frame_flashes[MAX_FRAME_TE];
static int num_frame_te = 0;
static int num_frame_flashes = 0;

static int msg_stage = 0;
static int msg_svc = -1;
static int msg_te_type = -1;
static float msg_te_pos[3];
static qboolean msg_has_pos = false;

static void msg_reset(void) {
	msg_stage = 0;
	msg_svc = -1;
	msg_te_type = -1;
	msg_has_pos = false;
	msg_te_pos[0] = msg_te_pos[1] = msg_te_pos[2] = 0;
}

static void PF_WriteByte(int c) {
	if (msg_stage == 0) { msg_svc = c; msg_stage = 1; }
	else if (msg_stage == 1 && msg_svc == svc_temp_entity) { msg_te_type = c; msg_stage = 2; }
}
static void PF_WriteChar(int c) { (void)c; }
static void PF_WriteShort(int c) { (void)c; }
static void PF_WriteLong(int c) { (void)c; }
static void PF_WriteFloat(float f) { (void)f; }
static void PF_WriteString(char *s) { (void)s; }
static void PF_WritePosition(vec3_t pos) {
	if (msg_svc == svc_temp_entity && !msg_has_pos && pos) {
		VectorCopy(pos, msg_te_pos);
		msg_has_pos = true;
	}
}
static void PF_WriteDir(vec3_t pos) { (void)pos; }
static void PF_WriteAngle(float f) { (void)f; }

static void PF_multicast(vec3_t origin, multicast_t to) {
	(void)origin; (void)to;
	if (msg_svc == svc_temp_entity && msg_te_type >= 0 && num_frame_te < MAX_FRAME_TE) {
		frame_te[num_frame_te].type = msg_te_type;
		VectorCopy(msg_te_pos, frame_te[num_frame_te].pos);
		num_frame_te++;
	}
	if ((msg_svc == svc_muzzleflash || msg_svc == svc_muzzleflash2) && num_frame_flashes < MAX_FRAME_TE) {
		frame_flashes[num_frame_flashes].type = msg_svc;
		VectorCopy(origin, frame_flashes[num_frame_flashes].pos);
		if (level.current_entity) {
			VectorCopy(level.current_entity->s.origin, frame_flashes[num_frame_flashes].from);
			VectorCopy(level.current_entity->s.angles, frame_flashes[num_frame_flashes].angles);
		}
		num_frame_flashes++;
	}
	msg_reset();
}
static void PF_unicast(edict_t *ent, qboolean reliable) { (void)ent; (void)reliable; msg_reset(); }

/* ---- Prints, sounds, commands ---- */
static void PF_bprintf(int level, char *fmt, ...) { (void)level; (void)fmt; }
static void PF_dprintf(char *fmt, ...) { (void)fmt; }
static void PF_cprintf(edict_t *ent, int level, char *fmt, ...) { (void)ent; (void)level; (void)fmt; }
static void PF_centerprintf(edict_t *ent, char *fmt, ...) { (void)ent; (void)fmt; }
static void PF_sound(edict_t *ent, int channel, int soundindex, float volume, float attenuation, float timeofs) {
	(void)ent; (void)channel; (void)soundindex; (void)volume; (void)attenuation; (void)timeofs;
}
static void PF_positioned_sound(vec3_t origin, edict_t *ent, int channel, int soundindex, float volume, float attenuation, float timeofs) {
	(void)origin; (void)ent; (void)channel; (void)soundindex; (void)volume; (void)attenuation; (void)timeofs;
}
static void PF_error(char *fmt, ...) {
	va_list ap; va_start(ap, fmt);
	fprintf(stderr, "PF_error: "); vfprintf(stderr, fmt, ap); fputc('\n', stderr);
	va_end(ap); exit(2);
}
static void PF_DebugGraph(float value, int color) { (void)value; (void)color; }

static qboolean level_exited = false;
static void PF_AddCommandString(char *text) {
	if (text && (strstr(text, "gamemap") || strstr(text, "map "))) level_exited = true;
}

static char cmd_tokens[16][128];
static char cmd_args_buf[512];
static int cmd_argc_val = 0;

static void tokenize(const char *line) {
	cmd_argc_val = 0;
	cmd_args_buf[0] = '\0';
	const char *p = line;
	while (*p && cmd_argc_val < 16) {
		while (*p && isspace((unsigned char)*p)) p++;
		if (!*p) break;
		if (cmd_argc_val == 1) {
			strncpy(cmd_args_buf, p, sizeof(cmd_args_buf) - 1);
			cmd_args_buf[sizeof(cmd_args_buf) - 1] = '\0';
		}
		int len = 0;
		if (*p == '"') {
			p++;
			while (*p && *p != '"' && len < 127) cmd_tokens[cmd_argc_val][len++] = *p++;
			if (*p == '"') p++;
		} else {
			while (*p && !isspace((unsigned char)*p) && len < 127) cmd_tokens[cmd_argc_val][len++] = *p++;
		}
		cmd_tokens[cmd_argc_val][len] = '\0';
		cmd_argc_val++;
	}
}

static int PF_argc(void) { return cmd_argc_val; }
static char *PF_argv(int n) { return (n >= 0 && n < cmd_argc_val) ? cmd_tokens[n] : ""; }
static char *PF_args(void) { return cmd_args_buf; }

/* ---- Route file reader ---- */
#define MAX_ROUTE_LINES 32768
#define MAX_EXTRA_CMD 2048
typedef struct {
	usercmd_t cmd;
	char extra_cmd[MAX_EXTRA_CMD];
} route_entry_t;

static route_entry_t *route_entries = NULL;
static int num_route_entries = 0;

static void load_route(const char *path) {
	FILE *f = fopen(path, "r");
	if (getenv("Q2GAME321_DEBUG_EDICT")) fprintf(stderr, "ROUTE_PATH=%s\n", path);
	if (!f) { fprintf(stderr, "Cannot open route %s\n", path); exit(2); }
	route_entries = (route_entry_t *)calloc(MAX_ROUTE_LINES, sizeof(route_entry_t));
	char line[MAX_EXTRA_CMD];
	while (fgets(line, sizeof(line), f) && num_route_entries < MAX_ROUTE_LINES) {
		char *p = line;
		while (*p && isspace((unsigned char)*p)) p++;
		if (!*p || *p == '#') continue;
		char *bar = strchr(p, '|');
		char extra[MAX_EXTRA_CMD] = "";
		if (bar) {
			*bar = '\0';
			char *ep = bar + 1;
			while (*ep && isspace((unsigned char)*ep)) ep++;
			char *end = ep + strlen(ep);
			while (end > ep && isspace((unsigned char)end[-1])) *--end = '\0';
			strncpy(extra, ep, sizeof(extra) - 1);
		}
		int msec = 0, buttons = 0, fwd = 0, side = 0, up = 0, lightlevel = 0;
		float pitch = 0, yaw = 0, roll = 0;
		if (sscanf(p, "%d %d %f %f %f %d %d %d %d", &msec, &buttons, &pitch, &yaw, &roll, &fwd, &side, &up, &lightlevel) < 8 || lightlevel < 0 || lightlevel > 255) {
			fprintf(stderr, "Invalid route line in %s: %s\n", path, p);
			fclose(f);
			exit(2);
		}
		route_entry_t *e = &route_entries[num_route_entries++];
		memset(&e->cmd, 0, sizeof(e->cmd));
		e->cmd.msec = (byte)msec;
		e->cmd.buttons = (byte)buttons;
		e->cmd.angles[0] = (short)ANGLE2SHORT(pitch);
		e->cmd.angles[1] = (short)ANGLE2SHORT(yaw);
		e->cmd.angles[2] = (short)ANGLE2SHORT(roll);
		e->cmd.forwardmove = (short)fwd;
		e->cmd.sidemove = (short)side;
		e->cmd.upmove = (short)up;
		e->cmd.lightlevel = (byte)lightlevel;
		strncpy(e->extra_cmd, extra, sizeof(e->extra_cmd) - 1);
	}
	fclose(f);
}

static void dump_frame(FILE *out, int frame_idx, double time_s, edict_t *player) {
	fprintf(out,
		"{\"frame\":%d,\"time\":%.3f,\"native_time\":%.4f,\"player\":{"
		"\"origin\":[%.4f,%.4f,%.4f],"
		"\"velocity\":[%.4f,%.4f,%.4f],"
		"\"angles\":[%.4f,%.4f,%.4f],"
		"\"health\":%d,"
		"\"ammo\":%d,\"armor\":%d,"
		"\"pm_flags\":%d,\"pm_time\":%d,"
		"\"waterlevel\":%d,\"ground\":%d,"
		"\"gunindex\":%d,\"gunmodel\":\"%s\"},\"movers\":[",
		frame_idx, time_s, level.time,
		player->s.origin[0], player->s.origin[1], player->s.origin[2],
		player->velocity[0], player->velocity[1], player->velocity[2],
		player->client->ps.viewangles[0], player->client->ps.viewangles[1], player->client->ps.viewangles[2],
		player->health,
		player->client->ps.stats[STAT_AMMO], player->client->ps.stats[STAT_ARMOR],
		player->client->ps.pmove.pm_flags, player->client->ps.pmove.pm_time,
		player->waterlevel, player->groundentity ? 1 : 0,
		player->client->ps.gunindex, configstrings[CS_MODELS + player->client->ps.gunindex]);

	int first_mover = 1;
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || !e->s.modelindex) continue;
		const char *m = configstrings[CS_MODELS + e->s.modelindex];
		if (m[0] != '*') continue;
		if (fabsf(e->s.origin[0]) < 0.01f && fabsf(e->s.origin[1]) < 0.01f && fabsf(e->s.origin[2]) < 0.01f) continue;
		if (!first_mover) fputc(',', out);
		first_mover = 0;
		fprintf(out, "{\"model\":\"%s\",\"origin\":[%.2f,%.2f,%.2f],\"angles\":[%.4f,%.4f,%.4f]}", m,
			e->s.origin[0], e->s.origin[1], e->s.origin[2], e->s.angles[0], e->s.angles[1], e->s.angles[2]);
	}
	/* the box-solid entities (barrels, items, monsters): what the player collides with besides brushes */
	fprintf(out, "],\"boxes\":[");
	int first_box = 1;
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || e == player || e->solid != SOLID_BBOX) continue;
		if (!first_box) fputc(',', out);
		first_box = 0;
		fprintf(out, "{\"classname\":\"%s\",\"origin\":[%.3f,%.3f,%.3f],\"angles\":[%.4f,%.4f,%.4f],\"frame\":%d,\"skin\":%d,\"owner\":%d,\"index\":%d,\"health\":%d,\"mins\":[%.1f,%.1f,%.1f],\"maxs\":[%.1f,%.1f,%.1f]",
			e->classname ? e->classname : "", e->s.origin[0], e->s.origin[1], e->s.origin[2], e->s.angles[0], e->s.angles[1], e->s.angles[2],
			e->s.frame, e->s.skinnum, e->owner ? EDICT_NUM(e->owner) : 0, i, e->health, e->mins[0], e->mins[1], e->mins[2], e->maxs[0], e->maxs[1], e->maxs[2]);
		if (e->classname && !strncmp(e->classname, "monster_", 8)) {
			fprintf(out, ",\"monster_state\":{\"flags\":%d,\"ideal\":%.4f,\"attack\":%d,\"ground\":%d,\"move\":%d,\"pause\":%.4f}",
				e->monsterinfo.aiflags, e->ideal_yaw, e->monsterinfo.attack_state, e->groundentity ? 1 : 0,
				e->monsterinfo.currentmove ? e->monsterinfo.currentmove->firstframe : -1, e->monsterinfo.pausetime);
		}
		fputc('}', out);
		const char *debug_edict = getenv("Q2GAME321_DEBUG_EDICT");
		if (debug_edict && i == atoi(debug_edict)) {
			fprintf(stderr, "AI frame=%d ent=%d origin=%.4f,%.4f,%.4f yaw=%.4f anim=%d skin=%d hp=%d next=%d move=%d..%d ai=%d pause=%.5f attack=%.5f pain=%.5f\n",
				frame_idx, i, e->s.origin[0], e->s.origin[1], e->s.origin[2], e->s.angles[1], e->s.frame, e->s.skinnum, e->health,
				e->monsterinfo.nextframe, e->monsterinfo.currentmove ? e->monsterinfo.currentmove->firstframe : -1,
				e->monsterinfo.currentmove ? e->monsterinfo.currentmove->lastframe : -1,
				e->monsterinfo.aiflags, e->monsterinfo.pausetime, e->monsterinfo.attack_finished, e->pain_debounce_time);
			fprintf(stderr, "AI_STATE frame=%d t=%.4f ideal=%.4f enemy=%d(%s) goal=%d goalpos=%.4f,%.4f,%.4f attackstate=%d\n",
				frame_idx, level.time, e->ideal_yaw, e->enemy ? EDICT_NUM(e->enemy) : 0, e->enemy && e->enemy->classname ? e->enemy->classname : "none", e->goalentity ? EDICT_NUM(e->goalentity) : 0,
				e->goalentity ? e->goalentity->s.origin[0] : 0, e->goalentity ? e->goalentity->s.origin[1] : 0, e->goalentity ? e->goalentity->s.origin[2] : 0,
				e->monsterinfo.attack_state);
			if (getenv("Q2GAME321_TRACE_SOUND")) {
				const edict_t *noise = level.sound_entity;
				const edict_t *noise2 = level.sound2_entity;
				fprintf(stderr, "AI_TRIGGERS frame=%d sight=%d/%s sound=%d/%s owner=%d/%s sound2=%d/%s flags=%x pause=%.4f\n",
					frame_idx, level.sight_entity_framenum, level.sight_entity ? level.sight_entity->classname : "none",
					level.sound_entity_framenum, noise ? noise->classname : "none",
					noise && noise->owner ? EDICT_NUM(noise->owner) : 0,
					noise && noise->owner ? noise->owner->classname : "none",
					level.sound2_entity_framenum, noise2 ? noise2->classname : "none",
					e->monsterinfo.aiflags, e->monsterinfo.pausetime);
			}
		}
	}
	fprintf(out, "],\"te\":[");
	for (int i = 0; i < num_frame_te; i++) {
		if (i > 0) fputc(',', out);
		fprintf(out, "{\"type\":%d,\"pos\":[%.2f,%.2f,%.2f]}",
			frame_te[i].type, frame_te[i].pos[0], frame_te[i].pos[1], frame_te[i].pos[2]);
	}
	fprintf(out, "],\"flashes\":[");
	for (int i = 0; i < num_frame_flashes; i++) {
		if (i > 0) fputc(',', out);
		fprintf(out, "{\"svc\":%d,\"pos\":[%.4f,%.4f,%.4f],\"from\":[%.4f,%.4f,%.4f],\"angles\":[%.4f,%.4f,%.4f]}",
			frame_flashes[i].type,
			frame_flashes[i].pos[0], frame_flashes[i].pos[1], frame_flashes[i].pos[2],
			frame_flashes[i].from[0], frame_flashes[i].from[1], frame_flashes[i].from[2],
			frame_flashes[i].angles[0], frame_flashes[i].angles[1], frame_flashes[i].angles[2]);
	}
	fprintf(out, "]}\n");
	num_frame_te = 0;
	num_frame_flashes = 0;
}

/* Replay-only initialization commands. These never occur in an original usercmd stream;
 * they restore mid-campaign state captured from frame 0 of a q2dq2 demo. */
void door_hit_top(edict_t *self);
void door_hit_bottom(edict_t *self);
static qboolean exec_replay_state_cmd(edict_t *player, const char *cmd) {
	const qboolean trace_restore = getenv("Q2GAME321_TRACE_RESTORE") != NULL;
	if (trace_restore) fprintf(stderr, "RESTORE t=%.3f %s\n", level.time, cmd);
	char model[64], name[64], armor_type[32];
	float x, y, z;
	int count, eid, flags;
	if (sscanf(cmd, "@brush %63s %f %f %f", model, &x, &y, &z) == 4) {
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			if (!strcmp(model, "*55") && trace_restore)
				fprintf(stderr,"BRUSH_BEFORE state=%d pos=%f,%f,%f start=%f,%f,%f end=%f,%f,%f\n", e->moveinfo.state,e->s.origin[0],e->s.origin[1],e->s.origin[2],e->moveinfo.start_origin[0],e->moveinfo.start_origin[1],e->moveinfo.start_origin[2],e->moveinfo.end_origin[0],e->moveinfo.end_origin[1],e->moveinfo.end_origin[2]);
			e->s.origin[0] = e->s.old_origin[0] = x;
			e->s.origin[1] = e->s.old_origin[1] = y;
			e->s.origin[2] = e->s.old_origin[2] = z;
			if (!e->moveinfo.state || e->moveinfo.state == 1) {
				/* Preserve in-progress states; infer only exact start/end positions. */
				qboolean rotating = e->classname && !strcmp(e->classname, "func_door_rotating");
				if (!rotating) {
					if (!memcmp(e->s.origin, e->moveinfo.end_origin, sizeof(vec3_t))) e->moveinfo.state = 0;
					else if (!memcmp(e->s.origin, e->moveinfo.start_origin, sizeof(vec3_t))) e->moveinfo.state = 1;
				}
			}
			if (!strcmp(model, "*55") && trace_restore)
				fprintf(stderr,"BRUSH_AFTER state=%d pos=%f,%f,%f end=%f,%f,%f\n",e->moveinfo.state,e->s.origin[0],e->s.origin[1],e->s.origin[2],e->moveinfo.end_origin[0],e->moveinfo.end_origin[1],e->moveinfo.end_origin[2]);
			PF_linkentity(e);
			if (e->target) {
				for (int j = 1; j < ge->num_edicts; j++) {
					edict_t *portal = EDICT(j);
					if (portal->inuse && portal->classname && !strcmp(portal->classname, "func_areaportal") &&
						portal->targetname && !strcmp(portal->targetname, e->target)) {
						gi_local.SetAreaPortalState(portal->style, true);
					}
				}
			}
		}
		return true;
	}
	if (sscanf(cmd, "@angles %63s %f %f %f", model, &x, &y, &z) == 4) {
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			e->s.angles[0] = x; e->s.angles[1] = y; e->s.angles[2] = z;
			float end_diff = fabs(x - e->moveinfo.end_angles[0]) + fabs(y - e->moveinfo.end_angles[1]) + fabs(z - e->moveinfo.end_angles[2]);
			float start_diff = fabs(x - e->moveinfo.start_angles[0]) + fabs(y - e->moveinfo.start_angles[1]) + fabs(z - e->moveinfo.start_angles[2]);
			if (end_diff < 0.01f && start_diff >= 0.01f) e->moveinfo.state = 0;
			else if (start_diff < 0.01f && end_diff >= 0.01f) e->moveinfo.state = 1;
			PF_linkentity(e);
		}
		return true;
	}
	if (sscanf(cmd, "@velocity %63s %f %f %f", model, &x, &y, &z) == 4) {
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			vec3_t delta;
			VectorSubtract(e->moveinfo.end_origin, e->s.origin, delta);
			float dot = delta[0] * x + delta[1] * y + delta[2] * z;
			e->moveinfo.state = dot >= 0 ? 2 : 3; /* STATE_UP / STATE_DOWN */
			edict_t *previous = level.current_entity;
			level.current_entity = e;
			Move_Calc(e, dot >= 0 ? e->moveinfo.end_origin : e->moveinfo.start_origin,
				dot >= 0 ? door_hit_top : door_hit_bottom);
			level.current_entity = previous;
		}
		return true;
	}
	if (sscanf(cmd, "@avelocity %63s %f %f %f", model, &x, &y, &z) == 4) {
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			if (!strcmp(e->classname, "func_rotating")) {
				/* Continuous native rotation, not a derivative of two snapshots. */
				VectorScale(e->movedir, e->speed, e->avelocity);
				continue;
			}
			vec3_t delta;
			VectorSubtract(e->moveinfo.end_angles, e->s.angles, delta);
			float dot = delta[0] * x + delta[1] * y + delta[2] * z;
			e->moveinfo.state = dot >= 0 ? 2 : 3;
			edict_t *previous = level.current_entity;
			level.current_entity = e;
			AngleMove_Calc(e, dot >= 0 ? door_hit_top : door_hit_bottom);
			level.current_entity = previous;
		}
		return true;
	}
	if (!strncmp(cmd, "@actor ", 7)) {
		int index, matched;
		float ax, ay, az;
		matched = sscanf(cmd, "@actor %d %f %f %f %f %f %f", &index, &x, &y, &z, &ax, &ay, &az);
		if (matched != 4 && matched != 7) return false;
		if (index <= 0 || index >= ge->num_edicts) return false;
		edict_t *actor = EDICT(index);
		if (!actor->inuse) return false;
		actor->s.origin[0] = actor->s.old_origin[0] = x;
		actor->s.origin[1] = actor->s.old_origin[1] = y;
		actor->s.origin[2] = actor->s.old_origin[2] = z;
		if (matched == 7) {
			actor->s.angles[0] = ax;
			actor->s.angles[1] = ay;
			actor->s.angles[2] = az;
		}
		PF_linkentity(actor);
		return true;
	}
	int actor_index;
	int actor_frame = -1;
	if (sscanf(cmd, "@actorframe %d %d", &actor_index, &actor_frame) == 2) {
		if (actor_index <= 0 || actor_index >= ge->num_edicts || actor_frame < 0) return false;
		edict_t *actor = EDICT(actor_index);
		if (!actor->inuse) return false;
		actor->s.frame = actor_frame;
		return true;
	}
	if (sscanf(cmd, "@actorvelocity %d %f %f %f", &actor_index, &x, &y, &z) == 4) {
		if (actor_index <= 0 || actor_index >= ge->num_edicts) return false;
		edict_t *actor = EDICT(actor_index);
		if (!actor->inuse) return false;
		actor->velocity[0] = x;
		actor->velocity[1] = y;
		actor->velocity[2] = z;
		return true;
	}
	if (sscanf(cmd, "@remove %f %f %f", &x, &y, &z) == 3) {
		edict_t *best = NULL;
		float best_dist = 64.0f;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->classname || strncmp(e->classname, "monster_", 8)) continue;
			float dx = e->s.origin[0] - x, dy = e->s.origin[1] - y, dz = e->s.origin[2] - z;
			float dist = sqrtf(dx * dx + dy * dy + dz * dz);
			if (dist <= best_dist) { best = e; best_dist = dist; }
		}
		if (best) G_FreeEdict(best);
		return true;
	}
	if (!strncmp(cmd, "@hand ", 6) && sscanf(cmd, "@hand %d", &count) == 1 && count >= 0 && count <= 2) {
		player->client->pers.hand = count;
		return true;
	}
	if (!strncmp(cmd, "@mgshots ", 9) && sscanf(cmd, "@mgshots %d", &count) == 1 && count >= 0 && count <= 9) {
		player->client->machinegun_shots = count;
		return true;
	}
	if (strncmp(cmd, "@delta_angles ", 14) == 0) {
		double dx, dy, dz;
		if (sscanf(cmd, "@delta_angles %lf %lf %lf", &dx, &dy, &dz) != 3)
			return false;
		if (!isfinite(dx) || !isfinite(dy) || !isfinite(dz)) return false;
		player->client->ps.pmove.delta_angles[0] = ANGLE2SHORT(dx);
		player->client->ps.pmove.delta_angles[1] = ANGLE2SHORT(dy);
		player->client->ps.pmove.delta_angles[2] = ANGLE2SHORT(dz);
		if (getenv("Q2GAME321_TRACE_DELTA")) fprintf(stderr,
			"REPLAY_DELTA t=%g set=%g,%g,%g raw=%hd,%hd,%hd\n", level.time, dx, dy, dz,
			player->client->ps.pmove.delta_angles[0], player->client->ps.pmove.delta_angles[1], player->client->ps.pmove.delta_angles[2]);
		return true;
	}
	if (sscanf(cmd, "@weapon %63s", name) == 1) {
		gitem_t *item = FindItem(name);
		if (item) {
			player->client->pers.weapon = item;
			player->client->newweapon = NULL;
			player->client->weaponstate = WEAPON_READY;
			player->client->ps.gunframe = 0;
			player->client->ps.gunindex = item->view_model ? PF_modelindex(item->view_model) : 0;
			player->client->ammo_index = item->ammo ? ITEM_INDEX(FindItem(item->ammo)) : 0;
		}
		return true;
	}
	if (sscanf(cmd, "@ammo %63s %d", name, &count) == 2) {
		gitem_t *item = FindItem(name);
		if (item && (item->flags & IT_AMMO)) player->client->pers.inventory[ITEM_INDEX(item)] = count;
		return true;
	}
	if (sscanf(cmd, "@armor %31s %d", armor_type, &count) == 2) {
		snprintf(name, sizeof(name), "%s armor", armor_type);
		gitem_t *item = FindItem(name);
		if (item && (item->flags & IT_ARMOR)) player->client->pers.inventory[ITEM_INDEX(item)] = count;
		return true;
	}
	return false;
}

static void exec_extra_cmds(edict_t *player, const char *extra_cmd) {
	if (!extra_cmd || !extra_cmd[0]) return;
	char buf[MAX_EXTRA_CMD];
	strncpy(buf, extra_cmd, sizeof(buf) - 1);
	buf[sizeof(buf) - 1] = '\0';
	char *seg = buf;
	while (seg && *seg) {
		char *next = strchr(seg, '|');
		if (next) *next++ = '\0';
		while (*seg && isspace((unsigned char)*seg)) seg++;
		char *end = seg + strlen(seg);
		while (end > seg && isspace((unsigned char)end[-1])) *--end = '\0';
		if (*seg && !exec_replay_state_cmd(player, seg)) {
			const qboolean trace_super_shotgun = getenv("Q2GAME321_TRACE_TIMELINE") && !strcmp(seg, "use super shotgun");
			tokenize(seg);
			if (getenv("Q2GAME321_TRACE_GRENADE")) fprintf(stderr,
				"EXTRA t=%g argc=%d argv0=%s args=%s weapon=%s buttons=%d\n",
				level.time, cmd_argc_val, PF_argv(0), PF_args(), player->client->pers.weapon->classname, player->client->buttons);
						if (trace_super_shotgun) {
				fprintf(stderr, "WEAPON_CMD t=%.4f state=%d frame=%d old=%s ammo=%d\n",
					level.time, player->client->weaponstate, player->client->ps.gunframe,
					player->client->pers.weapon ? player->client->pers.weapon->classname : "none",
					player->client->pers.inventory[player->client->ammo_index]);
			}
			ge->ClientCommand(player);
			if (trace_super_shotgun) {
				fprintf(stderr, "WEAPON_CMD_DONE t=%.4f state=%d frame=%d current=%s new=%s\n",
					level.time, player->client->weaponstate, player->client->ps.gunframe,
					player->client->pers.weapon ? player->client->pers.weapon->classname : "none",
					player->client->newweapon ? player->client->newweapon->classname : "none");
			}
			if (getenv("Q2GAME321_TRACE_GRENADE")) fprintf(stderr,
				"EXTRA_RESULT weapon=%s new=%s state=%d frame=%d grenades=%d\n",
				player->client->pers.weapon->classname,
				player->client->newweapon ? player->client->newweapon->classname : "none",
				player->client->weaponstate, player->client->ps.gunframe,
				player->client->pers.inventory[ITEM_INDEX(FindItem("Grenades"))]);
		}
		seg = next;
	}
}

static qboolean parse_step_line(const char *line, usercmd_t *out_cmd, char *out_extra, size_t extra_sz) {
	out_extra[0] = '\0';
	char copy[512];
	strncpy(copy, line, sizeof(copy) - 1);
	copy[sizeof(copy) - 1] = '\0';
	char *pipe = strchr(copy, '|');
	if (pipe) {
		*pipe++ = '\0';
		while (*pipe && isspace((unsigned char)*pipe)) pipe++;
		char *end = pipe + strlen(pipe);
		while (end > pipe && isspace((unsigned char)end[-1])) *--end = '\0';
		strncpy(out_extra, pipe, extra_sz - 1);
		out_extra[extra_sz - 1] = '\0';
	}
	int msec = 8, buttons = 0, fwd = 0, side = 0, up = 0, lightlevel = 0;
	double pitch = 0, yaw = 0, roll = 0;
	int fields = sscanf(copy, "%d %d %lf %lf %lf %d %d %d %d", &msec, &buttons, &pitch, &yaw, &roll, &fwd, &side, &up, &lightlevel);
	if (fields < 8 || lightlevel < 0 || lightlevel > 255) {
		return false;
	}
	memset(out_cmd, 0, sizeof(*out_cmd));
	out_cmd->msec = (byte)msec;
	out_cmd->buttons = (byte)buttons;
	out_cmd->angles[0] = (short)ANGLE2SHORT(pitch);
	out_cmd->angles[1] = (short)ANGLE2SHORT(yaw);
	out_cmd->angles[2] = (short)ANGLE2SHORT(roll);
	out_cmd->forwardmove = (short)fwd;
	out_cmd->sidemove = (short)side;
	out_cmd->upmove = (short)up;
	out_cmd->lightlevel = (byte)lightlevel;
	return true;
}

static void print_stdio_state(const char *tag, edict_t *player) {
	extern int q2game_required_target_fired(void);
	double dp = SHORT2ANGLE(player->client->ps.pmove.delta_angles[0]);
	double dy = SHORT2ANGLE(player->client->ps.pmove.delta_angles[1]);
	if (getenv("Q2GAME321_TRACE_DELTA")) fprintf(stderr,
		"RSTATE t=%g tag=%s dp=%g,%g,%g v=%g,%g,%g cmd=%g,%g,%g\n", level.time, tag, dp, dy,
		SHORT2ANGLE(player->client->ps.pmove.delta_angles[2]),
		player->client->v_angle[0], player->client->v_angle[1], player->client->v_angle[2],
		player->client->resp.cmd_angles[0], player->client->resp.cmd_angles[1], player->client->resp.cmd_angles[2]);
	int ammo = player->client->ps.stats[STAT_AMMO];
	int armor = player->client->ps.stats[STAT_ARMOR];
	double mover_disp = 0.0;
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || !e->model || e->model[0] != '*') continue;
		mover_disp += fabs(e->s.origin[0]) + fabs(e->s.origin[1]) + fabs(e->s.origin[2]);
	}
	int grenade_owner = 0;
	double grenade_pos[3] = { 0, 0, 0 };
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || e->owner != player || !e->classname || strncmp(e->classname, "hgrenade", 8)) continue;
		grenade_owner = 1;
		VectorCopy(e->s.origin, grenade_pos);
		break;
	}
	char actor_extra[384] = { 0 };
	const char *actor_env = getenv("Q2GAME321_TRACE_ACTOR");
	const int actor_id = actor_env ? atoi(actor_env) : 0;
	if (actor_id > 0) {
		int found = 0;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || i != actor_id) continue;
			snprintf(actor_extra, sizeof(actor_extra), " A%d:%.63s,%.4f,%.4f,%.4f,%d,%d,%d,%d", i,
					e->classname ? e->classname : "unknown", e->s.origin[0], e->s.origin[1], e->s.origin[2], e->health, e->deadflag, e->enemy ? EDICT_NUM(e->enemy) : 0, e->s.frame);
			found = 1;
			break;
		}
		if (!found) snprintf(actor_extra, sizeof(actor_extra), " A%d:absent", actor_id);
	}
	const char *secondary_actor_env = getenv("Q2GAME321_TRACE_SECONDARY_ACTOR");
	const int secondary_actor_id = secondary_actor_env ? atoi(secondary_actor_env) : 0;
	if (secondary_actor_id > 0 && secondary_actor_id != actor_id) {
		const size_t offset = strlen(actor_extra);
		int found = 0;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || i != secondary_actor_id) continue;
			snprintf(actor_extra + offset, sizeof(actor_extra) - offset, " B%d:%.63s,%.4f,%.4f,%.4f,%d,%d,%d,%d", i,
				e->classname ? e->classname : "unknown", e->s.origin[0], e->s.origin[1], e->s.origin[2], e->health, e->deadflag, e->enemy ? EDICT_NUM(e->enemy) : 0, e->s.frame);
			found = 1;
			break;
		}
		if (!found) snprintf(actor_extra + offset, sizeof(actor_extra) - offset, " B%d:absent", secondary_actor_id);
	}
	fprintf(stdout,
		"%s %.4f %.4f %.4f %.4f %.4f %.4f %d %d %d %d %d %.4f %.4f %d %d %.2f %d %d %d %.4f %.4f %.4f %d %d %d %d %.4f %.4f %.8f %.8f%s\n",
		tag,
		player->s.origin[0], player->s.origin[1], player->s.origin[2],
		player->velocity[0], player->velocity[1], player->velocity[2],
		player->groundentity ? 1 : 0,
		player->waterlevel,
		player->client->ps.pmove.pm_flags,
		player->health,
		level_exited ? 1 : 0,
		dp, dy,
		ammo, armor, mover_disp,
		player->client->ps.gunframe, player->client->weaponstate,
		grenade_owner, grenade_pos[0], grenade_pos[1], grenade_pos[2],
		player->client->ammo_index,
		player->client->pers.weapon && player->client->pers.weapon->view_model &&
			strstr(player->client->pers.weapon->view_model, "/v_handgr") ? 1 : 0,
		player->client->ps.gunindex,
		q2game_required_target_fired(),
		level.time, player->client->grenade_time, player->client->ps.viewangles[1], player->client->ps.viewangles[0], actor_extra);
	const char *damage_target_env = getenv("Q2GAME321_TRACE_DAMAGE");
	if (damage_target_env) {
		const int target_index = atoi(damage_target_env);
		if (target_index > 0 && target_index < ge->num_edicts) {
			edict_t *target = EDICT(target_index);
			if (target->inuse) {
				fprintf(stderr, "SNAP_NATIVE t=%.5f tag=%s entity=%d health=%d deadflag=%d\n",
					level.time, tag, target_index, target->health, target->deadflag);
			}
		}
	}
	fflush(stdout);
	if (getenv("Q2GAME321_TRACE_SOUND") && actor_id > 0 && actor_id < ge->num_edicts) {
		const edict_t *actor = EDICT(actor_id);
		const edict_t *noise = level.sound_entity;
		const edict_t *noise2 = level.sound2_entity;
		if (actor->inuse) fprintf(stderr,
			"AI_TRIGGERS_NATIVE t=%.5f tag=%s frame=%d/%d sight=%d sound=%d/%s owner=%d/%s sound2=%d flags=%x enemy=%d(%s) goal=%d pause=%.4f light=%d\n",
			level.time, tag, level.framenum, actor->s.frame,
			level.sight_entity_framenum, level.sound_entity_framenum,
			noise && noise->inuse ? noise->classname : "none",
			noise && noise->inuse && noise->owner && noise->owner->inuse ? EDICT_NUM(noise->owner) : 0,
			noise && noise->inuse && noise->owner && noise->owner->inuse ? noise->owner->classname : "none",
			level.sound2_entity_framenum, actor->monsterinfo.aiflags,
			actor->enemy ? EDICT_NUM(actor->enemy) : 0,
			actor->enemy ? actor->enemy->classname : "none",
			actor->goalentity ? EDICT_NUM(actor->goalentity) : 0,
			actor->monsterinfo.pausetime, player->light_level);
	}
}

int main(int argc, char **argv) {
	if (argc < 5) {
		fprintf(stderr, "Usage: %s <bsp_path> <mapname> <ticks> <out.jsonl> [route=file] [god=1] [start=x,y,z,yaw] [vel=vx,vy,vz] [hp=N] [skill=N] [deathmatch=N] [stdio=1]\n", argv[0]);
		return 1;
	}
	const char *bsp_path = argv[1];
	const char *mapname = argv[2];
	int max_cmds = atoi(argv[3]);
	const char *out_path = argv[4];

	qboolean god = false;
	qboolean nomonsters = false;
	qboolean stdio_mode = false;
	const char *start_str = NULL;
	const char *vel_str = NULL;
	const char *route_path = NULL;
	int init_hp = 0;
	qboolean drain_final = false;

	PF_cvar_set("maxclients", "1");
	PF_cvar_set("skill", "1");
	PF_cvar_set("deathmatch", "0");
	PF_cvar_set("coop", "0");
	PF_cvar_set("sv_gravity", "800");
	PF_cvar_set("sv_maxvelocity", "2000");

	for (int i = 5; i < argc; i++) {
		char *eq = strchr(argv[i], '=');
		if (!eq) continue;
		if (!strncmp(argv[i], "route=", 6)) { route_path = eq + 1; continue; }
		if (!strncmp(argv[i], "god=", 4)) { god = atoi(eq + 1) != 0; continue; }
		if (!strncmp(argv[i], "nomonsters=", 11)) { nomonsters = atoi(eq + 1) != 0; continue; }
		if (!strncmp(argv[i], "stdio=", 6)) { stdio_mode = atoi(eq + 1) != 0; continue; }
		if (!strncmp(argv[i], "start=", 6)) { start_str = eq + 1; continue; }
		if (!strncmp(argv[i], "vel=", 4)) { vel_str = eq + 1; continue; }
		if (!strncmp(argv[i], "hp=", 3)) { init_hp = atoi(eq + 1); continue; }
		if (!strncmp(argv[i], "drain_final=", 12)) { drain_final = atoi(eq + 1) != 0; continue; }
		char key[64];
		size_t klen = (size_t)(eq - argv[i]);
		if (klen >= sizeof(key)) klen = sizeof(key) - 1;
		memcpy(key, argv[i], klen);
		key[klen] = '\0';
		PF_cvar_set(key, eq + 1);
	}

	if (route_path) load_route(route_path);

	shim_load(bsp_path);
	num_inline_models = ws_num_inline_models();
	if (num_inline_models > MAX_INLINE_MODELS) num_inline_models = MAX_INLINE_MODELS;
	for (int i = 1; i < num_inline_models; i++) {
		ws_inline_model(i, inline_models[i].mins, inline_models[i].maxs, &inline_models[i].headnode);
	}

	memset(&gi_local, 0, sizeof(gi_local));
	gi_local.bprintf = PF_bprintf;
	gi_local.dprintf = PF_dprintf;
	gi_local.cprintf = PF_cprintf;
	gi_local.centerprintf = PF_centerprintf;
	gi_local.sound = PF_sound;
	gi_local.positioned_sound = PF_positioned_sound;
	gi_local.configstring = PF_configstring;
	gi_local.error = PF_error;
	gi_local.modelindex = PF_modelindex;
	gi_local.soundindex = PF_soundindex;
	gi_local.imageindex = PF_imageindex;
	gi_local.setmodel = PF_setmodel;
	gi_local.trace = PF_trace;
	gi_local.pointcontents = PF_pointcontents;
	gi_local.inPVS = PF_inPVS;
	gi_local.inPHS = PF_inPHS;
	gi_local.SetAreaPortalState = PF_SetAreaPortalState;
	gi_local.AreasConnected = PF_AreasConnected;
	gi_local.linkentity = PF_linkentity;
	gi_local.unlinkentity = PF_unlinkentity;
	gi_local.BoxEdicts = PF_BoxEdicts;
	gi_local.Pmove = Pmove;
	gi_local.multicast = PF_multicast;
	gi_local.unicast = PF_unicast;
	gi_local.WriteChar = PF_WriteChar;
	gi_local.WriteByte = PF_WriteByte;
	gi_local.WriteShort = PF_WriteShort;
	gi_local.WriteLong = PF_WriteLong;
	gi_local.WriteFloat = PF_WriteFloat;
	gi_local.WriteString = PF_WriteString;
	gi_local.WritePosition = PF_WritePosition;
	gi_local.WriteDir = PF_WriteDir;
	gi_local.WriteAngle = PF_WriteAngle;
	gi_local.TagMalloc = PF_TagMalloc;
	gi_local.TagFree = PF_TagFree;
	gi_local.FreeTags = PF_FreeTags;
	gi_local.cvar = PF_cvar;
	gi_local.cvar_set = PF_cvar_set;
	gi_local.cvar_forceset = PF_cvar_set;
	gi_local.argc = PF_argc;
	gi_local.argv = PF_argv;
	gi_local.args = PF_args;
	gi_local.AddCommandString = PF_AddCommandString;
	gi_local.DebugGraph = PF_DebugGraph;

	ge = GetGameAPI(&gi_local);
	ge->Init();

	char model_name[MAX_QPATH];
	snprintf(model_name, sizeof(model_name), "maps/%s.bsp", mapname);
	PF_configstring(CS_NAME, (char *)mapname);
	PF_configstring(CS_MODELS + 1, model_name);
	for (int i = 1; i < num_inline_models; i++) {
		char sub[16];
		snprintf(sub, sizeof(sub), "*%d", i);
		PF_configstring(CS_MODELS + 1 + i, sub);
	}

	const char *entstr = ws_entity_string();
	char *filtered_ents = NULL;
	if (nomonsters) {
		size_t cap = strlen(entstr) * 2 + 2;
		filtered_ents = (char *)malloc(cap);
		char *dst = filtered_ents;
		const char *p = entstr;
		while (*p) {
			const char *open = strchr(p, '{');
			if (!open) break;
			const char *close = strchr(open, '}');
			if (!close) break;
			size_t len = (size_t)(close - open + 1);
			char *blk = (char *)malloc(len + 1);
			memcpy(blk, open, len);
			blk[len] = '\0';
			if (!strstr(blk, "\"monster_")) {
				memcpy(dst, blk, len);
				dst += len;
				*dst++ = '\n';
			}
			free(blk);
			p = close + 1;
		}
		*dst = '\0';
		entstr = filtered_ents;
	}
	ge->SpawnEntities((char *)mapname, (char *)entstr, "");
	extern void trace_nav_targets(void);
	trace_nav_targets();
	free(filtered_ents);
	ge->RunFrame();
	ge->RunFrame();

	edict_t *player = EDICT(1);
	char userinfo[MAX_INFO_STRING] = "\\name\\player\\skin\\male/grunt\\hand\\0\\fov\\90";
	if (!ge->ClientConnect(player, userinfo)) {
		fprintf(stderr, "ClientConnect refused\n");
		return 2;
	}
	ge->ClientBegin(player);
	if (start_str) {
		float sx = 0, sy = 0, sz = 0, syaw = 0;
		if (sscanf(start_str, "%f,%f,%f,%f", &sx, &sy, &sz, &syaw) == 4) {
			player->s.origin[0] = sx;
			player->s.origin[1] = sy;
			player->s.origin[2] = sz;
			VectorCopy(player->s.origin, player->s.old_origin);
			player->s.angles[0] = 0;
			player->s.angles[1] = syaw;
			player->s.angles[2] = 0;
			PF_linkentity(player);
		}
	}
	if (vel_str) {
		float vx = 0, vy = 0, vz = 0;
		if (sscanf(vel_str, "%f,%f,%f", &vx, &vy, &vz) == 3) {
			player->velocity[0] = vx;
			player->velocity[1] = vy;
			player->velocity[2] = vz;
		}
	}
	if (init_hp > 0) player->health = init_hp;
	if (god) player->flags |= FL_GODMODE;

	if (stdio_mode) {
		/* Unbuffer stdin so forked children never over-read past RESET\n. */
		setvbuf(stdin, NULL, _IONBF, 0);
		int is_first = 1;
		for (;;) {
			pid_t pid = fork();
			if (pid < 0) {
				perror("fork");
				break;
			}
			if (pid == 0) {
				int accum_ms = 0;
				print_stdio_state(is_first ? "READY" : "OK", player);
				char line[512];
				while (fgets(line, sizeof(line), stdin)) {
					if (!strncmp(line, "QUIT", 4)) _exit(1);
					if (!strncmp(line, "RESET", 5)) _exit(0);
					if (!strncmp(line, "CMD ", 4)) {
						exec_extra_cmds(player, line + 4);
						fprintf(stdout, "OK\n");
						fflush(stdout);
						continue;
					}
					if (!strncmp(line, "STEP ", 5)) {
						usercmd_t cmd;
						char extra[256];
						if (parse_step_line(line + 5, &cmd, extra, sizeof(extra))) {
							exec_extra_cmds(player, extra);
							if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM seq=%u t=%.4f ms=%d up=%d before=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
					q2_trace_usercmd_sequence++;
					ge->ClientThink(player, &cmd);
					if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM_OUT seq=%u t=%.4f ms=%d up=%d after=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
							accum_ms += cmd.msec;
							while (accum_ms >= 100) {
								accum_ms -= 100;
								ge->RunFrame();
								if (level_exited) break;
							}
						}
						print_stdio_state("S", player);
						continue;
					}
					if (!strncmp(line, "BATCH ", 6) || !strncmp(line, "COMMIT ", 7)) {
						int n = atoi(line + (line[0] == 'B' ? 6 : 7));
						for (int k = 0; k < n; k++) {
							if (!fgets(line, sizeof(line), stdin)) break;
							usercmd_t cmd;
							char extra[256];
							if (parse_step_line(line, &cmd, extra, sizeof(extra))) {
								exec_extra_cmds(player, extra);
								if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM seq=%u t=%.4f ms=%d up=%d before=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
					q2_trace_usercmd_sequence++;
					ge->ClientThink(player, &cmd);
					if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM_OUT seq=%u t=%.4f ms=%d up=%d after=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
								accum_ms += cmd.msec;
								while (accum_ms >= 100) {
									accum_ms -= 100;
									ge->RunFrame();
									if (level_exited) break;
								}
							}
						}
						print_stdio_state("S", player);
						continue;
					}
					if (!strncmp(line, "TRIAL ", 6)) {
						int n = atoi(line + 6);
						if (n < 0) n = 0;
						char (*tbuf)[512] = (n > 0 && n <= 1000000) ? (char (*)[512])malloc((size_t)n * 512) : NULL;
						int got = 0;
						for (int k = 0; k < n; k++) {
							char *dst = tbuf ? tbuf[k] : line;
							if (!fgets(dst, 512, stdin)) break;
							if (tbuf) got++;
						}
						if (n > 0 && !tbuf) {
							fprintf(stderr, "TRIAL: allocation failed for %d lines\n", n);
							fprintf(stdout, "S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n");
							fflush(stdout);
							continue;
						}
						fflush(stdout);
						pid_t tpid = fork();
						if (tpid == 0) {
							for (int k = 0; k < got; k++) {
								usercmd_t cmd;
								char extra[256];
								if (parse_step_line(tbuf[k], &cmd, extra, sizeof(extra))) {
									exec_extra_cmds(player, extra);
									if (getenv("Q2GAME321_TRACE_BUTTONS") && level.time >= 4.0 && level.time <= 5.6) {
										fprintf(stderr,
											"INPUT_BUTTON t=%g buttons=%d old=%d latched=%d weapon=%.40s new=%s state=%d gunframe=%d grenadetime=%g\n",
											level.time, cmd.buttons,
											player->client->buttons, player->client->latched_buttons,
											player->client->pers.weapon ? player->client->pers.weapon->classname : "none",
											player->client->newweapon ? player->client->newweapon->classname : "none",
											player->client->weaponstate, player->client->ps.gunframe, player->client->grenade_time);
									}
									if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM seq=%u t=%.4f ms=%d up=%d before=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
					q2_trace_usercmd_sequence++;
					ge->ClientThink(player, &cmd);
					if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM_OUT seq=%u t=%.4f ms=%d up=%d after=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
									accum_ms += cmd.msec;
									while (accum_ms >= 100) {
										accum_ms -= 100;
										ge->RunFrame();
										print_stdio_state("F", player);
										if (level_exited) break;
									}
								}
								if (level_exited) break;
							}
							if (accum_ms && !level_exited) {
								/* Consume an end-of-input trial under the explicit drain_final=1 contract. */
								accum_ms = 0;
								ge->RunFrame();
								print_stdio_state("F", player);
							}
							print_stdio_state("S", player);
							_exit(0);
						}
						if (tpid > 0) {
							int tstatus = 0;
							waitpid(tpid, &tstatus, 0);
							if (!WIFEXITED(tstatus) || WEXITSTATUS(tstatus) != 0) {
								fprintf(stdout, "S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n");
								fflush(stdout);
							}
						} else {
							perror("fork");
							fprintf(stdout, "S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n");
							fflush(stdout);
						}
						free(tbuf);
						continue;
					}
				}
				_exit(1);
			}
			int status = 0;
			waitpid(pid, &status, 0);
			is_first = 0;
			if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) break;
		}
		ge->Shutdown();
		return 0;
	}

	FILE *out = fopen(out_path, "w");
	if (!out) { fprintf(stderr, "Cannot open output %s\n", out_path); return 2; }

	int accum_ms = 0;
	int server_frame = 0;
	int total_cmds = route_path ? (max_cmds > 0 && max_cmds < num_route_entries ? max_cmds : num_route_entries) : max_cmds;

	for (int i = 0; i < total_cmds; i++) {
		usercmd_t cmd;
		memset(&cmd, 0, sizeof(cmd));
		if (route_path) {
			cmd = route_entries[i].cmd;
			if (route_entries[i].extra_cmd[0]) exec_extra_cmds(player, route_entries[i].extra_cmd);
		} else {
			cmd.msec = 100;
		}
		if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM seq=%u t=%.4f ms=%d up=%d before=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
					q2_trace_usercmd_sequence++;
					ge->ClientThink(player, &cmd);
					if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 2.7 && level.time <= 3.3) {
						fprintf(stderr, "C_PM_OUT seq=%u t=%.4f ms=%d up=%d after=%.4f,%.4f,%.4f v=%.4f,%.4f,%.4f g=%d pm=%d\n",
							q2_trace_usercmd_sequence - 1, level.time, cmd.msec, cmd.upmove, player->s.origin[0], player->s.origin[1], player->s.origin[2],
							player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
					}
		accum_ms += cmd.msec;
		while (accum_ms >= 100) {
			accum_ms -= 100;
			if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 3.1 && level.time <= 3.3) {
				fprintf(stderr, "SERVER_PRE seq=%u origin=%.6f,%.6f,%.6f v=%.6f,%.6f,%.6f g=%d pm=%d\n", q2_trace_usercmd_sequence - 1, player->s.origin[0], player->s.origin[1], player->s.origin[2], player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
			}
			ge->RunFrame();
			if (getenv("Q2GAME321_TRACE_PMOVE") && level.time >= 3.1 && level.time <= 3.3) {
				fprintf(stderr, "SERVER_POST seq=%u origin=%.6f,%.6f,%.6f v=%.6f,%.6f,%.6f g=%d pm=%d\n", q2_trace_usercmd_sequence - 1, player->s.origin[0], player->s.origin[1], player->s.origin[2], player->velocity[0], player->velocity[1], player->velocity[2], player->groundentity ? 1 : 0, player->client->ps.pmove.pm_flags);
			}
			server_frame++;
			dump_frame(out, server_frame, server_frame * 0.1, player);
			if (level_exited) break;
		}
		if (level_exited) break;
	}
	/* drain_final=1 explicitly requests the same terminal-frame completion used
	 * by speculative stdio trials. Legacy direct routes retain their exact input
	 * framing and do not manufacture a frame for a pending partial usercmd. */
	if (drain_final && accum_ms && !level_exited) {
		accum_ms = 0;
		ge->RunFrame();
		server_frame++;
		dump_frame(out, server_frame, server_frame * 0.1, player);
	}

	fclose(out);
	ge->Shutdown();
	return 0;
}
