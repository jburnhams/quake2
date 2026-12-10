import type { ReplaySession } from '@quake2ts/shared';

/**
 * In-memory handoff for loaded `.q2rep` sessions (which may embed `.dm2` bytes
 * too large for `sessionStorage`) when switching between `/play` (live LocalHost
 * usercmd playback + seamless takeover) and `/watch` (embedded `.dm2` scrubber).
 */
let stashedReplay: ReplaySession | null = null;
let stashedLabel: string | null = null;

export function stashReplayForNavigation(replay: ReplaySession, label?: string): void {
  stashedReplay = replay;
  stashedLabel = label ?? replay.metadata.source ?? `${replay.metadata.map}.q2rep.json`;
}

export function peekStashedReplay(): { replay: ReplaySession; label: string } | null {
  if (!stashedReplay) return null;
  return { replay: stashedReplay, label: stashedLabel ?? `${stashedReplay.metadata.map}.q2rep.json` };
}

export function consumeStashedReplayWithLabel(): { replay: ReplaySession; label: string } | null {
  if (!stashedReplay) return null;
  const out = { replay: stashedReplay, label: stashedLabel ?? `${stashedReplay.metadata.map}.q2rep.json` };
  stashedReplay = null;
  stashedLabel = null;
  return out;
}

export function consumeStashedReplay(): ReplaySession | null {
  const r = stashedReplay;
  stashedReplay = null;
  stashedLabel = null;
  return r;
}
