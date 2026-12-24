/** The deathmatch scoreboard (p_hud.cpp): a layout sent to a client who has it up. */
import { ServerCommand } from '@quake2ts/shared';
import type { Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';

const MAX_SCOREBOARD_SIZE = 1024;

type Scoring = NonNullable<Entity['client']> & {
  showscores?: boolean;
  showhelp?: boolean;
  showinventory?: boolean;
  menutime?: number;
};

/** DeathmatchScoreboardMessage: the players by score, highest first, sent as svc_layout. */
export function sendScoreboard(to: Entity, reliable: boolean, sys: EntitySystem): void {
  const players: { n: number; ent: Entity; score: number }[] = [];
  for (let n = 0; n < sys.clientSlots; n++) {
    const ent = sys.getByIndex(n + 1);
    if (!ent?.inUse || !ent.client) continue;
    const score = ent.client.score ?? 0;
    const at = players.findIndex((p) => score > p.score);
    players.splice(at < 0 ? players.length : at, 0, { n, ent, score });
  }
  let layout = '';
  for (const [i, { n, ent, score }] of players.slice(0, 16).entries()) {
    const x = i >= 8 ? 130 : -72;
    const y = 32 * (i % 8);
    const tag = `xv ${x + 32} yv ${y} dogtag ${n} `;
    if (layout.length + tag.length > MAX_SCOREBOARD_SIZE) break;
    layout += tag;
    const minutes = Math.trunc((sys.timeSeconds - (ent.client!.entertime ?? 0)) / 60);
    const row = `client ${x} ${y} ${n} ${score} ${(ent.client as { ping?: number }).ping ?? 0} ${minutes} `;
    if (layout.length + row.length > MAX_SCOREBOARD_SIZE) break;
    layout += row;
  }
  sys.unicast(to, reliable, ServerCommand.layout, layout);
}

/** Cmd_Score_f, which is also what "help" does in deathmatch: the scoreboard up, or down again. */
export function toggleScoreboard(ent: Entity, sys: EntitySystem): void {
  const client = ent.client as Scoring | undefined;
  if (!client || !sys.deathmatch || (sys.level as { intermissiontime?: number } | undefined)?.intermissiontime) return;
  client.showinventory = false;
  client.showhelp = false;
  if (client.showscores) {
    client.showscores = false;
    return;
  }
  client.showscores = true;
  sendScoreboard(ent, true, sys);
}

/** ClientEndServerFrame: a scoreboard that is up is sent again every three seconds. */
export function refreshScoreboard(ent: Entity, sys: EntitySystem): void {
  const client = ent.client as Scoring | undefined;
  if (!sys.deathmatch || !client?.showscores || (client.menutime ?? 0) > Math.round(sys.timeSeconds * 1000)) return;
  sendScoreboard(ent, false, sys);
  client.menutime = Math.round(sys.timeSeconds * 1000) + 3000;
}
