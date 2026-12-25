// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { BodyOwners } from '../src/play/bodies';

describe('BodyOwners', () => {
  it('numbers players by client slot and gives a corpse its player’s number', () => {
    const owners = new BodyOwners(() => 4);
    expect(owners.of(1, { x: 0, y: 0, z: 0 })).toBe(0);
    expect(owners.of(3, { x: 500, y: 0, z: 0 })).toBe(2);
    owners.corpse(7, { x: 510, y: 0, z: 0 });
    expect(owners.of(7, { x: 900, y: 0, z: 0 })).toBe(2);
    // a teleporting player is not a corpse
    owners.corpse(1, { x: 500, y: 0, z: 0 });
    expect(owners.of(1, { x: 500, y: 0, z: 0 })).toBe(0);
  });
});
