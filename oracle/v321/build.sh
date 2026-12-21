#!/bin/sh
# Builds oracle/build/q2game321: id's original Quake II v3.21 game (GPL, unmodified in .id-source/full/game)
# + 3.21 qcommon/pmove.c, hosted by host321.c, with 3.21's cmodel.c answering collision.
# Needs oracle/build/{cmodel.o,q_shared.o,cm_stubs.o} (oracle/build.sh builds them first).
set -e
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../build"
src=$(sh "$here/../../scripts/fetch-id-source.sh" full)
game="$src/full/game"
obj="$out/v321"
mkdir -p "$obj"

CFLAGS="-std=gnu99 -O2 -w -fno-strict-aliasing -ffp-contract=off -DGAME_HARD_LINKED -D__declspec(x)= -Wno-error=incompatible-pointer-types -Wno-error=int-conversion -Wno-error=implicit-function-declaration -Wno-error=implicit-int"
export CFLAGS game obj here

stamp="$obj/.flags"
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$CFLAGS" ]; then
  rm -f "$obj"/*.o
  echo "$CFLAGS" > "$stamp"
fi

# Compile all 3.21 game/*.c except q_shared.c (already in oracle/build/q_shared.o)
# and g_items.c (which has a 1998 static-after-extern declaration for *_armor_index).
# The original game headers are not include-guarded. Generate translation-unit
# wrappers that add the declarations after g_local.h, without editing that code.
mkdir -p "$obj/compat"
(cd "$game" && ls *.c | grep -v '^q_shared\.c$' | grep -v '^g_items\.c$') | \
  xargs -P "$(nproc)" -I{} sh -c 'o="$obj/{}.o"; wrapper="$obj/compat/{}"; { [ "$o" -nt "$game/{}" ] && [ "$o" -nt "$here/compat321.h" ]; } || { sed "/^#include \"g_local.h\"$/a #include \"$here/compat321.h\"" "$game/{}" > "$wrapper" && cc $CFLAGS -I"$obj/compat" -I"$game" -c "$wrapper" -o "$o"; }'

if [ ! -f "$obj/g_items.c.o" ] || [ "$game/g_items.c" -nt "$obj/g_items.c.o" ]; then
  sed 's/^static int\([[:space:]]\+\)\(jacket\|combat\|body\)_armor_index;/int\1\2_armor_index;/' "$game/g_items.c" > "$obj/g_items.c"
  cc $CFLAGS -I"$game" -c "$obj/g_items.c" -o "$obj/g_items.c.o"
fi

# Compile 3.21 qcommon/pmove.c
[ "$obj/pmove.c.o" -nt "$src/full/qcommon/pmove.c" ] || \
  cc $CFLAGS -I"$src/full/qcommon" -I"$game" -c "$src/full/qcommon/pmove.c" -o "$obj/pmove.c.o"

cc $CFLAGS -I"$src" -I"$here/.." -c -o "$obj/world_shim.o" "$here/../rerelease/world_shim.c"
cc $CFLAGS -fno-builtin -c -o "$obj/libm_shim.o" "$here/../rerelease/libm_shim.c"
cc $CFLAGS -I"$game" -I"$here/.." -I"$here/../rerelease" -c -o "$obj/host321.o" "$here/host321.c"

cc -o "$out/q2game321" \
  "$obj/host321.o" \
  "$obj/world_shim.o" \
  "$obj/libm_shim.o" \
  "$obj"/*.c.o \
  "$out/cm_stubs.o" \
  "$out/cmodel.o" \
  "$out/q_shared.o" \
  -lm

echo "$out/q2game321"
