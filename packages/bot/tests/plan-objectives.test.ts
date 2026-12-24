import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLevel } from '../src/map/index.js';
import { detourBudget, planObjectiveRoute, WEIGHT_PRESETS } from '../src/plan/index.js';
import { openPak, ROOT } from '../scripts/common.js';

const PAK = resolve(ROOT, '.paks/baseq2/pak0.pak');

describe('detourBudget', () => {
  it('is nothing up to one half, and shrinks as time matters', () => {
    expect([detourBudget(0, 0), detourBudget(0.5, 0)]).toEqual([0, 0]);
    expect(detourBudget(1, 0)).toBe(40);
    expect(detourBudget(1, 1)).toBe(10);
    expect(detourBudget(0.75, 0)).toBe(20);
  });
});

describe.skipIf(!existsSync(PAK))('objective routes on demo1', () => {
  const level = () => buildLevel(openPak(PAK)('maps/demo1.bsp')!.slice().buffer as ArrayBuffer, { skill: 1 });

  it('adds nothing for the balanced or fastest aims, and monsters, secrets or pickups for the others', () => {
    const l = level();
    const exit = l.goals.exits[0]!.id;
    const plan = (name: keyof typeof WEIGHT_PRESETS) => planObjectiveRoute(l, exit, WEIGHT_PRESETS[name]);

    const balanced = plan('balanced');
    expect(balanced.detours).toEqual({ monsters: 0, secrets: 0, items: 0 });
    expect(plan('fastest').route).toEqual(balanced.route);

    const kills = plan('most kills');
    expect(kills.route.reached).toBe(true);
    expect(kills.detours.monsters).toBeGreaterThan(10);
    expect(kills.route.legs.filter((leg) => leg.action === 'kill').every((leg) => leg.optional)).toBe(true);
    expect(kills.route.seconds).toBeGreaterThan(balanced.route.seconds);

    expect(plan('safest').detours.items).toBeGreaterThan(0);
    expect(plan('secrets').detours.secrets).toBeGreaterThan(0);
    expect(plan('secrets').route.legs.some((leg) => leg.action === 'shoot')).toBe(false);
  }, 120_000);

  it('leaves out an entity it is told to', () => {
    const l = level();
    const exit = l.goals.exits[0]!.id;
    const all = planObjectiveRoute(l, exit, WEIGHT_PRESETS['most kills']);
    const first = all.route.legs.find((leg) => leg.action === 'kill')!.entity;
    const without = planObjectiveRoute(l, exit, WEIGHT_PRESETS['most kills'], new Set([first]));
    expect(without.route.legs.some((leg) => leg.action === 'kill' && leg.entity === first)).toBe(false);
    expect(without.detours.monsters).toBe(all.detours.monsters - 1);
  }, 120_000);
});
