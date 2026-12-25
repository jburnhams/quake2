/*
 * Software-renderer platform glue (SWimp_*) for q2demo-soft.
 * Kept in a separate translation unit so ref_soft/r_local.h's viddef_t does not collide with
 * client/client.h's viddef_t.
 */
#include "../../.id-source/full/ref_soft/r_local.h"

extern qboolean VID_GetModeInfo(int *width, int *height, int mode);
extern void VID_NewWindow(int width, int height);
extern void demo_soft_end_frame(void);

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
	int width, height;
	(void)fullscreen;

	if (!VID_GetModeInfo(&width, &height, mode))
		return rserr_invalid_mode;

	if (vid.buffer) {
		free(vid.buffer);
		vid.buffer = NULL;
	}

	vid.buffer = calloc(1, (size_t)width * (size_t)height);
	if (!vid.buffer)
		ri.Sys_Error(ERR_FATAL, "SWimp_SetMode: out of memory (%dx%d)", width, height);

	vid.rowbytes = width;
	vid.width = *pwidth = width;
	vid.height = *pheight = height;
	VID_NewWindow(width, height);
	return rserr_ok;
}

void SWimp_SetPalette(const unsigned char *pal) {
	if (!pal) return;
	memcpy(cur_palette, pal, sizeof(cur_palette));
}

void SWimp_EndFrame(void) {
	demo_soft_end_frame();
}

void soft_write_shot(const char *out_dir, int frame_no, const char *suffix) {
	char name[1200];
	byte pal768[768];
	byte *rgb;
	FILE *f;
	int i, x, y;

	if (!vid.buffer || vid.width <= 0 || vid.height <= 0) return;

	for (i = 0; i < 256; i++) {
		pal768[i * 3 + 0] = cur_palette[i * 4 + 0];
		pal768[i * 3 + 1] = cur_palette[i * 4 + 1];
		pal768[i * 3 + 2] = cur_palette[i * 4 + 2];
	}

	snprintf(name, sizeof(name), "%s/shots/f%05d%s.raw", out_dir, frame_no, suffix);
	f = fopen(name, "wb");
	if (f) {
		for (y = 0; y < vid.height; y++)
			fwrite(vid.buffer + y * vid.rowbytes, 1, (size_t)vid.width, f);
		fclose(f);
	}

	snprintf(name, sizeof(name), "%s/shots/f%05d%s.pal", out_dir, frame_no, suffix);
	f = fopen(name, "wb");
	if (f) {
		fwrite(pal768, 1, sizeof(pal768), f);
		fclose(f);
	}

	rgb = malloc((size_t)vid.width * 3);
	if (!rgb) return;
	snprintf(name, sizeof(name), "%s/shots/f%05d%s.ppm", out_dir, frame_no, suffix);
	f = fopen(name, "wb");
	if (f) {
		fprintf(f, "P6\n%d %d\n255\n", vid.width, vid.height);
		for (y = 0; y < vid.height; y++) {
			const byte *row = vid.buffer + y * vid.rowbytes;
			for (x = 0; x < vid.width; x++) {
				int idx = row[x];
				rgb[x * 3 + 0] = pal768[idx * 3 + 0];
				rgb[x * 3 + 1] = pal768[idx * 3 + 1];
				rgb[x * 3 + 2] = pal768[idx * 3 + 2];
			}
			fwrite(rgb, 1, (size_t)vid.width * 3, f);
		}
		fclose(f);
	}
	free(rgb);
}
