# How the port is checked

None of this code was written by hand. Coding agents wrote it, with one person directing them as a
team lead would. What made that work was not the prompts: it was giving the agent a way to find out for itself whether its code is right. A port has an unusual
advantage here, because the right answer already exists and can be run. So almost every part of this
repository is held to id Software's own code, compiled unmodified, on the same inputs. An agent
that changes the movement code does not ask a person whether the jump feels right. It runs 180,000
movement frames through both sides and reads the first frame that differs.

The detail, the commands and every finding are in [`oracle/README.md`](../oracle/README.md). This
page is the short version.

## The oracles

Each oracle is a small C or C++ harness that links id's source files unchanged
(`scripts/fetch-id-source.sh` fetches them, pinned by git tree hash) and answers queries as JSON
lines. A test sends the same seeded random inputs to the harness and to the TypeScript, and fails on
any difference.

| What is checked | Held to | Result |
|---|---|---|
| Collision (box traces, point contents, moved and turned submodels) | 3.21's `cmodel.c` | 0 of 200,000 world traces and 0 of 100,000 submodel traces differ |
| Player movement | the rerelease's `p_move.cpp` and 3.21's `pmove.c` | 0 of 180,000 frames differ |
| Network messages and entity deltas | `common.c`, `cl_ents.c` | byte for byte |
| Map, model and sprite loading | `ref_gl`'s `gl_model.c` | every file in the demo pak |
| The client playing a recorded demo | id's whole 3.21 client, run on a virtual clock | equal on all 2,528 frames: 87,816 entities, 1,126,589 particles in order, 27,595 2D draw calls and all 1,416,161 samples of mixed sound |
| The software renderer | all 17 files of `ref_soft` | 0 differing bytes of picture |
| The game (monsters, items, weapons, triggers) | the 2023 rerelease's game code | a fixed corpus on every pull request, fresh seeds every night |

## A recorded demo as a test

`q2demo1.dm2` is a recording id shipped with the game. id's client plays it through a harness that
taps every message, every draw call and every sound, and the TypeScript client is fed the same
bytes frame by frame. The comparison goes layer by layer (timing, prediction, the view, entities,
lights, particles, then sound), so the first difference names the layer it is in.

## A fuzzer that plays the game

The game fuzzer makes a case by playing: it wanders, fights the nearest monster, walks to items,
takes damage and types console commands, from a seed. id's game replays the same inputs, and the two
are compared on everything a player could see or hear. When they differ, the fuzzer shrinks the
case to a short repro and names the difference with a key such as `monster_soldier.frame`.

Known differences sit in a baseline file that may only shrink: it went from 1,098 rows to about 300
as bugs were fixed, and a pull request that adds a row fails. Every fixed bug keeps its repro as a
test.

## What they found

Each oracle found real bugs on its first run, in code that already had passing unit tests:

- Movement: 58% of frames differed. There were no ladders, no landing pause and no water jump, and
  swimming was steered by the wrong input.
- Messages: a laser's far end was never sent, and any field that changed to 0 was left out.
- Loading: 22 faces got a lightmap one luxel too big, because the port did the sum in doubles and
  the C does it in floats.
- The game: the player spawned with a maximum health of 0, so no health pickup could ever be taken.
- id's own code: the C sound mixer in the source release mixes every 8-bit sound as silence. The
  game shipped with an assembly version that does not, so the port follows the assembly.

Several of these are single-rounding differences. The C works in 32-bit floats and ties decide real
outcomes (which side of a wall a box is on), so the port rounds with `Math.fround` where the C
does, and the oracles build with `-ffp-contract=off` so a modern compiler does not fuse a multiply
and an add that the 1997 build never did.

## Why this matters for agents

- **The check is exact.** "0 bytes differ" needs no judgement, so an agent can work a long list of
  differences without a person reviewing each one.
- **A failure says where.** Layered comparison, named keys and shrunk repros turn "the demo looks
  wrong" into one frame and one field.
- **Progress cannot slide back.** The baseline only shrinks, and every repro stays as a gate.
- **Unit tests were not enough.** The agent's own tests agreed with the agent's own code. Only an
  independent reference showed the code was wrong.

Run it with `pnpm test:oracle`.
