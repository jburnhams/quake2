import { SP_monster_tank } from './tank.js';
import type { SpawnRegistry } from '../spawn.js';
import { saveables } from '../../save/saveable.js';

/** monster_tank_commander is SP_monster_tank, which gives it its skin and health by its classname. */
export const SP_monster_tank_commander = SP_monster_tank;

export function registerTankCommanderSpawns(registry: SpawnRegistry): void {
  registry.register('monster_tank_commander', SP_monster_tank_commander);
}

saveables('entities/monsters/tankCommander', { SP_monster_tank_commander });
