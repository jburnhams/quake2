/**
 * How a sim branches. SnapshotStateStore keeps the game in memory, as a save (game.createSave)
 * plus what the host holds besides; ReplayStateStore keeps only the command tape and replays it
 * on a fresh host, which is slower the longer the tape is but depends on nothing being saveable.
 */
import type { GameSaveFile } from '@quake2ts/game';
import type { HostOrderSnapshot, HostSnapshot, LocalHost } from '@quake2ts/server';
import type { ReplayFrame } from '@quake2ts/shared';
import { playFrame } from './tape.js';
import { assertBotCommand } from './usercmd.js';

/**
 * A point to come back to. `frames` is the tape up to it, whatever the store keeps besides.
 * It belongs to the sim that captured it: another may run a different map, seed or setup.
 */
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
    // the frames themselves are frozen by the sim, so copying the list is enough
    return Object.freeze({ frames: Object.freeze(state.frames.slice()) });
  }

  restore(state: SimState, { frames }: Checkpoint): SimState {
    // before the host is touched: replay hands commands to the console, which can do anything
    for (const frame of frames) frame.commands?.forEach(assertBotCommand);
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

interface Snapshot {
  readonly save: GameSaveFile;
  readonly timing: HostSnapshot;
  readonly order: HostOrderSnapshot;
}

/**
 * Restores in about the time of one save load, however long the tape, into the running host.
 *
 * What a save cannot name (entities.unsaveable: today the Zaero and SMD mod monsters'
 * behaviours) it cannot restore, so a checkpoint taken while any exists is replayed instead.
 */
export class SnapshotStateStore implements StateStore {
  private readonly replay: ReplayStateStore;
  // kept off the checkpoint, so a caller cannot edit them
  private readonly snapshots = new WeakMap<Checkpoint, Snapshot>();

  constructor(freshHost: () => LocalHost) {
    this.replay = new ReplayStateStore(freshHost);
  }

  capture(state: SimState): Checkpoint {
    const checkpoint = this.replay.capture(state);
    const { host } = state;
    const { game, name } = host.map;
    const save = game.createSave(name, game.skill, 0, { checksum: false });
    // before the check: it can find more that a restore could not name
    const order = host.snapshotOrder();
    if (game.entities.unsaveable.size === 0) {
      this.snapshots.set(checkpoint, { save, timing: host.snapshotTiming(), order });
    }
    return checkpoint;
  }

  restore(state: SimState, checkpoint: Checkpoint): SimState {
    const snapshot = this.snapshots.get(checkpoint);
    if (!snapshot) return this.replay.restore(state, checkpoint);
    const { host } = state;
    host.map.game.loadSave(snapshot.save);
    host.restoreTiming(snapshot.timing);
    host.restoreOrder(snapshot.order);
    // a step leaves these empty; a caller who ran the host directly may not have
    host.takeEffects();
    host.takeSounds();
    host.takeEntityEvents();
    return { host, frames: checkpoint.frames.slice() };
  }
}
