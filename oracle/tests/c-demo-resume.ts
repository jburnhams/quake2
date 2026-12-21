import { readFileSync } from 'node:fs';
import { deserializeReplay, type ReplayFrame, type ReplaySession, type ReplayInitialState } from '@quake2ts/shared';

export interface CReplayResume {
  readonly lines: readonly string[];
  readonly startFrame: number;
  readonly replay: ReplaySession;
}

/** Retain the original commands while resuming only at a whole C server-frame boundary. */
export function resolveResumeInitialState(
  seed: ReplayInitialState | undefined,
  resume: CReplayResume | undefined,
): ReplayInitialState | undefined {
  // The supplied replay already defines what its executor initialized. In
  // particular, a hand preference is input configuration, not something a
  // DM2-derived seed is entitled to discard when optimizing a continuation.
  return resume?.replay.metadata.initialState ?? seed;
}

/** Preserve the exact command fields without requiring a completed server-frame boundary. */
export function replayFrameLines(frames: readonly Pick<ReplayFrame, 'cmd' | 'commands'>[]): string[] {
  const lines: string[] = [];
  for (const frame of frames) {
    const c = frame.cmd;
    if (!Number.isInteger(c.msec) || c.msec <= 0 || c.msec > 255) {
      throw new Error(`Replay command has invalid msec ${c.msec}`);
    }
    const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove, ...(c.lightlevel !== undefined ? [c.lightlevel] : [])].join(' ');
    lines.push(frame.commands?.length ? `${base} | ${frame.commands.join(' | ')}` : base);
  }
  return lines;
}

export function replayResumeFrames(frames: readonly Pick<ReplayFrame, 'cmd' | 'commands'>[], startFrame = frames.length): CReplayResume['lines'] {
  if (!Number.isInteger(startFrame) || startFrame < 0 || startFrame > frames.length) {
    throw new Error(`Resume command index ${startFrame} is outside the ${frames.length}-command replay`);
  }
  let totalMsec = 0;
  const lines: string[] = [];
  for (const frame of frames.slice(0, startFrame)) {
    const c = frame.cmd;
    if (!Number.isInteger(c.msec) || c.msec <= 0 || c.msec > 255) {
      throw new Error(`Resume command has invalid msec ${c.msec}`);
    }
    totalMsec += c.msec;
    const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove, ...(c.lightlevel !== undefined ? [c.lightlevel] : [])].join(' ');
    lines.push(frame.commands?.length ? `${base} | ${frame.commands.join(' | ')}` : base);
  }
  if (totalMsec % 100 !== 0) {
    throw new Error(`Resume prefix ends at ${totalMsec}ms, not a 100ms C server-frame boundary`);
  }
  return lines;
}

export function replayResumeFromText(input: string | ReplaySession, expectedMap: string, startFrame = Number.MAX_SAFE_INTEGER): CReplayResume {
  const replay = typeof input === 'string' ? deserializeReplay(input) : input;
  if (!replay.frames.length) throw new Error('Resume replay contains no commands');
  const map = replay.metadata.map;
  if (map && map !== expectedMap) throw new Error(`Resume replay is for ${map}, not ${expectedMap}`);
  const lines = (() => {
    const maxMsec = startFrame * 100;
    let totalMsec = 0;
    let retainedCount = 0;
    for (const [index, frame] of replay.frames.entries()) {
      totalMsec += frame.cmd.msec;
      if (totalMsec > maxMsec) break;
      // Slice at a real command boundary. Selecting the command that straddles the
      // requested point (for example 8096 + 8 ms) would admit an invalid 8104ms prefix.
      if (totalMsec % 100 === 0) retainedCount = index + 1;
      if (totalMsec === maxMsec) break;
    }
    return replayResumeFrames(replay.frames.slice(0, retainedCount));
  })();
  return { lines, startFrame: lines.reduce((msec, line) => msec + Number(line.split(' ')[0]), 0) / 100, replay };
}

export function loadReplayResume(path: string, expectedMap: string, startFrame?: number): CReplayResume {
  return replayResumeFromText(readFileSync(path, 'utf8'), expectedMap, startFrame);
}
