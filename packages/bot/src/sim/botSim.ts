/**
 * The 3.21 game as a planner drives it: usercmds in, the whole world out, and branching.
 *
 * One thread should step one sim at a time per decision; the game keeps a few module statics
 * (reset when a game is made), so a search that wants parallelism uses workers.
 */
import type { LocalHost, LocalHostOptions } from '@quake2ts/server';
import { createReplaySession, hashBytesHex, type ReplayFrame, type ReplaySession, type Vec3 } from '@quake2ts/shared';
import { observe, type Observation } from './observe.js';
import { ReplayStateStore, type Checkpoint, type SimState, type StateStore } from './stateStore.js';
import { createTapeHost, playFrame, type HostSetup } from './tape.js';
import { assertBotCommand, toUserCommand, type BotCmd } from './usercmd.js';

export interface BotSimOptions {
  readFile: LocalHostOptions['readFile'];
  map: string;
  skill?: number;
  seed?: number;
  /** msec of a usercmd that does not give its own (default 25). */
  cmdMsec?: number;
  /**
   * Rewrites the map's entities (benchmarks and tests leave monsters out). A tape cannot carry
   * it, so a run made with it does not replay in the explorer.
   */
  entityString?: LocalHostOptions['entityString'];
  /** Replaces the replay-based branching. */
  stateStore?: (freshHost: () => LocalHost) => StateStore;
}

export interface BotSim {
  /** Sends `commands` ("use <weapon>"), then one usercmd, and records both on the tape. */
  step(cmd?: BotCmd, commands?: readonly string[]): void;
  observe(): Observation;
  /** The usercmd angles that give this world view. */
  look(pitch: number, yaw: number): Vec3;
  /** Usercmds on the tape. */
  readonly ticks: number;
  /** The running game, for read-only queries (traces, entities). A restore replaces it. */
  readonly host: LocalHost;
  checkpoint(): Checkpoint;
  restore(checkpoint: Checkpoint): void;
  /** The run so far as a `.q2rep` session (a copy). */
  tape(): ReplaySession;
}

// hashBytesHex takes about 100 ms on a map, so once a map for each reader
const hashes = new WeakMap<LocalHostOptions['readFile'], Map<string, string>>();
function mapHash(readFile: LocalHostOptions['readFile'], map: string): string {
  let known = hashes.get(readFile);
  if (!known) hashes.set(readFile, (known = new Map()));
  let hash = known.get(map);
  if (!hash) {
    const bytes = readFile(`maps/${map}.bsp`);
    if (!bytes) throw new Error(`Map not found: maps/${map}.bsp`);
    known.set(map, (hash = hashBytesHex(bytes)));
  }
  return hash;
}

export function createBotSim(options: BotSimOptions): BotSim {
  const { map, readFile } = options;
  const cmdMsec = options.cmdMsec ?? 25;
  const { metadata } = createReplaySession(map, options.seed ?? 1, {
    game: 'baseq2',
    ruleset: 'v321',
    skill: options.skill ?? 1,
    tickMs: cmdMsec,
    mapHash: mapHash(readFile, map),
    source: 'bot',
  });
  const setup: HostSetup = { readFile, entityString: options.entityString };
  const freshHost = () => createTapeHost(metadata, setup);
  const store = options.stateStore?.(freshHost) ?? new ReplayStateStore(freshHost);
  let state: SimState = { host: freshHost(), frames: [] };

  return {
    step(cmd = {}, commands = []) {
      commands.forEach(assertBotCommand);
      const { host, frames } = state;
      const i = frames.length;
      const held = host.player?.client?.cmd_angles ?? { x: 0, y: 0, z: 0 };
      const usercmd = toUserCommand(cmd, cmdMsec, held, i);
      const previous = frames[i - 1];
      const frame: ReplayFrame = {
        serverFrame: i,
        cmd: usercmd,
        // game time, not the clock, so the same run makes the same tape
        timestamp: previous ? previous.timestamp + previous.cmd.msec : 0,
        ...(commands.length ? { commands: [...commands] } : {}),
      };
      playFrame(host, frame);
      frames.push(frame);
    },
    observe: () => observe(state.host),
    look: (pitch, yaw) => state.host.look(pitch, yaw),
    get ticks() {
      return state.frames.length;
    },
    get host() {
      return state.host;
    },
    checkpoint: () => store.capture(state),
    restore(checkpoint) {
      state = store.restore(state, checkpoint);
    },
    tape: () => structuredClone({ metadata, frames: state.frames }),
  };
}

/** Plays a tape from tick 0 and returns the host where it ends. */
export function replayTape(session: ReplaySession, setup: HostSetup): LocalHost {
  const host = createTapeHost(session.metadata, setup);
  for (const frame of session.frames) playFrame(host, frame);
  return host;
}
