// One question: "What is this, and what is worth trying first?" The site's front page, so it is a
// Read surface rather than an Operate screen. The page grew to nineteen equal cards, and a visitor
// could not tell the game from a lab about light styles. So the order is by what a visitor asks:
// what it is and the three things to try first, each with a picture of what they will see; why the
// port can be trusted (the numbers come from docs/how-it-is-checked.md, keep them in step); then
// the labs, grouped by the part of the engine they open up; then the rest. How the demo's data
// reaches the browser stays last, since a visitor downloads 39 MB the first time.
import { FolderTree, Gamepad2 } from 'lucide-react';
import { ButtonLink, ColorSchemeChoice, LinkCard, LinkCardList, TextLink, format } from 'strata-react';
import { OUTDOOR_MAP_DETAILS, useCatalog } from '../library/context';
import { defaultMapForGame } from '../library/catalog';

const REPO = 'https://github.com/jburnhams/quake2';

const picture = (name: string) => `${import.meta.env.BASE_URL}intro/${name}.webp`;

/** The three things to try first. Each picture is a frame of the page it leads to. */
const FIRST: readonly { to: string; picture: string; title: string; description: string }[] = [
  {
    to: '/play?watch=10',
    picture: 'bots',
    title: 'Watch ten bots fight',
    description: 'Nothing to learn and nothing to press: ten bots play a deathmatch on demo1 and the camera follows the action.',
  },
  {
    to: '/play',
    picture: 'play',
    title: 'Play the first level',
    description: 'The real game with keyboard and mouse: doors, lifts, monsters that see, chase and fight you, weapons and the status bar.',
  },
  {
    to: '/labs/pvs',
    picture: 'visibility',
    title: 'See what the engine sees',
    description: 'Click anywhere on the map to see what the renderer draws from there, and the doors that cut off the rest. One of nine labs.',
  },
];

/** What the port is held to, from docs/how-it-is-checked.md. */
const CHECKS: readonly { figure: string; label: string }[] = [
  { figure: '0 of 180,000', label: "movement frames differ from id's code" },
  { figure: '0 of 300,000', label: "collision traces differ from id's code" },
  { figure: '2,528 frames', label: "of a recorded demo equal to id's client: entities, particles, 2D drawing and sound" },
  { figure: '0 bytes', label: "of picture differ from id's software renderer" },
];

const LABS: readonly { heading: string; labs: readonly { to: string; title: string; description: string }[] }[] = [
  {
    heading: 'Moving through a map',
    labs: [
      { to: '/labs/movement', title: 'Movement lab', description: "The game's own player movement on demo1, with its constants on sliders." },
      { to: '/labs/traces', title: 'Traces lab', description: 'Sweep a box through demo1 as the game does for every move and shot, and see the face it stops on.' },
      { to: '/labs/slide', title: 'Slide and step lab', description: "Run into a wall and up a staircase, and take one frame apart: every trace the player's move makes, and what each one met." },
    ],
  },
  {
    heading: 'Drawing and sound',
    labs: [
      { to: '/labs/pvs', title: 'Visibility lab', description: 'Click anywhere on demo1 to see what the renderer draws from there, and the doors that cut off the rest.' },
      { to: '/labs/light', title: 'Light styles lab', description: "Play one of demo1's flickering lights letter by letter, and see why a flicker costs nothing: the light was baked into lightmaps when the map was built." },
      { to: '/labs/effects', title: 'Effects lab', description: "Fire a rocket, a rail shot or a teleport in demo1 and step through every particle and light the client makes, with id's effects code beside the port's." },
      { to: '/labs/sound', title: 'Sound lab', description: "Hear a rocket fly round you through the game's own mixer, and see the two numbers that are all of its 3D sound: a volume for each ear." },
    ],
  },
  {
    heading: 'Monsters and the network',
    labs: [
      { to: '/labs/monsters', title: 'Monsters lab', description: "Put monsters in an open arena, turn their senses and the player up or down, and watch the game's own AI hunt and fight, from above or through any of their eyes." },
      { to: '/labs/lag', title: 'Lag lab', description: 'One player through a client, a server and a network: why your keys answer at once when the server is far away.' },
    ],
  },
];

export function IntroScreen() {
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;
  const fullGames = catalog?.games.filter((g) => g.id !== 'demo') ?? [];
  return (
    <div className="min-h-dvh bg-background">
      <header className="mx-auto flex max-w-5xl items-center gap-3 px-4 pt-4">
        <p className="type-label">quake2ts</p>
        <div className="ms-auto">
          <ColorSchemeChoice compact />
        </div>
      </header>
      <main className="mx-auto grid max-w-5xl gap-10 px-4 py-8">
        <section className="grid max-w-3xl gap-3">
          <h1 className="type-title">Quake 2, in TypeScript, in the browser</h1>
          <p className="type-body">
            quake2ts ports id Software's Quake 2 engine and game from C to TypeScript and checks each piece against
            the original, running. Coding agents wrote the code; what keeps it right is that every part can be
            compared with id's own.
          </p>
          <p className="type-body text-muted-foreground">
            {fullGames.length > 0
              ? `Hosted locally with ${format.count(fullGames.length, 'game')} and mission pack installed: play any map or browse every PAK, loose map, model, sound and music track.`
              : <>Everything here runs on the free Quake 2 demo, mostly its first level, <span className="font-mono">demo1</span>.</>}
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

        <section className="grid gap-3" aria-labelledby="first">
          <h2 id="first" className="type-heading">Try these first</h2>
          <ul aria-label="Try these first" className="grid gap-4 md:grid-cols-3">
            {FIRST.map((f) => (
              <li key={f.to} className="grid content-start gap-2">
                <img
                  src={picture(f.picture)}
                  alt=""
                  width={960}
                  height={600}
                  loading="lazy"
                  className="aspect-[16/10] w-full rounded-surface border border-border object-cover"
                />
                <LinkCard as="h3" to={f.to} title={f.title} description={f.description} />
              </li>
            ))}
          </ul>
        </section>

        <section className="grid gap-3" aria-labelledby="checked">
          <h2 id="checked" className="type-heading">Held to the original</h2>
          <p className="type-body max-w-3xl">
            A port has an unusual advantage: the right answer already exists and can be run. id's C source is compiled
            unmodified, given the same inputs as the TypeScript, and a test fails on any difference.
          </p>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {CHECKS.map((c) => (
              <div key={c.figure} className="grid content-start gap-1 border-t border-border pt-3">
                <dt className="type-body-sm text-muted-foreground order-2">{c.label}</dt>
                <dd className="type-figure tabular-nums">{c.figure}</dd>
              </div>
            ))}
          </dl>
          <p className="type-body-sm text-muted-foreground">
            The game itself is fuzzed against the 2023 rerelease's code on every pull request.{' '}
            <TextLink href={`${REPO}/blob/main/docs/how-it-is-checked.md`}>How the port is checked</TextLink>.
          </p>
        </section>

        <section className="grid gap-5" aria-labelledby="labs">
          <div className="grid gap-1">
            <h2 id="labs" className="type-heading">Take the engine apart</h2>
            <p className="type-body-sm text-muted-foreground">
              Each lab runs one part of the game's own code on demo1 and lets you change it and look inside.
            </p>
          </div>
          {LABS.map((group) => (
            <div key={group.heading} className="grid gap-2">
              <h3 className="type-label text-muted-foreground">{group.heading}</h3>
              <LinkCardList label={group.heading}>
                {group.labs.map((lab) => (
                  <LinkCard key={lab.to} as="h4" to={lab.to} title={lab.title} description={lab.description} />
                ))}
              </LinkCardList>
            </div>
          ))}
        </section>

        <section className="grid gap-3" aria-labelledby="more">
          <h2 id="more" className="type-heading">More to do</h2>
          <LinkCardList label="Go to">
            <LinkCard
              as="h3"
              to="/bot"
              title="Bot planner"
              description="Say what a bot should aim for (time, kills, health, secrets), let it find a run through demo1, and watch it."
            />
            <LinkCard
              as="h3"
              to="/deathmatch"
              title="Monster deathmatch"
              description="Pick a level, a starting spot and which monsters or bots hunt you, then fight them for as long as you last."
            />
            <LinkCard
              as="h3"
              to="/watch"
              title="Watch id's recording"
              description="The recording the 3.14 demo plays when it sits idle: a minute on demo2, through the player's eyes or from behind, with play, pause and seek."
            />
            <LinkCard
              as="h3"
              to="/explore"
              title="Explorer"
              description="Every file in the demo's PAK: pictures, textures, models, sounds and maps, with their facts."
            />
            <LinkCard as="h3" href={REPO} title="Source" description="The code, the plan, and the tests that hold each piece to the original." />
          </LinkCardList>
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
            <h2 id="outdoor-maps" className="type-heading">Other maps: bright and outdoors</h2>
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

        <section className="grid max-w-3xl gap-3" aria-labelledby="data">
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
            <TextLink href={REPO}>Read the source</TextLink>.
          </p>
        </section>
      </main>
    </div>
  );
}
