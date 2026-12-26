// Sets up a monster deathmatch and hands it to /play in the address: the map, where to start, which
// monsters and how many, how hard, and what to carry.
import * as React from 'react';
import { useHref } from 'react-router';
import { ShareButton } from '../components/ShareButton';
import { Alert, ButtonLink, ChoiceGroup, DataView, EmptyState, Field, NativeSelect, Skeleton, Switch } from 'strata-react';
import { DIFFICULTY_CHOICES, SkillPicker } from '../play/SkillPicker';
import { Gamepad2 } from 'lucide-react';
import { parseBsp } from '@quake2ts/formats/bsp';
import { formatStartPose, type StartPose } from '@quake2ts/server';
import { OUTDOOR_MAP_DETAILS, useBeasts, useCatalog, useDemoPak, useLibrary, useOutdoor } from '../library/context';
import { DemoProgress } from '../library/DemoProgress';
import { MONSTER_KINDS } from '../labs/monsters/roster';
import { MapStartPicker } from '../preview/MapStartPicker';
import { MAX_ENEMIES, formatEnemies } from '../play/arena';
import { BEAST_BODIES } from '../play/scene';
import { RENDER_PRESET_CHOICES, parseRenderQualityPreset, type RenderQualityPreset } from '@quake2ts/engine';
import { RENDERER_CHOICES, parseRendererKind, type RendererKind } from '../play/rendererBackend';

export const DEATHMATCH_PATH = '/deathmatch';

const SKILLS = ['Easy', 'Normal', 'Hard', 'Nightmare'];

export function DeathmatchScreen() {
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;
  const localActive = Boolean(catalog && catalog.games.length > 0);
  const demo = useBeasts(useOutdoor(useDemoPak(), !localActive));
  const { library } = useLibrary();
  return (
    <main className="mx-auto grid max-w-2xl gap-4 p-4">
      <h1 className="type-heading">Monster deathmatch</h1>
      <p className="type-body-sm text-muted-foreground">
        The level without its own monsters. Yours come for you, and both sides come back after three seconds.
      </p>
      <DataView
        state={demo}
        isEmpty={() => library.vfs.findByExtension('.bsp').length === 0}
        empty={<EmptyState title="No maps in the open PAK files">Open a PAK file containing maps in the explorer.</EmptyState>}
        skeleton={
          <div className="grid gap-3">
            <DemoProgress />
            <Skeleton className="h-64 w-full" />
          </div>
        }
      >
        {() => (
          <Setup
            localActive={localActive}
            maps={library.vfs
              .findByExtension('.bsp')
              .map((f) => f.path.replace(/^maps\//i, '').replace(/\.bsp$/i, ''))
              .sort()}
          />
        )}
      </DataView>
    </main>
  );
}

const OUTDOOR_TITLES = new Map<string, string>(OUTDOOR_MAP_DETAILS.map((m) => [m.name, m.title]));

function Setup({ maps, localActive }: { maps: readonly string[]; localActive: boolean }) {
  const { library } = useLibrary();
  const [map, setMap] = React.useState(maps[0] ?? '');
  const [where, setWhere] = React.useState<'random' | 'chosen'>('random');
  const [pose, setPose] = React.useState<StartPose | null>(null);
  const [enemies, setEnemies] = React.useState<Record<string, number>>({ light: 2, soldier: 2, infantry: 1 });
  const [skill, setSkill] = React.useState(1);
  const [weapons, setWeapons] = React.useState<'all' | 'blaster'>('all');
  const [smart, setSmart] = React.useState(true);
  const [skills, setSkills] = React.useState('');
  const [bot, setBot] = React.useState('');
  const [watch, setWatch] = React.useState(0);
  const [animals, setAnimals] = React.useState(false);
  const [hd, setHd] = React.useState(true);
  const [renderer, setRenderer] = React.useState<RendererKind>('webgl');
  const [preset, setPreset] = React.useState<RenderQualityPreset>('classic');
  const [bsp, setBsp] = React.useState<ReturnType<typeof parseBsp> | null>(null);

  const [mapError, setMapError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let current = true;
    setBsp(null);
    setPose(null);
    setMapError(null);
    if (where !== 'chosen' || !map) return;
    library.vfs
      .readFile(`maps/${map}.bsp`)
      .then((bytes) => {
        if (current) setBsp(parseBsp(new Uint8Array(bytes).buffer));
      })
      .catch((e: unknown) => {
        if (current) setMapError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      current = false;
    };
  }, [library, map, where]);

  const total = Object.values(enemies).reduce((a, b) => a + b, 0);
  const ready = watch > 0 || ((total > 0 || bot !== '') && (where === 'random' || pose !== null));
  const query = new URLSearchParams({ map, start: where === 'chosen' && pose ? formatStartPose(pose) : 'random', enemies: formatEnemies(enemies), skill: String(skill), weapons, ...(renderer !== 'webgl' ? { renderer } : {}), ...(preset !== 'classic' ? { preset } : {}), ...(!localActive && !hd ? { hd: '0' } : {}), ...(smart ? { smart: '1' } : {}), ...(skills ? { skills } : {}), ...(bot ? { bot } : {}), ...(watch ? { watch: String(watch) } : {}), ...(animals && (bot || watch) ? { body: BEAST_BODIES.join(',') } : {}) });

  const playHref = useHref(`/play?${query}`);

  return (
    <div className="grid gap-4">
      <Field label="Map">
        <NativeSelect value={map} onChange={(e) => setMap(e.currentTarget.value)}>
          {maps.map((m) => {
            const title = OUTDOOR_TITLES.get(m);
            return (
              <option key={m} value={m}>
                {title ? `${m} — ${title}` : m}
              </option>
            );
          })}
        </NativeSelect>
      </Field>
      <Field label="Renderer" hint="WebGL, WebGPU, or id's original software renderer (ref_soft).">
        <NativeSelect value={renderer} onChange={(e) => setRenderer(parseRendererKind(e.currentTarget.value))}>
          {RENDERER_CHOICES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Render quality" hint="Classic keeps exact parity settings; Enhanced adds procedural relief, specular highlights, emissive glow, bloom, and higher software resolution.">
        <NativeSelect value={preset} onChange={(e) => setPreset(parseRenderQualityPreset(e.currentTarget.value))}>
          {RENDER_PRESET_CHOICES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {!localActive ? (
        <Switch
          label="HD textures (Berserker)"
          detail="Uses Berserker@Quake2 replacement textures and the HD unit1_ skybox on demo1."
          on={hd}
          onChange={setHd}
        />
      ) : null}
      <Field label="Bot opponent" hint="A player like you, under deathmatch rules. Monsters are left out.">
        <NativeSelect value={bot} onChange={(e) => setBot(e.currentTarget.value)}>
          <option value="">None, fight monsters</option>
          {DIFFICULTY_CHOICES.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label} bot
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Watch bots fight" hint="You play no part: a cinematic camera follows the action. The bot opponent setting gives their skill.">
        <NativeSelect value={String(watch)} onChange={(e) => setWatch(Number(e.currentTarget.value))}>
          <option value="0">No, I am playing</option>
          {[2, 4, 6, 8, 10].map((n) => (
            <option key={n} value={n}>
              {n} bots
            </option>
          ))}
        </NativeSelect>
      </Field>
      {bot || watch ? <Switch label="Animal bots" detail="The bots are drawn as a cow, a wolf, a velociraptor, a deer and a bull. Each has its own box, so the wolf is smaller to hit and the cow and bull wider; the weapons are a player’s." on={animals} onChange={setAnimals} /> : null}
      <ChoiceGroup
        legend="Starting position"
        name="start"
        value={where}
        onChange={(v) => setWhere(v as 'random' | 'chosen')}
        choices={[
          { value: 'random', label: 'Random', detail: 'A new spot each time you come back.' },
          { value: 'chosen', label: 'Chosen', detail: 'Click the map; you come back there.' },
        ]}
      />
      {where === 'chosen' && bsp ? <MapStartPicker map={bsp} mapName={map} onPick={setPose} /> : null}
      {mapError ? (
        <Alert tone="danger" title={`${map} could not be read`} announce>
          {mapError}
        </Alert>
      ) : null}
      <fieldset className="grid gap-2">
        <legend className="type-label">
          Enemies ({total} of {MAX_ENEMIES})
        </legend>
        {MONSTER_KINDS.map((k) => (
          <label key={k.id} className="flex items-center justify-between gap-3">
            <span className="type-body-sm">
              {k.label} <span className="text-muted-foreground">({k.weapon})</span>
            </span>
            <NativeSelect
              aria-label={k.label}
              value={String(enemies[k.id] ?? 0)}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                setEnemies((old) => ({ ...old, [k.id]: n }));
              }}
            >
              {Array.from({ length: Math.min(8, MAX_ENEMIES - total + (enemies[k.id] ?? 0)) + 1 }, (_, n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </NativeSelect>
          </label>
        ))}
      </fieldset>
      <Field label="Skill" hint="Which of the game’s own skill levels.">
        <NativeSelect value={String(skill)} onChange={(e) => setSkill(Number(e.currentTarget.value))}>
          {SKILLS.map((s, i) => (
            <option key={s} value={i}>
              {s}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Switch
        label="Smarter monsters"
        detail="Not id's: they find their way to you and call each other."
        on={smart || skills !== ''}
        onChange={(on) => {
          setSmart(on);
          // skills make them smarter whatever this says, so off means no skills either
          if (!on) setSkills('');
        }}
      />
      <SkillPicker value={skills} onChange={setSkills} />
      <ChoiceGroup
        legend="Weapons"
        name="weapons"
        value={weapons}
        onChange={(v) => setWeapons(v as 'all' | 'blaster')}
        choices={[
          { value: 'all', label: 'Everything', detail: 'Every weapon with full ammunition.' },
          { value: 'blaster', label: 'Blaster', detail: 'Find the rest in the level.' },
        ]}
      />
      {ready ? (
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink to={`/play?${query}`} variant="default" icon={Gamepad2}>
            Play
          </ButtonLink>
          <ShareButton label="Share this match" link={() => new URL(playHref, window.location.origin).toString()} />
        </div>
      ) : (
        <p className="type-body-sm text-muted-foreground">{total === 0 ? 'Add at least one enemy.' : 'Click the map to choose where to start.'}</p>
      )}
    </div>
  );
}
