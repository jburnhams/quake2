# C reference oracle

Differential tests that run the TypeScript port and id Software's original C code
(GPL, fetched unmodified into `../.id-source` by `scripts/fetch-id-source.sh`) on the same inputs and fail on any difference.

- `harness.c` links `full/qcommon/cmodel.c` unchanged and answers queries on stdin
  (`trace`, `contents`, `ttrace`, `btrace`, `tcontents`, `model`) as JSON lines. `build.sh` compiles it with the system
  C compiler into `build/q2oracle`; no npm dependency. `cm_stubs.c` holds the engine services cmodel.c
  calls, and a plain-C trace shim (`cm_shim.h`) for the C++ oracle below.
- `pmove_harness.cpp` links the rerelease's `rerelease/p_move.cpp` unchanged (C++20, `<format>`
  instead of the fmt library) with cmodel.c answering its traces, into `build/q2pmove`. It keeps
  `pm->s` between `move` lines, so a run of moves is a trajectory; `state` resets it.
- `tests/collision.oracle.test.ts` sends seeded random point-contents queries and box
  traces (point, standing, crouched and projectile boxes; several masks; short moves,
  long hitscans and position tests) on `maps/demo1.bsp` from `../pak.pak` to both sides.
  It also covers `CM_TransformedBoxTrace` and `CM_TransformedPointContents` against every
  submodel (doors, plats) moved and turned, and against `CM_HeadnodeForBox` box hulls
  (monsters, players, items), with a floor on the share of traces that hit something.

- `msg_harness.c` links `full/qcommon/common.c`, `crc.c` and `full/client/cl_ents.c` unchanged into
  `build/q2msg` (`--gc-sections` drops the engine they would otherwise pull in): MSG_Write* for
  coordinates, angles, directions, usercmd and entity deltas, MSG_ReadDir, CRC_Block,
  COM_BlockSequenceCRCByte, and the client's CL_ParseEntityBits + CL_ParseDelta.
- `tests/msg.oracle.test.ts` checks BinaryWriter's coordinates, angles and directions, readDir,
  `crcBlock` and `blockSequenceCrcByte`, shared `writeDeltaEntity` and the demo `MessageWriter`
  byte for byte against MSG_WriteDeltaEntity on random protocol 34 states (laser-colour skins,
  high effect bits, beams, unchanged and forced entities), and the demo parser's entity reader
  against CL_ParseDelta on the C's bytes.
- `model_harness.c` links ref_gl's `full/ref_gl/gl_model.c` unchanged into `build/q2model` (`gl/`
  holds just enough of OpenGL's types for its headers; nothing calls GL): Mod_LoadBrushModel,
  Mod_LoadAliasModel, Mod_LoadSpriteModel, Mod_PointInLeaf and Mod_ClusterPVS.
- `tests/model.oracle.test.ts` loads every map, alias model and sprite in the demo `pak0.pak`
  (`scripts/fetch-paks.sh`; the repo's small pak otherwise) through both: planes and signbits,
  texinfo and animation frame counts, faces with CalcSurfaceExtents' lightmap placement
  (`surfaceExtents`), leafs, leaf face lists, nodes, submodels, every PVS row, Mod_PointInLeaf on
  random points (`pointInLeaf`), MD2 headers, skins, st, triangles, frames and glcmds, sprite
  frames, and that the TS refuses the MD2 header damage gl_model.c refuses.
- `tests/pmove.oracle.test.ts` runs seeded random trajectories on demo1 (starts on floors, in the
  air and in water; walking, strafing, jumping, crouching and turning at 8 to 50 ms frames) through
  both, starting each TS frame from the C's previous result so a difference is that frame's own.
  It compares origin, velocity, pm_flags, pm_time, view height and angles, bounds, water, ground,
  jump sound, step clip, impact delta and the touch count.
- `pmove321_harness.c` links 3.21's own `full/qcommon/pmove.c` unchanged into `build/q2pmove321`,
  with CM_BoxTrace answering its traces as the client's prediction (`entmode 0`: the world is hit
  only when the fraction is below 1) or the server's SV_Trace (`entmode 1`: always) does.
  `tests/pmove321.oracle.test.ts` holds `Original.pmove` (`packages/shared/src/original/pmove.ts`,
  the movement the client and server ports share, as id linked one pmove.c into both) to it
  exactly: pmove_state_t in shorts, view angles, height, bounds, ground, water and touches, on
  living, dead, gibbed and spectating players, with landing, teleport and water-jump timers. It
  found CM_TestBoxInBrush's float rounding: a box resting exactly on a slope was inside in the C
  and outside in the TS, which PM_GoodPosition turns into a different eighth.

Run it with `pnpm test:oracle`. `ORACLE_QUERIES=200000` runs a bigger collision sample and
`ORACLE_PMOVE_RUNS=5000` a bigger movement one (40 frames each), `ORACLE_MSG_QUERIES` the message one; `ORACLE_LEAF_QUERIES` the point-in-leaf one; `Q2ORACLE_BIN`, `Q2PMOVE_BIN`, `Q2MSG_BIN` and `Q2MODEL_BIN`
point at prebuilt binaries (`tests/build.global.ts` builds them once per run otherwise). To chase a movement difference, `ORACLE_DUMP=file.json` writes every
differing frame, and `Q2PMOVE_LOG=1` makes q2pmove print each trace it makes to stderr.

Floats: the C works in 32-bit floats, and ties decide real outcomes (a box that starts inside
DIST_EPSILON of a wall and slides along it hits at fraction 0 in doubles and misses in floats; a
landing that reaches the same spot by the step-up and the plain slide picks one by a rounding).
So the port does those computations in floats too: `clipBoxToBrush`, `recursiveHullCheck` and the
trace end point in `packages/shared/src/bsp/collision.ts`, and all of `packages/shared/src/pmove/frame.ts`,
round with `Math.fround` after each operation as SSE does. Since 2026-11-25: 0 of 200,000 world
traces, 0 of 100,000 submodel traces (the transform is in floats too, since the same day)
and 0 of 180,000 movement frames differ. Inputs are rounded to float32 before both sides see them.
The oracles build with `-ffp-contract=off`: a compiler targeting FMA (as the CI runner's does) fuses
`a*b+c` into one rounding, which the original builds never did, and that moved two landing frames.

What the movement oracle found on its first run (2026-11-25), 58% of frames differing: ground and
air moves steered by the full pitch (p_move.cpp divides it by 3), swimming steered by `upmove`
(the rerelease uses the jump and crouch buttons), no `pm_time` (so no landing pause, trick jump,
water jump or teleport pause), no ladders, no stuck fix, `sv_airaccelerate`'s path taken by default,
the trace mask ignored (ladders and water checks need theirs), dead players frozen in place.
`runPmove` is now a port of `Pmove` (`frame.ts`); the old pure helpers beside it are unchanged.

What the message oracle found (2026-11-25): both entity delta writers (shared `writeDeltaEntity`,
used by the server and the game's demo serializer, and the engine's `MessageWriter`) never sent
old_origin (a laser's far end; and the bit, when set, wrote nothing), cut skins, effects and
renderfx above 16 bits (laser colours, high effect flags), sent `event` only when it changed
(the C sends any non-zero event), and `force` set every bit instead of only writing an empty
header. The engine writer also left out any field that changed to 0. `writeAngle16` put angles
far outside 0..360 one step off (doubles, not floats). Fixed; reading was already right. Not
fixed, for the netcode work: the client's clc_move checksum is `crc8`, not COM_BlockSequenceCRCByte
(now in `shared/protocol/crc.ts` as `blockSequenceCrcByte`), and usercmds go out whole
(`writeUserCommand`), not as MSG_WriteDeltaUsercmd deltas (the oracle's `cmd` op is ready for it).

What the loader oracle found (2026-11-25): the renderer sized lightmaps from s and t computed in
doubles, where CalcSurfaceExtents uses floats, so 22 faces on demo1 to demo3 got a lightmap one luxel
too wide or tall (now `surfaceExtents` in `@quake2ts/formats`, used by `createBspSurfaces`). The view
leaf sent a point on a plane to the front child where Mod_PointInLeaf sends it to the back (2% of
whole-unit points landed in another leaf; now `pointInLeaf`, used by `findLeaf` and the renderer).
Texture animation treated a nexttexinfo of 0 as a link where the C ends the chain. The MD2 parser
loaded models with a skin taller than 480, no triangles or no frames, which gl_model.c refuses.

## Demo lockstep (`demo/`, `tests/demo.oracle.test.ts`)

Plays `demos/q2demo1.dm2` (the 3.14 demo, protocol 31, from the demo `pak0.pak`) through id's own
client and through the TS client, frame by frame, and fails at the first frame where a layer of
what they would draw differs. demo1.dm2 (the 3.00 format) is not used: 3.21 refuses it.

- `demo/build.sh` compiles id's 3.21 client, server, `qcommon` and `ref_gl` from `.id-source/full`
  unchanged, with `demo/demo_harness.c` as the platform layer, into `build/q2demo` (needs
  `libosmesa6-dev`; `tests/build.global.ts` builds it and skips the test without OSMesa, except in
  CI). The harness runs a virtual clock (a fixed 25 ms `Qcommon_Frame`), draws through OSMesa, gives
  the sound code a fake DMA buffer (22050 Hz, 16-bit stereo) and a stub game DLL. The linker's
  `--wrap` taps `GetRefAPI` (every refdef and 2D draw call), `CL_ParseServerMessage` (each message's
  bytes and the netchan ack), `S_StartSound`, `S_Update` (every mixing channel) and `CL_Frame`.
- `q2demo <basedir> <out> [msec] [shot_every]` writes `<out>/demo.jsonl` (one `msg`, `frame`, `ref`,
  `draw`, `snd` or `chan` line per event, and a `tick` with the clock for each frame before the client
  is active), `<out>/pcm.raw` (the mixed sound, s16le stereo) and,
  every `shot_every` frames, `<out>/shots/fNNNNN.ppm` (ref_gl's picture). Inline brush models are
  named `*N` and entities are compared as a sorted multiset (V_RenderView sorts them by pointer).
- `tests/demo/lockstep.ts` feeds each C frame's message bytes and ack into
  `packages/client/src/cl/client.ts` (`OriginalClient`, a float32 port of cl_main's `CL_Frame`,
  cl_parse, cl_ents, cl_pred and cl_view, with 3.x's configstring numbers in `cl/defs.ts`) and
  compares layer by layer: timing (`cl.time`, lerpfrac), frame state, prediction, the view, light
  styles, then the entity list, dynamic lights and particles, then the sound: every `S_StartSound`,
  the mixer's channels after each `S_Update`, and `pcm.raw` against the samples the TS mixer painted.
  `Q2DEMO_OUT=dir` reuses a finished run; `Q2DEMO_BIN` points at a prebuilt binary.

Gated, and equal on all 2,528 frames: timing, frame state, prediction, view, light styles, the
entity list (87,816 entities), dynamic lights (1,547) and particles (1,126,589, in the C's order).
The effects (`packages/client/src/cl/fx.ts`, a port of cl_fx.c and cl_tent.c) draw their random
numbers from `Rand` in `cl/qmath.ts`, the MSVC runtime's rand() the original Windows builds used;
`demo/build.sh` compiles `client/cl_*.c` and `qcommon/common.c` with `-Drand=q2_client_rand`, the
same generator in `demo_harness.c`, so the server's draws do not move the client's. Of the Rogue
mission pack's effects (cl_newfx.c) only the disruptor's, the second blaster's trail and the tag
trail are ported (the rerelease's base game has the disruptor); no demo here draws them, so they are
held to the C by reading alone. The rest throw.

Sound is gated too, and exact: the 610 sounds the client starts (server sound packets, effects,
footsteps), the mixer's channels on every frame (10,608 channel-frames: volumes, positions, ends),
and all 1,416,161 stereo samples of the mixed audio. The mixer is `packages/client/src/cl/snd.ts`,
a port of snd_dma.c, snd_mem.c and snd_mix.c over a device the platform supplies (`virtualDevice`
plays at the harness's clock, as `SNDDMA_GetDMAPos` does). id's C `S_PaintChannelFrom8` indexes its
scale table by `volume >> 11`, which is always row 0, so every 8-bit sound (every sound, with
`s_loadas8bit`'s default) mixes as silence; the game shipped with snd_mixa.s, which uses `volume >> 3`.
`demo/build.sh` therefore compiles snd_mix.c as the i386 Linux build did, without its C
`S_PaintChannelFrom8` and `S_WriteLinearBlastStereo16`, and `demo_harness.c` supplies the assembly's
two routines in C; the TS mixer follows the assembly.

The 2D draw list is gated too, and exact across all 2,528 frames (27,595 `re.Draw*` calls):
`packages/client/src/cl/scrn.ts` ports `cl_scrn.c`, `cl_inv.c`, `cl_view.c`'s `SCR_DrawCrosshair`,
`console.c`'s notify ring buffer and `q_shared.c`'s `COM_Parse` (defaulting `crosshair` to C's 0;
`lockstep.ts` reads `viewsize` and `crosshair` from `default.cfg` as `Qcommon_Init` does). Full 3D+2D
software pixels are gated in `tests/soft3d.oracle.test.ts`.

## Software renderer oracle (`soft/`, `tests/soft.oracle.test.ts`, `tests/soft3d.oracle.test.ts`)

Compiles all 17 `.id-source/full/ref_soft/*.c` files with `-DC_ONLY -DREF_HARD_LINKED` and `-lm`
only (no OpenGL, OSMesa or EGL required), applying two minimal build-time LP64 fixes on copies in
`build/q2soft-objs/` (leaving `.id-source/` untouched): `r_poly.c:991` advances `pv` by
`sizeof (vec5_t) / sizeof (*pv)` instead of `sizeof (pv)` (20/4 = 5 floats, not 20/8 = 2), and
`r_surf.c:505` subtracts `(int)&((surfcache_t *)0)->data[0]` instead of
`sizeof(*new) - sizeof(new->data)` (avoiding 4 bytes of LP64 tail padding):

- `soft/build.sh` builds `build/q2ref-soft` (a line-oriented stdin/JSON-stdout harness around
  `ref_soft`, supporting both a `basedir` and a direct `.pak` path) and `build/q2demo-soft`
  (`demo/demo_harness.c` compiled with `-DQ2DEMO_SOFT` against `ref_soft` and `soft/soft_imp.c`,
  so `demo.oracle.test.ts` runs locally without OSMesa and writes raw 8-bit `.raw`, 768-byte `.pal`
  and `.ppm` shots).
- `tests/soft.oracle.test.ts` holds Slice 1 of the pure-TS `ref_soft` port
  (`packages/engine/src/render/soft/`) to `q2ref-soft` byte for byte (0 differing bytes):
  `pics/colormap.pcx` (colormap, alphamap, base palette `d_8to24`), `Draw_BuildGammaTable`,
  `R_CalcPalette` blends and `R_CinematicSetPalette`, every `.pcx` and `.wal` in the pak (plus
  missing-WAL `r_notexture_mip`), all `r_draw.c` 2D primitives at `320x240` and `640x480`, and
  sampled `q2demo1.dm2` HUD draw lists from `q2demo-soft`.
- `tests/soft3d.oracle.test.ts` holds the full pure-TS 3D+2D `ref_soft` port
  (`packages/engine/src/render/soft/`) to 0 differing bytes against `q2ref-soft` and `q2demo-soft`
  across `R_LightPoint`, world BSP, skybox, water/warp, translucent alpha & stipple, dynamic lights,
  lightstyles, fullbright, brush models, MD2 alias models, view weapons (right & left hand), powerup
  shells, sprites, beams, particles (`320x240` and `640x480`), and sampled `q2demo1.dm2` full 3D
  (`-3d.raw`) and 3D+2D (`.raw` + `.pal`) frames (with entities matched 1-to-1 to C's
  `entitycmpfnc` pointer-sort order to break exact `>=` int16 z-ties).

What it found on its first run (2026-11-27): the demo parsers read entity angles as unsigned bytes,
where `MSG_ReadAngle` reads a signed char (180 where the C has -180); fixed in
`engine/src/demo/protocol/legacy.ts` and `quake2.ts`. A demo plays with `pm_type` forced to
`PM_FREEZE` (`cl.attractloop`), so prediction holds the player still and the view is the server's.

## Rerelease game lockstep (`rerelease/`, `tests/rgame.oracle.test.ts`)

Runs id's rerelease game DLL (the code the TS game ports) and the TS game on the same map, and
compares what they spawn. The work goes in slices, each gated before the next: (1) spawning,
(2) player movement and state, (3) items, doors and triggers, (4) monsters and combat.

- `rerelease/build.sh` compiles every `.cpp` of `.id-source/rerelease` (the game, bots, ctf, rogue
  and xatrix; not the client game) unchanged with the game's own flags, plus `host.cpp`, a small
  server built on 3.21's `cmodel.c` (collision, areas and PVS through `world_shim.c`), into
  `build/q2rgame`. Needs `libfmt-dev` and `libjsoncpp-dev`; `tests/build.global.ts` builds it and
  skips the test if that fails, except in CI.
- `q2rgame <map.bsp> <mapname> <out.jsonl> [ticks=1200] [cvar=value...]` loads the map, spawns its
  entities, connects one player and runs 25 ms frames, writing a JSON line per tick with every edict and, after ClientBegin, one `cs` line
  with every configstring. `Q2RGAME_INDEX_LOG=1` logs each new model, sound and image index to stderr.
- The game's random numbers come from `std::mt19937` through libstdc++'s distributions (MSVC's
  differ), so `packages/strata-math/src/random.ts` follows libstdc++ 13: `uniform_real<float>` from
  one 32-bit draw, `uniform_int` by Lemire's method, `random_time` inclusive of its maximum.
- `tests/rgame.ts` runs both games; `tests/rgame.oracle.test.ts` is the gate.

Slice 1 gated on demo1 (tick 0, floats to 1/128): every edict but the player (slice 2), with
monsters' frame, skin and origin left for slice 4, and models compared by name; every configstring
but the model, sound and image lists (the order of precaches is slice 4's monsters), the status bar,
CS_PLAYERS and General+2.

What slice 1 fixed in the TS game: freed edicts are reused at once in the first two seconds and a
new edict is `noclass`; inline models' bounds are spread by 1 (CMod_LoadSubmodels); worldspawn,
the item spawns and wheels, func_train, func_rotating, target_secret, target_goal, misc_banner,
misc_deadsoldier, misc_explobox and the player starts are ports of the rerelease; `s.sound` (the
looping sound) is its own field, apart from the map's `sounds` key; a think set at spawn waits one
frame (25 ms) even before the first frame has run.

## Game fuzzer (`tests/fuzz.ts`, `tests/fuzz.oracle.test.ts`)

Seeded random play on demo1 to demo3 through the rerelease game (q2rgame above) and the TS game,
compared on everything either side shows a player: every edict's state, the player's state and HUD
stats, the game's own fields (health, max health, life, movement, water, flags; a client's
inventory by item classname and its weapon), everything the game sends (each `gi.Write*` message
it multicasts or unicasts: temp entities, muzzle flashes, damage indicators, layouts; every sound,
positioned and local sound; prints), and what the /play page draws for the effects the rerelease
sends, against id's client.

- `rerelease/host.cpp` records the messages, sounds and prints as each tick's `ev` list, and
  `rerelease/game_fields.cpp` (`rg_fields`) the game's own fields as each edict's `g`. A route line
  can carry commands after the usercmd, `msec buttons pitch yaw roll fwd side up | weapnext | !hurt
  25 40 0 1 0 0 16 0 8`: client commands go to ClientCommand before the tick's usercmd, `!hurt`
  (damage, knockback, dflags, direction, offset from the player) hurts the player from the world
  after ClientThink. `god=1` and `start=x,y,z,yaw` (the map's single-player start moved there) are
  the host's too. `tests/rgame.ts`' `TsGame` does the same on the TS side, recording what the game
  sends through `LocalHostOptions.instrument`.
- `tests/fuzz.ts` makes a case by playing the TS game: segments of wandering (moving, turning,
  jumping, crouching), fighting (aiming at the nearest monster, barrel or func_explosive it can see
  and firing), seeking (walking to the nearest item it can see, health first when hurt), taking
  damage (`!hurt`), console commands (weapnext, use, give, drop, kill...) and idling, from a random
  start under an item, a monster or a start spot, with the monsters, without them, hunting a
  god-mode player, or god mode alone. The rerelease replays the same usercmds. `runCase` runs a
  case through both; `compare.ts` lists the differences, each with a key (`monster_soldier.frame`,
  `event.missing.mc svc3 te9`, `display.te1`); `shrinkCase` cuts a case after a key first shows,
  drops the options it does not need, then quiets ever smaller runs of ticks while the key stays.
- `tests/display.ts` sends each kind of temp entity and muzzle flash the rerelease multicast down
  /play's path (LocalHost's `tempEntityFields`, then `ClientEffects` as PlayScene runs it) and id's
  (the message the rerelease wrote, read as CL_ParseTEnt reads it, into `ClientEffects`, the
  cl_tent.c and cl_fx.c port the demo lockstep holds to id's client) and compares the particles
  (count, mean colour through pics/colormap.pcx) and dynamic lights. Since /play runs id's effects,
  what it still catches is LocalHost reading an event's points wrong.
- `tests/scene.ts` (`SceneCheck`) checks the whole picture and the sound. As the TS game runs, it
  builds each frame the way /play does (`apps/explorer/src/play/scene.ts`, `PlayScene`: the frame
  session.ts hands the renderer, built without the GPU) and records the sounds /play's mixer would
  start. /play is handed the game's multicasts and entity events with the server frame they go out
  in, as a 3.21 client gets them, so both start each effect at the same time. Every fourth frame it sends the same game as a 3.21
  server would (protocol 34: serverdata, configstrings, "precache", then svc_frame, playerinfo and
  packetentities culled to the eye's fat PVS, svc_sound, temp entities and muzzle flashes), at 3.21's
  10 Hz, to `OriginalClient`, the port of id's client the demo lockstep holds to id's C float for
  float, whose refdef_t is then what ref_gl would draw. Each client frame lands at lerp 1, so both
  sides draw the game as it is, and the check compares the view (eye with view offset and bob,
  angles with kick, field of view, screen blend, under water), every model (which, frame, skin,
  turn, glow, fullbright, translucent, shells), sprites and the explosion models id's client adds,
  brush models and their texture frame, the view weapon, dynamic lights (colour, radius), light
  style values, the particles alive (count, colour) and the sounds started (name, channel, volume,
  attenuation, where). Keys are `scene.*`. The wire numbers models and sounds itself (the
  rerelease's lists pass 3.x's 256), maps pmtype_t, moves the view height into the view offset, and
  leaves off the rerelease's own monster flashes; a temp entity the server's `writeTempEntity` has no
  format for is `scene.wire.te<N>`. What each client picks with its own rand() is not held to the
  other: which footstep or spark sound, whether a ricochet plays, a rocket explosion's run of frames
  and turn; and a muzzle flash on an entity outside the frame (id's client draws it where it last
  saw the entity) is left out of both.
- Sweeps (2026-12-09): `oracle/scripts/fuzz-sweep.sh [first-seed] [cases-per-worker] [workers] [ticks]` runs
  fresh seeds in parallel worker processes (3 by default; each needs about 4 GB at 2000 ticks) and
  `fuzz-sweep-report.mjs` merges their `sweep.json` into `build/sweep/<seed>/report.md`: every seed's earliest
  difference is its root (the rest are knock-on), grouped by family so one bug seen in several seeds reads as one
  line with its examples. `FUZZ_OUT=dir` moves a fresh run's summary and repros, `FUZZ_ONLY=rand-4` replays one corpus case.
  `FUZZ_TIGHT=1` compares positions, angles, velocities and ideal_yaw exactly as float32 instead of to 1/128: the
  tolerance hides 1-ulp differences that later flip a branch (a monster turning 10 degrees the other way,
  a grenade exploding a tick early). Chase the earliest tight row of a diverging seed, fix it, and the next
  one moves later; that is how the double-precision aim, yaw and spawn-parse fixes of this date were found.
- Gates (`tests/fuzz.oracle.test.ts`): every repro in `tests/fuzz-cases/` no longer shows the
  difference on its `# key` line; the corpus in `tests/fuzz-corpus/` (made once, with
  `FUZZ_UPDATE=corpus`: `seed-1` to `seed-12` play the demo maps, `rand-1` to `rand-8` random maps,
  made from seeds 101 to 108; `FUZZ_UPDATE=rand` remakes only the random ones) shows no difference
  `tests/fuzz-baseline.json` does not list for it. A fix that removes differences warns until the baseline is cut with `FUZZ_UPDATE=1`.
  `FUZZ_CASES=n` (with `FUZZ_SEED`, `FUZZ_TICKS`, `FUZZ_SHRINK`) plays fresh cases, shrinks each
  case's first difference into `build/fuzz/repros/` and writes `build/fuzz/summary.md`; the nightly
  workflow (`.github/workflows/fuzz.yml`) runs 40 cases of 30 seconds and keeps both.
- Software renderer fuzzing & `ref_gl` oracle (`tests/render-check.ts`, `tests/fuzz-render.ts`, `tests/fuzz-render.oracle.test.ts`, `gl/`, `tests/gl.oracle.test.ts`):
  - `q2ref-soft` supports `map_file <virtual_path> <host_path>` (and `clear_overrides`) so procedural
    `rand-*` and `arena-*` BSPs from `arenaFile(map)` (now subdivided to ≤240-unit face extents by
    `@quake2ts/bsp-tools`) render in the same process alongside shipped demo maps.
  - `SoftRenderCheck` (`tests/render-check.ts`) is wired into `SceneCheck` / `fuzz.ts` /
    `fuzz.oracle.test.ts` (disable with `FUZZ_NO_RENDER=1`): during gameplay fuzzing on both shipped
    (`demo1`–`demo3`) and procedural (`rand-*`, `arena-*`) maps it samples `RefDef` frames and 3.21
    HUD draw commands (`OriginalClient.draws`) — always capturing the first frame, periodic frames,
    and interesting triggers (underwater warp, screen blend, beams, sprites, dlights) — and checks
    0 differing bytes against `q2ref-soft` on 3D pixels (`render.soft.pixels`), palette
    (`render.soft.palette`), 16-bit z-buffer (`render.soft.zbuf`), and post-HUD pixels
    (`render.soft.hud`). Shrinking runs `SoftRenderCheck` only when shrinking a `render.*` key.
  - `fuzz-render.ts` / `fuzz-render.oracle.test.ts` directly fuzz `SoftRenderer` with randomized
    shipped (`demo1`–`demo3`) and procedural (`rand-*`) maps, modes, gamma, cvars (`hand`,
    `sw_stipplealpha`, `sw_waterwarp`, `r_fullbright`, `r_novis`, `sw_mipcap`, `sw_mipscale`;
    `sw_drawflat` stays 0 because C uses raw `msurf` pointer bits), sub-viewports, FOVs (`fovY`
    computed via `calcSoftFovY` to match `R_ViewChanged`'s `yscale = xscale` invariant), dry and
    water-leaf camera poses (`RDF_UNDERWATER`), screen blends (including alpha > 1), `areabits`,
    light styles, brush submodels, MD2 models (all `RF_*` flags/shells/lerps and view weapon), SP2
    sprites, `RF_BEAM` lasers, dlights, particles, and clipped 2D HUD commands (`stretch` widths
    aligned to multiples of 4 matching C's unrolled loop; `char` `x` clamped to `[0, width - 8]`).
    Gates: saved repros in `tests/fuzz-render-cases/*.json`, a 24-case PR corpus (`seeds 1..24`,
    `maxMode=3`), and fresh sweeps via `FUZZ_RENDER_CASES=n` (`FUZZ_RENDER_SEED`,
    `FUZZ_RENDER_MAX_MODE`, `FUZZ_RENDER_SHRINK`, `FUZZ_RENDER_STRICT=1`), shrinking failures into
    `build/fuzz-render/repros/` and writing `build/fuzz-render/summary.md`.
  - `SOFT_DEMO_ALL=1` (or `SOFT_DEMO_EVERY=<n>`) in `tests/soft3d.oracle.test.ts` sweeps every
    frame of `q2demo1.dm2` instead of sampling every 100th frame.
  - `gl/` (`gl/build.sh`, `gl/gl_imp.c`, `gl/ref_gl_harness.c`) builds `build/q2ref-gl`, hosting
    id's unmodified `.id-source/full/ref_gl/*.c` over headless EGL pbuffer (Mesa llvmpipe) or
    OSMesa (`Q2GL_BACKEND=osmesa`). `tests/gl.oracle.test.ts` compares `q2ref-gl` RGBA8888 output
    against TS `SoftRenderer` and headless WebGPU (MAE, RMSE, mean luminance delta, Pearson r)
    across `demo1` scenes including powerup shells, beams, sprites, particles, and screen blends.
  - First parity bug found by the renderer fuzzer (2026-12-25): when a surface or vertex sits within
    1 Quake unit of the eye (`zi * 0x8000 * 0x10000 >= 2^31`), x86/x86_64 C `(int)float`
    (`cvttss2si`) returns `-2147483648` (`>> 16 = -32768`), whereas JS `Math.trunc(v) | 0` wrapped
    modulo `2^32`. Fixed with `cFloatToInt32` in `packages/engine/src/render/soft/math.ts` across
    `scan.ts`, `poly.ts`, `alias.ts`, and `part.ts`. Repro: `fuzz-render-cases/zbuf-float-overflow.json`.
  - Second parity bug found by live gameplay fuzzing (2026-12-25): in `r_light.c:R_AddDynamicLights`,
    C's `unsigned blocklights[i] += (rad - dist) * 256` promotes the unsigned LHS to float32 before
    adding the float32 delta and truncating back to unsigned, so when two overlapping dynamic lights
    sum near an integer boundary the float32 sum can round up by 1 compared to `blocklights[i] +
    (int)delta` (caught on `seed-8` tick 77 by `SoftRenderCheck`, 11 differing pixels). Fixed in
    `packages/engine/src/render/soft/light.ts`; repro: `fuzz-render-cases/dlight-float-add.json`.

The rows compare to 1/128 as the lockstep does. Not compared: prints (the rerelease prints through
localisation keys, `$g_...`, where the TS prints English), flags above bit 31 (`FL_TRAP`, read by
bots and Rogue only; the port's flags are 32 bits in bit operations), a sound's origin (`sound`
against `positioned_sound` is compared by kind).

What it found on its first runs (2026-12-03), with the fix where there is one:
- The player spawned with `max_health` 0, so `Pickup_Health` refused every health pickup (health
  >= max_health): fixed in PutClientInServer (`createGame` respawn). Repro: `fuzz-cases/health-pickup.txt`.
- T_Damage sent TE_BLOOD only for things with `monsterinfo` and nothing for anything else, so a
  barrel or a corpse prop showed no sparks, god mode showed none and armor's saves none; now
  SpawnDamage's choice: blood for SVF_MONSTER and clients, electric sparks for FL_MECHANICAL,
  TE_SPARKS or TE_BULLET_SPARKS otherwise, and for god mode and armor saves.
- misc_deadsoldier could not be hurt or gibbed: `takedamage` and `misc_deadsoldier_die` ported.
- The dedicated server's `writeTempEntity` wrote no fields for TE_SHOTGUN, TE_GREENBLOOD,
  TE_MOREBLOOD, TE_BLASTER2 and the one-point effects (boss teleport, chainfist smoke, teleport,
  dball goal, nuke blast), and wrote TE_ELECTRIC_SPARKS as a laser's sparks, so a client read the
  rest of the packet wrong after any of them: fixed (found by the scene check's wire).
- /play's effects were its own (`ClientEffectSystem` and an invented entity-light table), not id's:
  blood 24 dark red particles where id draws 60, sparks yellow, explosions without particles or
  models, splash colours wrong, no trails, lights missing or the wrong size and colour, no
  footsteps, landings or monster gunfire, `lasthit.wav` for `lashit.wav`, `spark1`/`tink1` for
  `ric1`-`3`/`spark5`-`7`, the blaster on channel 0. Fixed 2026-12-03: PlayScene runs
  `ClientEffects` itself on LocalHost's temp entities (now with a splash's count and colour and a
  cable's entity), muzzle flashes, monster flashes (LocalHost hands over svc_muzzleflash2 now) and
  entity events (`takeEntityEvents`), with trails and lights for the entities a server would send
  (`apps/explorer/src/play/pvs.ts`, the eye's fat PVS), and LocalHost delivers a multicast only
  where SV_Multicast would (`multicastReaches`: PVS or PHS from where it started). All `display.*`
  and the effects' `scene.*` keys are gone from the baseline; explosions drawn without
  RF_FULLBRIGHT are the renderer flags' item below.
- Renderer flags: items had no glow (RF_GLOW), explosions were not fullbright (RF_FULLBRIGHT), the
  view weapon had no minimum light (RF_MINLIGHT) and buttons never showed their lit texture (a
  brush model's frame). Fixed 2026-12-03: `RenderableMd2.flags` carries the entity's renderfx (and
  RF_TRANSLUCENT for the BFG ball, plasma and spheres), both backends shade it as R_DrawAliasModel
  (`aliasModelLight`), `animatedFrame` steps EF_ANIM models, and a brush model's frame picks its
  animated texture as R_TextureAnimation does. The `flags.*` and `scene.brush.frame` keys are gone.
- The view: /play's eye had no view offset (a landing's dip, the bob's lift), its angles no kick,
  the weapon no gun offset or turn, and the screen no blend (pickup and damage flashes, powerups).
  Fixed 2026-12-03: PlayScene reads the game's player_state (`viewoffset`, `kick_angles`,
  `gunoffset`, `gunangles`) as CL_CalcViewValues does, and draws SV_CalcBlend's one blend
  (`viewBlend`: the screen blend with the damage blend over it, which the wire now sends too) over
  the frame. A model whose frame or old frame the model lacks is drawn at frame 0, as
  R_DrawAliasModel does ("no such frame": the rerelease's animations on 3.21 models). The check's
  angle difference now wraps any number of turns, an id light past its die time (drawn a frame
  more, and a 10 Hz client's frame is 100 ms) is not looked for in /play, and a frame zeroed for an
  old frame only one side had is not a difference. Every `scene.view.*`, `scene.weapon.*`,
  `scene.dlight.*` and `scene.model.*.frame` key is gone.
- Beams: /play drew no lasers. Fixed 2026-12-03: PlayScene gives the renderer each RF_BEAM
  entity (target_laser: origin to old origin, its frame wide, one of its skinnum's four palette
  colours by rand(), alpha 0.3) and each beam the effects add (CL_AddLasers), and the WebGL
  renderer draws them as R_DrawBeam does (`packages/engine/src/render/beam.ts`; the WebGPU backend
  does not draw beams yet). The check matches each id beam by its ends (`scene.beam.missing`,
  `.extra`, `.diameter`, `.alpha`); `fuzz-cases/laser-beams.txt` stands by demo3's two red lasers.
- What /play draws and plays against id's client (`scene.*`, 2026-12-03, open): colour shells
  (quad, pent, power screen) are not drawn, nor modelindex2-4 linked models; in the demo's single
  player neither shows (the player's own model is not drawn and no demo monster has them). `scene.particles.count` and `.colour` are mostly the
  rates: /play runs a trail every 25 ms game frame from when the entity appears, a 10 Hz client
  from the server frame it is first sent in.
- Sounds, water and pickups (2026-12-03). Doors, func_explosive, target_speaker, target_earthquake,
  the parasite's tongue and a thrown object entering water played a plain sound on the entity where
  id plays `positioned_sound` at a point (a door team's middle, the impact): now
  `EntitySystem.positionedSound` (and the earthquake's sound every 6.5 s, not 0.5 s). Monster water
  sounds were on CHAN_VOICE, not CHAN_BODY. An invented `checkWater` ran on every tossed entity, so
  items lying in water took FL_SWIM, played `watr_in.wav` and read water type 0: removed
  (`SV_Physics_Toss` sets it as id does). Only health, armour and plain ammo had id's pickups; the
  others were the port's own, which played `items/pkup.wav` on channel 0, switched to every weapon
  picked up and turned powerups on at once. Now every single-player pickup is id's (`Pickup_Weapon`,
  `_Ammo` for grenades, `_Powerup` carried until used, `_Key`, `_PowerArmor`, `_Bandolier`,
  `_Pack`, `_General`, `_LegacyHead`) with `G_CheckAutoSwitch`, the inventory has id's counts for
  carried items (`itemCount`/`setItemCount`), and power armour protects only once switched on
  (FL_POWER_ARMOR). The player model's vwep for grenades was 0. G_UseTargets now prints the
  entity's message with its noise (`misc/talk1.wav` unless the trigger's `sounds` gave one) on the
  player, and removes killtargets before using targets; trigger_multiple/once and trigger_relay
  played their noise on themselves every time instead. target_splash's count defaults to 32.
  The fuzzer's inventory is the game's `itemCount` over itemlist. Repros:
  `fuzz-cases/door-positioned-sound.txt`, `trigger-message-sound.txt`, `grenade-autoswitch.txt`,
  `item-watertype.txt`. Baseline 1098 rows to 921.
- Console commands (2026-12-03). The TS game had no ClientCommand, so the fuzzer's `use`,
  `give`, `drop`, `invnext`/`invuse` and `weapnext` lines did nothing. Now `player/commands.ts`
  ports g_cmds.cpp's (use, give, drop, god, notarget, noclip, the inventory and weapon cycling,
  kill, putaway) with the item uses (`Use_Weapon` with its chains, `Use_Quad` and the other timed
  powerups, `Use_PowerArmor`, `Use_Adrenaline`, `Use_Silencer`) and drops (`Drop_Item`, `_Ammo`,
  `_Weapon`, `_General`, `_PowerArmor`), as `GameExports.clientCommand`; LocalHost hands it any
  console line but `map`, and /play binds default.cfg's keys (1 to 0, G, Q, [ ], Enter, /). Fixed
  with it: the starting ammo caps of traps, tesla and the disruptor (5, 5, 12, not 50, 50, 200);
  weapons, keys and power armour count past one (`give all`'s eight keys); a player think played
  `items/damage3.wav` every second under quad (and `misc/power1.wav` as powerups ran out), which id
  plays only on each shot. Repro: `fuzz-cases/client-commands.txt`. Baseline 921 rows to 787.
- Weapons (2026-12-03). With `give` working, a case that fires every weapon showed the port's
  weapons were its own: other frame tables, a Weapon_Repeating that looped frames itself, invented
  alt-fires (blaster melee, guided rockets, a hyperblaster beam with heat, a precision super
  shotgun, a chaingun wind-up, a charged grenade launcher), a BFG that played `bfg__f1y.wav` and
  fired at once, a hand grenade with its own throw logic. `combat/weapons/p_weapon.ts` now ports
  p_weapon.cpp's thinks and fire functions as id wrote them (Throw_Generic, G_RemoveAmmo with the
  low ammo `local_sound`, Weapon_PowerupSound on quad_time and double_time), with g_weapon.cpp's
  fire_rail (piercing, the trail unicast to whoever hears it), fire_grenade2 and the BFG ball
  (`entities/bfg.ts`: bfg_think's lasers, bfg_touch, bfg_explode). The quad multiplies damage and
  kick when the shot is made (Weapon_RunThink's P_DamageModifier), not in T_Damage, which had
  multiplied any client attacker's damage, the chainfist's twice. Also: fire_lead's impact noise,
  Grenade4_Think's turn and roll, the view model from the item list (not a per-frame lookup with
  a wrong super shotgun model), and the shared muzzle flash numbers (MZ_SSHOTGUN 13 and
  MZ_HYPERBLASTER 14, not 11 and 13; MZ_SILENCED). Repro: `fuzz-cases/weapons.txt`. Baseline 787 rows to 350;
  the new keys are downstream of corpus cases that already part early (monster AI at tick 1), plus
  the BFG sprites /play does not draw yet.
- Disruptor and /play's weapon effects (2026-12-03). The weapons case fires the disruptor too:
  `entities/tracker.ts` ports fire_tracker, tracker_touch, the pain daemon and tracker_fly, and
  `p_weapon.ts` weapon_tracker_fire and Weapon_Disintegrator; the client ports CL_TrackerTrail,
  CL_Tracker_Shell, TE_TRACKER_EXPLOSION, CL_BlasterTrail2 and CL_TagTrail. /play never got what the
  game unicasts, so the railgun's trail (fire_rail sends it to each player who can see it) was not
  drawn or heard: LocalHost now hands over its player's unicast temp entities and flashes. The scene
  check matched two lights in one place by distance alone and the machinegun's flash sound by name,
  which each client picks with its own rand(); both now match as id's are meant. Baseline 309 rows
  to 307.
- Sprites in /play (2026-12-03). /play drew no `.sp2` models, so the BFG's ball and explosions
  were missing. The engine now draws them as R_DrawSpriteModel does (`render/worldSprite.ts`: a
  quad facing the view with the frame's origin on the entity, alpha tested at 1, blended below),
  `prepareModels` loads sprites and their frames' pictures, and the scene check compares each
  sprite's frame (`e->frame %= numframes`) and alpha. Baseline 307 rows to 305.
- Monster arenas (2026-12-04). A monster the demo maps do not have could not be fuzzed, so a case
  whose map is `arena-<monster>` (several joined by `+`) now plays in a room bsp-tools builds for it
  (`tests/arena.ts`: the player at one end, the monsters facing him at the other), handed to both
  games as `maps/<name>.bsp`. id's loader refused it (leaf 0 must be solid, as qbsp's BeginBSPFile
  makes it), so bsp-tools' `flattenTree` now writes that leaf. An arena case has `# key *`: it
  shows no difference but those on its `# allow` line. The first, `fuzz-cases/arena-brain.txt`,
  found the brain wholly unlike m_brain.cpp (it threw on its first tentacle), so it is ported
  whole: the eye lasers through xatrix's monster_fire_dabeam and dabeam_update (a beam entity
  re-aimed each frame by its postthink, now piercing as pierce_trace does), the tongue, tentacles
  and claws, and the chest's power screen. T_Damage had no power armor for monsters at all:
  `combat/damage.ts` now ports CheckPowerArmor for both (the screen faces where the entity faces,
  shows TE_SCREEN_SPARKS for screen and shield, lights up for 200 ms, and a monster's running out
  plays misc/mon_power2.wav with TE_POWER_SPLASH), and `power_armor_type` holds item ids as the C's
  does (a power screen was 1, which is not IT_ITEM_POWER_SCREEN). /play read a laser's whole skin
  as its spark colour, where the wire sends a byte. The scene check compares particle colour only
  with 16 or more alive, since each client shades its own with rand().
- Map and game state (2026-12-04). Two more things are held to id's game. *State*: every edict's
  `g.s` (`rg_fields`, `EdictState` in `tests/rgame.ts`) holds who it is after (`enemy`, `oldenemy`,
  `goal`, `movetarget`, `owner`, `activator`), when it thinks next and whether it can (a client's
  think is the port's own and left out), its counters (`count`, `dmg`, `mass`, `speed`, `wait`,
  `delay`), its spawn keys (`spawnflags`, `targetname`, `target`, `killtarget`, `message`), a mover's
  state, a monster's `aiflags` (compared by name: the port numbers them its own way) and
  `monsterinfo` timers, and a client's weapon state, powerup timers and score; the host also dumps
  the level's counters each tick (`lv`: clock, monsters killed and counted, secrets, goals, the
  intermission), compared as `level.*`. *The map*: a case whose map is `rand-<n>` plays a map made
  from its number (`tests/arena.ts` `randomMapEntities`: a room of random size, height and pillars,
  the player's start, and 4 to 22 items, barrels, dead soldiers and monsters (the ports made whole
  from the rerelease) with random spawn keys: `count`, `delay`, `wait`, `health`, `mass`,
  spawnflags, power armour, a path of path_corners to walk). and up to three
  movers (func_door, plat, wall, rotating, conveyor) with up to four buttons and triggers aimed
  at them, which bsp-tools compiles as submodels. `generateCase(seed, { maps: ['rand'] })` makes one, and the nightly run mixes them
  in. First findings, all fixed: a map's `\n` in a string stayed two characters (`target_help`'s
  message; ED_NewString); the port's `AiFlags.DoNotCount` was NoStep's bit, so things that set it
  were counted and a monster that stepped was not; a dying monster kept AI_SPAWNED_ALIVE and
  AI_DO_NOT_COUNT (monster_death_use clears all but a few); times kept as sums of seconds
  (`attack_finished`) fell a rounding error short of the C's whole milliseconds, so a monster
  skipped one `frandom` the C drew and every draw after it was out of step; FL_ALIVE_KNOCKBACK_ONLY
  was set but never read, so a corpse was thrown by every later hit; T_Damage given no sender sent
  no blood (the scripted `!hurt`); the parasite's tip touched with its origin where the C's trace
  ended, not where it stopped (touches now carry the trace). Left, each a key in the baseline: the
  gunner's grenade leaves its muzzle a few units off (`grenade.g.velocity`); the player's trail
  (`player_trail` is not ported: the TS game makes `player_noise` entities where the C has a trail
  of them).
- Open (each a key in the baseline): HUD stats; monster sight and turning drift on demo3 from a
  moved start; the player's KillBox at a start on a monster (`event.missing.mc svc3 te1` at tick 0).
  In /play: temp entity 57 (TE_BFG_ZAP), which id's 3.21 client cannot read. A blaster bolt that lives between two 10 Hz server frames
  leaves a trail in /play (40 Hz) that id's client never sees (`scene.particles.count` once in the
  weapons case): a difference of frame rate, not of the port.

## Ultimate multi-game parity sweep (`scripts/ultimate-parity-sweep.ts`, `tests/game-fs.ts`)

Runs full visual (`q2ref-soft`, `q2demo-soft`, and opt-in `q2ref-gl`) and game-state (`q2rgame`,
`q2game321`) parity checks in parallel across every accessible Quake II game, expansion, mod, map,
demo, committed `.q2rep.json` route, and procedural `rand-*` arena:

- **Prerequisites**: build the C oracle binaries before running the sweep by running the oracle test
  setup (`oracle/tests/build.global.ts`) once, or invoking `oracle/build.sh`, `oracle/soft/build.sh`
  (builds `q2ref-soft` and `q2demo-soft`), `oracle/rerelease/build.sh` (`q2rgame`; needs `libfmt-dev`
  and `libjsoncpp-dev`), `oracle/v321/build.sh` (`q2game321`), and `oracle/gl/build.sh` (`q2ref-gl`;
  needs EGL or `libosmesa6-dev`).
- `pnpm run fuzz:ultimate -- --list` prints the discovered inventory and planned task counts.
- `pnpm run fuzz:ultimate -- --quick` runs a fast smoke sweep across all default suites.
- `pnpm run fuzz:ultimate` sweeps `demos,routes,rerelease,v321,maps-visual` (add `gl` via `--suites`)
  and streams crash-safe results to `oracle/build/ultimate-sweep/<timestamp>/results.jsonl`, writing
  `plan.json`, `inventory.json`, `summary.json`, grouped root-cause `report.md`, and per-diff artifacts
  under `repros/<task-id>/` (`c.png`, `ts.png`, `diff.png`, `case.txt`, `diffs.json`, `repro.sh`).
- Resume an interrupted sweep with `--resume <dir>` (restores planning options from `plan.json`, repairs
  any truncated `results.jsonl` tail, and retries missing-binary skips and crashed-worker errors; only
  `--threads` and `--timeout-sec` may be overridden).
- Note: the `routes` suite replays recorded `.q2rep.json` inputs on fresh map state in both `q2rgame`
  and `TsGame` (it does not apply `metadata.initialState`).
- `q2ref-soft` and `q2ref-gl` accept an optional second argument `<game>` (`q2ref-soft <basedir> <game>`)
  to layer `<basedir>/<game>` loose files and PAKs (including extra `*.pak` files alongside `pak0..pak9`)
  above `<basedir>/baseq2`, matching `GameAssetFs` in `tests/game-fs.ts`.
