// One question: "What is this, and what can I do with it here?" The site's front page, so it is a
// Read surface rather than an Operate screen: what the project is, where it stands today in plain
// words (no feature grid of promises), the places to go next as LinkCards, and how the demo's data
// reaches the browser, since a visitor downloads 39 MB the first time.
import { FolderTree, Gamepad2 } from 'lucide-react';
import { ButtonLink, ColorSchemeChoice, LinkCard, LinkCardList, TextLink, format } from 'strata-react';
import { OUTDOOR_MAP_DETAILS, useCatalog } from '../library/context';
import { defaultMapForGame } from '../library/catalog';

const REPO = 'https://github.com/jburnhams/quake2';

export function IntroScreen() {
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;
  const fullGames = catalog?.games.filter((g) => g.id !== 'demo') ?? [];
  return (
    <div className="min-h-dvh bg-background">
      <header className="mx-auto flex max-w-3xl items-center gap-3 px-4 pt-4">
        <p className="type-label">quake2ts</p>
        <div className="ms-auto">
          <ColorSchemeChoice compact />
        </div>
      </header>
      <main className="mx-auto grid max-w-3xl gap-8 px-4 py-8">
        <section className="grid gap-3">
          <h1 className="type-title">Quake 2, in TypeScript, in the browser</h1>
          <p className="type-body">
            quake2ts ports id Software's Quake 2 engine and game from C to TypeScript, one piece at a time, and
            checks each piece against the original. The parts come out as libraries you can use on their own: file
            formats, the map's collision, player movement, the game's entities and monsters, and a renderer with
            WebGL, WebGPU and software (ref_soft) back ends.
          </p>
          <p className="type-body">
            {fullGames.length > 0
              ? `Hosted locally with ${format.count(fullGames.length, 'game')} and mission pack installed: play any map or browse every PAK, loose map, model, sound and music track.`
              : <>Everything here runs on the free Quake 2 demo's first level, <span className="font-mono">demo1</span>.</>}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <ButtonLink to="/play" variant="default" icon={Gamepad2}>
              {fullGames.length > 0 ? 'Play Quake II' : 'Play demo1'}
            </ButtonLink>
            <ButtonLink to="/explore" icon={FolderTree}>
              {fullGames.length > 0 ? 'Explore all files' : "Explore the demo's files"}
            </ButtonLink>
          </div>
        </section>

        {fullGames.length > 0 ? (
          <section className="grid gap-3" aria-labelledby="local-games">
            <h2 id="local-games" className="type-heading">Installed games &amp; extras</h2>
            <LinkCardList label="Installed games">
              {fullGames.map((g) => {
                const ownMaps = g.maps.filter((m) => m.own).length;
                const startMap = defaultMapForGame(g);
                return (
                  <LinkCard
                    key={g.id}
                    as="h3"
                    to={`/play?${new URLSearchParams({ game: g.id, map: startMap }).toString()}`}
                    title={g.name}
                    description={`${g.description} — ${format.count(ownMaps, 'map')}, ${format.count(g.fileCount, 'file')} (${format.bytes(g.totalBytes)}).`}
                  />
                );
              })}
            </LinkCardList>
          </section>
        ) : (
          <section className="grid gap-3" aria-labelledby="outdoor-maps">
            <h2 id="outdoor-maps" className="type-heading">Bright outdoor maps</h2>
            <p className="type-body-sm text-muted-foreground">
              Self-contained Action Quake 2 community maps with full 6-face daylight skyboxes (plus Berserker@Quake2 HD textures and sky on demo1).
            </p>
            <LinkCardList label="Bright outdoor maps">
              {OUTDOOR_MAP_DETAILS.map((m) => (
                <LinkCard
                  key={m.name}
                  as="h3"
                  to={`/play?${new URLSearchParams({ map: m.name }).toString()}`}
                  title={m.title}
                  description={m.description}
                />
              ))}
            </LinkCardList>
          </section>
        )}

        <section className="grid gap-3" aria-labelledby="where">
          <h2 id="where" className="type-heading">Where it stands</h2>
          <ul className="type-body grid list-disc gap-2 ps-5">
            <li>
              The game runs <span className="font-mono">map demo1</span> end to end: doors, buttons, lifts, monsters
              that see, chase and fight you, and weapons. A browser test walks it from the start to the exit.
            </li>
            <li>Collision is ported line for line and checked against the original C code's own traces.</li>
            <li>The renderer draws demo1 textured and lit (with 6-face cubemap skyboxes and hi-res texture overrides) in WebGL, WebGPU and id's ported software renderer (ref_soft).</li>
            <li>Includes the classic HUD status bar (health, armor, ammo, keys, powerup timers, and pickups); the free demo includes demo1 while full retail games unlock every level locally.</li>
          </ul>
        </section>

        <LinkCardList label="Go to">
          <LinkCard
            as="h2"
            to="/play"
            title="Play"
            description="Walk demo1 with the keyboard and mouse: the real game, drawn by the new renderer."
          />
          <LinkCard
            as="h2"
            to="/bot"
            title="Bot planner"
            description="Say what a bot should aim for (time, kills, health, secrets), let it find a run through demo1, and watch it."
          />
          <LinkCard
            as="h2"
            to="/watch"
            title="Watch the demo"
            description="The recording the 3.14 demo plays when it sits idle: a minute on demo2, through the player's eyes or from behind, with play, pause and seek."
          />
          <LinkCard
            as="h2"
            to="/explore"
            title="Explorer"
            description="Every file in the demo's PAK: pictures, textures, models, sounds and maps, with their facts."
          />
          <LinkCard
            as="h2"
            to="/labs/movement"
            title="Movement lab"
            description="The game's own player movement on demo1, with its constants on sliders."
          />
          <LinkCard
            as="h2"
            to="/labs/traces"
            title="Traces lab"
            description="Sweep a box through demo1 as the game does for every move and shot, and see the face it stops on."
          />
          <LinkCard
            as="h2"
            to="/labs/slide"
            title="Slide and step lab"
            description="Run into a wall and up a staircase, and take one frame apart: every trace the player's move makes, and what each one met."
          />
          <LinkCard
            as="h2"
            to="/labs/light"
            title="Light styles lab"
            description="Play one of demo1's flickering lights letter by letter, and see why a flicker costs nothing: the light was baked into lightmaps when the map was built."
          />
          <LinkCard
            as="h2"
            to="/labs/effects"
            title="Effects lab"
            description="Fire a rocket, a rail shot or a teleport in demo1 and step through every particle and light the client makes, with id's effects code beside the port's."
          />
          <LinkCard
            as="h2"
            to="/labs/sound"
            title="Sound lab"
            description="Hear a rocket fly round you through the game's own mixer, and see the two numbers that are all of its 3D sound: a volume for each ear."
          />
          <LinkCard
            as="h2"
            to="/labs/lag"
            title="Lag lab"
            description="One player through a client, a server and a network: why your keys answer at once when the server is far away."
          />
          <LinkCard
            as="h2"
            to="/labs/pvs"
            title="Visibility lab"
            description="Click anywhere on demo1 to see what the renderer draws from there, and the doors that cut off the rest."
          />
          <LinkCard
            as="h2"
            to="/labs/monsters"
            title="Monsters lab"
            description="Put monsters in an open arena, turn their senses and the player up or down, and watch the game's own AI hunt and fight, from above or through any of their eyes."
          />
          <LinkCard
            as="h2"
            to="/deathmatch"
            title="Monster deathmatch"
            description="Pick a level, a starting spot and which monsters hunt you, then fight them for as long as you last."
          />
          <LinkCard as="h2" href={REPO} title="Source" description="The code, the plan, and the tests that hold each piece to the original." />
        </LinkCardList>

        <section className="grid gap-3" aria-labelledby="data">
          <h2 id="data" className="type-heading">Where the game's data comes from</h2>
          <p className="type-body">
            The levels, textures and sounds belong to id Software. Their demo licence lets the demo be shared only as
            the original, unmodified archive, so this site serves that archive (
            <span className="font-mono">q2-314-demo-x86.exe</span>, 39&nbsp;MB) and your browser takes the game data
            out of it. It downloads once; later visits read it from your browser's storage. You can also open PAK files
            of your own in the explorer.
          </p>
          <p className="type-body text-muted-foreground">
            The code is GPL-2.0, as id's release of the Quake 2 source is.{' '}
            <TextLink href={`${REPO}/tree/main/quake2ts`}>Read the source</TextLink>.
          </p>
        </section>
      </main>
    </div>
  );
}
