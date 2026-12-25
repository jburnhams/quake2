#!/bin/sh
# Builds q2ref-gl: standalone ref_gl harness linking id's unmodified Quake 2 3.21 ref_gl
# from .id-source/full with headless EGL pbuffer (default) or OSMesa fallback.
# Usage: Q2GL_BACKEND=egl|osmesa oracle/gl/build.sh [out_dir]   prints q2ref-gl's path.
set -e
here=$(cd "$(dirname "$0")" && pwd)
base="${1:-$here/../build}"
out="$base/q2gl-objs"
src=$(sh "$here/../../scripts/fetch-id-source.sh" full)
full="$src/full"
mkdir -p "$out"

backend="${Q2GL_BACKEND:-auto}"
has_header() {
  printf '#include <%s>\nint main(void){return 0;}\n' "$1" | cc -x c -E - >/dev/null 2>&1
}

if [ "$backend" = "auto" ]; then
  if has_header "EGL/egl.h" && has_header "GL/gl.h"; then
    backend="egl"
  elif has_header "GL/osmesa.h" && has_header "GL/gl.h"; then
    backend="osmesa"
  else
    echo "oracle/gl/build.sh: neither EGL/egl.h nor GL/osmesa.h found" >&2
    exit 1
  fi
fi

case "$backend" in
  egl)
    BACKEND_CFLAGS=""
    BACKEND_LIBS="-lEGL -lGL -ldl -lm"
    ;;
  osmesa)
    BACKEND_CFLAGS="-DQ2GL_OSMESA"
    BACKEND_LIBS="-lOSMesa -ldl -lm"
    ;;
  *)
    echo "oracle/gl/build.sh: unsupported Q2GL_BACKEND='$backend' (expected auto, egl, or osmesa)" >&2
    exit 1
    ;;
esac

CFLAGS="-I$here/include -std=gnu99 -O2 -w -fno-strict-aliasing -ffp-contract=off -fcommon -DREF_HARD_LINKED -Dstricmp=strcasecmp \
  -Wno-error=incompatible-pointer-types -Wno-error=int-conversion -Wno-error=implicit-function-declaration -Wno-error=implicit-int $BACKEND_CFLAGS"

objs=""
for f in \
  ref_gl/gl_draw.c ref_gl/gl_image.c ref_gl/gl_light.c ref_gl/gl_mesh.c ref_gl/gl_model.c \
  ref_gl/gl_rmain.c ref_gl/gl_rmisc.c ref_gl/gl_rsurf.c ref_gl/gl_warp.c \
  linux/qgl_linux.c game/q_shared.c
do
  o="$out/$(echo "$f" | tr / _ | sed 's/\.c$/.o/')"
  if [ ! -f "$o" ] || [ "$full/$f" -nt "$o" ] || [ "$0" -nt "$o" ]; then
    cc $CFLAGS -c -o "$o" "$full/$f"
  fi
  objs="$objs $o"
done

cc $CFLAGS -c -o "$out/gl_imp.o" "$here/gl_imp.c"
cc $CFLAGS -c -o "$out/ref_gl_harness.o" "$here/ref_gl_harness.c"
cc -o "$base/q2ref-gl" "$out/ref_gl_harness.o" "$out/gl_imp.o" $objs $BACKEND_LIBS
echo "$(cd "$base" && pwd)/q2ref-gl"
