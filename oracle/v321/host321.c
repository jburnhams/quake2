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
#include <errno.h>
#include <poll.h>
#include <sys/wait.h>
#include <unistd.h>
#include <ctype.h>
#include <stddef.h>

#include "g_local.h"
#include "cm_shim.h"
#include "world_shim.h"

extern void Pmove(pmove_t *pmove);
extern game_export_t *GetGameAPI(game_import_t *import);

/* ---- Game API pointers ---- */
static game_import_t gi_local;
static game_export_t *ge = NULL;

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

/* Exact 3.21 sv_world.c depth-4 areanode FIFO link tree. */
#define EDICT_FROM_AREA(l) ((edict_t *)((byte *)(l) - offsetof(edict_t, area)))

typedef struct areanode_s {
	int axis; /* -1 = leaf node */
	float dist;
	struct areanode_s *children[2];
	link_t trigger_edicts;
	link_t solid_edicts;
} areanode_t;

#define AREA_DEPTH 4
#define AREA_NODES 32

static areanode_t sv_areanodes[AREA_NODES];
static int sv_numareanodes;

static float *area_mins, *area_maxs;
static edict_t **area_list;
static int area_count, area_maxcount;
static int area_type;

static void ClearLink(link_t *l) {
	l->prev = l->next = l;
}

static void RemoveLink(link_t *l) {
	l->next->prev = l->prev;
	l->prev->next = l->next;
}

static void InsertLinkBefore(link_t *l, link_t *before) {
	l->next = before;
	l->prev = before->prev;
	l->prev->next = l;
	l->next->prev = l;
}

static areanode_t *sv_create_areanode(int depth, vec3_t mins, vec3_t maxs) {
	areanode_t *anode = &sv_areanodes[sv_numareanodes];
	sv_numareanodes++;

	ClearLink(&anode->trigger_edicts);
	ClearLink(&anode->solid_edicts);

	if (depth == AREA_DEPTH) {
		anode->axis = -1;
		anode->children[0] = anode->children[1] = NULL;
		return anode;
	}

	vec3_t size;
	VectorSubtract(maxs, mins, size);
	if (size[0] > size[1])
		anode->axis = 0;
	else
		anode->axis = 1;

	anode->dist = 0.5 * (maxs[anode->axis] + mins[anode->axis]);
	vec3_t mins1, maxs1, mins2, maxs2;
	VectorCopy(mins, mins1);
	VectorCopy(mins, mins2);
	VectorCopy(maxs, maxs1);
	VectorCopy(maxs, maxs2);

	maxs1[anode->axis] = mins2[anode->axis] = anode->dist;

	anode->children[0] = sv_create_areanode(depth + 1, mins2, maxs2);
	anode->children[1] = sv_create_areanode(depth + 1, mins1, maxs1);

	return anode;
}

static void sv_clear_world(void) {
	vec3_t wmins, wmaxs;
	int whn;
	memset(sv_areanodes, 0, sizeof(sv_areanodes));
	sv_numareanodes = 0;
	ws_inline_model(0, wmins, wmaxs, &whn);
	sv_create_areanode(0, wmins, wmaxs);
}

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
	if (!ent->area.prev)
		return; /* not linked in anywhere */
	RemoveLink(&ent->area);
	ent->area.prev = ent->area.next = NULL;
}

static void PF_linkentity(edict_t *ent) {
	if (ent->area.prev)
		PF_unlinkentity(ent); /* unlink from old position */

	if (ent == EDICT(0))
		return; /* don't add the world */

	if (!ent->inuse)
		return;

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

	if (ent->solid == SOLID_NOT)
		return;

	/* find the first node that the ent's box crosses */
	areanode_t *node = sv_areanodes;
	while (1) {
		if (node->axis == -1)
			break;
		if (ent->absmin[node->axis] > node->dist)
			node = node->children[0];
		else if (ent->absmax[node->axis] < node->dist)
			node = node->children[1];
		else
			break; /* crosses the node */
	}

	/* link it in */
	if (ent->solid == SOLID_TRIGGER)
		InsertLinkBefore(&ent->area, &node->trigger_edicts);
	else
		InsertLinkBefore(&ent->area, &node->solid_edicts);
}

static void sv_area_edicts_r(areanode_t *node) {
	link_t *start = (area_type == AREA_SOLID) ? &node->solid_edicts : &node->trigger_edicts;
	link_t *next;

	for (link_t *l = start->next; l != start; l = next) {
		next = l->next;
		edict_t *check = EDICT_FROM_AREA(l);

		if (check->solid == SOLID_NOT)
			continue; /* deactivated */
		if (check->absmin[0] > area_maxs[0] ||
		    check->absmin[1] > area_maxs[1] ||
		    check->absmin[2] > area_maxs[2] ||
		    check->absmax[0] < area_mins[0] ||
		    check->absmax[1] < area_mins[1] ||
		    check->absmax[2] < area_mins[2])
			continue; /* not touching */

		if (area_count == area_maxcount)
			return;

		area_list[area_count] = check;
		area_count++;
	}

	if (node->axis == -1)
		return; /* terminal node */

	/* recurse down both sides */
	if (area_maxs[node->axis] > node->dist)
		sv_area_edicts_r(node->children[0]);
	if (area_mins[node->axis] < node->dist)
		sv_area_edicts_r(node->children[1]);
}

static int PF_BoxEdicts(vec3_t mins, vec3_t maxs, edict_t **list, int maxcount, int areatype) {
	area_mins = mins;
	area_maxs = maxs;
	area_list = list;
	area_count = 0;
	area_maxcount = maxcount;
	area_type = areatype;

	sv_area_edicts_r(sv_areanodes);

	return area_count;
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
	if (clip.fraction == 0.0f) return clip;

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
} te_event_t;

static te_event_t frame_te[MAX_FRAME_TE];
static int num_frame_te = 0;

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

static void check_level_exited(edict_t *player) {
	if (!level_exited && player && player->client &&
	    player->client->ps.pmove.pm_type == PM_FREEZE &&
	    player->solid == SOLID_NOT && player->health > 0) {
		level_exited = true;
	}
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
		"{\"frame\":%d,\"time\":%.3f,\"player\":{"
		"\"origin\":[%.4f,%.4f,%.4f],"
		"\"velocity\":[%.4f,%.4f,%.4f],"
		"\"angles\":[%.4f,%.4f,%.4f],"
		"\"health\":%d,"
		"\"pm_flags\":%d,\"pm_time\":%d,"
		"\"waterlevel\":%d,\"ground\":%d,"
		"\"gunindex\":%d},\"movers\":[",
		frame_idx, time_s,
		player->s.origin[0], player->s.origin[1], player->s.origin[2],
		player->velocity[0], player->velocity[1], player->velocity[2],
		player->client->ps.viewangles[0], player->client->ps.viewangles[1], player->client->ps.viewangles[2],
		player->health,
		player->client->ps.pmove.pm_flags, player->client->ps.pmove.pm_time,
		player->waterlevel, player->groundentity ? 1 : 0,
		player->client->ps.gunindex);

	int first_mover = 1;
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || !e->s.modelindex) continue;
		const char *m = configstrings[CS_MODELS + e->s.modelindex];
		if (m[0] != '*') continue;
		if (fabsf(e->s.origin[0]) < 0.01f && fabsf(e->s.origin[1]) < 0.01f && fabsf(e->s.origin[2]) < 0.01f) continue;
		if (!first_mover) fputc(',', out);
		first_mover = 0;
		fprintf(out, "{\"model\":\"%s\",\"origin\":[%.2f,%.2f,%.2f]}", m, e->s.origin[0], e->s.origin[1], e->s.origin[2]);
	}
	/* the box-solid entities (barrels, items, monsters): what the player collides with besides brushes */
	fprintf(out, "],\"boxes\":[");
	int first_box = 1;
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || e == player || e->solid != SOLID_BBOX) continue;
		if (!first_box) fputc(',', out);
		first_box = 0;
		fprintf(out, "{\"classname\":\"%s\",\"origin\":[%.3f,%.3f,%.3f],\"mins\":[%.1f,%.1f,%.1f],\"maxs\":[%.1f,%.1f,%.1f]}",
			e->classname ? e->classname : "", e->s.origin[0], e->s.origin[1], e->s.origin[2],
			e->mins[0], e->mins[1], e->mins[2], e->maxs[0], e->maxs[1], e->maxs[2]);
	}
	fprintf(out, "],\"te\":[");
	for (int i = 0; i < num_frame_te; i++) {
		if (i > 0) fputc(',', out);
		fprintf(out, "{\"type\":%d,\"pos\":[%.2f,%.2f,%.2f]}",
			frame_te[i].type, frame_te[i].pos[0], frame_te[i].pos[1], frame_te[i].pos[2]);
	}
	fprintf(out, "]}\n");
	num_frame_te = 0;
}

/* Replay-only initialization commands for restoring mid-campaign state. */
void door_hit_top(edict_t *self);
void door_hit_bottom(edict_t *self);
extern void train_wait(edict_t *self);

static int classic_weapon_idle_frame(const gitem_t *item) {
	if (!item || !item->classname) return 0;
	if (!strcmp(item->classname, "weapon_blaster")) return 9;
	if (!strcmp(item->classname, "weapon_shotgun")) return 19;
	if (!strcmp(item->classname, "weapon_supershotgun")) return 18;
	if (!strcmp(item->classname, "weapon_machinegun")) return 6;
	if (!strcmp(item->classname, "weapon_chaingun")) return 32;
	if (!strcmp(item->classname, "ammo_grenades")) return 16;
	if (!strcmp(item->classname, "weapon_grenadelauncher")) return 17;
	if (!strcmp(item->classname, "weapon_rocketlauncher")) return 13;
	if (!strcmp(item->classname, "weapon_hyperblaster")) return 21;
	if (!strcmp(item->classname, "weapon_railgun")) return 19;
	if (!strcmp(item->classname, "weapon_bfg")) return 33;
	return 0;
}

static int classic_max_ammo(const edict_t *player, const gitem_t *item) {
	if (!player || !player->client || !item || !item->classname) return -1;
	if (!strcmp(item->classname, "ammo_bullets")) return player->client->pers.max_bullets;
	if (!strcmp(item->classname, "ammo_shells")) return player->client->pers.max_shells;
	if (!strcmp(item->classname, "ammo_rockets")) return player->client->pers.max_rockets;
	if (!strcmp(item->classname, "ammo_grenades")) return player->client->pers.max_grenades;
	if (!strcmp(item->classname, "ammo_cells")) return player->client->pers.max_cells;
	if (!strcmp(item->classname, "ammo_slugs")) return player->client->pers.max_slugs;
	return -1;
}

/* Returns 0 if not a replay-state command, 1 if applied, -1 if recognized but invalid/unmatched. */
static int exec_replay_state_cmd(edict_t *player, const char *cmd) {
	char model[64], name[64], armor_type[32];
	float x, y, z;
	int count;
	if (!strncmp(cmd, "@brush ", 7)) {
		if (sscanf(cmd, "@brush %63s %f %f %f", model, &x, &y, &z) != 4) return -1;
		int matched = 0;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			matched++;
			e->s.origin[0] = e->s.old_origin[0] = x;
			e->s.origin[1] = e->s.old_origin[1] = y;
			e->s.origin[2] = e->s.old_origin[2] = z;
			if (!e->moveinfo.state || e->moveinfo.state == 1) {
				qboolean rotating = e->classname && !strcmp(e->classname, "func_door_rotating");
				if (!rotating) {
					qboolean is_plat = e->classname && !strcmp(e->classname, "func_plat");
					if (!memcmp(e->s.origin, e->moveinfo.end_origin, sizeof(vec3_t))) e->moveinfo.state = is_plat ? 1 : 0;
					else if (!memcmp(e->s.origin, e->moveinfo.start_origin, sizeof(vec3_t))) e->moveinfo.state = is_plat ? 0 : 1;
				}
			}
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
		return matched > 0 ? 1 : -1;
	}
	if (!strncmp(cmd, "@angles ", 8)) {
		if (sscanf(cmd, "@angles %63s %f %f %f", model, &x, &y, &z) != 4) return -1;
		int matched = 0;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			matched++;
			e->s.angles[0] = x;
			e->s.angles[1] = y;
			e->s.angles[2] = z;
			if (e->classname && !strcmp(e->classname, "func_door_rotating")) {
				float end_diff = fabsf(x - e->moveinfo.end_angles[0]) + fabsf(y - e->moveinfo.end_angles[1]) + fabsf(z - e->moveinfo.end_angles[2]);
				float start_diff = fabsf(x - e->moveinfo.start_angles[0]) + fabsf(y - e->moveinfo.start_angles[1]) + fabsf(z - e->moveinfo.start_angles[2]);
				if (end_diff < 0.01f && start_diff >= 0.01f) e->moveinfo.state = 0;
				else if (start_diff < 0.01f && end_diff >= 0.01f) e->moveinfo.state = 1;
			}
			PF_linkentity(e);
		}
		return matched > 0 ? 1 : -1;
	}
	if (!strncmp(cmd, "@velocity ", 10)) {
		if (sscanf(cmd, "@velocity %63s %f %f %f", model, &x, &y, &z) != 4) return -1;
		int matched = 0;
		qboolean nonzero = (x != 0.0f || y != 0.0f || z != 0.0f);
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			matched++;
			e->velocity[0] = x;
			e->velocity[1] = y;
			e->velocity[2] = z;
			/* func_door_secret uses pos1/pos2 and door_secret_move1..6, not regular-door endpoints. */
			qboolean is_door = e->classname && (
				!strcmp(e->classname, "func_door") ||
				!strcmp(e->classname, "func_water")
			);
			if (nonzero && is_door) {
				vec3_t delta;
				VectorSubtract(e->moveinfo.end_origin, e->s.origin, delta);
				float dot = delta[0] * x + delta[1] * y + delta[2] * z;
				e->moveinfo.state = dot >= 0 ? 2 : 3;
				edict_t *previous = level.current_entity;
				level.current_entity = ((e->flags & FL_TEAMSLAVE) && e->teammaster) ? e->teammaster : e;
				Move_Calc(e, dot >= 0 ? e->moveinfo.end_origin : e->moveinfo.start_origin,
					dot >= 0 ? door_hit_top : door_hit_bottom);
				level.current_entity = previous;
			} else if (nonzero && e->classname && !strcmp(e->classname, "func_train")) {
				edict_t *start = e->target_ent ? e->target_ent : (e->target ? G_PickTarget(e->target) : NULL);
				edict_t *visited[64];
				int nvisited = 0;
				float vlen = sqrtf(x * x + y * y + z * z);
				edict_t *bestB = NULL;
				float best_dist = 1e30f;
				float best_align = -1.0f;
				/* Include the active segment ending at target_ent (open A -> B -> C paths where target_ent = B). */
				if (e->target_ent && e->target_ent->targetname && !(e->target_ent->spawnflags & 1)) {
					edict_t *prev = NULL;
					for (int j = 1; j < ge->num_edicts; j++) {
						edict_t *cand = EDICT(j);
						if (cand->inuse && cand->classname && !strcmp(cand->classname, "path_corner") &&
							cand->target && !strcmp(cand->target, e->target_ent->targetname)) {
							prev = cand;
							break;
						}
					}
					if (prev) {
						vec3_t destA, destB, seg, rel, cp, diff;
						VectorSubtract(prev->s.origin, e->mins, destA);
						VectorSubtract(e->target_ent->s.origin, e->mins, destB);
						VectorSubtract(destB, destA, seg);
						float segLen2 = seg[0] * seg[0] + seg[1] * seg[1] + seg[2] * seg[2];
						float dot = seg[0] * x + seg[1] * y + seg[2] * z;
						if (segLen2 > 1e-4f && dot > 0.0f) {
							VectorSubtract(e->s.origin, destA, rel);
							float t = (rel[0] * seg[0] + rel[1] * seg[1] + rel[2] * seg[2]) / segLen2;
							if (t < 0.0f) t = 0.0f;
							if (t > 1.0f) t = 1.0f;
							VectorMA(destA, t, seg, cp);
							VectorSubtract(e->s.origin, cp, diff);
							best_dist = VectorLength(diff);
							best_align = dot / (sqrtf(segLen2) * vlen);
							bestB = e->target_ent;
						}
					}
				}
				edict_t *cornerA = start;
				while (cornerA && nvisited < 64) {
					qboolean seen = false;
					for (int v = 0; v < nvisited; v++) {
						if (visited[v] == cornerA) { seen = true; break; }
					}
					if (seen) break;
					visited[nvisited++] = cornerA;
					if (!cornerA->target) break;
					edict_t *cornerB = G_PickTarget(cornerA->target);
					if (!cornerB) break;
					if (cornerB->spawnflags & 1) {
						cornerA = cornerB;
						continue;
					}
					vec3_t destA, destB, seg, rel, cp, diff;
					VectorSubtract(cornerA->s.origin, e->mins, destA);
					VectorSubtract(cornerB->s.origin, e->mins, destB);
					VectorSubtract(destB, destA, seg);
					float segLen2 = seg[0] * seg[0] + seg[1] * seg[1] + seg[2] * seg[2];
					float dot = seg[0] * x + seg[1] * y + seg[2] * z;
					if (segLen2 > 1e-4f && dot > 0.0f) {
						VectorSubtract(e->s.origin, destA, rel);
						float t = (rel[0] * seg[0] + rel[1] * seg[1] + rel[2] * seg[2]) / segLen2;
						if (t < 0.0f) t = 0.0f;
						if (t > 1.0f) t = 1.0f;
						VectorMA(destA, t, seg, cp);
						VectorSubtract(e->s.origin, cp, diff);
						float dist = VectorLength(diff);
						float align = dot / (sqrtf(segLen2) * vlen);
						if (dist < best_dist - 1e-4f || (fabsf(dist - best_dist) <= 1e-4f && align > best_align)) {
							best_dist = dist;
							best_align = align;
							bestB = cornerB;
						}
					}
					cornerA = cornerB;
				}
				if (bestB) {
					vec3_t destB;
					VectorSubtract(bestB->s.origin, e->mins, destB);
					e->target_ent = bestB;
					e->target = bestB->target;
					e->moveinfo.wait = bestB->wait;
					e->moveinfo.state = 0; /* STATE_TOP */
					VectorCopy(e->s.origin, e->moveinfo.start_origin);
					VectorCopy(destB, e->moveinfo.end_origin);
					e->spawnflags |= 1; /* TRAIN_START_ON */
					edict_t *previous = level.current_entity;
					level.current_entity = ((e->flags & FL_TEAMSLAVE) && e->teammaster) ? e->teammaster : e;
					Move_Calc(e, destB, train_wait);
					level.current_entity = previous;
				}
			}
		}
		return matched > 0 ? 1 : -1;
	}
	if (!strncmp(cmd, "@avelocity ", 11)) {
		if (sscanf(cmd, "@avelocity %63s %f %f %f", model, &x, &y, &z) != 4) return -1;
		int matched = 0;
		qboolean nonzero = (x != 0.0f || y != 0.0f || z != 0.0f);
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			matched++;
			e->avelocity[0] = x;
			e->avelocity[1] = y;
			e->avelocity[2] = z;
			if (!nonzero || !e->classname) continue;
			if (!strcmp(e->classname, "func_rotating")) {
				if (e->movedir[0] || e->movedir[1] || e->movedir[2]) {
					VectorScale(e->movedir, e->speed, e->avelocity);
				}
				continue;
			}
			if (!strcmp(e->classname, "func_door_rotating")) {
				vec3_t delta;
				VectorSubtract(e->moveinfo.end_angles, e->s.angles, delta);
				float dot = delta[0] * x + delta[1] * y + delta[2] * z;
				e->moveinfo.state = dot >= 0 ? 2 : 3;
				edict_t *previous = level.current_entity;
				level.current_entity = ((e->flags & FL_TEAMSLAVE) && e->teammaster) ? e->teammaster : e;
				AngleMove_Calc(e, dot >= 0 ? door_hit_top : door_hit_bottom);
				level.current_entity = previous;
			}
		}
		return matched > 0 ? 1 : -1;
	}
	if (!strncmp(cmd, "@actor ", 7)) {
		int index, matched;
		float ax, ay, az;
		matched = sscanf(cmd, "@actor %d %f %f %f %f %f %f", &index, &x, &y, &z, &ax, &ay, &az);
		if (matched != 4 && matched != 7) return -1;
		if (index <= 0 || index >= ge->num_edicts) return -1;
		edict_t *actor = EDICT(index);
		if (!actor->inuse) return -1;
		actor->s.origin[0] = actor->s.old_origin[0] = x;
		actor->s.origin[1] = actor->s.old_origin[1] = y;
		actor->s.origin[2] = actor->s.old_origin[2] = z;
		if (matched == 7) {
			actor->s.angles[0] = ax;
			actor->s.angles[1] = ay;
			actor->s.angles[2] = az;
		}
		PF_linkentity(actor);
		return 1;
	}
	int actor_index;
	int actor_frame = -1;
	if (!strncmp(cmd, "@actorframe ", 12)) {
		if (sscanf(cmd, "@actorframe %d %d", &actor_index, &actor_frame) != 2) return -1;
		if (actor_index <= 0 || actor_index >= ge->num_edicts || actor_frame < 0) return -1;
		edict_t *actor = EDICT(actor_index);
		if (!actor->inuse) return -1;
		actor->s.frame = actor_frame;
		return 1;
	}
	if (!strncmp(cmd, "@actorvelocity ", 15)) {
		if (sscanf(cmd, "@actorvelocity %d %f %f %f", &actor_index, &x, &y, &z) != 4) return -1;
		if (actor_index <= 0 || actor_index >= ge->num_edicts) return -1;
		edict_t *actor = EDICT(actor_index);
		if (!actor->inuse) return -1;
		actor->velocity[0] = x;
		actor->velocity[1] = y;
		actor->velocity[2] = z;
		return 1;
	}
	if (!strncmp(cmd, "@remove ", 8)) {
		if (sscanf(cmd, "@remove %f %f %f", &x, &y, &z) != 3) return -1;
		edict_t *best = NULL;
		float best_dist = 64.0f;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->classname || strncmp(e->classname, "monster_", 8)) continue;
			float dx = e->s.origin[0] - x, dy = e->s.origin[1] - y, dz = e->s.origin[2] - z;
			float dist = sqrtf(dx * dx + dy * dy + dz * dz);
			/* Match LocalHost's first-visited strict `<` tie-break within 64u. */
			if (dist <= 64.0f && (!best || dist < best_dist)) { best = e; best_dist = dist; }
		}
		if (best) G_FreeEdict(best);
		return 1;
	}
	if (!strncmp(cmd, "@hand ", 6)) {
		if (sscanf(cmd, "@hand %d", &count) != 1 || count < 0 || count > 2) return -1;
		player->client->pers.hand = count;
		return 1;
	}
	if (!strncmp(cmd, "@mgshots ", 9)) {
		if (sscanf(cmd, "@mgshots %d", &count) != 1 || count < 0 || count > 9) return -1;
		player->client->machinegun_shots = count;
		return 1;
	}
	if (!strncmp(cmd, "@delta_angles ", 14)) {
		double dx, dy, dz;
		if (sscanf(cmd, "@delta_angles %lf %lf %lf", &dx, &dy, &dz) != 3) return -1;
		if (!isfinite(dx) || !isfinite(dy) || !isfinite(dz)) return -1;
		player->client->ps.pmove.delta_angles[0] = ANGLE2SHORT(dx);
		player->client->ps.pmove.delta_angles[1] = ANGLE2SHORT(dy);
		player->client->ps.pmove.delta_angles[2] = ANGLE2SHORT(dz);
		return 1;
	}
	if (!strncmp(cmd, "@weapon ", 8)) {
		const char *wname = cmd + 8;
		while (*wname && isspace((unsigned char)*wname)) wname++;
		strncpy(name, wname, sizeof(name) - 1);
		name[sizeof(name) - 1] = '\0';
		size_t nlen = strlen(name);
		while (nlen > 0 && isspace((unsigned char)name[nlen - 1])) name[--nlen] = '\0';
		gitem_t *item = FindItem(name);
		if (!item) return -1;
		player->client->pers.weapon = item;
		player->client->newweapon = NULL;
		player->client->weaponstate = WEAPON_READY;
		player->client->ps.gunframe = classic_weapon_idle_frame(item);
		player->client->ps.gunindex = item->view_model ? PF_modelindex(item->view_model) : 0;
		player->client->ammo_index = item->ammo ? ITEM_INDEX(FindItem(item->ammo)) : 0;
		return 1;
	}
	if (!strncmp(cmd, "@ammo ", 6)) {
		if (sscanf(cmd, "@ammo %63s %d", name, &count) != 2 || count < 0) return -1;
		gitem_t *item = FindItem(name);
		if (!item || !(item->flags & IT_AMMO)) return -1;
		int cap = classic_max_ammo(player, item);
		if (cap >= 0 && count > cap) count = cap;
		player->client->pers.inventory[ITEM_INDEX(item)] = count;
		return 1;
	}
	if (!strncmp(cmd, "@armor ", 7)) {
		if (sscanf(cmd, "@armor %31s %d", armor_type, &count) != 2 || count < 0) return -1;
		snprintf(name, sizeof(name), "%s armor", armor_type);
		gitem_t *item = FindItem(name);
		if (!item || !(item->flags & IT_ARMOR)) return -1;
		player->client->pers.inventory[ITEM_INDEX(item)] = count;
		return 1;
	}
	if (!strncmp(cmd, "@maxhealth ", 11)) {
		if (sscanf(cmd, "@maxhealth %d", &count) != 1) return -1;
		if (count > 0) {
			player->max_health = count;
			player->client->pers.max_health = count;
		}
		return 1;
	}
	if (!strncmp(cmd, "@powerarmor ", 12)) {
		if (sscanf(cmd, "@powerarmor %31s %d", armor_type, &count) != 2) return -1;
		if (count != 0 && count != 1) return -1;
		const char *item_name = NULL;
		if (!strcmp(armor_type, "shield")) item_name = "Power Shield";
		else if (!strcmp(armor_type, "screen")) item_name = "Power Screen";
		else return -1;
		gitem_t *item = FindItem((char *)item_name);
		if (!item) return -1;
		if (count == 1) {
			if (player->client->pers.inventory[ITEM_INDEX(item)] < 1) {
				player->client->pers.inventory[ITEM_INDEX(item)] = 1;
			}
			player->flags |= FL_POWER_ARMOR;
		} else {
			player->flags &= ~FL_POWER_ARMOR;
		}
		return 1;
	}
	if (!strncmp(cmd, "@quad ", 6)) {
		float sec;
		if (sscanf(cmd, "@quad %f", &sec) != 1 || !isfinite(sec) || sec < 0.0f) return -1;
		player->client->quad_framenum = (sec > 0.0f) ? (float)(level.framenum + (int)lroundf(sec * 10.0f)) : 0.0f;
		return 1;
	}
	if (!strncmp(cmd, "@invuln ", 8)) {
		float sec;
		if (sscanf(cmd, "@invuln %f", &sec) != 1 || !isfinite(sec) || sec < 0.0f) return -1;
		player->client->invincible_framenum = (sec > 0.0f) ? (float)(level.framenum + (int)lroundf(sec * 10.0f)) : 0.0f;
		return 1;
	}
	if (!strncmp(cmd, "@enviro ", 8)) {
		float sec;
		if (sscanf(cmd, "@enviro %f", &sec) != 1 || !isfinite(sec) || sec < 0.0f) return -1;
		player->client->enviro_framenum = (sec > 0.0f) ? (float)(level.framenum + (int)lroundf(sec * 10.0f)) : 0.0f;
		return 1;
	}
	if (!strncmp(cmd, "@breather ", 10)) {
		float sec;
		if (sscanf(cmd, "@breather %f", &sec) != 1 || !isfinite(sec) || sec < 0.0f) return -1;
		player->client->breather_framenum = (sec > 0.0f) ? (float)(level.framenum + (int)lroundf(sec * 10.0f)) : 0.0f;
		return 1;
	}
	if (!strncmp(cmd, "@serverflags ", 13)) {
		if (sscanf(cmd, "@serverflags %d", &count) != 1) return -1;
		game.serverflags = count;
		return 1;
	}
	if (!strncmp(cmd, "@removebrush ", 13)) {
		if (sscanf(cmd, "@removebrush %63s", model) != 1 || model[0] != '*') return -1;
		int matched = 0;
		for (int i = 1; i < ge->num_edicts; i++) {
			edict_t *e = EDICT(i);
			if (!e->inuse || !e->s.modelindex) continue;
			if (strcmp(configstrings[CS_MODELS + e->s.modelindex], model)) continue;
			matched++;
			G_FreeEdict(e);
		}
		return matched > 0 ? 1 : -1;
	}
	return 0;
}

static qboolean exec_extra_cmds(edict_t *player, const char *extra_cmd) {
	if (!extra_cmd || !extra_cmd[0]) return true;
	qboolean ok = true;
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
		if (*seg) {
			int rc = exec_replay_state_cmd(player, seg);
			if (rc == 0) {
				tokenize(seg);
				ge->ClientCommand(player);
			} else if (rc < 0) {
				ok = false;
			}
		}
		seg = next;
	}
	return ok;
}

typedef struct {
	usercmd_t cmd;
	qboolean is_world_angle;
	double world_angles[3];
} parsed_step_t;

static void resolve_step_angles(const parsed_step_t *step, edict_t *player, usercmd_t *out_cmd) {
	*out_cmd = step->cmd;
	if (step->is_world_angle) {
		for (int i = 0; i < 3; i++) {
			out_cmd->angles[i] = (short)(ANGLE2SHORT(step->world_angles[i]) - player->client->ps.pmove.delta_angles[i]);
		}
	}
}

static qboolean parse_step_line(const char *line, parsed_step_t *out_step, char *out_extra, size_t extra_sz) {
	out_extra[0] = '\0';
	char copy[MAX_EXTRA_CMD];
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
	const char *p = copy;
	while (*p && isspace((unsigned char)*p)) p++;
	qboolean is_world_angle = false;
	if (p[0] == 'A' && (p[1] == ' ' || p[1] == '\t')) {
		is_world_angle = true;
		p += 2;
		while (*p && isspace((unsigned char)*p)) p++;
	}
	int msec = 8, buttons = 0, fwd = 0, side = 0, up = 0, lightlevel = 0;
	double pitch = 0, yaw = 0, roll = 0;
	if (sscanf(p, "%d %d %lf %lf %lf %d %d %d %d", &msec, &buttons, &pitch, &yaw, &roll, &fwd, &side, &up, &lightlevel) < 8 || lightlevel < 0 || lightlevel > 255) {
		return false;
	}
	if (is_world_angle && (!isfinite(pitch) || !isfinite(yaw) || !isfinite(roll))) {
		return false;
	}
	memset(out_step, 0, sizeof(*out_step));
	out_step->is_world_angle = is_world_angle;
	out_step->world_angles[0] = pitch;
	out_step->world_angles[1] = yaw;
	out_step->world_angles[2] = roll;
	out_step->cmd.msec = (byte)msec;
	out_step->cmd.buttons = (byte)buttons;
	if (!is_world_angle) {
		out_step->cmd.angles[0] = (short)ANGLE2SHORT(pitch);
		out_step->cmd.angles[1] = (short)ANGLE2SHORT(yaw);
		out_step->cmd.angles[2] = (short)ANGLE2SHORT(roll);
	}
	out_step->cmd.forwardmove = (short)fwd;
	out_step->cmd.sidemove = (short)side;
	out_step->cmd.upmove = (short)up;
	out_step->cmd.lightlevel = (byte)lightlevel;
	return true;
}

static float prev_mover_origin[MAX_EDICTS][3];
static float prev_mover_angles[MAX_EDICTS][3];
static int prev_mover_modelindex[MAX_EDICTS];
static qboolean prev_mover_valid[MAX_EDICTS];
static char last_frame_moving_movers[1024] = "-";

static float angle_delta_abs(float a, float b) {
	float d = fmodf(b - a, 360.0f);
	if (d > 180.0f) d -= 360.0f;
	if (d < -180.0f) d += 360.0f;
	return fabsf(d);
}

static void run_frame_with_mover_snapshot(void) {
	int snap_count = ge->num_edicts;
	if (snap_count > MAX_EDICTS) snap_count = MAX_EDICTS;
	for (int i = 1; i < snap_count; i++) {
		edict_t *e = EDICT(i);
		if (e->inuse && e->solid != SOLID_TRIGGER && e->s.modelindex > 0 && e->s.modelindex < MAX_MODELS &&
			configstrings[CS_MODELS + e->s.modelindex][0] == '*') {
			prev_mover_origin[i][0] = e->s.origin[0];
			prev_mover_origin[i][1] = e->s.origin[1];
			prev_mover_origin[i][2] = e->s.origin[2];
			prev_mover_angles[i][0] = e->s.angles[0];
			prev_mover_angles[i][1] = e->s.angles[1];
			prev_mover_angles[i][2] = e->s.angles[2];
			prev_mover_modelindex[i] = e->s.modelindex;
			prev_mover_valid[i] = true;
		} else {
			prev_mover_valid[i] = false;
		}
	}

	ge->RunFrame();

	size_t pos = 0;
	last_frame_moving_movers[0] = '\0';
	int after_count = ge->num_edicts;
	if (after_count > snap_count) after_count = snap_count;
	for (int i = 1; i < after_count; i++) {
		if (!prev_mover_valid[i]) continue;
		edict_t *e = EDICT(i);
		if (!e->inuse || e->solid == SOLID_TRIGGER || e->s.modelindex <= 0 || e->s.modelindex >= MAX_MODELS) continue;
		if (e->s.modelindex != prev_mover_modelindex[i]) continue;
		const char *m = configstrings[CS_MODELS + e->s.modelindex];
		if (m[0] != '*') continue;
		qboolean moved =
			fabsf(e->s.origin[0] - prev_mover_origin[i][0]) > 0.05f ||
			fabsf(e->s.origin[1] - prev_mover_origin[i][1]) > 0.05f ||
			fabsf(e->s.origin[2] - prev_mover_origin[i][2]) > 0.05f ||
			angle_delta_abs(prev_mover_angles[i][0], e->s.angles[0]) > 0.5f ||
			angle_delta_abs(prev_mover_angles[i][1], e->s.angles[1]) > 0.5f ||
			angle_delta_abs(prev_mover_angles[i][2], e->s.angles[2]) > 0.5f;
		if (!moved) continue;
		size_t mlen = strlen(m);
		size_t need = (pos > 0 ? 1 : 0) + mlen;
		if (pos + need >= sizeof(last_frame_moving_movers)) break;
		if (pos > 0) last_frame_moving_movers[pos++] = ',';
		memcpy(last_frame_moving_movers + pos, m, mlen);
		pos += mlen;
		last_frame_moving_movers[pos] = '\0';
	}
	if (pos == 0) {
		strcpy(last_frame_moving_movers, "-");
	}
}

static void print_stdio_state(const char *tag, edict_t *player) {
	double dp = SHORT2ANGLE(player->client->ps.pmove.delta_angles[0]);
	double dy = SHORT2ANGLE(player->client->ps.pmove.delta_angles[1]);
	int ammo = player->client->ps.stats[STAT_AMMO];
	int armor = player->client->ps.stats[STAT_ARMOR];
	double mover_disp = 0.0;
	for (int i = 1; i < ge->num_edicts; i++) {
		edict_t *e = EDICT(i);
		if (!e->inuse || e->solid == SOLID_TRIGGER || e->s.modelindex <= 0 || e->s.modelindex >= MAX_MODELS) continue;
		if (configstrings[CS_MODELS + e->s.modelindex][0] != '*') continue;
		mover_disp += fabs(e->s.origin[0]) + fabs(e->s.origin[1]) + fabs(e->s.origin[2]);
	}
	fprintf(stdout,
		"%s %.4f %.4f %.4f %.4f %.4f %.4f %d %d %d %d %d %.4f %.4f %d %d %.2f %d %d %d %s\n",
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
		player->client->ps.gunindex,
		player->client->ps.gunframe,
		(int)player->client->weaponstate,
		last_frame_moving_movers[0] ? last_frame_moving_movers : "-");
	fflush(stdout);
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
	sv_clear_world();
	ge->SpawnEntities((char *)mapname, (char *)entstr, "");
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
				strcpy(last_frame_moving_movers, "-");
				print_stdio_state(is_first ? "READY" : "OK", player);
				char line[MAX_EXTRA_CMD];
				while (fgets(line, sizeof(line), stdin)) {
					if (!strncmp(line, "QUIT", 4)) _exit(1);
					if (!strncmp(line, "RESET", 5)) _exit(0);
					if (!strncmp(line, "CMD ", 4)) {
						fprintf(stdout, exec_extra_cmds(player, line + 4) ? "OK\n" : "ERR replay command failed\n");
						fflush(stdout);
						continue;
					}
					if (!strncmp(line, "STATE", 5)) {
						print_stdio_state("OK", player);
						continue;
					}
					if (!strncmp(line, "STEP ", 5)) {
						parsed_step_t step;
						char extra[MAX_EXTRA_CMD];
						if (parse_step_line(line + 5, &step, extra, sizeof(extra))) {
							exec_extra_cmds(player, extra);
							usercmd_t cmd;
							resolve_step_angles(&step, player, &cmd);
							ge->ClientThink(player, &cmd);
							accum_ms += cmd.msec;
							while (accum_ms >= 100) {
								accum_ms -= 100;
								num_frame_te = 0;
								run_frame_with_mover_snapshot();
								check_level_exited(player);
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
							parsed_step_t step;
							char extra[MAX_EXTRA_CMD];
							if (parse_step_line(line, &step, extra, sizeof(extra))) {
								exec_extra_cmds(player, extra);
								usercmd_t cmd;
								resolve_step_angles(&step, player, &cmd);
								ge->ClientThink(player, &cmd);
								accum_ms += cmd.msec;
								while (accum_ms >= 100) {
									accum_ms -= 100;
									num_frame_te = 0;
									run_frame_with_mover_snapshot();
									check_level_exited(player);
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
						char **tbuf = (n > 0 && n <= 1000000) ? (char **)calloc((size_t)n, sizeof(char *)) : NULL;
						int got = 0;
						qboolean alloc_ok = (n == 0 || tbuf != NULL);
						for (int k = 0; k < n; k++) {
							if (!fgets(line, sizeof(line), stdin)) break;
							if (alloc_ok) {
								tbuf[k] = strdup(line);
								if (!tbuf[k]) alloc_ok = false;
								else got++;
							}
						}
						if (!alloc_ok) {
							for (int k = 0; k < got; k++) free(tbuf[k]);
							free(tbuf);
							fprintf(stderr, "TRIAL: allocation failed for %d lines\n", n);
							fprintf(stdout, "ERR TRIAL allocation failed for %d lines\n", n);
							fflush(stdout);
							continue;
						}
						fflush(stdout);
						pid_t tpid = fork();
						if (tpid == 0) {
							for (int k = 0; k < got; k++) {
								parsed_step_t step;
								char extra[MAX_EXTRA_CMD];
								if (parse_step_line(tbuf[k], &step, extra, sizeof(extra))) {
									exec_extra_cmds(player, extra);
									usercmd_t cmd;
									resolve_step_angles(&step, player, &cmd);
									ge->ClientThink(player, &cmd);
									accum_ms += cmd.msec;
									while (accum_ms >= 100) {
										accum_ms -= 100;
										num_frame_te = 0;
										run_frame_with_mover_snapshot();
										check_level_exited(player);
										print_stdio_state("F", player);
										if (level_exited) break;
									}
								}
								if (level_exited) break;
							}
							print_stdio_state("S", player);
							_exit(0);
						}
						if (tpid > 0) {
							int tstatus = 0;
							waitpid(tpid, &tstatus, 0);
							if (!WIFEXITED(tstatus) || WEXITSTATUS(tstatus) != 0) {
								fprintf(stdout, "S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -\n");
								fflush(stdout);
							}
						} else {
							perror("fork");
							fprintf(stdout, "S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -\n");
							fflush(stdout);
						}
						for (int k = 0; k < got; k++) free(tbuf[k]);
						free(tbuf);
						continue;
					}
					if (!strncmp(line, "TRIALS ", 7)) {
						int num_trials = -1, workers = 16;
						int parsed_hdr = sscanf(line + 7, "%d %d", &num_trials, &workers);
						if (parsed_hdr < 1 || num_trials < 0 || num_trials > 1024) {
							fprintf(stdout, "ERR TRIALS invalid count\n");
							fflush(stdout);
							continue;
						}
						if (parsed_hdr < 2) workers = 16;
						if (workers < 1) workers = 1;
						if (workers > 64) workers = 64;
						if (num_trials == 0) {
							fputs("ENDTRIALS\n", stdout);
							fflush(stdout);
							continue;
						}

						char ***tbufs = (char ***)calloc((size_t)num_trials, sizeof(char **));
						int *tcounts = (int *)calloc((size_t)num_trials, sizeof(int));
						char **outputs = (char **)calloc((size_t)num_trials, sizeof(char *));
						size_t *out_lens = (size_t *)calloc((size_t)num_trials, sizeof(size_t));
						size_t *out_caps = (size_t *)calloc((size_t)num_trials, sizeof(size_t));
						qboolean ok = (tbufs && tcounts && outputs && out_lens && out_caps);
						qboolean framing_ok = true;
						const char *err_msg = "TRIALS allocation failed";

						for (int i = 0; i < num_trials && framing_ok; i++) {
							if (!fgets(line, sizeof(line), stdin) || strncmp(line, "LINES ", 6) != 0) {
								ok = false;
								framing_ok = false;
								err_msg = "TRIALS expected LINES header";
								break;
							}
							int n = atoi(line + 6);
							if (n < 0 || n > 1000000) {
								ok = false;
								framing_ok = false;
								err_msg = "TRIALS invalid LINES count";
								break;
							}
							char **tb = (ok && n > 0) ? (char **)calloc((size_t)n, sizeof(char *)) : NULL;
							if (ok && n > 0 && !tb) {
								ok = false;
								err_msg = "TRIALS allocation failed";
							}
							int got = 0;
							for (int k = 0; k < n; k++) {
								if (!fgets(line, sizeof(line), stdin)) {
									ok = false;
									framing_ok = false;
									err_msg = "TRIALS unexpected EOF";
									break;
								}
								if (ok && tb) {
									tb[k] = strdup(line);
									if (!tb[k]) {
										ok = false;
										err_msg = "TRIALS allocation failed";
									} else {
										got++;
									}
								}
							}
							if (tb) {
								tbufs[i] = tb;
								tcounts[i] = got;
							}
						}

						if (!ok) {
							fprintf(stdout, "ERR %s\n", err_msg);
							fflush(stdout);
							if (tbufs && tcounts) {
								for (int i = 0; i < num_trials; i++) {
									if (tbufs[i]) {
										for (int k = 0; k < tcounts[i]; k++) free(tbufs[i][k]);
										free(tbufs[i]);
									}
								}
							}
							free(tbufs);
							free(tcounts);
							free(outputs);
							free(out_lens);
							free(out_caps);
							continue;
						}

						static const char SENTINEL_LINE[] = "S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -\n";
						const size_t sentinel_len = sizeof(SENTINEL_LINE) - 1;
						typedef struct { pid_t pid; int fd; int trial_idx; qboolean oom; } trial_slot_t;
						trial_slot_t slots[64];
						for (int s = 0; s < workers; s++) {
							slots[s].pid = -1;
							slots[s].fd = -1;
							slots[s].trial_idx = -1;
							slots[s].oom = false;
						}

						fflush(stdout);
						fflush(stderr);
						int next_idx = 0;
						int active = 0;
						int completed = 0;
						while (completed < num_trials) {
							while (active < workers && next_idx < num_trials) {
								int s = 0;
								while (s < workers && slots[s].fd >= 0) s++;
								int pfd[2];
								if (pipe(pfd) < 0) {
									outputs[next_idx] = strdup(SENTINEL_LINE);
									out_lens[next_idx] = outputs[next_idx] ? sentinel_len : 0;
									out_caps[next_idx] = outputs[next_idx] ? sentinel_len + 1 : 0;
									next_idx++;
									completed++;
									continue;
								}
								pid_t tpid = fork();
								if (tpid < 0) {
									close(pfd[0]);
									close(pfd[1]);
									outputs[next_idx] = strdup(SENTINEL_LINE);
									out_lens[next_idx] = outputs[next_idx] ? sentinel_len : 0;
									out_caps[next_idx] = outputs[next_idx] ? sentinel_len + 1 : 0;
									next_idx++;
									completed++;
									continue;
								}
								if (tpid == 0) {
									close(pfd[0]);
									for (int j = 0; j < workers; j++) {
										if (slots[j].fd >= 0) close(slots[j].fd);
									}
									if (dup2(pfd[1], STDOUT_FILENO) < 0) _exit(2);
									close(pfd[1]);
									char **tb = tbufs[next_idx];
									int got = tcounts[next_idx];
									for (int k = 0; k < got; k++) {
										parsed_step_t step;
										char extra[MAX_EXTRA_CMD];
										if (parse_step_line(tb[k], &step, extra, sizeof(extra))) {
											exec_extra_cmds(player, extra);
											usercmd_t cmd;
											resolve_step_angles(&step, player, &cmd);
											ge->ClientThink(player, &cmd);
											accum_ms += cmd.msec;
											while (accum_ms >= 100) {
												accum_ms -= 100;
												num_frame_te = 0;
												run_frame_with_mover_snapshot();
												check_level_exited(player);
												print_stdio_state("F", player);
												if (level_exited) break;
											}
										}
										if (level_exited) break;
									}
									print_stdio_state("S", player);
									fflush(stdout);
									_exit(0);
								}
								close(pfd[1]);
								slots[s].pid = tpid;
								slots[s].fd = pfd[0];
								slots[s].trial_idx = next_idx;
								slots[s].oom = false;
								active++;
								next_idx++;
							}
							if (active == 0) break;

							struct pollfd pfds[64];
							int pmap[64];
							nfds_t nfds = 0;
							for (int s = 0; s < workers; s++) {
								if (slots[s].fd >= 0) {
									pfds[nfds].fd = slots[s].fd;
									pfds[nfds].events = POLLIN;
									pfds[nfds].revents = 0;
									pmap[nfds] = s;
									nfds++;
								}
							}
							int pr = poll(pfds, nfds, -1);
							if (pr < 0) {
								if (errno == EINTR) continue;
								break;
							}
							char chunk[16384];
							for (nfds_t p = 0; p < nfds; p++) {
								if (!(pfds[p].revents & (POLLIN | POLLHUP | POLLERR))) continue;
								int s = pmap[p];
								int idx = slots[s].trial_idx;
								ssize_t r = read(slots[s].fd, chunk, sizeof(chunk));
								if (r > 0) {
									if (!slots[s].oom) {
										size_t need = out_lens[idx] + (size_t)r + 1;
										if (need > out_caps[idx]) {
											size_t new_cap = out_caps[idx] ? out_caps[idx] * 2 : 4096;
											while (new_cap < need) new_cap *= 2;
											char *nb = (char *)realloc(outputs[idx], new_cap);
											if (!nb) {
												slots[s].oom = true;
											} else {
												outputs[idx] = nb;
												out_caps[idx] = new_cap;
											}
										}
										if (!slots[s].oom) {
											memcpy(outputs[idx] + out_lens[idx], chunk, (size_t)r);
											out_lens[idx] += (size_t)r;
											outputs[idx][out_lens[idx]] = '\0';
										}
									}
								} else if (r < 0 && errno == EINTR) {
									continue;
								} else {
									close(slots[s].fd);
									slots[s].fd = -1;
									active--;
									int tstatus = 0;
									while (waitpid(slots[s].pid, &tstatus, 0) < 0 && errno == EINTR) {}
									slots[s].pid = -1;
									if (slots[s].oom || r < 0 || !WIFEXITED(tstatus) || WEXITSTATUS(tstatus) != 0 || out_lens[idx] == 0) {
										free(outputs[idx]);
										outputs[idx] = strdup(SENTINEL_LINE);
										out_lens[idx] = outputs[idx] ? sentinel_len : 0;
										out_caps[idx] = outputs[idx] ? sentinel_len + 1 : 0;
									}
									completed++;
								}
							}
						}
						for (int s = 0; s < workers; s++) {
							if (slots[s].fd >= 0 || slots[s].pid > 0) {
								int idx = slots[s].trial_idx;
								if (slots[s].fd >= 0) {
									close(slots[s].fd);
									slots[s].fd = -1;
								}
								if (slots[s].pid > 0) {
									int tstatus = 0;
									while (waitpid(slots[s].pid, &tstatus, 0) < 0 && errno == EINTR) {}
									slots[s].pid = -1;
								}
								if (idx >= 0 && idx < num_trials) {
									free(outputs[idx]);
									outputs[idx] = strdup(SENTINEL_LINE);
									out_lens[idx] = outputs[idx] ? sentinel_len : 0;
									out_caps[idx] = outputs[idx] ? sentinel_len + 1 : 0;
								}
							}
						}

						for (int i = 0; i < num_trials; i++) {
							fprintf(stdout, "T %d\n", i);
							if (out_lens[i] > 0 && outputs[i]) {
								fwrite(outputs[i], 1, out_lens[i], stdout);
								if (outputs[i][out_lens[i] - 1] != '\n') fputc('\n', stdout);
							} else {
								fputs(SENTINEL_LINE, stdout);
							}
						}
						fputs("ENDTRIALS\n", stdout);
						fflush(stdout);

						for (int i = 0; i < num_trials; i++) {
							if (tbufs[i]) {
								for (int k = 0; k < tcounts[i]; k++) free(tbufs[i][k]);
								free(tbufs[i]);
							}
							free(outputs[i]);
						}
						free(tbufs);
						free(tcounts);
						free(outputs);
						free(out_lens);
						free(out_caps);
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
			exec_extra_cmds(player, route_entries[i].extra_cmd);
		} else {
			cmd.msec = 100;
		}
		ge->ClientThink(player, &cmd);
		accum_ms += cmd.msec;
		while (accum_ms >= 100) {
			accum_ms -= 100;
			ge->RunFrame();
			check_level_exited(player);
			server_frame++;
			dump_frame(out, server_frame, server_frame * 0.1, player);
			if (level_exited) break;
		}
		if (level_exited) break;
	}

	fclose(out);
	ge->Shutdown();
	return 0;
}
