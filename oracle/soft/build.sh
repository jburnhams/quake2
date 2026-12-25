#!/bin/sh
# Builds q2ref-soft (standalone ref_soft harness) and q2demo-soft (id's whole Quake 2 3.21
# client, server, and ref_soft) from .id-source/full, unchanged. Needs only a C compiler and libm.
# Usage: oracle/soft/build.sh [out_dir]   prints q2ref-soft's path.
set -e
here=$(cd "$(dirname "$0")" && pwd)
base="${1:-$here/../build}"
soft_out="$base/q2soft-objs"
demo_out="$base/q2demo-soft-objs"
src=$(sh "$here/../../scripts/fetch-id-source.sh" full)
full="$src/full"
mkdir -p "$soft_out" "$demo_out"

BASE_CFLAGS="-std=gnu99 -O2 -w -fno-strict-aliasing -ffp-contract=off -fcommon -DREF_HARD_LINKED -Dstricmp=strcasecmp \
  -Wno-error=incompatible-pointer-types -Wno-error=int-conversion -Wno-error=implicit-function-declaration -Wno-error=implicit-int"
SOFT_CFLAGS="$BASE_CFLAGS -DC_ONLY"
DEMO_CFLAGS="-I$here/../demo/include $BASE_CFLAGS"

soft_objs=""
for f in \
  ref_soft/r_aclip.c ref_soft/r_alias.c ref_soft/r_bsp.c ref_soft/r_draw.c ref_soft/r_edge.c \
  ref_soft/r_image.c ref_soft/r_light.c ref_soft/r_main.c ref_soft/r_misc.c ref_soft/r_model.c \
  ref_soft/r_part.c ref_soft/r_poly.c ref_soft/r_polyse.c ref_soft/r_rast.c ref_soft/r_scan.c \
  ref_soft/r_sprite.c ref_soft/r_surf.c
do
  o="$soft_out/$(echo "$f" | tr / _ | sed 's/\.c$/.o/')"
  in="$full/$f"
  extra=""
  # Two 1997 32-bit assumptions in ref_soft break on LP64:
  # - r_poly.c:991 advances pv by sizeof(vec5_t) / sizeof(pv) (20/8=2 instead of 20/4=5 floats)
  # - r_surf.c:505 subtracts sizeof(*new) - sizeof(new->data) (68 with tail padding instead of offsetof(data)=64)
  # Compile build-time copies in $soft_out with those two lines fixed, leaving .id-source/ untouched.
  if [ "$f" = ref_soft/r_poly.c ]; then
    in="$soft_out/r_poly.c"
    sed 's|sizeof (vec5_t) / sizeof (pv)|sizeof (vec5_t) / sizeof (*pv)|g' "$full/$f" > "$in"
    grep -q 'sizeof (vec5_t) / sizeof (\*pv)' "$in" || { echo "build.sh: r_poly.c LP64 patch failed" >&2; exit 1; }
    extra="-I$full/ref_soft"
  elif [ "$f" = ref_soft/r_surf.c ]; then
    in="$soft_out/r_surf.c"
    sed 's|sizeof(\*new) + sizeof(new->data)|(int)\&((surfcache_t *)0)->data[0]|g' "$full/$f" > "$in"
    grep -q '(int)&((surfcache_t \*)0)->data\[0\]' "$in" || { echo "build.sh: r_surf.c LP64 patch failed" >&2; exit 1; }
    extra="-I$full/ref_soft"
  fi
  if [ ! -f "$o" ] || [ "$full/$f" -nt "$o" ] || [ "$0" -nt "$o" ]; then cc $SOFT_CFLAGS $extra -c -o "$o" "$in"; fi
  soft_objs="$soft_objs $o"
done

# Standalone q2ref-soft harness
if [ ! -f "$soft_out/game_q_shared.o" ] || [ "$full/game/q_shared.c" -nt "$soft_out/game_q_shared.o" ] || [ "$0" -nt "$soft_out/game_q_shared.o" ]; then
  cc $SOFT_CFLAGS -c -o "$soft_out/game_q_shared.o" "$full/game/q_shared.c"
fi
cc $SOFT_CFLAGS -c -o "$soft_out/ref_soft_harness.o" "$here/ref_soft_harness.c"
cc -o "$base/q2ref-soft" "$soft_out/ref_soft_harness.o" "$soft_out/game_q_shared.o" $soft_objs -lm

# Whole-client q2demo-soft harness
demo_objs=""
for f in \
  client/cl_cin.c client/cl_ents.c client/cl_fx.c client/cl_newfx.c client/cl_input.c client/cl_inv.c \
  client/cl_main.c client/cl_parse.c client/cl_pred.c client/cl_tent.c client/cl_scrn.c client/cl_view.c \
  client/console.c client/keys.c client/menu.c client/qmenu.c client/snd_dma.c client/snd_mem.c client/snd_mix.c \
  qcommon/cmd.c qcommon/cmodel.c qcommon/common.c qcommon/crc.c qcommon/cvar.c qcommon/files.c qcommon/md4.c \
  qcommon/net_chan.c qcommon/pmove.c \
  server/sv_ccmds.c server/sv_ents.c server/sv_game.c server/sv_init.c server/sv_main.c server/sv_send.c \
  server/sv_user.c server/sv_world.c \
  game/q_shared.c game/m_flash.c \
  null/vid_null.c null/in_null.c null/cd_null.c linux/net_udp.c
do
  o="$demo_out/$(echo "$f" | tr / _ | sed 's/\.c$/.o/')"
  case "$f" in
    client/cl_*|qcommon/common.c) extra="-Drand=q2_client_rand" ;;
    client/snd_mix.c) extra="-D__i386__" ;;
    *) extra="" ;;
  esac
  if [ ! -f "$o" ] || [ "$full/$f" -nt "$o" ] || [ "$0" -nt "$o" ]; then cc $DEMO_CFLAGS $extra -c -o "$o" "$full/$f"; fi
  demo_objs="$demo_objs $o"
done

cc $DEMO_CFLAGS -DQ2DEMO_SOFT -c -o "$demo_out/demo_harness.o" "$here/../demo/demo_harness.c"
cc $SOFT_CFLAGS -c -o "$demo_out/soft_imp.o" "$here/soft_imp.c"
cc $SOFT_CFLAGS -c -o "$demo_out/soft_model_names.o" "$here/soft_model_names.c"
WRAP="-Wl,--wrap=GetRefAPI -Wl,--wrap=CL_ParseServerMessage -Wl,--wrap=S_StartSound -Wl,--wrap=S_StartLocalSound -Wl,--wrap=S_Update -Wl,--wrap=CL_Frame"
cc -o "$base/q2demo-soft" "$demo_out/demo_harness.o" "$demo_out/soft_imp.o" "$demo_out/soft_model_names.o" $demo_objs $soft_objs $WRAP -lm
echo "$(cd "$soft_out/.." && pwd)/q2ref-soft"
