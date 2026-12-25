// Which animal each player is drawn as: by client number, which is dense and stays with a player,
// and a corpse (a body queue entity, any slot after the clients) as whoever left it.
type Point = { readonly x: number; readonly y: number; readonly z: number };

export class BodyOwners {
  private readonly at = new Map<number, Point>();
  private readonly corpses = new Map<number, number>();

  constructor(private readonly clients: () => number) {}

  /** The client number (from 0) of the player or corpse in entity slot `index`. */
  of(index: number, origin: Point): number {
    if (index > this.clients()) return this.corpses.get(index) ?? 0;
    this.at.set(index - 1, { x: origin.x, y: origin.y, z: origin.z });
    return index - 1;
  }

  /** A corpse was just laid at `origin`: it is the player last seen nearest there. */
  corpse(index: number, origin: Point): void {
    if (index <= this.clients()) return;
    let best: number | undefined;
    let nearest = Infinity;
    for (const [client, p] of this.at) {
      const d = Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z);
      if (d < nearest) [best, nearest] = [client, d];
    }
    if (best !== undefined) this.corpses.set(index, best);
  }

  clear(): void {
    this.at.clear();
    this.corpses.clear();
  }
}
