import * as React from 'react';
import { DIFFICULTIES, parseMonsterSkills, TRAIT_NAMES, traitsFor, type TraitName } from '@quake2ts/game';
import { Field, NativeSelect, Slider } from 'strata-react';

const LABELS: Record<TraitName, string> = {
  reasoning: 'Reasoning',
  memory: 'Memory',
  persistence: 'Persistence',
  sight: 'Sight',
  hearing: 'Hearing',
  smell: 'Smell',
  speed: 'Top speed',
  acceleration: 'Acceleration',
  braking: 'Braking',
  agility: 'Turning',
  aim: 'Aim',
  reload: 'Reload',
  aggression: 'Aggression',
  evasion: 'Dodging',
  toughness: 'Toughness',
};

const titled = (word: string) => word[0]!.toUpperCase() + word.slice(1);

/** The difficulty names a skills string can start with, for a plain select. */
export const DIFFICULTY_CHOICES = Object.keys(DIFFICULTIES).map((id) => ({ id, label: titled(id) }));

/**
 * Chooses a monster skills string ('' for none): a difficulty, or each trait by hand. 5 is how a
 * monster plays without skills.
 */
export function SkillPicker({ value, onChange }: { value: string; onChange: (skills: string) => void }) {
  const preset = value === '' || Object.hasOwn(DIFFICULTIES, value);
  const settings = parseMonsterSkills(value);
  // by hand, every trait is named, so the sliders show exactly what is played
  const custom = (traits: Record<string, number>, variety: number) =>
    [`variety:${variety}`, ...TRAIT_NAMES.map((n) => `${n}:${traits[n]}`)].join(',');
  const traits = Object.fromEntries(TRAIT_NAMES.map((n) => [n, settings.traits[n] ?? settings.level]));
  return (
    <div className="grid gap-3">
      <Field label="Monster skills" hint="Senses, mind, movement and fighting. Any choice also makes them smarter; off leaves them as they were.">
        <NativeSelect
          value={preset ? value : 'custom'}
          onChange={(e) => {
            const next = e.currentTarget.value;
            if (next !== 'custom') onChange(next);
            else onChange(custom(traitsFor({ ...settings, variety: 0 }, 0), 0));
          }}
        >
          <option value="">Off</option>
          {DIFFICULTY_CHOICES.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
          <option value="custom">Choose each trait</option>
        </NativeSelect>
      </Field>
      {preset ? null : (
        <>
          <Field label="Variety" hint="How far one monster may differ from the next.">
            <Slider value={settings.variety} onChange={(n) => onChange(custom(traits, n))} min={0} max={5} step={0.5} />
          </Field>
          {TRAIT_NAMES.map((name) => (
            <Field key={name} label={LABELS[name]}>
              <Slider value={traits[name]!} onChange={(n) => onChange(custom({ ...traits, [name]: n }, settings.variety))} min={0} max={10} step={1} />
            </Field>
          ))}
        </>
      )}
    </div>
  );
}
