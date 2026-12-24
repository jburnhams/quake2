import { Outlet, type RouteObject } from 'react-router';
import { StrataToastRegion } from 'strata-react';
import { BOT_PATH, BotScreen } from './bot/BotScreen';
import { LibraryProvider } from './library/context';
import { ExplorerScreen } from './screens/ExplorerScreen';
import { IntroScreen } from './screens/IntroScreen';
import { EMBED_PATH, PlayScreen } from './screens/PlayScreen';
import { LAB_PATH, MovementLab } from './labs/movement/MovementLab';
import { TRACES_PATH, TracesLab } from './labs/traces/TracesLab';
import { LAG_PATH, NetLab } from './labs/net/NetLab';
import { PVS_PATH, PvsLab } from './labs/pvs/PvsLab';
import { SLIDE_PATH, SlideLab } from './labs/slide/SlideLab';
import { LIGHT_PATH, LightLab } from './labs/light/LightLab';
import { EFFECTS_PATH, EffectsLab } from './labs/effects/EffectsLab';
import { SOUND_PATH, SoundLab } from './labs/sound/SoundLab';
import { WATCH_PATH, WatchScreen } from './labs/demo/WatchScreen';
import { DEATHMATCH_PATH, DeathmatchScreen } from './screens/DeathmatchScreen';
import { MONSTERS_PATH, MonstersLab } from './labs/monsters/MonstersLab';

/** The site's route tree: the intro at /, the explorer at /explore, the game at /play (and, for another site's iframe, at /embed/play), the demo's recording at /watch, the movement lab at /labs/movement, the bot planner at /bot. The library sits above them all, so the demo downloads once. Shared by main.tsx and the tests (renderRoutes). */
export const routes: RouteObject[] = [
  {
    element: (
      <LibraryProvider>
        <Outlet />
        <StrataToastRegion />
      </LibraryProvider>
    ),
    children: [
      { path: '/', element: <IntroScreen /> },
      { path: '/explore', element: <ExplorerScreen /> },
      { path: '/play', element: <PlayScreen /> },
      { path: EMBED_PATH, element: <PlayScreen embed /> },
      { path: DEATHMATCH_PATH, element: <DeathmatchScreen /> },
      { path: BOT_PATH, element: <BotScreen /> },
      { path: WATCH_PATH, element: <WatchScreen /> },
      { path: LAB_PATH, element: <MovementLab /> },
      { path: TRACES_PATH, element: <TracesLab /> },
      { path: LAG_PATH, element: <NetLab /> },
      { path: PVS_PATH, element: <PvsLab /> },
      { path: SLIDE_PATH, element: <SlideLab /> },
      { path: LIGHT_PATH, element: <LightLab /> },
      { path: EFFECTS_PATH, element: <EffectsLab /> },
      { path: SOUND_PATH, element: <SoundLab /> },
      { path: MONSTERS_PATH, element: <MonstersLab /> },
    ],
  },
];
