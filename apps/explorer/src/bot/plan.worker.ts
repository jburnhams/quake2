// The bot's planning, off the page's thread: the search plays the game thousands of ticks over.
// Cancelling is ending the worker.
import { buildLevel } from '@quake2ts/bot/map';
import { planRun } from '@quake2ts/bot/plan';
import { createBotSim } from '@quake2ts/bot/sim';
import { serializeReplay } from '@quake2ts/shared';
import type { PlanMessage, PlanRequest } from './protocol';

const post = (message: PlanMessage) => postMessage(message);

onmessage = ({ data }: MessageEvent<PlanRequest>) => {
  try {
    const { map, bsp, weights } = data;
    const bytes = new Uint8Array(bsp);
    const readFile = (path: string) => (path === `maps/${map}.bsp` ? bytes : undefined);
    const level = buildLevel(bytes.slice().buffer as ArrayBuffer, { skill: 1 });
    const run = planRun(level, () => createBotSim({ readFile, map, skill: 1 }), {
      weights,
      maxGameSeconds: 400,
      maxWallSeconds: 600,
      onRoute: (points) => post({ type: 'route', points }),
      onProgress: (progress) => post({ type: 'progress', progress }),
    });
    post({ type: 'done', result: run.result, detours: run.detours, dropped: run.dropped, replay: serializeReplay(run.sim.tape()) });
  } catch (error) {
    post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
};
