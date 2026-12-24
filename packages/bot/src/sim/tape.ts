/**
 * A bot run is a `.q2rep` session (packages/shared/src/replay), played as the explorer plays one:
 * load the map with the tape's seed, skill and ruleset, then for each frame its commands and its
 * usercmd through stepClientCmd.
 */
import { LocalHost, type LocalHostOptions } from '@quake2ts/server';
import type { ReplayFrame, ReplaySession } from '@quake2ts/shared';

export interface HostSetup {
  readFile: LocalHostOptions['readFile'];
  /** See BotSimOptions.entityString. */
  entityString?: LocalHostOptions['entityString'];
}

/** A host at tick 0 of the tape. */
export function createTapeHost(metadata: ReplaySession['metadata'], setup: HostSetup): LocalHost {
  const host = new LocalHost({
    readFile: setup.readFile,
    entityString: setup.entityString,
    seed: metadata.seed,
    skill: metadata.skill,
    deathmatch: metadata.deathmatch,
    ruleset: metadata.ruleset,
    smartMonsters: metadata.smartMonsters,
    monsterSkills: metadata.monsterSkills,
  });
  host.loadMap(metadata.map);
  return host;
}

export function playFrame(host: LocalHost, frame: ReplayFrame): void {
  for (const c of frame.commands ?? []) host.command(c);
  host.stepClientCmd(frame.cmd);
  // nothing here reads the effect queues, which otherwise grow for as long as the run does
  host.takeEffects();
  host.takeSounds();
  host.takeEntityEvents();
}
