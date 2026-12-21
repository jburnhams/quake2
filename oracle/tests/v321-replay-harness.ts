/** TypeScript side of the retail replay gate, with an opt-in per-boundary observation hook. */
import { LocalHost, applyReplayInitialState } from '@quake2ts/server';
import { populatePlayerStats } from '../../packages/game/src/entities/playerStats';
import type { ReplayFrame, ReplayMetadata } from '@quake2ts/shared';
import type { Entity } from '../../packages/game/src/entities/entity';

export interface TsReplayActor {
  index: number;
  origin: [number, number, number];
  angles: [number, number, number];
  frame: number;
  skin: number;
  health: number;
  enemy: number;
  goal: number;
  yaw: number;
  ideal: number;
  pausetime: number;
  aiflags: number;
  move: number | undefined;
  time: number;
}

function observeActor(entity: Entity, time: number): TsReplayActor {
  return {
    index: entity.index,
    origin: [entity.origin.x, entity.origin.y, entity.origin.z],
    angles: [entity.angles.x, entity.angles.y, entity.angles.z],
    frame: entity.frame,
    skin: entity.skin,
    health: entity.health,
    enemy: entity.enemy?.index ?? 0,
    goal: entity.goalentity?.index ?? 0,
    yaw: entity.yaw_speed,
    ideal: entity.ideal_yaw,
    pausetime: entity.monsterinfo.pausetime,
    aiflags: entity.monsterinfo.aiflags & 0xffffff,
    move: entity.monsterinfo.current_move?.firstframe,
    time,
  };
}

export function runTsReplay(
  metadata: ReplayMetadata,
  frames: readonly ReplayFrame[],
  mapBytes: Uint8Array,
  observe?: (index: number, replayMs: number, actor: TsReplayActor, playerLightlevel: number | undefined) => void,
) {
  const init = metadata.initialState;
  const start = metadata.start!;
  const host = new LocalHost({
    readFile: (p) => p === `maps/${metadata.map}.bsp` ? mapBytes : undefined,
    seed: metadata.seed ?? 5489,
    skill: metadata.skill ?? 2,
    ruleset: 'v321',
  });
  host.loadMap(metadata.map);
  const player = host.player!;
  player.origin = { ...start.origin };
  player.old_origin = { ...start.origin };
  player.angles = { x: 0, y: start.yaw, z: 0 };
  host.map.world.link(player);
  if (init) applyReplayInitialState(host, init);

  let accum = 0;
  let replayMs = 0;
  let frameIndex = 0;
  const stats: unknown[] = [];
  const actors: TsReplayActor[] = [];
  for (const frame of frames) {
    for (const command of frame.commands ?? []) host.command(command);
    host.stepClientCmd(frame.cmd);
    replayMs += frame.cmd.msec;
    accum += frame.cmd.msec;
    while (accum >= 100) {
      accum -= 100;
      stats.push({
        frameIndex,
        time: frameIndex,
        origin: [player.origin.x, player.origin.y, player.origin.z],
        velocity: [player.velocity.x, player.velocity.y, player.velocity.z],
        health: player.health,
        pmFlags: player.client?.pm_flags,
        pmTime: player.client?.pm_time,
        view: player.client ? [player.client.v_angle.x, player.client.v_angle.y, player.client.v_angle.z] : undefined,
        ammo: populatePlayerStats(player, frameIndex),
        lightlevel: player.light_level,
      });
      const watch = new Set((process.env.Q2TS_DEBUG_EDICTS ?? process.env.Q2TS_DEBUG_EDICT ?? '').split(',').filter(Boolean).map(Number));
      host.map.game.entities.forEachEntity((entity) => {
        if (entity.inUse && entity.solid === 2 && watch.has(entity.index) && observe) {
          const actor = observeActor(entity, frameIndex);
          actors.push(actor);
          observe(frameIndex, replayMs, actor, player.light_level);
        }
      });
      frameIndex++;
    }
  }
  host.map.game.shutdown();
  return { stats, actors, frameIndex };
}
