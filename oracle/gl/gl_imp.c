/*
 * Headless GLimp backend for id's unmodified Quake 2 3.21 ref_gl.
 *
 * Supports:
 * - Default EGL pbuffer backend (EGL_OPENGL_API, Compatibility Profile, software Mesa preferred)
 * - OSMesa fallback when compiled with -DQ2GL_OSMESA
 */
#define _GNU_SOURCE
#include "gl_imp.h"

#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

#ifdef Q2GL_OSMESA
#include <GL/osmesa.h>
#else
#include <EGL/egl.h>
#ifndef EGL_PLATFORM_SURFACELESS_MESA
#define EGL_PLATFORM_SURFACELESS_MESA 0x31DD
#endif
#ifndef EGL_PLATFORM_DEVICE_EXT
#define EGL_PLATFORM_DEVICE_EXT 0x313F
#endif
#ifndef EGL_CONTEXT_OPENGL_PROFILE_MASK
#define EGL_CONTEXT_OPENGL_PROFILE_MASK 0x30FD
#endif
#ifndef EGL_CONTEXT_OPENGL_COMPATIBILITY_PROFILE_BIT
#define EGL_CONTEXT_OPENGL_COMPATIBILITY_PROFILE_BIT 0x00000002
#endif
#ifndef EGL_OPENGL_API
#define EGL_OPENGL_API 0x30A2
#endif
#ifndef EGL_OPENGL_BIT
#define EGL_OPENGL_BIT 0x0008
#endif
#ifndef EGL_CONTEXT_MAJOR_VERSION
#define EGL_CONTEXT_MAJOR_VERSION 0x3098
#endif
#ifndef EGL_CONTEXT_MINOR_VERSION
#define EGL_CONTEXT_MINOR_VERSION 0x30FB
#endif

typedef EGLDisplay (EGLAPIENTRYP pfn_eglGetPlatformDisplayEXT)(EGLenum, void *, const EGLint *);
typedef EGLBoolean (EGLAPIENTRYP pfn_eglQueryDevicesEXT)(EGLint, void **, EGLint *);
typedef const char *(EGLAPIENTRYP pfn_eglQueryDeviceStringEXT)(void *, EGLint);
#ifndef EGL_EXTENSIONS
#define EGL_EXTENSIONS 0x3055
#endif
#endif

typedef struct {
	const char *description;
	int width, height;
	int mode;
} vidmode_t;

static const vidmode_t glimp_vid_modes[] = {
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
#define GLIMP_NUM_MODES ((int)(sizeof(glimp_vid_modes) / sizeof(glimp_vid_modes[0])))

qboolean glimp_get_mode_info(int *width, int *height, int mode) {
	if (mode < 0 || mode >= GLIMP_NUM_MODES) return false;
	*width = glimp_vid_modes[mode].width;
	*height = glimp_vid_modes[mode].height;
	return true;
}

static void flip_rows_rgba(const byte *src, byte *dst, int width, int height) {
	size_t row_bytes = (size_t)width * 4;
	int y;
	for (y = 0; y < height; y++) {
		memcpy(dst + (size_t)y * row_bytes,
			   src + (size_t)(height - 1 - y) * row_bytes,
			   row_bytes);
	}
}

void glimp_clear_rgba(byte r, byte g, byte b, byte a) {
	GLfloat prev[4] = { 0, 0, 0, 0 };
	qglGetFloatv(GL_COLOR_CLEAR_VALUE, prev);
	qglClearColor(r / 255.0f, g / 255.0f, b / 255.0f, a / 255.0f);
	qglClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
	qglClearColor(prev[0], prev[1], prev[2], prev[3]);
}

#ifdef Q2GL_OSMESA
/* ---------------------------------------------------------------------- OSMesa backend */

static OSMesaContext osmesa_ctx;
static byte *osmesa_buf;
static int gl_width, gl_height;

const char *glimp_backend_name(void) {
	return "osmesa";
}

void *glimp_get_proc_address(const char *name) {
	void *p = (void *)OSMesaGetProcAddress(name);
	if (p) return p;
	return dlsym(RTLD_DEFAULT, name);
}

int GLimp_Init(void *hinstance, void *hWnd) {
	(void)hinstance;
	(void)hWnd;
	return true;
}

int GLimp_SetMode(int *pwidth, int *pheight, int mode, qboolean fullscreen) {
	int width, height;
	byte *next_buf;
	(void)fullscreen;

	if (!ri.Vid_GetModeInfo(&width, &height, mode))
		return rserr_invalid_mode;

	if (!osmesa_ctx) {
		osmesa_ctx = OSMesaCreateContextExt(OSMESA_RGBA, 24, 8, 0, NULL);
		if (!osmesa_ctx) {
			ri.Con_Printf(PRINT_ALL, "GLimp_SetMode: OSMesaCreateContextExt failed\n");
			return rserr_unknown;
		}
	}

	next_buf = calloc(1, (size_t)width * (size_t)height * 4);
	if (!next_buf) {
		ri.Con_Printf(PRINT_ALL, "GLimp_SetMode: out of memory (%dx%d)\n", width, height);
		return rserr_unknown;
	}

	if (!OSMesaMakeCurrent(osmesa_ctx, next_buf, GL_UNSIGNED_BYTE, width, height)) {
		free(next_buf);
		ri.Con_Printf(PRINT_ALL, "GLimp_SetMode: OSMesaMakeCurrent failed\n");
		return rserr_unknown;
	}

	free(osmesa_buf);
	osmesa_buf = next_buf;
	gl_width = *pwidth = width;
	gl_height = *pheight = height;
	ri.Vid_NewWindow(width, height);
	return rserr_ok;
}

void GLimp_Shutdown(void) {
	if (osmesa_ctx) {
		OSMesaDestroyContext(osmesa_ctx);
		osmesa_ctx = NULL;
	}
	free(osmesa_buf);
	osmesa_buf = NULL;
	gl_width = 0;
	gl_height = 0;
}

void GLimp_BeginFrame(float camera_separation) {
	(void)camera_separation;
}

void GLimp_EndFrame(void) {
	/* Intentionally do not swap so render -> draw_* -> dump compose on one buffer. */
}

void GLimp_AppActivate(qboolean active) {
	(void)active;
}

int glimp_read_rgba(byte *out, int width, int height) {
	if (!osmesa_buf || width != gl_width || height != gl_height)
		return 0;
	if (qglFinish) qglFinish();
	flip_rows_rgba(osmesa_buf, out, width, height);
	return 1;
}

#else
/* ---------------------------------------------------------------------- EGL pbuffer backend */

static EGLDisplay egl_display = EGL_NO_DISPLAY;
static EGLContext egl_context = EGL_NO_CONTEXT;
static EGLSurface egl_surface = EGL_NO_SURFACE;
static EGLConfig egl_config;
static byte *read_buf;
static size_t read_buf_cap;
static int gl_width, gl_height;

const char *glimp_backend_name(void) {
	return "egl";
}

void *glimp_get_proc_address(const char *name) {
	void *p = (void *)eglGetProcAddress(name);
	if (p) return p;
	return dlsym(RTLD_DEFAULT, name);
}

static EGLDisplay open_egl_display(void) {
	const char *client_exts = eglQueryString(EGL_NO_DISPLAY, EGL_EXTENSIONS);
	pfn_eglGetPlatformDisplayEXT get_platform_display =
		(pfn_eglGetPlatformDisplayEXT)eglGetProcAddress("eglGetPlatformDisplayEXT");
	EGLDisplay dpy = EGL_NO_DISPLAY;
	EGLint major = 0, minor = 0;

	/* Prefer Mesa surfaceless platform (llvmpipe when LIBGL_ALWAYS_SOFTWARE=1). */
	if (get_platform_display && client_exts &&
		strstr(client_exts, "EGL_MESA_platform_surfaceless")) {
		dpy = get_platform_display(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
		if (dpy != EGL_NO_DISPLAY && eglInitialize(dpy, &major, &minor))
			return dpy;
		if (dpy != EGL_NO_DISPLAY)
			eglTerminate(dpy);
		dpy = EGL_NO_DISPLAY;
	}

	/* Fallback: enumerate EGL devices, preferring a Mesa software device. */
	if (get_platform_display && client_exts &&
		strstr(client_exts, "EGL_EXT_device_enumeration") &&
		strstr(client_exts, "EGL_EXT_platform_device")) {
		pfn_eglQueryDevicesEXT query_devices =
			(pfn_eglQueryDevicesEXT)eglGetProcAddress("eglQueryDevicesEXT");
		pfn_eglQueryDeviceStringEXT query_dev_str =
			(pfn_eglQueryDeviceStringEXT)eglGetProcAddress("eglQueryDeviceStringEXT");
		if (query_devices) {
			void *devices[16];
			EGLint num = 0, pass, i;
			if (query_devices(16, devices, &num) && num > 0) {
				for (pass = 0; pass < 2; pass++) {
					for (i = 0; i < num; i++) {
						const char *dev_exts = query_dev_str ? query_dev_str(devices[i], EGL_EXTENSIONS) : NULL;
						int is_sw = dev_exts && strstr(dev_exts, "EGL_MESA_device_software") != NULL;
						if ((pass == 0 && !is_sw) || (pass == 1 && is_sw))
							continue;
						dpy = get_platform_display(EGL_PLATFORM_DEVICE_EXT, devices[i], NULL);
						if (dpy != EGL_NO_DISPLAY && eglInitialize(dpy, &major, &minor))
							return dpy;
						if (dpy != EGL_NO_DISPLAY)
							eglTerminate(dpy);
						dpy = EGL_NO_DISPLAY;
					}
				}
			}
		}
	}

	/* Final fallback: default display. */
	dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
	if (dpy != EGL_NO_DISPLAY && eglInitialize(dpy, &major, &minor))
		return dpy;
	if (dpy != EGL_NO_DISPLAY)
		eglTerminate(dpy);
	return EGL_NO_DISPLAY;
}

static int ensure_egl_context(void) {
	EGLint num_configs = 0;
	static const EGLint cfg_attrs_24_8[] = {
		EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
		EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT,
		EGL_RED_SIZE, 8,
		EGL_GREEN_SIZE, 8,
		EGL_BLUE_SIZE, 8,
		EGL_ALPHA_SIZE, 8,
		EGL_DEPTH_SIZE, 24,
		EGL_STENCIL_SIZE, 8,
		EGL_NONE
	};
	static const EGLint cfg_attrs_16[] = {
		EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
		EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT,
		EGL_RED_SIZE, 8,
		EGL_GREEN_SIZE, 8,
		EGL_BLUE_SIZE, 8,
		EGL_ALPHA_SIZE, 8,
		EGL_DEPTH_SIZE, 16,
		EGL_STENCIL_SIZE, 0,
		EGL_NONE
	};
	static const EGLint ctx_attrs_compat[] = {
		EGL_CONTEXT_MAJOR_VERSION, 2,
		EGL_CONTEXT_MINOR_VERSION, 1,
		EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_COMPATIBILITY_PROFILE_BIT,
		EGL_NONE
	};
	static const EGLint ctx_attrs_profile_only[] = {
		EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_COMPATIBILITY_PROFILE_BIT,
		EGL_NONE
	};
	static const EGLint ctx_attrs_default[] = {
		EGL_NONE
	};

	if (egl_context != EGL_NO_CONTEXT)
		return 1;

	egl_display = open_egl_display();
	if (egl_display == EGL_NO_DISPLAY) {
		ri.Con_Printf(PRINT_ALL, "GLimp_Init: failed to initialize EGL display\n");
		return 0;
	}

	if (!eglBindAPI(EGL_OPENGL_API)) {
		ri.Con_Printf(PRINT_ALL, "GLimp_Init: eglBindAPI(EGL_OPENGL_API) failed (0x%x)\n", eglGetError());
		eglTerminate(egl_display);
		egl_display = EGL_NO_DISPLAY;
		return 0;
	}

	if (!eglChooseConfig(egl_display, cfg_attrs_24_8, &egl_config, 1, &num_configs) || num_configs < 1) {
		if (!eglChooseConfig(egl_display, cfg_attrs_16, &egl_config, 1, &num_configs) || num_configs < 1) {
			ri.Con_Printf(PRINT_ALL, "GLimp_Init: eglChooseConfig failed (0x%x)\n", eglGetError());
			eglTerminate(egl_display);
			egl_display = EGL_NO_DISPLAY;
			return 0;
		}
	}

	egl_context = eglCreateContext(egl_display, egl_config, EGL_NO_CONTEXT, ctx_attrs_default);
	if (egl_context == EGL_NO_CONTEXT)
		egl_context = eglCreateContext(egl_display, egl_config, EGL_NO_CONTEXT, ctx_attrs_profile_only);
	if (egl_context == EGL_NO_CONTEXT)
		egl_context = eglCreateContext(egl_display, egl_config, EGL_NO_CONTEXT, ctx_attrs_compat);
	if (egl_context == EGL_NO_CONTEXT) {
		ri.Con_Printf(PRINT_ALL, "GLimp_Init: eglCreateContext failed (0x%x)\n", eglGetError());
		eglTerminate(egl_display);
		egl_display = EGL_NO_DISPLAY;
		return 0;
	}

	return 1;
}

int GLimp_Init(void *hinstance, void *hWnd) {
	(void)hinstance;
	(void)hWnd;
	return ensure_egl_context() ? true : false;
}

int GLimp_SetMode(int *pwidth, int *pheight, int mode, qboolean fullscreen) {
	int width, height;
	EGLSurface next_surface;
	EGLint pbuf_attrs[5];
	size_t need;
	(void)fullscreen;

	if (!ri.Vid_GetModeInfo(&width, &height, mode))
		return rserr_invalid_mode;

	if (!ensure_egl_context())
		return rserr_unknown;

	pbuf_attrs[0] = EGL_WIDTH;
	pbuf_attrs[1] = width;
	pbuf_attrs[2] = EGL_HEIGHT;
	pbuf_attrs[3] = height;
	pbuf_attrs[4] = EGL_NONE;

	next_surface = eglCreatePbufferSurface(egl_display, egl_config, pbuf_attrs);
	if (next_surface == EGL_NO_SURFACE) {
		ri.Con_Printf(PRINT_ALL, "GLimp_SetMode: eglCreatePbufferSurface(%dx%d) failed (0x%x)\n",
					  width, height, eglGetError());
		return rserr_unknown;
	}

	if (!eglMakeCurrent(egl_display, next_surface, next_surface, egl_context)) {
		eglDestroySurface(egl_display, next_surface);
		ri.Con_Printf(PRINT_ALL, "GLimp_SetMode: eglMakeCurrent failed (0x%x)\n", eglGetError());
		return rserr_unknown;
	}

	if (egl_surface != EGL_NO_SURFACE)
		eglDestroySurface(egl_display, egl_surface);
	egl_surface = next_surface;

	need = (size_t)width * (size_t)height * 4;
	if (need > read_buf_cap) {
		byte *next = realloc(read_buf, need);
		if (!next) {
			ri.Con_Printf(PRINT_ALL, "GLimp_SetMode: out of memory (%dx%d)\n", width, height);
			return rserr_unknown;
		}
		read_buf = next;
		read_buf_cap = need;
	}

	gl_width = *pwidth = width;
	gl_height = *pheight = height;
	ri.Vid_NewWindow(width, height);
	return rserr_ok;
}

void GLimp_Shutdown(void) {
	if (egl_display != EGL_NO_DISPLAY) {
		eglMakeCurrent(egl_display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
		if (egl_surface != EGL_NO_SURFACE) {
			eglDestroySurface(egl_display, egl_surface);
			egl_surface = EGL_NO_SURFACE;
		}
		if (egl_context != EGL_NO_CONTEXT) {
			eglDestroyContext(egl_display, egl_context);
			egl_context = EGL_NO_CONTEXT;
		}
		eglTerminate(egl_display);
		egl_display = EGL_NO_DISPLAY;
	}
	free(read_buf);
	read_buf = NULL;
	read_buf_cap = 0;
	gl_width = 0;
	gl_height = 0;
}

void GLimp_BeginFrame(float camera_separation) {
	(void)camera_separation;
}

void GLimp_EndFrame(void) {
	/* Intentionally do not swap so render -> draw_* -> dump compose on one buffer. */
}

void GLimp_AppActivate(qboolean active) {
	(void)active;
}

int glimp_read_rgba(byte *out, int width, int height) {
	GLint prev_read = GL_BACK;
	GLint draw_buf = GL_BACK;
	GLboolean is_double = GL_FALSE;
	if (egl_surface == EGL_NO_SURFACE || !read_buf || width != gl_width || height != gl_height)
		return 0;

	qglFinish();
	qglGetIntegerv(GL_READ_BUFFER, &prev_read);
	qglGetIntegerv(GL_DRAW_BUFFER, &draw_buf);
	qglGetBooleanv(GL_DOUBLEBUFFER, &is_double);
	if (draw_buf == GL_FRONT || draw_buf == GL_BACK) {
		qglReadBuffer((GLenum)draw_buf);
	} else {
		qglReadBuffer(is_double ? GL_BACK : GL_FRONT);
	}
	qglPixelStorei(GL_PACK_ALIGNMENT, 1);
	qglReadPixels(0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, read_buf);
	qglReadBuffer((GLenum)prev_read);
	flip_rows_rgba(read_buf, out, width, height);
	return 1;
}

#endif
