/**
 * How a sim branches. The game cannot yet save and load its whole state exactly, so the store
 * here replays the command tape on a fresh host; a faster snapshot implements StateStore.
 */
import type { LocalHost } from '@quake2ts/server';
import type { ReplayFrame } from '@quake2ts/shared';
import { playFrame } from './tape.js';

/** A point to come back to. `frames` is the tape up to it, whatever the store keeps besides. */
export interface Checkpoint {
  readonly frames: readonly ReplayFrame[];
}

/** A running game and the tape that led to it. */
export interface SimState {
  host: LocalHost;
  frames: ReplayFrame[];
}

export interface StateStore {
  capture(state: SimState): Checkpoint;
  /** Returns the state at the checkpoint, which may reuse (and change) `state`. */
  restore(state: SimState, checkpoint: Checkpoint): SimState;
}

export class ReplayStateStore implements StateStore {
  constructor(private readonly freshHost: () => LocalHost) {}

  capture(state: SimState): Checkpoint {
    return { frames: state.frames.slice() };
  }

  restore(state: SimState, { frames }: Checkpoint): SimState {
    // A checkpoint ahead on the same branch needs only its remaining frames.
    const ahead = state.frames.length <= frames.length && state.frames.every((f, i) => f === frames[i]);
    let host = state.host;
    let from = state.frames.length;
    if (!ahead) {
      host.map.game.shutdown();
      host = this.freshHost();
      from = 0;
    }
    for (let i = from; i < frames.length; i++) playFrame(host, frames[i]!);
    return { host, frames: frames.slice() };
  }
}
