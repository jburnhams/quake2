/**
 * You against one bot, under deathmatch rules: each of you comes back three seconds after dying, at
 * a spot away from the other. The bot itself is packages/bot's.
 */
import { DeathmatchBot } from '@quake2ts/bot/dm';
import type { Entity } from '@quake2ts/game';
import { applyStartPose, validateStartPosition, type LocalHost, type StartPose } from '@quake2ts/server';
import type { Vec3 } from '@quake2ts/shared';
import { armFully, type ArenaScore } from './arena';
import { Ambience, Clock, cry, MELEE, strike, styleOf } from './melee';

const RESPAWN_SECONDS = 3;

/**
 * The spots in the level's largest part that a player can go about and come back through, so
 * neither begins somewhere the other cannot get to. All of them, without a movement map.
 */
export function connected(host: LocalHost, spots: readonly Vec3[]): readonly Vec3[] {
  const graph = host.map.game.entities.navGraph;
  if (!graph) return spots;
  const nodes = spots.map((spot) => graph.nearest(spot));
  let best: Vec3[] = [];
  const tried = new Set<number>();
  for (const node of nodes) {
    if (node === undefined || tried.has(node)) continue;
    const part = graph.roundTrip(node, { up: 40, down: 192 });
    for (const other of part) tried.add(other);
    const within = spots.filter((_, i) => nodes[i] !== undefined && part.has(nodes[i]!));
    if (within.length > best.length) best = within;
    if (best.length * 2 > spots.length) break;
  }
  return best.length > 1 ? best : spots;
}

export class Duel {
  /** `kills` are yours, `deaths` your own, and `alive` whether the bot is. */
  readonly score: ArenaScore = { kills: 0, deaths: 0, alive: 1 };
  private readonly bot: DeathmatchBot;
  private readonly died = new Map<Entity, number>();
  private readonly spots: readonly Vec3[];
  private readonly clock = new Clock();
  private readonly ambience = new Ambience();
  private health = 100;

  constructor(
    private readonly host: LocalHost,
    skills: string,
    spots: readonly Vec3[],
    /** Every weapon for both, or the blaster and what the level holds. */
    private readonly arsenal = false,
    private readonly rand: () => number = Math.random,
    /** Where the player begins and comes back, when they chose it. */
    private readonly chosen: StartPose | null = null,
    /** What the bot is drawn as: some bodies fight without guns. */
    private readonly body = '',
  ) {
    const entity = host.bots[0]!;
    this.spots = connected(host, spots);
    this.bot = new DeathmatchBot(host, entity, skills, styleOf(body));
    // both begin at the map's start, where the second kills the first
    this.place(entity);
    if (host.player!.health <= 0) host.map.game.respawn(host.player!);
    this.place(host.player!);
    // the bot goes again, now it is known where the player is
    if (chosen) this.place(entity);
  }

  /** The bot's usercmd for a frame. */
  command(msec: number) {
    return this.bot.think(this.host.player!, msec);
  }

  /** After each game frame. */
  tick(): void {
    const now = this.host.timeSeconds;
    const bot = this.bot.entity;
    if (MELEE[this.body] && this.bot.wantsStrike) strike(this.host, bot, this.host.player!, this.body, this.clock);
    if (bot.health < this.health && this.health > 0) cry(this.host, bot, this.body, bot.health > 0 ? 'pain' : 'death');
    this.health = bot.health;
    this.ambience.hear(this.host, bot, this.body);
    for (const who of [this.host.player!, this.bot.entity]) {
      const since = this.died.get(who);
      if (who.health <= 0 && since === undefined) {
        this.died.set(who, now);
        if (who === this.bot.entity) this.score.kills++;
        else this.score.deaths++;
      } else if (since !== undefined && (who.health > 0 || now - since >= RESPAWN_SECONDS)) {
        this.died.delete(who);
        if (who.health <= 0) this.host.map.game.respawn(who);
        this.place(who);
      }
    }
    this.score.alive = this.bot.entity.health > 0 ? 1 : 0;
  }

  /** Puts a player at one of the further spots from the other, armed. */
  private place(who: Entity): void {
    if (this.arsenal && who.client) armFully(who.client.inventory);
    if (this.chosen && who === this.host.player) return applyStartPose(this.host, this.chosen);
    const other = who === this.bot.entity ? this.host.player! : this.bot.entity;
    const fits = this.spots.map((spot) => validateStartPosition(this.host.map.world, spot, who)).filter((spot) => spot !== null);
    fits.sort((a, b) => Math.hypot(b.x - other.origin.x, b.y - other.origin.y) - Math.hypot(a.x - other.origin.x, a.y - other.origin.y));
    const spot = fits[Math.floor(this.rand() * Math.ceil(fits.length / 2))];
    if (!spot) return;
    who.origin = { x: spot.x, y: spot.y, z: spot.z + 1 };
    who.old_origin = { ...who.origin };
    who.velocity = { x: 0, y: 0, z: 0 };
    this.host.map.world.link(who);
    this.host.map.game.entities.linkentity(who);
  }
}
