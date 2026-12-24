/**
 * Bots against each other under deathmatch rules, with no one playing: the local player is taken
 * out of the game and only watches (director.ts). Each bot comes back three seconds after dying,
 * at a spot away from the others.
 */
import { DeathmatchBot } from '@quake2ts/bot/dm';
import { Solid, ServerFlags, MoveType, type Entity } from '@quake2ts/game';
import { validateStartPosition, type LocalHost } from '@quake2ts/server';
import type { Vec3 } from '@quake2ts/shared';
import { armFully } from './arena';
import { connected } from './duel';

const RESPAWN_SECONDS = 3;

export type BotScore = { id: number; name: string; frags: number; alive: boolean };

export class FreeForAll {
  private readonly brains = new Map<Entity, DeathmatchBot>();
  private readonly died = new Map<Entity, number>();
  private readonly spots: readonly Vec3[];

  constructor(
    private readonly host: LocalHost,
    skills: string,
    spots: readonly Vec3[],
    private readonly arsenal = true,
    private readonly rand: () => number = Math.random,
  ) {
    this.spots = connected(host, spots);
    // the bots' beginning at the map's start killed the player
    if (host.player!.health <= 0) host.map.game.respawn(host.player!);
    this.retire(host.player!);
    // all began at the map's start, each killing the one before
    for (const bot of host.bots) this.brains.set(bot, new DeathmatchBot(host, bot, skills));
    // a later one coming in at the start kills whoever was placed on it, so go round again
    for (let round = 0; round < 3; round++) {
      for (const bot of host.bots) {
        if (round > 0 && bot.health > 0) continue;
        if (bot.health <= 0) host.map.game.respawn(bot);
        this.place(bot);
      }
    }
    for (const bot of host.bots) if (bot.client) bot.client.score = 0;
  }

  get bots(): readonly Entity[] {
    return this.host.bots;
  }

  /** A bot's usercmd for a frame. */
  command(bot: Entity, msec: number) {
    return this.brains.get(bot)!.think(this.host.bots, msec);
  }

  /** After each game frame. */
  tick(): void {
    const now = this.host.timeSeconds;
    for (const bot of this.host.bots) {
      const since = this.died.get(bot);
      if (bot.health <= 0 && since === undefined) this.died.set(bot, now);
      else if (since !== undefined && (bot.health > 0 || now - since >= RESPAWN_SECONDS)) {
        this.died.delete(bot);
        // as the fire button brings a player back: the body stays behind
        if (bot.health <= 0) this.host.map.game.entities.respawnClient?.(bot);
        this.place(bot);
      }
    }
  }

  /** Highest first. */
  scores(): BotScore[] {
    return this.host.bots
      .map((bot, i) => ({ id: i + 1, name: `Bot ${i + 1}`, frags: bot.client?.score ?? 0, alive: bot.health > 0 }))
      .sort((a, b) => b.frags - a.frags);
  }

  /** Takes a player out of the game: nothing sees, blocks or hurts them. */
  private retire(player: Entity): void {
    player.solid = Solid.Not;
    player.movetype = MoveType.Noclip;
    player.takedamage = false;
    player.svflags |= ServerFlags.NoClient;
    player.modelindex = 0;
    this.host.map.game.entities.unlink(player);
  }

  /** Puts a bot at one of the spots furthest from the living others, armed. */
  private place(bot: Entity): void {
    if (this.arsenal && bot.client) armFully(bot.client.inventory);
    const others = this.host.bots.filter((b) => b !== bot && b.health > 0);
    const room = (p: Vec3) => Math.min(Infinity, ...others.map((o) => Math.hypot(p.x - o.origin.x, p.y - o.origin.y, p.z - o.origin.z)));
    const fits = this.spots.map((spot) => validateStartPosition(this.host.map.world, spot, bot)).filter((spot) => spot !== null);
    fits.sort((a, b) => room(b) - room(a));
    const spot = fits[Math.floor(this.rand() * Math.ceil(fits.length / 4))];
    if (!spot) return;
    bot.origin = { x: spot.x, y: spot.y, z: spot.z + 1 };
    bot.old_origin = { ...bot.origin };
    bot.velocity = { x: 0, y: 0, z: 0 };
    this.host.map.world.link(bot);
    this.host.map.game.entities.linkentity(bot);
  }
}
