/*
 * q2ref-soft: standalone line-oriented stdin -> JSON-lines stdout harness linking id's unmodified
 * Quake 2 3.21 ref_soft (C_ONLY, REF_HARD_LINKED).
 *
 * Usage: q2ref-soft <basedir_or_pak>
 */
#include "../../.id-source/full/ref_soft/r_local.h"

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <setjmp.h>
#include <sys/stat.h>
#include <sys/time.h>

extern refexport_t GetRefAPI(refimport_t rimp);

/* ---------------------------------------------------------------------- error recovery */

static int in_cmd;
static jmp_buf cmd_jmp;
static char cmd_err[1024];

static void json_str(FILE *f, const char *s) {
	if (!s) { fputs("null", f); return; }
	fputc('"', f);
	for (; *s; s++) {
		unsigned char c = (unsigned char)*s;
		if (c == '"' || c == '\\') { fputc('\\', f); fputc(c, f); }
		else if (c == '\b') fputs("\\b", f);
		else if (c == '\f') fputs("\\f", f);
		else if (c == '\n') fputs("\\n", f);
		else if (c == '\r') fputs("\\r", f);
		else if (c == '\t') fputs("\\t", f);
		else if (c < 0x20 || c >= 0x7f) fprintf(f, "\\u%04x", c);
		else fputc(c, f);
	}
	fputc('"', f);
}

static void emit_error(const char *msg) {
	fputs("{\"error\":", stdout);
	json_str(stdout, msg);
	fputs("}\n", stdout);
	fflush(stdout);
}

static void fail_error(const char *fmt, va_list ap) {
	vsnprintf(cmd_err, sizeof(cmd_err), fmt, ap);
	if (in_cmd) longjmp(cmd_jmp, 1);
	fprintf(stderr, "Sys_Error: %s\n", cmd_err);
	exit(1);
}

/* ---------------------------------------------------------------------- base64 */

static const char b64_enc[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static void json_b64(FILE *f, const byte *data, size_t len) {
	size_t i;
	fputc('"', f);
	for (i = 0; i < len; i += 3) {
		unsigned v = ((unsigned)data[i]) << 16;
		if (i + 1 < len) v |= ((unsigned)data[i + 1]) << 8;
		if (i + 2 < len) v |= (unsigned)data[i + 2];
		fputc(b64_enc[(v >> 18) & 63], f);
		fputc(b64_enc[(v >> 12) & 63], f);
		fputc((i + 1 < len) ? b64_enc[(v >> 6) & 63] : '=', f);
		fputc((i + 2 < len) ? b64_enc[v & 63] : '=', f);
	}
	fputc('"', f);
}

static int b64_val(unsigned char c) {
	if (c >= 'A' && c <= 'Z') return c - 'A';
	if (c >= 'a' && c <= 'z') return c - 'a' + 26;
	if (c >= '0' && c <= '9') return c - '0' + 52;
	if (c == '+') return 62;
	if (c == '/') return 63;
	return -1;
}

static int b64_decode(const char *in, byte *out, size_t max_out) {
	unsigned buf = 0;
	int bits = 0;
	size_t out_len = 0;
	int saw_pad = 0;

	for (; *in; in++) {
		unsigned char c = (unsigned char)*in;
		int v;
		if (isspace(c)) continue;
		if (c == '=') { saw_pad = 1; continue; }
		if (saw_pad) return -1;
		v = b64_val(c);
		if (v < 0) return -1;
		buf = (buf << 6) | (unsigned)v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			if (out_len >= max_out) return -1;
			out[out_len++] = (byte)((buf >> bits) & 0xff);
		}
	}
	return (int)out_len;
}

/* ---------------------------------------------------------------------- platform symbols */

int Sys_Milliseconds(void) {
	struct timeval tp;
	static int secbase;
	gettimeofday(&tp, NULL);
	if (!secbase) {
		secbase = (int)tp.tv_sec;
		return (int)(tp.tv_usec / 1000);
	}
	return (int)(tp.tv_sec - secbase) * 1000 + (int)(tp.tv_usec / 1000);
}

void Sys_Mkdir(char *path) {
	mkdir(path, 0777);
}

void Sys_Error(char *error, ...) {
	va_list ap;
	va_start(ap, error);
	fail_error(error, ap);
	va_end(ap);
}

void Com_Printf(char *fmt, ...) {
	if (!getenv("Q2REF_SOFT_LOG")) return;
	va_list ap;
	va_start(ap, fmt);
	vfprintf(stderr, fmt, ap);
	va_end(ap);
}

char *strlwr(char *s) {
	char *p;
	for (p = s; *p; p++) *p = (char)tolower((unsigned char)*p);
	return s;
}

/* 32-byte-aligned hunk allocator matching demo_harness.c */
static byte *hunk_base;
static int hunk_max, hunk_cur;
#define HUNK_HEADER 32

void *Hunk_Begin(int maxsize) {
	hunk_max = maxsize;
	hunk_cur = 0;
	hunk_base = calloc(1, (size_t)maxsize + HUNK_HEADER);
	if (!hunk_base) Sys_Error("Hunk_Begin: out of memory (%d)", maxsize);
	return hunk_base + HUNK_HEADER;
}

void *Hunk_Alloc(int size) {
	byte *buf;
	size = (size + 31) & ~31;
	if (hunk_cur + size > hunk_max) Sys_Error("Hunk_Alloc overflow");
	buf = hunk_base + HUNK_HEADER + hunk_cur;
	hunk_cur += size;
	return buf;
}

int Hunk_End(void) {
	return hunk_cur;
}

void Hunk_Free(void *base) {
	if (base) free((byte *)base - HUNK_HEADER);
}

/* ---------------------------------------------------------------------- PAK / loose FS */

typedef struct {
	char name[57];
	int filepos;
	int filelen;
} pak_entry_t;

typedef struct {
	FILE *fp;
	pak_entry_t *entries;
	int num_entries;
} pak_t;

#define MAX_LAYERS 4
typedef struct {
	char dir[1024];
	pak_t *paks;
	int num_paks;
	int cap_paks;
} fs_layer_t;
static fs_layer_t layers[MAX_LAYERS];
static int num_layers;
static char active_gamedir[128] = "baseq2";

#define MAX_OVERRIDES 16
typedef struct {
	char vpath[MAX_OSPATH];
	char hostpath[2048];
} file_override_t;
static file_override_t overrides[MAX_OVERRIDES];
static int num_overrides;

static void normalize_path(const char *in, char *out, size_t out_size) {
	size_t i = 0;
	while (*in == '/' || *in == '\\') in++;
	if (in[0] == '.' && (in[1] == '/' || in[1] == '\\')) in += 2;
	while (*in && i + 1 < out_size) {
		out[i++] = (*in == '\\') ? '/' : *in;
		in++;
	}
	out[i] = '\0';
}

static int read_le32(const byte *p) {
	return (int)((unsigned)p[0] | ((unsigned)p[1] << 8) | ((unsigned)p[2] << 16) | ((unsigned)p[3] << 24));
}

static int load_pak(fs_layer_t *layer, const char *path) {
	FILE *fp;
	byte header[12];
	int dirofs, dirlen, n, i;
	byte *raw_dir;
	pak_t *pak;

	if (layer->num_paks >= layer->cap_paks) {
		int new_cap = layer->cap_paks ? layer->cap_paks * 2 : 16;
		pak_t *grown = realloc(layer->paks, (size_t)new_cap * sizeof(pak_t));
		if (!grown) return 0;
		layer->paks = grown;
		layer->cap_paks = new_cap;
	}
	fp = fopen(path, "rb");
	if (!fp) return 0;
	if (fread(header, 1, 12, fp) != 12 || memcmp(header, "PACK", 4) != 0) {
		fclose(fp);
		return 0;
	}
	dirofs = read_le32(header + 4);
	dirlen = read_le32(header + 8);
	if (dirofs < 0 || dirlen < 0 || (dirlen % 64) != 0) {
		fclose(fp);
		return 0;
	}
	n = dirlen / 64;
	if (fseek(fp, dirofs, SEEK_SET) != 0) {
		fclose(fp);
		return 0;
	}
	raw_dir = malloc((size_t)dirlen);
	if (!raw_dir || (dirlen > 0 && fread(raw_dir, 1, (size_t)dirlen, fp) != (size_t)dirlen)) {
		free(raw_dir);
		fclose(fp);
		return 0;
	}
	pak = &layer->paks[layer->num_paks];
	pak->fp = fp;
	pak->num_entries = n;
	pak->entries = calloc((size_t)(n > 0 ? n : 1), sizeof(pak_entry_t));
	if (!pak->entries) {
		free(raw_dir);
		fclose(fp);
		return 0;
	}
	for (i = 0; i < n; i++) {
		const byte *e = raw_dir + i * 64;
		char raw_name[57];
		memcpy(raw_name, e, 56);
		raw_name[56] = '\0';
		normalize_path(raw_name, pak->entries[i].name, sizeof(pak->entries[i].name));
		pak->entries[i].filepos = read_le32(e + 56);
		pak->entries[i].filelen = read_le32(e + 60);
	}
	free(raw_dir);
	layer->num_paks++;
	return 1;
}

static int is_numbered_pak(const char *name) {
	return tolower((unsigned char)name[0]) == 'p' &&
		tolower((unsigned char)name[1]) == 'a' &&
		tolower((unsigned char)name[2]) == 'k' &&
		name[3] >= '0' && name[3] <= '9' &&
		strcasecmp(name + 4, ".pak") == 0;
}

static int cmp_str_ptr(const void *a, const void *b) {
	const char *sa = *(const char *const *)a;
	const char *sb = *(const char *const *)b;
	return strcasecmp(sa, sb);
}

static void load_dir_layer(const char *dir_path) {
	struct stat st;
	fs_layer_t *layer;
	DIR *dp;
	char **extras = NULL;
	int n_extras = 0, cap_extras = 0, i;
	char pak_path[1200];

	if (num_layers >= MAX_LAYERS) return;
	if (stat(dir_path, &st) != 0 || !S_ISDIR(st.st_mode)) return;

	layer = &layers[num_layers++];
	snprintf(layer->dir, sizeof(layer->dir), "%s", dir_path);
	layer->paks = NULL;
	layer->num_paks = 0;
	layer->cap_paks = 0;

	/* Load non-pak[0-9].pak archives first (sorted lex), then pak0..pak9 so pak9..pak0 win. */
	dp = opendir(dir_path);
	if (dp) {
		struct dirent *de;
		while ((de = readdir(dp)) != NULL) {
			size_t len = strlen(de->d_name);
			if (len > 4 && strcasecmp(de->d_name + len - 4, ".pak") == 0 && !is_numbered_pak(de->d_name)) {
				if (n_extras >= cap_extras) {
					int new_cap = cap_extras ? cap_extras * 2 : 16;
					char **grown = realloc(extras, (size_t)new_cap * sizeof(char *));
					if (!grown) continue;
					extras = grown;
					cap_extras = new_cap;
				}
				extras[n_extras] = strdup(de->d_name);
				if (extras[n_extras]) n_extras++;
			}
		}
		closedir(dp);
	}
	if (n_extras > 1) qsort(extras, (size_t)n_extras, sizeof(extras[0]), cmp_str_ptr);
	for (i = 0; i < n_extras; i++) {
		snprintf(pak_path, sizeof(pak_path), "%s/%s", dir_path, extras[i]);
		load_pak(layer, pak_path);
		free(extras[i]);
	}
	free(extras);
	for (i = 0; i < 10; i++) {
		snprintf(pak_path, sizeof(pak_path), "%s/pak%d.pak", dir_path, i);
		load_pak(layer, pak_path);
	}
}

static void init_fs(const char *arg, const char *game) {
	struct stat st;
	if (stat(arg, &st) != 0) {
		fprintf(stderr, "q2ref-soft: cannot access %s: %s\n", arg, strerror(errno));
		exit(1);
	}
	num_layers = 0;
	if (game && game[0]) snprintf(active_gamedir, sizeof(active_gamedir), "%s", game);
	else snprintf(active_gamedir, sizeof(active_gamedir), "baseq2");

	if (S_ISREG(st.st_mode)) {
		fs_layer_t *layer = &layers[num_layers++];
		layer->dir[0] = '\0';
		layer->paks = NULL;
		layer->num_paks = 0;
		layer->cap_paks = 0;
		if (!load_pak(layer, arg)) {
			fprintf(stderr, "q2ref-soft: failed to load pak %s\n", arg);
			exit(1);
		}
	} else {
		char dir_path[1200];
		if (game && game[0] && strcasecmp(game, "baseq2") != 0) {
			snprintf(dir_path, sizeof(dir_path), "%s/%s", arg, game);
			load_dir_layer(dir_path);
		}
		snprintf(dir_path, sizeof(dir_path), "%s/baseq2", arg);
		load_dir_layer(dir_path);
		if (num_layers == 0) {
			fprintf(stderr, "q2ref-soft: no baseq2/ directory under %s\n", arg);
			exit(1);
		}
	}
}

static int load_loose_file(const char *full, void **buf) {
	FILE *fp = fopen(full, "rb");
	long len;
	if (!fp) return -1;
	if (fseek(fp, 0, SEEK_END) == 0 && (len = ftell(fp)) >= 0 && fseek(fp, 0, SEEK_SET) == 0) {
		if (!buf) {
			fclose(fp);
			return (int)len;
		}
		byte *data = malloc((size_t)len + 1);
		if (!data) {
			fclose(fp);
			Sys_Error("FS_LoadFile: out of memory (%ld)", len);
		}
		if (len > 0 && fread(data, 1, (size_t)len, fp) != (size_t)len) {
			free(data);
			fclose(fp);
			return -1;
		}
		data[len] = '\0';
		fclose(fp);
		*buf = data;
		return (int)len;
	}
	fclose(fp);
	return -1;
}

static int ri_FS_LoadFile(char *name, void **buf) {
	char norm[MAX_OSPATH];
	char norm_low[MAX_OSPATH];
	int l, p, i, has_upper = 0;

	if (buf) *buf = NULL;
	if (!name || !name[0]) return -1;
	normalize_path(name, norm, sizeof(norm));
	for (i = 0; norm[i]; i++) {
		unsigned char c = (unsigned char)norm[i];
		norm_low[i] = (char)tolower(c);
		if (norm_low[i] != norm[i]) has_upper = 1;
	}
	norm_low[i] = '\0';

	/* Check explicit map_file overrides newest first (used for procedural fuzzer BSPs). */
	for (i = num_overrides - 1; i >= 0; i--) {
		if (strcasecmp(overrides[i].vpath, norm) == 0) {
			return load_loose_file(overrides[i].hostpath, buf);
		}
	}

	/* Search layers highest priority first: active mod (if not baseq2), then baseq2. */
	for (l = 0; l < num_layers; l++) {
		fs_layer_t *layer = &layers[l];
		if (layer->dir[0]) {
			char full[2048];
			int len;
			snprintf(full, sizeof(full), "%s/%s", layer->dir, norm);
			len = load_loose_file(full, buf);
			if (len >= 0) return len;
			if (has_upper) {
				snprintf(full, sizeof(full), "%s/%s", layer->dir, norm_low);
				len = load_loose_file(full, buf);
				if (len >= 0) return len;
			}
		}
		for (p = layer->num_paks - 1; p >= 0; p--) {
			pak_t *pak = &layer->paks[p];
			for (i = 0; i < pak->num_entries; i++) {
				if (strcasecmp(pak->entries[i].name, norm) == 0) {
					int pos = pak->entries[i].filepos;
					int len = pak->entries[i].filelen;
					if (len < 0 || pos < 0) return -1;
					if (!buf) return len;
					byte *data = malloc((size_t)len + 1);
					if (!data) Sys_Error("FS_LoadFile: out of memory (%d)", len);
					if (fseek(pak->fp, pos, SEEK_SET) != 0 ||
						(len > 0 && fread(data, 1, (size_t)len, pak->fp) != (size_t)len)) {
						free(data);
						return -1;
					}
					data[len] = '\0';
					*buf = data;
					return len;
				}
			}
		}
	}

	return -1;
}

static void ri_FS_FreeFile(void *buf) {
	free(buf);
}

static char *ri_FS_Gamedir(void) {
	return active_gamedir;
}

/* ---------------------------------------------------------------------- cvars */

#define MAX_CVARS 256
static cvar_t cvars[MAX_CVARS];
static int num_cvars;

static char *dup_str(const char *s) {
	size_t n = strlen(s ? s : "");
	char *copy = malloc(n + 1);
	if (!copy) Sys_Error("dup_str: out of memory");
	memcpy(copy, s ? s : "", n + 1);
	return copy;
}

static cvar_t *find_cvar(const char *name) {
	int i;
	for (i = 0; i < num_cvars; i++) {
		if (strcasecmp(cvars[i].name, name) == 0) return &cvars[i];
	}
	return NULL;
}

static cvar_t *ri_Cvar_Get(char *name, char *value, int flags) {
	cvar_t *c = find_cvar(name);
	if (c) {
		c->flags |= flags;
		return c;
	}
	if (num_cvars >= MAX_CVARS) Sys_Error("MAX_CVARS exceeded");
	c = &cvars[num_cvars++];
	memset(c, 0, sizeof(*c));
	c->name = dup_str(name);
	c->string = dup_str(value ? value : "");
	c->value = (float)atof(c->string);
	c->flags = flags;
	c->modified = true;
	return c;
}

static cvar_t *ri_Cvar_Set(char *name, char *value) {
	cvar_t *c = find_cvar(name);
	if (!c) return ri_Cvar_Get(name, value, 0);
	free(c->string);
	c->string = dup_str(value ? value : "");
	c->value = (float)atof(c->string);
	c->modified = true;
	return c;
}

static void ri_Cvar_SetValue(char *name, float value) {
	char val[64];
	if (value == (float)(int)value)
		snprintf(val, sizeof(val), "%d", (int)value);
	else
		snprintf(val, sizeof(val), "%.9g", value);
	ri_Cvar_Set(name, val);
}

/* ---------------------------------------------------------------------- refimport stubs */

static void ri_Sys_Error(int err_level, char *str, ...) {
	va_list ap;
	(void)err_level;
	va_start(ap, str);
	fail_error(str, ap);
	va_end(ap);
}

static void ri_Con_Printf(int print_level, char *str, ...) {
	va_list ap;
	(void)print_level;
	if (!getenv("Q2REF_SOFT_LOG")) return;
	va_start(ap, str);
	vfprintf(stderr, str, ap);
	va_end(ap);
}

static void ri_Cmd_AddCommand(char *name, void (*cmd)(void)) { (void)name; (void)cmd; }
static void ri_Cmd_RemoveCommand(char *name) { (void)name; }
static int ri_Cmd_Argc(void) { return 0; }
static char *ri_Cmd_Argv(int i) { (void)i; return ""; }
static void ri_Cmd_ExecuteText(int exec_when, char *text) { (void)exec_when; (void)text; }
static void ri_Vid_MenuInit(void) {}
static void ri_Vid_NewWindow(int width, int height) { (void)width; (void)height; }

typedef struct {
	const char *description;
	int width, height;
	int mode;
} vidmode_t;

static const vidmode_t vid_modes[] = {
	{ "Mode 0: 320x240",   320,  240,  0 },
	{ "Mode 1: 400x300",   400,  300,  1 },
	{ "Mode 2: 512x384",   512,  384,  2 },
	{ "Mode 3: 640x480",   640,  480,  3 },
	{ "Mode 4: 800x600",   800,  600,  4 },
	{ "Mode 5: 960x720",   960,  720,  5 },
	{ "Mode 6: 1024x768",  1024, 768,  6 },
	{ "Mode 7: 1152x864",  1152, 864,  7 },
	{ "Mode 8: 1280x960",  1280, 960,  8 },
	{ "Mode 9: 1600x1200", 1600, 1200, 9 }
};
#define VID_NUM_MODES ((int)(sizeof(vid_modes) / sizeof(vid_modes[0])))

static qboolean ri_Vid_GetModeInfo(int *width, int *height, int mode) {
	if (mode < 0 || mode >= VID_NUM_MODES) return false;
	*width = vid_modes[mode].width;
	*height = vid_modes[mode].height;
	return true;
}

/* ---------------------------------------------------------------------- SWimp */

static byte cur_palette[256 * 4];

int SWimp_Init(void *hInstance, void *wndProc) {
	(void)hInstance;
	(void)wndProc;
	return true;
}

void SWimp_Shutdown(void) {
	if (vid.buffer) {
		free(vid.buffer);
		vid.buffer = NULL;
	}
}

void SWimp_AppActivate(qboolean active) {
	(void)active;
}

rserr_t SWimp_SetMode(int *pwidth, int *pheight, int mode, qboolean fullscreen) {
	int w, h;
	(void)fullscreen;

	if (!ri_Vid_GetModeInfo(&w, &h, mode))
		return rserr_invalid_mode;

	if (vid.buffer) {
		free(vid.buffer);
		vid.buffer = NULL;
	}
	vid.buffer = calloc(1, (size_t)w * (size_t)h);
	if (!vid.buffer)
		ri_Sys_Error(ERR_FATAL, "SWimp_SetMode: out of memory (%dx%d)", w, h);

	vid.rowbytes = w;
	vid.width = *pwidth = w;
	vid.height = *pheight = h;
	ri_Vid_NewWindow(w, h);
	return rserr_ok;
}

void SWimp_SetPalette(const unsigned char *pal) {
	if (!pal) return;
	memcpy(cur_palette, pal, sizeof(cur_palette));
}

void SWimp_EndFrame(void) {}

/* ---------------------------------------------------------------------- minimal JSON parser */

typedef struct {
	const char *s;
	char err[256];
	int failed;
} jp_t;

static void jp_fail(jp_t *jp, const char *fmt, ...) {
	va_list ap;
	if (jp->failed) return;
	jp->failed = 1;
	va_start(ap, fmt);
	vsnprintf(jp->err, sizeof(jp->err), fmt, ap);
	va_end(ap);
}

static void jp_ws(jp_t *jp) {
	while (*jp->s == ' ' || *jp->s == '\t' || *jp->s == '\r' || *jp->s == '\n')
		jp->s++;
}

static int jp_match(jp_t *jp, char c) {
	jp_ws(jp);
	if (*jp->s == c) {
		jp->s++;
		return 1;
	}
	return 0;
}

static int jp_expect(jp_t *jp, char c) {
	if (!jp_match(jp, c)) {
		jp_fail(jp, "expected '%c'", c);
		return 0;
	}
	return 1;
}

static int hex_nibble(unsigned char c) {
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	return -1;
}

static int jp_hex4(const char *p, unsigned *out) {
	unsigned v = 0;
	int i;
	for (i = 0; i < 4; i++) {
		int d = hex_nibble((unsigned char)p[i]);
		if (d < 0) return 0;
		v = (v << 4) | (unsigned)d;
	}
	*out = v;
	return 1;
}

static void jp_append_byte(char *out, size_t out_size, size_t *len, unsigned char b, jp_t *jp) {
	if (!out) return;
	if (*len + 1 >= out_size) {
		jp_fail(jp, "string too long");
		return;
	}
	out[(*len)++] = (char)b;
}

static void jp_append_utf8(char *out, size_t out_size, size_t *len, unsigned cp, jp_t *jp) {
	if (cp == 0) {
		jp_fail(jp, "embedded NUL in JSON string");
		return;
	}
	if (cp <= 0x7f) {
		jp_append_byte(out, out_size, len, (unsigned char)cp, jp);
	} else if (cp <= 0x7ff) {
		jp_append_byte(out, out_size, len, (unsigned char)(0xc0 | (cp >> 6)), jp);
		jp_append_byte(out, out_size, len, (unsigned char)(0x80 | (cp & 0x3f)), jp);
	} else if (cp <= 0xffff) {
		jp_append_byte(out, out_size, len, (unsigned char)(0xe0 | (cp >> 12)), jp);
		jp_append_byte(out, out_size, len, (unsigned char)(0x80 | ((cp >> 6) & 0x3f)), jp);
		jp_append_byte(out, out_size, len, (unsigned char)(0x80 | (cp & 0x3f)), jp);
	} else if (cp <= 0x10ffff) {
		jp_append_byte(out, out_size, len, (unsigned char)(0xf0 | (cp >> 18)), jp);
		jp_append_byte(out, out_size, len, (unsigned char)(0x80 | ((cp >> 12) & 0x3f)), jp);
		jp_append_byte(out, out_size, len, (unsigned char)(0x80 | ((cp >> 6) & 0x3f)), jp);
		jp_append_byte(out, out_size, len, (unsigned char)(0x80 | (cp & 0x3f)), jp);
	} else {
		jp_fail(jp, "invalid Unicode codepoint");
	}
}

/* Parses a JSON string; if out is NULL, validates and skips without storing. */
static int jp_parse_string_buf(jp_t *jp, char *out, size_t out_size) {
	size_t len = 0;
	if (!jp_expect(jp, '"')) return 0;
	while (*jp->s && *jp->s != '"') {
		unsigned char c = (unsigned char)*jp->s++;
		if (c < 0x20) {
			jp_fail(jp, "unescaped control character in string");
			return 0;
		}
		if (c == '\\') {
			char esc = *jp->s++;
			switch (esc) {
			case '"':  jp_append_byte(out, out_size, &len, '"', jp); break;
			case '\\': jp_append_byte(out, out_size, &len, '\\', jp); break;
			case '/':  jp_append_byte(out, out_size, &len, '/', jp); break;
			case 'b':  jp_append_byte(out, out_size, &len, '\b', jp); break;
			case 'f':  jp_append_byte(out, out_size, &len, '\f', jp); break;
			case 'n':  jp_append_byte(out, out_size, &len, '\n', jp); break;
			case 'r':  jp_append_byte(out, out_size, &len, '\r', jp); break;
			case 't':  jp_append_byte(out, out_size, &len, '\t', jp); break;
			case 'u': {
				unsigned cp;
				if (!jp_hex4(jp->s, &cp)) {
					jp_fail(jp, "invalid \\u escape");
					return 0;
				}
				jp->s += 4;
				if (cp >= 0xd800 && cp <= 0xdbff) {
					unsigned low;
					if (jp->s[0] != '\\' || jp->s[1] != 'u' || !jp_hex4(jp->s + 2, &low) ||
						low < 0xdc00 || low > 0xdfff) {
						jp_fail(jp, "invalid surrogate pair");
						return 0;
					}
					jp->s += 6;
					cp = 0x10000 + (((cp - 0xd800) << 10) | (low - 0xdc00));
				} else if (cp >= 0xdc00 && cp <= 0xdfff) {
					jp_fail(jp, "unexpected low surrogate");
					return 0;
				}
				jp_append_utf8(out, out_size, &len, cp, jp);
				break;
			}
			default:
				jp_fail(jp, "invalid escape sequence");
				return 0;
			}
			if (jp->failed) return 0;
		} else {
			jp_append_byte(out, out_size, &len, c, jp);
			if (jp->failed) return 0;
		}
	}
	if (*jp->s != '"') {
		jp_fail(jp, "unterminated string");
		return 0;
	}
	jp->s++;
	if (out) {
		if (out_size == 0 || len >= out_size) {
			jp_fail(jp, "string too long");
			return 0;
		}
		out[len] = '\0';
	}
	return 1;
}

static int jp_try_literal(jp_t *jp, const char *lit) {
	size_t n = strlen(lit);
	jp_ws(jp);
	if (strncmp(jp->s, lit, n) == 0) {
		jp->s += n;
		return 1;
	}
	return 0;
}

static int jp_scan_number(jp_t *jp, const char **start_out, size_t *len_out) {
	const char *start;
	jp_ws(jp);
	start = jp->s;
	if (*jp->s == '-') jp->s++;
	if (*jp->s == '0') {
		jp->s++;
	} else if (*jp->s >= '1' && *jp->s <= '9') {
		while (*jp->s >= '0' && *jp->s <= '9') jp->s++;
	} else {
		jp_fail(jp, "expected number");
		return 0;
	}
	if (*jp->s == '.') {
		jp->s++;
		if (!(*jp->s >= '0' && *jp->s <= '9')) {
			jp_fail(jp, "invalid fraction in number");
			return 0;
		}
		while (*jp->s >= '0' && *jp->s <= '9') jp->s++;
	}
	if (*jp->s == 'e' || *jp->s == 'E') {
		jp->s++;
		if (*jp->s == '+' || *jp->s == '-') jp->s++;
		if (!(*jp->s >= '0' && *jp->s <= '9')) {
			jp_fail(jp, "invalid exponent in number");
			return 0;
		}
		while (*jp->s >= '0' && *jp->s <= '9') jp->s++;
	}
	*start_out = start;
	*len_out = (size_t)(jp->s - start);
	return 1;
}

static int jp_parse_float(jp_t *jp, float *out) {
	const char *start;
	size_t len;
	char buf[128];
	char *end = NULL;
	float val;

	if (!jp_scan_number(jp, &start, &len)) return 0;
	if (len >= sizeof(buf)) {
		jp_fail(jp, "number token too long");
		return 0;
	}
	memcpy(buf, start, len);
	buf[len] = '\0';
	errno = 0;
	val = strtof(buf, &end);
	if (end != buf + len || !isfinite(val)) {
		jp_fail(jp, "invalid float value");
		return 0;
	}
	*out = val;
	return 1;
}

static int jp_parse_int(jp_t *jp, int *out) {
	const char *start;
	size_t len;
	char buf[128];
	char *end = NULL;
	double val;

	if (!jp_scan_number(jp, &start, &len)) return 0;
	if (len >= sizeof(buf)) {
		jp_fail(jp, "number token too long");
		return 0;
	}
	memcpy(buf, start, len);
	buf[len] = '\0';
	errno = 0;
	val = strtod(buf, &end);
	if (end != buf + len || !isfinite(val) || val < (double)INT_MIN || val > (double)INT_MAX) {
		jp_fail(jp, "invalid integer value");
		return 0;
	}
	*out = (int)val;
	return 1;
}

static int jp_skip_value_depth(jp_t *jp, int depth) {
	if (depth > 64) {
		jp_fail(jp, "JSON nesting too deep");
		return 0;
	}
	jp_ws(jp);
	if (*jp->s == '"') {
		return jp_parse_string_buf(jp, NULL, 0);
	} else if (*jp->s == '{') {
		jp->s++;
		if (jp_match(jp, '}')) return 1;
		for (;;) {
			if (!jp_parse_string_buf(jp, NULL, 0)) return 0;
			if (!jp_expect(jp, ':')) return 0;
			if (!jp_skip_value_depth(jp, depth + 1)) return 0;
			if (jp_match(jp, '}')) return 1;
			if (!jp_expect(jp, ',')) return 0;
		}
	} else if (*jp->s == '[') {
		jp->s++;
		if (jp_match(jp, ']')) return 1;
		for (;;) {
			if (!jp_skip_value_depth(jp, depth + 1)) return 0;
			if (jp_match(jp, ']')) return 1;
			if (!jp_expect(jp, ',')) return 0;
		}
	} else if (jp_try_literal(jp, "true") || jp_try_literal(jp, "false") || jp_try_literal(jp, "null")) {
		return 1;
	} else {
		const char *start;
		size_t len;
		return jp_scan_number(jp, &start, &len);
	}
}

static int jp_skip_value(jp_t *jp) {
	return jp_skip_value_depth(jp, 0);
}

static int jp_parse_float_array(jp_t *jp, float *out, int count) {
	int i;
	if (!jp_expect(jp, '[')) return 0;
	for (i = 0; i < count; i++) {
		if (i > 0 && !jp_expect(jp, ',')) return 0;
		if (!jp_parse_float(jp, &out[i])) return 0;
	}
	return jp_expect(jp, ']');
}

static int jp_parse_opt_str(jp_t *jp, char *out, size_t out_size, int *is_null) {
	if (jp_try_literal(jp, "null")) {
		*is_null = 1;
		out[0] = '\0';
		return 1;
	}
	*is_null = 0;
	return jp_parse_string_buf(jp, out, out_size);
}

/* ---------------------------------------------------------------------- command loop */

static refimport_t rimp;
static refexport_t re;
static int initialized;

static lightstyle_t cur_styles[MAX_LIGHTSTYLES];
static int styles_initialized;
static byte cur_areas[MAX_MAP_AREAS / 8];
static entity_t *cur_ents;
static int cur_ents_cap;
static dlight_t *cur_dlights;
static int cur_dlights_cap;
static particle_t *cur_particles;
static int cur_particles_cap;
static byte *zbuf_le;
static size_t zbuf_le_cap;

static void init_styles(void) {
	int i;
	for (i = 0; i < MAX_LIGHTSTYLES; i++) {
		cur_styles[i].rgb[0] = 1.0f;
		cur_styles[i].rgb[1] = 1.0f;
		cur_styles[i].rgb[2] = 1.0f;
		cur_styles[i].white = 3.0f;
	}
	r_newrefdef.lightstyles = cur_styles;
	styles_initialized = 1;
}

static void json_float(FILE *f, float v) {
	if (!isfinite(v)) { fputs("null", f); return; }
	fprintf(f, "%.9g", v);
}

static void ensure_ents_cap(int need) {
	int ncap;
	entity_t *next;
	if (need <= cur_ents_cap) return;
	ncap = cur_ents_cap ? cur_ents_cap : 128;
	while (ncap < need) ncap *= 2;
	currententity = NULL; /* avoid dangling pointer across realloc */
	next = realloc(cur_ents, (size_t)ncap * sizeof(*cur_ents));
	if (!next) Sys_Error("out of memory allocating %d entities", ncap);
	cur_ents = next;
	cur_ents_cap = ncap;
}

static void ensure_dlights_cap(int need) {
	int ncap;
	dlight_t *next;
	if (need <= cur_dlights_cap) return;
	ncap = cur_dlights_cap ? cur_dlights_cap : MAX_DLIGHTS;
	while (ncap < need) ncap *= 2;
	next = realloc(cur_dlights, (size_t)ncap * sizeof(*cur_dlights));
	if (!next) Sys_Error("out of memory allocating %d dlights", ncap);
	cur_dlights = next;
	cur_dlights_cap = ncap;
	r_newrefdef.dlights = cur_dlights;
}

static void ensure_particles_cap(int need) {
	int ncap;
	particle_t *next;
	if (need <= cur_particles_cap) return;
	ncap = cur_particles_cap ? cur_particles_cap : 1024;
	while (ncap < need) ncap *= 2;
	next = realloc(cur_particles, (size_t)ncap * sizeof(*cur_particles));
	if (!next) Sys_Error("out of memory allocating %d particles", ncap);
	cur_particles = next;
	cur_particles_cap = ncap;
}

static void pack_rgb768(const byte *rgba, byte *out) {
	int i;
	for (i = 0; i < 256; i++) {
		out[i * 3 + 0] = rgba[i * 4 + 0];
		out[i * 3 + 1] = rgba[i * 4 + 1];
		out[i * 3 + 2] = rgba[i * 4 + 2];
	}
}

static void emit_palette_field(FILE *f) {
	byte rgb[768];
	pack_rgb768(cur_palette, rgb);
	fputs("\"palette\":", f);
	json_b64(f, rgb, sizeof(rgb));
}

static int split_tokens(char *line, char **toks, int max_toks) {
	int n = 0;
	char *p = line;
	while (*p && n < max_toks) {
		while (*p && isspace((unsigned char)*p)) p++;
		if (!*p) break;
		toks[n++] = p;
		while (*p && !isspace((unsigned char)*p)) p++;
		if (*p) *p++ = '\0';
	}
	return n;
}

static int require_init(void) {
	if (!initialized) {
		emit_error("not initialized");
		return 0;
	}
	return 1;
}

static int parse_areas_hex(const char *hex, byte out[MAX_MAP_AREAS / 8]) {
	size_t i;
	size_t expected = (size_t)(MAX_MAP_AREAS / 8);
	if (strlen(hex) != expected * 2) return 0;
	for (i = 0; i < expected; i++) {
		int hi = hex_nibble((unsigned char)hex[i * 2]);
		int lo = hex_nibble((unsigned char)hex[i * 2 + 1]);
		if (hi < 0 || lo < 0) return 0;
		out[i] = (byte)((hi << 4) | lo);
	}
	return 1;
}

static int parse_entity(jp_t *jp, entity_t *ent) {
	memset(ent, 0, sizeof(*ent));
	if (!jp_expect(jp, '{')) return 0;
	if (jp_match(jp, '}')) return 1;
	for (;;) {
		char key[64];
		if (!jp_parse_string_buf(jp, key, sizeof(key))) return 0;
		if (!jp_expect(jp, ':')) return 0;
		if (strcmp(key, "model") == 0) {
			char name[1024];
			int is_null = 0;
			if (!jp_parse_opt_str(jp, name, sizeof(name), &is_null)) return 0;
			ent->model = (!is_null && name[0]) ? re.RegisterModel(name) : NULL;
		} else if (strcmp(key, "skin") == 0) {
			char name[1024];
			int is_null = 0;
			if (!jp_parse_opt_str(jp, name, sizeof(name), &is_null)) return 0;
			ent->skin = (!is_null && name[0]) ? re.RegisterSkin(name) : NULL;
		} else if (strcmp(key, "frame") == 0) {
			if (!jp_parse_int(jp, &ent->frame)) return 0;
		} else if (strcmp(key, "oldframe") == 0) {
			if (!jp_parse_int(jp, &ent->oldframe)) return 0;
		} else if (strcmp(key, "backlerp") == 0) {
			if (!jp_parse_float(jp, &ent->backlerp)) return 0;
		} else if (strcmp(key, "origin") == 0) {
			if (!jp_parse_float_array(jp, ent->origin, 3)) return 0;
		} else if (strcmp(key, "oldorigin") == 0) {
			if (!jp_parse_float_array(jp, ent->oldorigin, 3)) return 0;
		} else if (strcmp(key, "angles") == 0) {
			if (!jp_parse_float_array(jp, ent->angles, 3)) return 0;
		} else if (strcmp(key, "skinnum") == 0) {
			if (!jp_parse_int(jp, &ent->skinnum)) return 0;
		} else if (strcmp(key, "flags") == 0) {
			if (!jp_parse_int(jp, &ent->flags)) return 0;
		} else if (strcmp(key, "lightstyle") == 0) {
			if (!jp_parse_int(jp, &ent->lightstyle)) return 0;
		} else if (strcmp(key, "alpha") == 0) {
			if (!jp_parse_float(jp, &ent->alpha)) return 0;
		} else {
			if (!jp_skip_value(jp)) return 0;
		}
		if (jp_match(jp, '}')) return 1;
		if (!jp_expect(jp, ',')) return 0;
	}
}

static int parse_dlight(jp_t *jp, dlight_t *dl) {
	memset(dl, 0, sizeof(*dl));
	if (!jp_expect(jp, '{')) return 0;
	if (jp_match(jp, '}')) return 1;
	for (;;) {
		char key[64];
		if (!jp_parse_string_buf(jp, key, sizeof(key))) return 0;
		if (!jp_expect(jp, ':')) return 0;
		if (strcmp(key, "origin") == 0) {
			if (!jp_parse_float_array(jp, dl->origin, 3)) return 0;
		} else if (strcmp(key, "color") == 0) {
			if (!jp_parse_float_array(jp, dl->color, 3)) return 0;
		} else if (strcmp(key, "intensity") == 0) {
			if (!jp_parse_float(jp, &dl->intensity)) return 0;
		} else {
			if (!jp_skip_value(jp)) return 0;
		}
		if (jp_match(jp, '}')) return 1;
		if (!jp_expect(jp, ',')) return 0;
	}
}

static void handle_render(const char *json) {
	jp_t jp;
	refdef_t fd;
	lightstyle_t next_styles[MAX_LIGHTSTYLES];
	int has_styles = 0;
	int num_styles = 0;
	int num_ents = 0;
	int num_dlights = 0;
	int num_particles = 0;
	int has_areas = 0;
	byte next_areas[MAX_MAP_AREAS / 8];
	int i;

	if (!require_init()) return;
	if (!styles_initialized) init_styles();

	memset(&jp, 0, sizeof(jp));
	jp.s = json;

	memset(&fd, 0, sizeof(fd));
	fd.x = 0;
	fd.y = 0;
	fd.width = vid.width;
	fd.height = vid.height;
	fd.fov_x = 90.0f;
	fd.fov_y = 73.739795f;
	memcpy(next_styles, cur_styles, sizeof(next_styles));

	if (!jp_expect(&jp, '{')) { emit_error(jp.err); return; }
	if (!jp_match(&jp, '}')) {
		for (;;) {
			char key[64];
			if (!jp_parse_string_buf(&jp, key, sizeof(key)) || !jp_expect(&jp, ':')) {
				emit_error(jp.err);
				return;
			}
			if (strcmp(key, "x") == 0) {
				if (!jp_parse_int(&jp, &fd.x)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "y") == 0) {
				if (!jp_parse_int(&jp, &fd.y)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "w") == 0) {
				if (!jp_parse_int(&jp, &fd.width)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "h") == 0) {
				if (!jp_parse_int(&jp, &fd.height)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "fov") == 0) {
				float fov[2];
				if (!jp_parse_float_array(&jp, fov, 2)) { emit_error(jp.err); return; }
				fd.fov_x = fov[0];
				fd.fov_y = fov[1];
			} else if (strcmp(key, "org") == 0) {
				if (!jp_parse_float_array(&jp, fd.vieworg, 3)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "ang") == 0) {
				if (!jp_parse_float_array(&jp, fd.viewangles, 3)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "blend") == 0) {
				if (!jp_parse_float_array(&jp, fd.blend, 4)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "time") == 0) {
				if (!jp_parse_float(&jp, &fd.time)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "rdflags") == 0) {
				if (!jp_parse_int(&jp, &fd.rdflags)) { emit_error(jp.err); return; }
			} else if (strcmp(key, "areas") == 0) {
				char hex[128];
				int is_null = 0;
				if (!jp_parse_opt_str(&jp, hex, sizeof(hex), &is_null)) { emit_error(jp.err); return; }
				if (is_null) {
					has_areas = 0;
				} else {
					if (!parse_areas_hex(hex, next_areas)) {
						emit_error("areas must be null or 64-char hex string");
						return;
					}
					has_areas = 1;
				}
			} else if (strcmp(key, "styles") == 0) {
				if (!jp_try_literal(&jp, "null")) {
					if (!jp_expect(&jp, '[')) { emit_error(jp.err); return; }
					num_styles = 0;
					if (!jp_match(&jp, ']')) {
						for (;;) {
							float rgb[3];
							if (num_styles >= MAX_LIGHTSTYLES) {
								emit_error("too many lightstyles");
								return;
							}
							if (!jp_parse_float_array(&jp, rgb, 3)) { emit_error(jp.err); return; }
							next_styles[num_styles].rgb[0] = rgb[0];
							next_styles[num_styles].rgb[1] = rgb[1];
							next_styles[num_styles].rgb[2] = rgb[2];
							next_styles[num_styles].white = rgb[0] + rgb[1] + rgb[2];
							num_styles++;
							if (jp_match(&jp, ']')) break;
							if (!jp_expect(&jp, ',')) { emit_error(jp.err); return; }
						}
					}
					has_styles = 1;
				}
			} else if (strcmp(key, "ents") == 0) {
				num_ents = 0;
				if (!jp_try_literal(&jp, "null")) {
					if (!jp_expect(&jp, '[')) { emit_error(jp.err); return; }
					if (!jp_match(&jp, ']')) {
						for (;;) {
							ensure_ents_cap(num_ents + 1);
							if (!parse_entity(&jp, &cur_ents[num_ents])) { emit_error(jp.err); return; }
							num_ents++;
							if (jp_match(&jp, ']')) break;
							if (!jp_expect(&jp, ',')) { emit_error(jp.err); return; }
						}
					}
				}
			} else if (strcmp(key, "dlights") == 0) {
				num_dlights = 0;
				if (!jp_try_literal(&jp, "null")) {
					if (!jp_expect(&jp, '[')) { emit_error(jp.err); return; }
					if (!jp_match(&jp, ']')) {
						for (;;) {
							if (num_dlights >= MAX_DLIGHTS) {
								emit_error("too many dlights (max 32)");
								return;
							}
							ensure_dlights_cap(num_dlights + 1);
							if (!parse_dlight(&jp, &cur_dlights[num_dlights])) { emit_error(jp.err); return; }
							num_dlights++;
							if (jp_match(&jp, ']')) break;
							if (!jp_expect(&jp, ',')) { emit_error(jp.err); return; }
						}
					}
				}
			} else if (strcmp(key, "particles") == 0) {
				num_particles = 0;
				if (!jp_try_literal(&jp, "null")) {
					if (!jp_expect(&jp, '[')) { emit_error(jp.err); return; }
					if (!jp_match(&jp, ']')) {
						for (;;) {
							particle_t *pt;
							ensure_particles_cap(num_particles + 1);
							pt = &cur_particles[num_particles];
							if (!jp_expect(&jp, '[') ||
								!jp_parse_float(&jp, &pt->origin[0]) || !jp_expect(&jp, ',') ||
								!jp_parse_float(&jp, &pt->origin[1]) || !jp_expect(&jp, ',') ||
								!jp_parse_float(&jp, &pt->origin[2]) || !jp_expect(&jp, ',') ||
								!jp_parse_int(&jp, &pt->color) || !jp_expect(&jp, ',') ||
								!jp_parse_float(&jp, &pt->alpha) ||
								!jp_expect(&jp, ']')) {
								emit_error(jp.err);
								return;
							}
							num_particles++;
							if (jp_match(&jp, ']')) break;
							if (!jp_expect(&jp, ',')) { emit_error(jp.err); return; }
						}
					}
				}
			} else {
				if (!jp_skip_value(&jp)) { emit_error(jp.err); return; }
			}
			if (jp_match(&jp, '}')) break;
			if (!jp_expect(&jp, ',')) { emit_error(jp.err); return; }
		}
	}
	jp_ws(&jp);
	if (*jp.s != '\0') {
		emit_error("trailing characters after render JSON");
		return;
	}

	if (has_styles) {
		for (i = 0; i < num_styles; i++)
			cur_styles[i] = next_styles[i];
	}
	if (has_areas) {
		memcpy(cur_areas, next_areas, sizeof(cur_areas));
		fd.areabits = cur_areas;
	} else {
		fd.areabits = NULL;
	}
	fd.lightstyles = cur_styles;
	fd.entities = (num_ents > 0) ? cur_ents : NULL;
	fd.num_entities = num_ents;
	fd.dlights = (num_dlights > 0) ? cur_dlights : NULL;
	fd.num_dlights = num_dlights;
	fd.particles = (num_particles > 0) ? cur_particles : NULL;
	fd.num_particles = num_particles;

	re.BeginFrame(0);
	re.RenderFrame(&fd);

	fprintf(stdout, "{\"ok\":true,\"width\":%d,\"height\":%d,\"pixels\":", vid.width, vid.height);
	json_b64(stdout, vid.buffer, (size_t)vid.width * (size_t)vid.height);
	fputc(',', stdout);
	emit_palette_field(stdout);
	fputs("}\n", stdout);
}

static void handle_command(char *line) {
	char *tok[16];
	int nt;
	const char *cmd;
	char *p = line;

	while (*p && isspace((unsigned char)*p)) p++;
	if (*p == '\0') return;

	if (strncmp(p, "render", 6) == 0 && (p[6] == '\0' || isspace((unsigned char)p[6]))) {
		char *arg = p + 6;
		while (*arg && isspace((unsigned char)*arg)) arg++;
		if (!*arg) { emit_error("usage: render <json>"); return; }
		handle_render(arg);
		return;
	}

	if (strncmp(p, "cvar", 4) == 0 && (p[4] == '\0' || isspace((unsigned char)p[4]))) {
		char *name = p + 4;
		char *val;
		while (*name && isspace((unsigned char)*name)) name++;
		val = name;
		while (*val && !isspace((unsigned char)*val)) val++;
		if (*val) *val++ = '\0';
		while (*val && isspace((unsigned char)*val)) val++;
		if (!*name || !*val) { emit_error("usage: cvar <name> <value>"); return; }
		ri_Cvar_Set(name, val);
		fputs("{\"ok\":true}\n", stdout);
		return;
	}

	if (strncmp(p, "map_file", 8) == 0 && (p[8] == '\0' || isspace((unsigned char)p[8]))) {
		char *varg = p + 8;
		char *harg;
		size_t hlen;
		char vnorm[MAX_OSPATH];
		int found = -1, i;
		while (*varg && isspace((unsigned char)*varg)) varg++;
		harg = varg;
		while (*harg && !isspace((unsigned char)*harg)) harg++;
		if (*harg) *harg++ = '\0';
		while (*harg && isspace((unsigned char)*harg)) harg++;
		hlen = strlen(harg);
		while (hlen > 0 && (harg[hlen - 1] == '\r' || harg[hlen - 1] == '\n')) harg[--hlen] = '\0';
		if (!*varg || !*harg) { emit_error("usage: map_file <virtual_path> <host_path>"); return; }
		normalize_path(varg, vnorm, sizeof(vnorm));
		for (i = 0; i < num_overrides; i++) {
			if (strcasecmp(overrides[i].vpath, vnorm) == 0) {
				found = i;
				break;
			}
		}
		if (found < 0) {
			if (num_overrides >= MAX_OVERRIDES) { emit_error("MAX_OVERRIDES exceeded"); return; }
			found = num_overrides++;
			snprintf(overrides[found].vpath, sizeof(overrides[found].vpath), "%s", vnorm);
		}
		snprintf(overrides[found].hostpath, sizeof(overrides[found].hostpath), "%s", harg);
		fputs("{\"ok\":true}\n", stdout);
		return;
	}

	nt = split_tokens(p, tok, 16);
	if (nt == 0) return;
	cmd = tok[0];

	if (strcmp(cmd, "init") == 0) {
		int mode;
		float gamma;
		if (nt < 3) { emit_error("usage: init <mode> <gamma>"); return; }
		mode = atoi(tok[1]);
		gamma = strtof(tok[2], NULL);
		if (!initialized) {
			ri_Cvar_SetValue("sw_mode", (float)mode);
			ri_Cvar_SetValue("vid_gamma", gamma);
			re = GetRefAPI(rimp);
			if (re.api_version != API_VERSION) {
				emit_error("ref_soft api_version mismatch");
				return;
			}
			re.Init(NULL, NULL);
			init_styles();
			initialized = 1;
		} else {
			ri_Cvar_SetValue("sw_mode", (float)mode);
			ri_Cvar_SetValue("vid_gamma", gamma);
			re.BeginFrame(0);
		}
		fprintf(stdout, "{\"ok\":true,\"width\":%d,\"height\":%d,", vid.width, vid.height);
		emit_palette_field(stdout);
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "clear_overrides") == 0) {
		num_overrides = 0;
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "begin_reg") == 0) {
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: begin_reg <map>"); return; }
		if (!styles_initialized) init_styles();
		r_newrefdef.num_entities = 0;
		r_newrefdef.num_dlights = 0;
		r_newrefdef.num_particles = 0;
		r_newrefdef.areabits = NULL;
		r_newrefdef.lightstyles = cur_styles;
		currententity = NULL;
		re.BeginRegistration(tok[1]);
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "reg_model") == 0) {
		struct model_s *m;
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: reg_model <name>"); return; }
		m = re.RegisterModel(tok[1]);
		fprintf(stdout, "{\"ok\":true,\"found\":%s}\n", m ? "true" : "false");
	} else if (strcmp(cmd, "reg_skin") == 0) {
		struct image_s *img;
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: reg_skin <name>"); return; }
		img = re.RegisterSkin(tok[1]);
		fprintf(stdout, "{\"ok\":true,\"found\":%s}\n", img ? "true" : "false");
	} else if (strcmp(cmd, "set_sky") == 0) {
		vec3_t axis;
		float rotate;
		if (!require_init()) return;
		if (nt < 6) { emit_error("usage: set_sky <name> <rotate> <ax> <ay> <az>"); return; }
		rotate = strtof(tok[2], NULL);
		axis[0] = strtof(tok[3], NULL);
		axis[1] = strtof(tok[4], NULL);
		axis[2] = strtof(tok[5], NULL);
		re.SetSky(tok[1], rotate, axis);
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "end_reg") == 0) {
		if (!require_init()) return;
		re.EndRegistration();
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "lightpoint") == 0) {
		vec3_t pos, color;
		entity_t *saved_ent;
		if (!require_init()) return;
		if (nt < 4) { emit_error("usage: lightpoint <x> <y> <z>"); return; }
		if (!r_worldmodel) { emit_error("no world model registered"); return; }
		if (!styles_initialized) init_styles();
		r_newrefdef.lightstyles = cur_styles;
		pos[0] = strtof(tok[1], NULL);
		pos[1] = strtof(tok[2], NULL);
		pos[2] = strtof(tok[3], NULL);
		saved_ent = currententity;
		if (!currententity) currententity = &r_worldentity;
		R_LightPoint(pos, color);
		currententity = saved_ent;
		fputs("{\"color\":[", stdout);
		json_float(stdout, color[0]); fputc(',', stdout);
		json_float(stdout, color[1]); fputc(',', stdout);
		json_float(stdout, color[2]);
		fputs("]}\n", stdout);
	} else if (strcmp(cmd, "gamma") == 0) {
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: gamma <val>"); return; }
		ri_Cvar_SetValue("vid_gamma", strtof(tok[1], NULL));
		re.BeginFrame(0);
		fputs("{\"ok\":true,", stdout);
		emit_palette_field(stdout);
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "mode") == 0) {
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: mode <n>"); return; }
		ri_Cvar_SetValue("sw_mode", (float)atoi(tok[1]));
		re.BeginFrame(0);
		fprintf(stdout, "{\"ok\":true,\"width\":%d,\"height\":%d,", vid.width, vid.height);
		emit_palette_field(stdout);
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "clear") == 0) {
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: clear <byte>"); return; }
		memset(vid.buffer, atoi(tok[1]) & 255, (size_t)vid.width * (size_t)vid.height);
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "clear_z") == 0) {
		if (!require_init()) return;
		if (d_pzbuffer) memset(d_pzbuffer, 0, (size_t)vid.width * (size_t)vid.height * sizeof(short));
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "blend") == 0) {
		if (!require_init()) return;
		if (nt < 5) { emit_error("usage: blend <r> <g> <b> <a>"); return; }
		r_newrefdef.blend[0] = strtof(tok[1], NULL);
		r_newrefdef.blend[1] = strtof(tok[2], NULL);
		r_newrefdef.blend[2] = strtof(tok[3], NULL);
		r_newrefdef.blend[3] = strtof(tok[4], NULL);
		R_CalcPalette();
		fputs("{\"ok\":true,", stdout);
		emit_palette_field(stdout);
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "cinpal") == 0) {
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: cinpal <b64_768B|null>"); return; }
		if (strcmp(tok[1], "null") == 0) {
			re.CinematicSetPalette(NULL);
		} else {
			byte pal768[768];
			int n = b64_decode(tok[1], pal768, sizeof(pal768));
			if (n != 768) { emit_error("cinpal expects 768 decoded bytes"); return; }
			re.CinematicSetPalette(pal768);
		}
		fputs("{\"ok\":true,", stdout);
		emit_palette_field(stdout);
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "colormap") == 0) {
		byte d8[768];
		if (!require_init()) return;
		pack_rgb768((const byte *)d_8to24table, d8);
		fputs("{\"colormap\":", stdout);
		json_b64(stdout, vid.colormap, 64 * 256);
		fputs(",\"alphamap\":", stdout);
		json_b64(stdout, vid.alphamap, 256 * 256);
		fputs(",\"d_8to24\":", stdout);
		json_b64(stdout, d8, sizeof(d8));
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "picsize") == 0) {
		int w = 0, h = 0;
		if (!require_init()) return;
		if (nt < 2) { emit_error("usage: picsize <name>"); return; }
		re.DrawGetPicSize(&w, &h, tok[1]);
		fprintf(stdout, "{\"w\":%d,\"h\":%d}\n", w, h);
	} else if (strcmp(cmd, "image") == 0) {
		image_t *img = NULL;
		int nmips, m;
		if (!require_init()) return;
		if (nt < 3) { emit_error("usage: image <type> <name>"); return; }
		if (strcmp(tok[1], "pic") == 0) {
			img = Draw_FindPic(tok[2]);
		} else if (strcmp(tok[1], "wall") == 0) {
			img = R_FindImage(tok[2], it_wall);
		} else if (strcmp(tok[1], "skin") == 0) {
			img = R_FindImage(tok[2], it_skin);
		} else if (strcmp(tok[1], "sprite") == 0) {
			img = R_FindImage(tok[2], it_sprite);
		} else if (strcmp(tok[1], "sky") == 0) {
			img = R_FindImage(tok[2], it_sky);
		} else {
			emit_error("unknown image type");
			return;
		}
		if (!img) {
			fputs("{\"found\":false}\n", stdout);
			return;
		}
		nmips = (strcmp(tok[1], "wall") == 0 || img->type == it_wall || img == r_notexture_mip) ? 4 : 1;
		fputs("{\"found\":true,\"name\":", stdout);
		json_str(stdout, img->name);
		fprintf(stdout, ",\"is_notexture\":%s,\"width\":%d,\"height\":%d,\"transparent\":%s,\"mips\":[",
			(img == r_notexture_mip) ? "true" : "false",
			img->width, img->height,
			img->transparent ? "true" : "false");
		for (m = 0; m < nmips; m++) {
			int mw = img->width >> m;
			int mh = img->height >> m;
			if (m) fputc(',', stdout);
			if (!img->pixels[m] || mw <= 0 || mh <= 0)
				json_b64(stdout, (const byte *)"", 0);
			else
				json_b64(stdout, img->pixels[m], (size_t)mw * (size_t)mh);
		}
		fputs("]}\n", stdout);
	} else if (strcmp(cmd, "draw_pic") == 0) {
		if (!require_init()) return;
		if (nt < 4) { emit_error("usage: draw_pic <x> <y> <name>"); return; }
		re.DrawPic(atoi(tok[1]), atoi(tok[2]), tok[3]);
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "draw_stretch") == 0) {
		if (!require_init()) return;
		if (nt < 6) { emit_error("usage: draw_stretch <x> <y> <w> <h> <name>"); return; }
		re.DrawStretchPic(atoi(tok[1]), atoi(tok[2]), atoi(tok[3]), atoi(tok[4]), tok[5]);
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "draw_char") == 0) {
		if (!require_init()) return;
		if (nt < 4) { emit_error("usage: draw_char <x> <y> <c>"); return; }
		re.DrawChar(atoi(tok[1]), atoi(tok[2]), atoi(tok[3]));
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "draw_tile") == 0) {
		if (!require_init()) return;
		if (nt < 6) { emit_error("usage: draw_tile <x> <y> <w> <h> <name>"); return; }
		re.DrawTileClear(atoi(tok[1]), atoi(tok[2]), atoi(tok[3]), atoi(tok[4]), tok[5]);
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "draw_fill") == 0) {
		if (!require_init()) return;
		if (nt < 6) { emit_error("usage: draw_fill <x> <y> <w> <h> <c>"); return; }
		re.DrawFill(atoi(tok[1]), atoi(tok[2]), atoi(tok[3]), atoi(tok[4]), atoi(tok[5]));
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "draw_fade") == 0) {
		if (!require_init()) return;
		re.DrawFadeScreen();
		fputs("{\"ok\":true}\n", stdout);
	} else if (strcmp(cmd, "dump") == 0) {
		if (!require_init()) return;
		fprintf(stdout, "{\"width\":%d,\"height\":%d,\"pixels\":", vid.width, vid.height);
		json_b64(stdout, vid.buffer, (size_t)vid.width * (size_t)vid.height);
		fputc(',', stdout);
		emit_palette_field(stdout);
		fputs("}\n", stdout);
	} else if (strcmp(cmd, "dump_z") == 0) {
		size_t count, nbytes, i;
		if (!require_init()) return;
		if (!d_pzbuffer) { emit_error("zbuffer not allocated"); return; }
		count = (size_t)vid.width * (size_t)vid.height;
		nbytes = count * 2;
		if (nbytes > zbuf_le_cap) {
			byte *next = realloc(zbuf_le, nbytes);
			if (!next) Sys_Error("dump_z: out of memory");
			zbuf_le = next;
			zbuf_le_cap = nbytes;
		}
		for (i = 0; i < count; i++) {
			unsigned short v = (unsigned short)d_pzbuffer[i];
			zbuf_le[i * 2 + 0] = (byte)(v & 0xff);
			zbuf_le[i * 2 + 1] = (byte)((v >> 8) & 0xff);
		}
		fprintf(stdout, "{\"width\":%d,\"height\":%d,\"zbuffer\":", vid.width, vid.height);
		json_b64(stdout, zbuf_le, nbytes);
		fputs("}\n", stdout);
	} else {
		emit_error("unknown command");
	}
}

int main(int argc, char **argv) {
	char *line = NULL;
	size_t cap = 0;
	ssize_t nread;

	if (argc < 2) {
		fprintf(stderr, "usage: q2ref-soft <basedir_or_pak> [game]\n");
		return 2;
	}

	init_fs(argv[1], argc >= 3 ? argv[2] : NULL);

	rimp.Sys_Error = ri_Sys_Error;
	rimp.Cmd_AddCommand = ri_Cmd_AddCommand;
	rimp.Cmd_RemoveCommand = ri_Cmd_RemoveCommand;
	rimp.Cmd_Argc = ri_Cmd_Argc;
	rimp.Cmd_Argv = ri_Cmd_Argv;
	rimp.Cmd_ExecuteText = ri_Cmd_ExecuteText;
	rimp.Con_Printf = ri_Con_Printf;
	rimp.FS_LoadFile = ri_FS_LoadFile;
	rimp.FS_FreeFile = ri_FS_FreeFile;
	rimp.FS_Gamedir = ri_FS_Gamedir;
	rimp.Cvar_Get = ri_Cvar_Get;
	rimp.Cvar_Set = ri_Cvar_Set;
	rimp.Cvar_SetValue = ri_Cvar_SetValue;
	rimp.Vid_GetModeInfo = ri_Vid_GetModeInfo;
	rimp.Vid_MenuInit = ri_Vid_MenuInit;
	rimp.Vid_NewWindow = ri_Vid_NewWindow;

	while ((nread = getline(&line, &cap, stdin)) >= 0) {
		size_t len = (size_t)nread;
		while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r'))
			line[--len] = '\0';
		if (len == 0) continue;

		in_cmd = 1;
		if (setjmp(cmd_jmp) != 0) {
			in_cmd = 0;
			emit_error(cmd_err);
			continue;
		}
		handle_command(line);
		in_cmd = 0;
		fflush(stdout);
	}

	free(line);
	free(cur_ents);
	free(cur_dlights);
	free(cur_particles);
	free(zbuf_le);
	if (initialized && re.Shutdown) re.Shutdown();
	return 0;
}
