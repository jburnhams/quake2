// A run in the arena: the real game (LocalHost, the same game /play runs and the lockstep oracle
// checks against id's game DLL) on a level made from numbers (bsp-tools' buildArena), with the
// lab's monsters spawned into it as a level's entity lump would spawn them, and a player whose
// usercmds a small script writes (stand, fight back, or run circles while fighting). Nothing is
// mocked: sight, hearing, pain, dodging and infighting are the game's own code, with the senses
// and the cvars the lab changes set on the game before anything spawns.
//
// The run is a pure function of its setup (the game's random numbers start from the same seed
// every time), so a link replays the same fight. It is recorded frame by frame as it is played
// (40 frames a second), which is what lets the seek bar go back: a frame already run is read from
// the record, and a later one runs the game on to it.
import type { SceneEntitySource } from '@quake2ts/engine';
import {
  AIFlags,
  DeadFlag,
  EntityFlags,
  ID_AI_SENSES,
  ServerFlags,
  Solid,
  aiVisible,
  type AiSenses,
  type Entity,
} from '@quake2ts/game';
import { LocalHost, type LocalEffectEvent } from '@quake2ts/server';
import type { Vec } from '../orbit';
import { parseMonsterSkills } from '@quake2ts/game';
import { kindById, monsterNames, type PlayerSetup, type RosterMonster } from './roster';

/** A run is a minute long. */
export const RUN_SECONDS = 60;
export const FRAME_SECONDS = 0.025;
const FRAMES = Math.round(RUN_SECONDS / FRAME_SECONDS);

export const ARENA_MAP = 'arena';

/** The game settings the lab changes, each id's by default. */
export interface ArenaTuning {
  /** skill: 0 easy, 1 medium, 2 hard, 3 nightmare. */
  readonly skill: number;
  readonly senses: Readonly<AiSenses>;
  /** ai_movement_disabled */
  readonly movementDisabled: boolean;
  /** The port's smarter monsters (not id's). */
  readonly smart?: boolean;
  /** Monster skills (GameCreateOptions.monsterSkills); implies smart. */
  readonly skills?: string;
  /** ai_damage_scale: damage to monsters times this. */
  readonly damageScale: number;
}

export const ID_TUNING: ArenaTuning = { skill: 1, senses: ID_AI_SENSES, movementDisabled: false, damageScale: 1 };

export interface ArenaSetup {
  readonly roster: readonly RosterMonster[];
  readonly player: PlayerSetup;
  readonly tuning: ArenaTuning;
}

/** Who a monster is after. */
export type Target = { readonly kind: 'player' } | { readonly kind: 'monster'; readonly slot: number } | { readonly kind: 'noise'; readonly at: Vec };

/** One monster at one frame, as the lab shows it. */
export interface MonsterView {
  /** Its place in the roster. */
  readonly slot: number;
  readonly name: string;
  readonly kind: string;
  /** False before its `at` time, or when its kind would not spawn. */
  readonly present: boolean;
  /** Its edict number, while present. */
  readonly index: number;
  readonly origin: Vec;
  readonly angles: Vec;
  /** Where it sees from: origin plus viewheight. */
  readonly eye: Vec;
  readonly mins: Vec;
  readonly maxs: Vec;
  readonly health: number;
  readonly maxHealth: number;
  readonly dead: boolean;
  readonly enemy: Target | null;
  /** It can see its enemy this frame (the game's own visible test). */
  readonly sees: boolean;
  /** Where it last saw its enemy, while it has one. */
  readonly lastSighting?: Vec;
  readonly ambush: boolean;
  /** What it is doing, in a few words. */
  readonly state: string;
}

export interface PlayerView {
  readonly present: boolean;
  readonly index: number;
  readonly origin: Vec;
  readonly eye: Vec;
  /** The way they look. */
  readonly angles: Vec;
  readonly mins: Vec;
  readonly maxs: Vec;
  readonly health: number;
  readonly dead: boolean;
}

/** Something that happened, for the log. */
export interface ArenaEvent {
  readonly time: number;
  /** A roster slot, or the player. */
  readonly who: number | 'player';
  readonly text: string;
}

/** A model's animation frame and when it last changed, so a renderer can blend between frames. */
export interface EntityView extends SceneEntitySource {
  readonly index: number;
  /** The frame it showed before `frame`, and the game time it changed. */
  readonly previousFrame: number;
  readonly frameChanged: number;
}

export interface ArenaFrame {
  readonly time: number;
  readonly entities: readonly EntityView[];
  readonly monsters: readonly MonsterView[];
  readonly player: PlayerView;
  /** Muzzle flashes and impacts the game sent this frame. */
  readonly effects: readonly LocalEffectEvent[];
}

const ZERO = { x: 0, y: 0, z: 0 };
const copy = (v: Vec): Vec => ({ x: v.x, y: v.y, z: v.z });
const RAD = Math.PI / 180;

/** The spawn keys for one roster monster, as a level's entity lump would give them. */
export function spawnKeys(m: RosterMonster): Record<string, string> {
  const kind = kindById(m.kind);
  const keys: Record<string, string> = {
    classname: kind?.classname ?? m.kind,
    origin: `${m.x} ${m.y} ${kind?.id === 'flyer' ? 96 : 24}`,
    angle: String(m.yaw),
  };
  if (m.health !== 1) keys.health_multiplier = String(m.health);
  if (m.scale !== 1) keys.scale = String(m.scale);
  if (m.ambush) keys.spawnflags = '1';
  return keys;
}

/** The arena's entity lump with the player's start: worldspawn and the lights come from the map. */
export function playerStart(player: PlayerSetup): string {
  return `{\n"classname" "info_player_start"\n"origin" "${player.x} ${player.y} 24"\n"angle" "90"\n}\n`;
}

export class ArenaRun {
  readonly frames: ArenaFrame[] = [];
  readonly events: ArenaEvent[] = [];
  readonly names: readonly string[];
  private readonly host: LocalHost;
  private readonly slots: (Entity | null)[];
  private readonly spawned: boolean[];
  /** Per edict: the frame it shows, the one before, and when it changed. */
  private readonly animation = new Map<number, { frame: number; previous: number; changed: number }>();
  private last: (MonsterView | undefined)[] = [];
  private lastPlayerHealth = 100;
  private playerDead = false;

  constructor(
    bsp: Uint8Array,
    readonly setup: ArenaSetup,
  ) {
    this.names = monsterNames(setup.roster);
    const { tuning } = setup;
    this.host = new LocalHost({
      readFile: (path) => (path === `maps/${ARENA_MAP}.bsp` ? bsp : undefined),
      skill: tuning.skill,
      // The map's own lump has worldspawn and the lights; the player's start is the lab's.
      entityString: (raw) => raw + playerStart(setup.player),
      beforeSpawn: (game) => {
        game.entities.aiSenses = { ...tuning.senses };
        game.entities.aiMovementDisabled = tuning.movementDisabled;
        game.entities.monsterSkills = tuning.skills ? parseMonsterSkills(tuning.skills) : null;
        game.entities.smartMonsters = (tuning.smart ?? false) || !!tuning.skills;
        game.entities.aiDamageScale = tuning.damageScale;
      },
    });
    this.host.loadMap(ARENA_MAP);
    this.slots = setup.roster.map(() => null);
    this.spawned = setup.roster.map(() => false);
    this.preparePlayer();
    this.spawnDue(0);
    this.record([]);
  }

  /** The game's model names by index, as CS_MODELS holds them. */
  modelName = (index: number): string | undefined => this.host.modelName(index);

  /** The frame at a time, running the game on to it if it has not got there yet. */
  at(time: number): ArenaFrame {
    const n = Math.max(0, Math.min(FRAMES, Math.round(time / FRAME_SECONDS)));
    while (this.frames.length <= n) this.step();
    return this.frames[n]!;
  }

  /** The events up to a time, oldest first. */
  eventsUntil(time: number): ArenaEvent[] {
    this.at(time);
    return this.events.filter((e) => e.time <= time + 1e-9);
  }

  private get player(): Entity | undefined {
    return this.host.player;
  }

  private preparePlayer(): void {
    const p = this.player;
    if (!p) return;
    if (this.setup.player.god) p.flags |= EntityFlags.GodMode;
    if (this.setup.player.mode === 'none') {
      // Not in the arena: no monster can target them, nothing touches them and nothing draws them.
      p.flags |= EntityFlags.NoTarget | EntityFlags.GodMode;
      p.svflags |= ServerFlags.NoClient;
      p.solid = Solid.Not;
      this.host.map.world.unlink(p);
    }
  }

  /**
   * Lets go of each roster monster whose edict is gone: freed when it gibbed, or turned into
   * something else. A freed edict is handed out again (at once in a level's first two seconds), and
   * without this the next arrival, or a gib, would be taken for the monster that was there.
   */
  private retire(): void {
    this.slots.forEach((e, slot) => {
      const classname = kindById(this.setup.roster[slot]!.kind)?.classname;
      if (e && (!e.inUse || e.classname !== classname || !(e.svflags & (ServerFlags.Monster | ServerFlags.DeadMonster)))) this.slots[slot] = null;
    });
  }

  private spawnDue(time: number): void {
    this.retire();
    this.setup.roster.forEach((m, slot) => {
      if (this.spawned[slot] || m.at > time + 1e-9) return;
      this.spawned[slot] = true;
      this.slots[slot] = this.host.spawn(spawnKeys(m));
    });
  }

  private step(): void {
    const time = this.frames.length * FRAME_SECONDS;
    if (this.frames.length > FRAMES) return;
    this.spawnDue(time);
    this.host.frame(this.command());
    if (this.setup.player.mode === 'none' && this.player) this.player.solid = Solid.Not;
    this.record(this.host.takeEffects());
  }

  /** The player's usercmd for this frame, from the script. */
  private command() {
    const p = this.player;
    const mode = this.setup.player.mode;
    if (!p || mode === 'none' || mode === 'stand' || p.health <= 0) return undefined;
    const target = this.nearestVisibleMonster(p);
    if (!target) return { angles: this.host.look(0, p.client?.v_angle?.y ?? 90) };
    const eye = { x: p.origin.x, y: p.origin.y, z: p.origin.z + p.viewheight };
    const aim = { x: target.origin.x, y: target.origin.y, z: target.origin.z + (target.mins.z + target.maxs.z) / 2 };
    const dx = aim.x - eye.x;
    const dy = aim.y - eye.y;
    const dz = aim.z - eye.z;
    const yaw = Math.atan2(dy, dx) / RAD;
    const pitch = -Math.atan2(dz, Math.hypot(dx, dy)) / RAD;
    const distance = Math.hypot(dx, dy);
    const cmd = { angles: this.host.look(pitch, yaw), buttons: 1 };
    if (mode !== 'circle') return cmd;
    // Run sideways round the target, closing in or backing off to stay about 320 units away.
    return { ...cmd, sidemove: 400, forwardmove: distance > 380 ? 200 : distance < 260 ? -200 : 0 };
  }

  private nearestVisibleMonster(p: Entity): Entity | undefined {
    let best: Entity | undefined;
    let bestDistance = Infinity;
    const sys = this.host.map.game.entities;
    for (const m of this.slots) {
      if (!m || !m.inUse || !(m.svflags & ServerFlags.Monster) || m.health <= 0 || m.deadflag !== DeadFlag.Alive) continue;
      const d = Math.hypot(m.origin.x - p.origin.x, m.origin.y - p.origin.y, m.origin.z - p.origin.z);
      if (d < bestDistance && aiVisible(p, m, sys)) {
        best = m;
        bestDistance = d;
      }
    }
    return best;
  }

  private target(e: Entity | null | undefined): Target | null {
    if (!e || !e.inUse) return null;
    if (e === this.player) return { kind: 'player' };
    const slot = this.slots.indexOf(e);
    if (slot >= 0) return { kind: 'monster', slot };
    if (e.classname === 'player_noise') return { kind: 'noise', at: copy(e.origin) };
    return null;
  }

  private record(effects: LocalEffectEvent[]): void {
    const time = Math.round(this.frames.length * FRAME_SECONDS * 1000) / 1000;
    const game = this.host.map.game;
    const sys = game.entities;
    const entities: EntityView[] = [];
    game.entities.forEachEntity((e) => {
      if (!e.inUse || !e.modelindex || e.svflags & ServerFlags.NoClient) return;
      const frame = e.frame ?? 0;
      let anim = this.animation.get(e.index);
      if (!anim || anim.frame !== frame) {
        anim = { frame, previous: anim?.frame ?? frame, changed: time };
        this.animation.set(e.index, anim);
      }
      entities.push({
        index: e.index,
        modelindex: e.modelindex,
        origin: copy(e.origin),
        angles: copy(e.angles),
        frame,
        previousFrame: anim.previous,
        frameChanged: anim.changed,
        skin: e.skin,
        effects: e.effects,
        scale: e.scale,
        svflags: e.svflags,
      });
    });

    this.retire();
    const monsters = this.setup.roster.map((m, slot): MonsterView => {
      const e = this.slots[slot];
      const name = this.names[slot]!;
      // A monster that gibs is freed, or turned into its head: either way, it is gone.
      const present = !!e && e.inUse && !!(e.svflags & ServerFlags.Monster || e.svflags & ServerFlags.DeadMonster);
      if (!e || !present) {
        const before = this.last[slot];
        return {
          slot, name, kind: m.kind, present: false, index: -1,
          origin: before?.origin ?? { x: m.x, y: m.y, z: 0 }, angles: before?.angles ?? { x: 0, y: m.yaw, z: 0 },
          eye: before?.eye ?? { x: m.x, y: m.y, z: 0 }, mins: ZERO, maxs: ZERO,
          health: before ? Math.min(0, before.health) : 0, maxHealth: before?.maxHealth ?? 0,
          dead: this.spawned[slot] ?? false, enemy: null, sees: false, ambush: m.ambush,
          state: this.spawned[slot] ? (before ? 'Gibbed' : 'Would not spawn') : `Arrives at ${m.at} s`,
        };
      }
      const mi = e.monsterinfo;
      const dead = e.deadflag !== DeadFlag.Alive || e.health <= 0;
      const enemy = dead ? null : this.target(e.enemy);
      const sees = !!enemy && enemy.kind !== 'noise' && !!e.enemy && aiVisible(e, e.enemy, sys);
      const ambushing = m.ambush && !enemy && !mi.trail_time;
      const state = dead
        ? 'Dead'
        : !enemy
          ? ambushing ? 'Waiting in ambush' : mi.aiflags & AIFlags.StandGround ? 'Standing guard' : 'Idle'
          : mi.aiflags & AIFlags.Ducked
            ? 'Ducking'
            : mi.aiflags & AIFlags.SoundTarget || enemy.kind === 'noise'
              ? 'Going to a noise'
              : !sees
                ? mi.aiflags & AIFlags.LostSight ? 'Hunting where it last saw them' : 'Chasing'
                : `Fighting ${enemy.kind === 'player' ? 'the player' : this.names[enemy.slot]}`;
      return {
        slot, name, kind: m.kind, present: true, index: e.index,
        origin: copy(e.origin), angles: copy(e.angles),
        eye: { x: e.origin.x, y: e.origin.y, z: e.origin.z + e.viewheight },
        mins: copy(e.mins), maxs: copy(e.maxs),
        health: e.health, maxHealth: e.max_health, dead, enemy, sees,
        lastSighting: enemy && mi.last_sighting ? copy(mi.last_sighting) : undefined,
        ambush: m.ambush, state,
      };
    });

    const p = this.player;
    const present = !!p && this.setup.player.mode !== 'none';
    const player: PlayerView = p
      ? {
          present, index: p.index,
          origin: copy(p.origin),
          eye: { x: p.origin.x, y: p.origin.y, z: p.origin.z + p.viewheight },
          angles: copy(p.client?.v_angle ?? p.angles),
          mins: copy(p.mins), maxs: copy(p.maxs),
          health: p.health, dead: p.health <= 0,
        }
      : { present: false, index: -1, origin: ZERO, eye: ZERO, angles: ZERO, mins: ZERO, maxs: ZERO, health: 0, dead: false };

    this.noteEvents(time, monsters, player);
    this.last = monsters;
    this.frames.push({ time, entities, monsters, player, effects });
  }

  private noteEvents(time: number, monsters: readonly MonsterView[], player: PlayerView): void {
    const say = (who: number | 'player', text: string) => this.events.push({ time, who, text });
    const whom = (t: Target) => (t.kind === 'player' ? 'the player' : t.kind === 'monster' ? this.names[t.slot] : 'a noise');
    monsters.forEach((now, slot) => {
      const before = this.last[slot];
      if (now.present && !before?.present && !before) say(slot, now.dead ? 'appeared, dead' : 'appeared');
      if (!before?.present || !now.present) {
        if (before?.present && !now.present) say(slot, 'was gibbed');
        return;
      }
      if (now.health < before.health) say(slot, `took ${before.health - now.health} damage`);
      if (now.dead && !before.dead) say(slot, 'died');
      if (now.dead) return;
      const was = before.enemy;
      const is = now.enemy;
      const same = (a: Target | null, b: Target | null) =>
        a?.kind === b?.kind && (a?.kind !== 'monster' || (b?.kind === 'monster' && a.slot === b.slot));
      if (is && !same(was, is)) {
        if (is.kind === 'noise') say(slot, 'heard a noise');
        else if (now.state === 'Going to a noise') say(slot, `heard ${whom(is)}`);
        else if (is.kind === 'monster') say(slot, `turned on ${whom(is)}`);
        else say(slot, `noticed ${whom(is)}`);
      } else if (!is && was) say(slot, `gave up on ${whom(was)}`);
      if (now.state === 'Ducking' && before.state !== 'Ducking') say(slot, 'ducked');
      if (is && was && same(was, is) && before.sees && !now.sees) say(slot, `lost sight of ${whom(is)}`);
    });
    if (player.present) {
      if (player.health < this.lastPlayerHealth) say('player', `took ${this.lastPlayerHealth - player.health} damage`);
      if (player.dead && !this.playerDead) say('player', 'died');
    }
    this.lastPlayerHealth = player.health;
    this.playerDead = player.dead;
  }
}
