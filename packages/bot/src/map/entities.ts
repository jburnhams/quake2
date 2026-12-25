/** The entity lump as the 3.21 single player game would spawn it: positions, brush models and spawn filtering. */
import type { BspMap } from '@quake2ts/formats/bsp';

export type Point = readonly [number, number, number];
export type Skill = 0 | 1 | 2 | 3;

export interface MapEntity {
  /** index in the entity lump */
  readonly id: number;
  readonly classname: string;
  readonly props: Readonly<Record<string, string>>;
  readonly spawnflags: number;
  /** inline brush model number for "*N", else undefined */
  readonly model?: number;
  /** the origin key, or the centre of the brush model */
  readonly position: Point;
  /** the origin key (the offset a brush model is drawn and clipped at), or zero */
  readonly offset: Point;
  /** world bounds of a brush model, or the point twice */
  readonly mins: Point;
  readonly maxs: Point;
}

const SPAWNFLAG_NOT_EASY = 0x100;
const SPAWNFLAG_NOT_MEDIUM = 0x200;
const SPAWNFLAG_NOT_HARD = 0x400;

function vector(value: string | undefined): [number, number, number] {
  const parts = (value ?? '').trim().split(/\s+/).map(Number);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

/** The entities that spawn at this skill in single player (G_SpawnEntities). */
export function readEntities(bsp: BspMap, skill: Skill = 1): MapEntity[] {
  const excluded = skill === 0 ? SPAWNFLAG_NOT_EASY : skill === 1 ? SPAWNFLAG_NOT_MEDIUM : SPAWNFLAG_NOT_HARD;
  const out: MapEntity[] = [];
  bsp.entities.entities.forEach((entity, id) => {
    const props = entity.properties;
    const spawnflags = Number(props['spawnflags'] ?? 0) | 0;
    if (entity.classname !== 'worldspawn' && spawnflags & excluded) return;
    const offset = vector(props['origin']);
    const model = props['model']?.startsWith('*') ? Number(props['model'].slice(1)) : undefined;
    let mins: Point = offset;
    let maxs: Point = offset;
    let position: Point = offset;
    const bmodel = model === undefined ? undefined : bsp.models[model];
    if (bmodel) {
      mins = [bmodel.mins[0] + offset[0], bmodel.mins[1] + offset[1], bmodel.mins[2] + offset[2]];
      maxs = [bmodel.maxs[0] + offset[0], bmodel.maxs[1] + offset[1], bmodel.maxs[2] + offset[2]];
      position = [(mins[0] + maxs[0]) / 2, (mins[1] + maxs[1]) / 2, (mins[2] + maxs[2]) / 2];
    }
    out.push({ id, classname: entity.classname ?? '', props, spawnflags, model, position, offset, mins, maxs });
  });
  return out;
}

export function isPlayableSpawn(classname: string | undefined): boolean {
  if (!classname || classname === 'info_player_intermission') return false;
  return classname.startsWith('info_player_') || classname === 'info_reinforcements_start';
}

/** The single player start, falling back to DM/coop/team starts for multiplayer-only maps. */
export function playerStart(entities: readonly MapEntity[], spawnpoint?: string): MapEntity {
  const starts = entities.filter((e) => e.classname === 'info_player_start');
  const wanted = spawnpoint?.toLowerCase();
  const found =
    starts.find((e) => e.props['targetname']?.toLowerCase() === wanted) ??
    starts.find((e) => !e.props['targetname']) ??
    starts[0] ??
    entities.find((e) => e.classname === 'info_player_deathmatch') ??
    entities.find((e) => e.classname === 'info_player_coop') ??
    entities.find((e) => isPlayableSpawn(e.classname));
  if (!found) throw new Error('map has no player start');
  return found;
}

/** Unique spawn positions across single-player, deathmatch, coop, and team start entities. */
export function allPlayerStarts(entities: readonly MapEntity[]): Point[] {
  const seen = new Set<string>();
  const out: Point[] = [];
  for (const e of entities) {
    if (!isPlayableSpawn(e.classname)) {
      continue;
    }
    const key = `${Math.round(e.position[0])},${Math.round(e.position[1])},${Math.round(e.position[2])}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e.position);
  }
  return out;
}
