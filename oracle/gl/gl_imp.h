#ifndef ORACLE_GL_IMP_H
#define ORACLE_GL_IMP_H

#include "../../.id-source/full/ref_gl/gl_local.h"

const char *glimp_backend_name(void);
void *glimp_get_proc_address(const char *name);
int glimp_read_rgba(byte *out, int width, int height);
void glimp_clear_rgba(byte r, byte g, byte b, byte a);
qboolean glimp_get_mode_info(int *width, int *height, int mode);

#endif
