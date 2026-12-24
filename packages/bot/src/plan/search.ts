/**
 * Segment by segment: from a checkpoint, play a stretch each of several ways, keep the start of
 * the best, and go on from there. Where every way stalls or dies, go back further and try others.
 *
 * A small loop of its own: strata-react/search (beam, racing) is only in 3.x, and this monorepo
 * is on strata-react 2.
 */
import { RandomGenerator } from '@quake2ts/shared';
import { DeadFlag, ServerFlags } from '@quake2ts/game';
import type { BotSim, Checkpoint } from '../sim/index.js';
import { act, DEFAULT_POLICY, progress, updateFollow, visibleTarget, type FollowState, type Policy } from './policy.js';
import type { Track } from './track.js';

export interface SearchOptions {
  readonly seed?: number;
  /** usercmds each candidate plays */
  readonly horizon?: number;
  /** usercmds kept of the best one */
  readonly commit?: number;
  /** random ways tried beside the fixed ones */
  readonly mutations?: number;
  /** give up after this much game time (seconds) */
  readonly maxGameSeconds?: number;
  /** give up after this much wall time (seconds) */
  readonly maxWallSeconds?: number;
  readonly log?: (line: string) => void;
}

export interface SearchResult {
  readonly finished: boolean;
  /** Why it stopped short. */
  readonly blocked?: string;
  readonly progress: number;
  readonly length: number;
  readonly legsDone: number;
  readonly gameSeconds: number;
  readonly wallSeconds: number;
  readonly health: number;
  readonly kills: number;
  readonly monsters: number;
  readonly segments: number;
  readonly candidates: number;
  readonly backtracks: number;
}

interface Status {
  health: number;
  armor: number;
  monsterHealth: number;
  kills: number;
  progress: number;
}

function status(sim: BotSim, track: Track, follow: FollowState): Status {
  const { game } = sim.host.map;
  const player = sim.host.player!;
  let monsterHealth = 0;
  game.entities.forEachEntity((e) => {
    if (e.inUse && e.svflags & ServerFlags.Monster && e.deadflag === DeadFlag.Alive) monsterHealth += Math.max(0, e.health);
  });
  return {
    health: player.health,
    armor: player.client!.inventory.armor?.armorCount ?? 0,
    monsterHealth,
    kills: (game.entities.level as { killed_monsters?: number }).killed_monsters ?? 0,
    progress: progress(sim, track, follow),
  };
}

const finished = (sim: BotSim) => !!sim.host.map.game.entities.level.intermissiontime;
const dead = (sim: BotSim) => sim.host.player!.health <= 0;

/** Plays `ticks` usercmds one way, stopping early at the end of the level or death. */
export function playPolicy(sim: BotSim, track: Track, follow: FollowState, policy: Policy, ticks: number): void {
  for (let i = 0; i < ticks && !finished(sim) && !dead(sim); i++) act(sim, track, follow, policy);
  updateFollow(sim, track, follow);
}

function score(before: Status, after: Status, sim: BotSim): number {
  if (dead(sim)) return -1e9;
  return (
    (finished(sim) ? 1e6 : 0) +
    (after.progress - before.progress) / 25 +
    (after.health - before.health) * 1.5 +
    (after.armor - before.armor) * 0.5 +
    Math.max(0, before.monsterHealth - after.monsterHealth) / 8 +
    (after.kills - before.kills) * 5
  );
}

const FIXED: readonly Partial<Policy>[] = [
  {},
  { range: 0 },
  { stance: 'circle' },
  { stance: 'hold' },
  { stance: 'retreat' },
  { weave: 1 },
  { lookahead: 1 },
  { hop: 24 },
];

export function searchRoute(sim: BotSim, track: Track, options: SearchOptions = {}): SearchResult {
  const { seed = 1, horizon = 40, commit = 20, mutations = 2, maxGameSeconds = 180, maxWallSeconds = 600, log } = options;
  // the search's own, so the same seed searches the same way
  const rng = new RandomGenerator({ seed });
  const random = () => rng.frandom();
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
  const mutate = (): Policy => ({
    lookahead: pick([1, 2, 4, 6]),
    range: pick([0, 400, 900, 2000]),
    stance: pick(['advance', 'hold', 'retreat', 'circle'] as const),
    weave: pick([-1, -0.5, 0, 0.5, 1]),
    period: pick([10, 20, 30, 50]),
    hop: pick([0, 0, 0, 24, 40]),
  });

  if (!track.points.length) throw new Error('There is no route to follow (planRoute got nowhere)');
  const unsupported = track.legs.find((l) => l.action === 'shoot' || l.action === 'kill');
  if (unsupported) {
    throw new Error(`The route needs to ${unsupported.action} ${unsupported.classname} #${unsupported.entity}, which the follower cannot do yet`);
  }
  const began = performance.now();
  const wall = () => (performance.now() - began) / 1000;
  const follow: FollowState = { index: 0, leg: 0 };
  const history: { checkpoint: Checkpoint; follow: FollowState }[] = [];
  let last: Policy = DEFAULT_POLICY;
  let candidates = 0;
  let segments = 0;
  let backtracks = 0;
  // the furthest reached, and how many segments since it moved
  let best = 0;
  let since = 0;
  let depth = 4;
  let gameMs = 0;
  let blocked: string | undefined;
  const msec = sim.tape().metadata.tickMs!;

  while (!finished(sim)) {
    // a route planRoute could not complete ends short of the exit
    if (follow.leg >= track.legs.length) {
      blocked = 'the planned route ends here';
      break;
    }
    gameMs = sim.ticks * msec;
    if (gameMs >= maxGameSeconds * 1000 || wall() >= maxWallSeconds) {
      blocked = gameMs >= maxGameSeconds * 1000 ? 'out of game time' : 'out of wall time';
      break;
    }
    const checkpoint = sim.checkpoint();
    const start = { ...follow };
    const before = status(sim, track, follow);
    const threatened = visibleTarget(sim, 2000) !== undefined;
    // nothing to fight: the ways that differ only in fighting are the same way
    const fixed = threatened ? FIXED : FIXED.filter((p) => p.range === undefined && p.stance === undefined);
    const ways: Policy[] = [last, ...fixed.map((p) => ({ ...DEFAULT_POLICY, ...p })), ...Array.from({ length: mutations }, mutate)];
    let chosen: { policy: Policy; score: number } | undefined;
    const tried = new Set<string>();
    for (const policy of ways) {
      const key = JSON.stringify(policy);
      if (tried.has(key)) continue;
      if (chosen && wall() >= maxWallSeconds) break;
      tried.add(key);
      sim.restore(checkpoint);
      Object.assign(follow, start);
      playPolicy(sim, track, follow, policy, horizon);
      candidates++;
      const value = score(before, status(sim, track, follow), sim) + random() * 0.01;
      if (!chosen || value > chosen.score) chosen = { policy, score: value };
      // flat out and unhurt with nothing about: no need to try the rest
      if (!threatened && !dead(sim) && progress(sim, track, follow) - before.progress > horizon * msec * 0.27 && sim.host.player!.health >= before.health) break;
    }
    sim.restore(checkpoint);
    Object.assign(follow, start);
    playPolicy(sim, track, follow, chosen!.policy, commit);
    last = chosen!.policy;
    segments++;
    history.push({ checkpoint, follow: start });

    const reached = progress(sim, track, follow);
    if (reached > best + 24) {
      best = reached;
      since = 0;
      depth = 4;
    } else since++;
    if (log && segments % 10 === 0) {
      const o = sim.host.player!;
      log(`segment ${segments}: ${((sim.ticks * msec) / 1000).toFixed(1)}s, progress ${reached.toFixed(0)}/${track.length.toFixed(0)}, health ${o.health}, at ${[o.origin.x, o.origin.y, o.origin.z].map(Math.round).join(' ')}, wall ${wall().toFixed(0)}s`);
    }
    // dead, or nowhere for a long while (waiting on a door or a lift is shorter than this)
    if (dead(sim) || since >= 24) {
      backtracks++;
      if (backtracks > 30) {
        blocked = dead(sim) ? 'died every way tried' : 'no way tried gets further';
        break;
      }
      const to = Math.max(0, history.length - (dead(sim) ? depth : depth + since));
      const point = history[to]!;
      sim.restore(point.checkpoint);
      Object.assign(follow, point.follow);
      history.length = to;
      // stuck is measured from where it goes on from, or a deep retry could never catch up
      best = progress(sim, track, follow);
      log?.(`backtrack ${backtracks} to ${((sim.ticks * msec) / 1000).toFixed(1)}s (${dead(sim) ? 'dead' : 'stuck'}, depth ${depth})`);
      depth += 4;
      since = 0;
      last = mutate();
    }
  }

  const o = sim.observe();
  return {
    finished: finished(sim),
    blocked,
    progress: progress(sim, track, follow),
    length: track.length,
    legsDone: finished(sim) ? track.legs.length : follow.leg,
    gameSeconds: (sim.ticks * msec) / 1000,
    wallSeconds: wall(),
    health: o.player.health,
    kills: o.level.killedMonsters,
    monsters: o.level.totalMonsters,
    segments,
    candidates,
    backtracks,
  };
}
