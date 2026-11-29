// @vitest-environment node
// The monsters lab's run: the real game, on a compiled arena, with the lab's setup. These check
// what a person sees in the lab follows from id's AI rules: monsters notice a player in front of
// them, an ambusher waits, ai_movement_disabled keeps them in place, and the roster's link format
// reads back what it wrote.
import { describe, expect, it } from 'vitest';
import { BspWriter, buildArena } from '@quake2ts/bsp-tools';
import { ArenaRun, ID_TUNING, spawnKeys, type ArenaSetup } from '../src/labs/monsters/run';
import { DEFAULT_ROSTER, MONSTER_DEFAULTS, readRoster, writeRoster, nextPlace, monsterNames, type RosterMonster } from '../src/labs/monsters/roster';

const bytes = BspWriter.write(buildArena({ size: 2048, pillars: 6 }).bsp);
const setup = (over: Partial<ArenaSetup> = {}): ArenaSetup => ({
  roster: DEFAULT_ROSTER,
  player: { mode: 'stand', x: 0, y: -200, god: true },
  tuning: ID_TUNING,
  ...over,
});
const moved = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('ArenaRun', () => {
  it('spawns the roster where it says and the monsters find a player in front of them', () => {
    const run = new ArenaRun(bytes, setup());
    const start = run.at(0);
    expect(start.monsters.map((m) => m.kind)).toEqual(['light', 'soldier', 'infantry']);
    start.monsters.forEach((m, i) => {
      expect(m.present).toBe(true);
      expect(moved(m.origin, DEFAULT_ROSTER[i]!)).toBeLessThan(1);
    });
    const later = run.at(5);
    expect(later.monsters.every((m) => m.enemy?.kind === 'player')).toBe(true);
    expect(run.eventsUntil(5).some((e) => /noticed the player/.test(e.text))).toBe(true);
    // God mode: hurt but never killed.
    expect(run.at(20).player.dead).toBe(false);
  });

  it('keeps every monster in place with ai_movement_disabled', () => {
    const run = new ArenaRun(bytes, setup({ tuning: { ...ID_TUNING, movementDisabled: true } }));
    const after = run.at(8);
    after.monsters.forEach((m, i) => expect(moved(m.origin, DEFAULT_ROSTER[i]!)).toBeLessThan(1));
    expect(after.monsters.every((m) => m.enemy?.kind === 'player')).toBe(true);
  });

  it('a monster facing away does not see the player; an ambusher facing away stays put', () => {
    const away: RosterMonster = { kind: 'soldier', x: 0, y: 600, yaw: 90, ...MONSTER_DEFAULTS, ambush: true };
    const run = new ArenaRun(bytes, setup({ roster: [away] }));
    const m = run.at(5).monsters[0]!;
    expect(m.enemy).toBeNull();
    expect(m.ambush).toBe(true);
  });

  it('brings a monster in at its time', () => {
    const late: RosterMonster = { kind: 'infantry', x: 300, y: 300, yaw: 0, ...MONSTER_DEFAULTS, at: 2 };
    const run = new ArenaRun(bytes, setup({ roster: [late] }));
    expect(run.at(1).monsters[0]!.present).toBe(false);
    expect(run.at(2.5).monsters[0]!.present).toBe(true);
  });

  it('with no player, nothing has an enemy until they hurt one another', () => {
    const run = new ArenaRun(bytes, setup({ player: { mode: 'none', x: 0, y: 0, god: false } }));
    expect(run.at(5).monsters.every((m) => m.enemy === null)).toBe(true);
    expect(run.at(5).player.present).toBe(false);
  });
});

describe('roster links', () => {
  it('reads back what it writes, and leaves out a monster it does not understand', () => {
    const roster: RosterMonster[] = [
      ...DEFAULT_ROSTER,
      { kind: 'tank', x: -300, y: 100, yaw: 45, health: 1.5, scale: 1.2, ambush: true, at: 5 },
    ];
    const text = writeRoster(roster);
    expect(text).toContain('tank,-300,100,45,h1.5,s1.2,t5,a');
    expect(readRoster(text)).toEqual(roster);
    expect(readRoster(`${text}~dragon,0,0,0~soldier,1,2,x`)).toEqual(roster);
  });

  it('gives each monster its kind’s spawn keys', () => {
    const keys = spawnKeys({ kind: 'ss', x: 10, y: 20, yaw: 90, health: 2, scale: 1.5, ambush: true, at: 0 });
    expect(keys).toMatchObject({ classname: 'monster_soldier_ss', angle: '90', health_multiplier: '2', scale: '1.5', spawnflags: '1' });
  });

  it('places a new monster away from the others, and numbers repeated kinds', () => {
    const place = nextPlace(DEFAULT_ROSTER, 2048);
    for (const m of DEFAULT_ROSTER) expect(Math.hypot(m.x - place.x, m.y - place.y)).toBeGreaterThan(96);
    expect(monsterNames([...DEFAULT_ROSTER, { ...DEFAULT_ROSTER[1]! }])).toEqual(['Light guard', 'Shotgun guard 1', 'Enforcer', 'Shotgun guard 2']);
  });
});
