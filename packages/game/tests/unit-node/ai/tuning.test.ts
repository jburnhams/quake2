/**
 * What the monsters lab turns: the senses g_ai.cpp hard-codes (RANGE_MID, RANGE_NEAR, infront's
 * cone, hearing's 1000 units), the rerelease's ai_movement_disabled, ai_damage_scale and
 * g_damage_scale cvars, and skill 0's half damage to players. With the defaults, every one is id's
 * behaviour; these check each setting does what the lab says it does.
 */
import { describe, expect, it } from 'vitest';
import { ID_AI_SENSES } from '../../../src/ai/constants.js';
import { infront } from '../../../src/ai/g_ai.js';
import { T_Damage } from '../../../src/combat/damage.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { EntityDamageFlags, hasImmortalFlag } from '../../../src/combat/damageFlags.js';
import { EntityFlags } from '../../../src/entities/enums.js';
import type { Entity } from '../../../src/entities/entity.js';
import type { EntitySystem } from '../../../src/entities/system.js';
import { monster_fire_bullet_v2 } from '../../../src/entities/monsters/attack.js';
import { floorWorld } from './floorWorld.js';

const soldier = (x: number, angle = 0, extra = '') =>
  `{ "classname" "monster_soldier" "origin" "${x} 0 40" "angle" "${angle}" ${extra} }`;

const hit = (sys: EntitySystem, targ: Entity, damage: number) =>
  T_Damage(targ as never, null, null, { x: 1, y: 0, z: 0 }, targ.origin, { x: -1, y: 0, z: 0 }, damage, 0, 0, DamageMod.UNKNOWN, sys.timeSeconds, undefined, { sys });

describe('AI senses', () => {
  it('a shorter sight range leaves a player at mid range unseen', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0));
    entities.aiSenses = { ...ID_AI_SENSES, sightRange: 200 };
    run(0.1);
    player({ x: 400, y: 0, z: 0 });
    run(0.5);
    expect(spawned[0]!.enemy).toBeNull();
  });

  it('a narrower view cone misses a player off to the side that id’s cone sees', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0));
    run(0.1);
    const p = player({ x: 200, y: 200, z: 0 });
    expect(infront(spawned[0]!, p)).toBe(true);
    entities.aiSenses = { ...ID_AI_SENSES, frontDot: 0.9 };
    expect(infront(spawned[0]!, p, entities.aiSenses)).toBe(false);
    run(0.5);
    expect(spawned[0]!.enemy).toBeNull();
  });
});

describe('ai_movement_disabled', () => {
  it('a soldier that has seen the player turns to him but does not walk', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0));
    entities.aiMovementDisabled = true;
    run(0.1);
    const p = player({ x: 600, y: 0, z: 0 });
    const start = { ...spawned[0]!.origin };
    run(2);
    expect(spawned[0]!.enemy).toBe(p);
    expect(spawned[0]!.origin.x).toBeCloseTo(start.x, 3);
    expect(spawned[0]!.origin.y).toBeCloseTo(start.y, 3);
  });
});

describe('damage scales', () => {
  it('ai_damage_scale multiplies damage to monsters by a whole number, and 0 makes them unhurt', () => {
    const { entities, spawned, run } = floorWorld(soldier(0) + soldier(200));
    run(0.1);
    const [a, b] = spawned;
    const before = a!.health;
    entities.aiDamageScale = 2;
    hit(entities, a!, 5);
    expect(a!.health).toBe(before - 10);
    entities.aiDamageScale = 0;
    hit(entities, b!, 5);
    expect(b!.health).toBe(before);
  });

  it('applies to a monster’s bullets at another monster too', () => {
    const { entities, spawned, run } = floorWorld(soldier(0) + soldier(200, 180));
    run(0.1);
    const [shooter, target] = spawned;
    const before = target!.health;
    entities.aiDamageScale = 0;
    const start = { x: shooter!.origin.x + 20, y: 0, z: target!.origin.z };
    monster_fire_bullet_v2(shooter!, start, { x: 1, y: 0, z: 0 }, 10, 0, 0, 0, 0, entities);
    expect(target!.health).toBe(before);
    entities.aiDamageScale = 1;
    monster_fire_bullet_v2(shooter!, start, { x: 1, y: 0, z: 0 }, 10, 0, 0, 0, 0, entities);
    expect(target!.health).toBeLessThan(before);
  });

  it('g_damage_scale multiplies damage to players, and skill 0 halves it first', () => {
    const { entities, run, player } = floorWorld(soldier(0));
    run(0.1);
    const p = player({ x: 400, y: 0, z: 0 });
    entities.damageScale = 3;
    hit(entities, p, 10);
    expect(p.health).toBe(70);
    entities.damageScale = 1;
    (entities as { skill: number }).skill = 0;
    hit(entities, p, 9);
    expect(p.health).toBe(66);
  });
});

describe('entity damage flags', () => {
  it('are the C bits, so a flying monster (FL_FLY) is not in god mode', () => {
    expect(EntityDamageFlags.GODMODE).toBe(1 << 4);
    expect(EntityDamageFlags.NO_KNOCKBACK).toBe(1 << 11);
    expect(hasImmortalFlag(2 ** 34)).toBe(true);
    expect(hasImmortalFlag(EntityFlags.Fly | EntityFlags.Swim)).toBe(false);
    const { entities, spawned, run } = floorWorld(soldier(0));
    run(0.1);
    const m = spawned[0]!;
    m.flags |= EntityFlags.Fly;
    const before = m.health;
    hit(entities, m, 5);
    expect(m.health).toBe(before - 5);
  });
});
