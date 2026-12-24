/**
 * The random numbers of id's 3.21 game: g_local.h's `random()` and `crandom()` over the C library's
 * rand(), which the game never seeds (so it is glibc's generator at its default seed 1: the
 * additive feedback generator of random_r, TYPE_3, degree 31, separation 3). The oracle's 3.21 game
 * draws from it, so the same sequence is what keeps a spread, a grenade's toss or a rocket's damage
 * the same in both games.
 */
import { RandomGenerator, type RandomGeneratorState } from '@quake2ts/shared';

const f = Math.fround;

export class Glibc321Random extends RandomGenerator {
  private head = 0;
  private ring = new Uint32Array(34);

  constructor() {
    super();
    this.reset();
  }

  /** srand(1): glibc's initial state, 310 discarded outputs. */
  private reset(): void {
    const r = new Int32Array(34);
    r[0] = 1;
    for (let i = 1; i < 31; i++) {
      const prev = r[i - 1]!;
      const hi = Math.trunc(prev / 127773);
      const lo = prev % 127773;
      let word = 16807 * lo - 2836 * hi;
      if (word < 0) word += 2147483647;
      r[i] = word;
    }
    for (let i = 31; i < 34; i++) r[i] = r[i - 31]!;
    const ring = new Uint32Array(34);
    for (let i = 0; i < 34; i++) ring[i] = r[i]! >>> 0;
    this.ring = ring;
    this.head = 0;
    for (let i = 34; i < 344; i++) this.advance();
  }

  /** The next word of the sequence, r[i] = r[i - 31] + r[i - 3], kept in a ring of 34. */
  private advance(): number {
    const ring = this.ring;
    const i = this.head;
    // ring[i] is r[n - 34]; r[n - 31] is ring[(i + 3) % 34], r[n - 3] is ring[(i + 31) % 34]
    const v = (ring[(i + 3) % 34]! + ring[(i + 31) % 34]!) >>> 0;
    ring[i] = v;
    this.head = (i + 1) % 34;
    return v;
  }

  /** For a save: rand()'s place in its sequence (id's save keeps none, but a replay of it needs it). */
  override getState(): RandomGeneratorState & { glibc: { head: number; ring: number[] } } {
    return { ...super.getState(), glibc: { head: this.head, ring: [...this.ring] } };
  }

  override setState(state: RandomGeneratorState & { glibc?: { head: number; ring: readonly number[] } }): void {
    super.setState(state);
    if (!state.glibc) return;
    this.head = state.glibc.head;
    this.ring = Uint32Array.from(state.glibc.ring);
  }

  /** rand(): 31 bits. */
  rand(): number {
    return this.advance() >>> 1;
  }

  /** The C game never calls srand: a seed from the host changes nothing. */
  override seed(_seed: number): void {
    this.reset();
  }

  /** random(): (rand() & 0x7fff) / (float) 0x7fff */
  override frandom(): number {
    return f((this.rand() & 0x7fff) / 32767);
  }

  /** frandom(min, max) using 3.21 random(): min + random() * (max - min) */
  override frandomRange(minInclusive: number, maxExclusive: number): number {
    const a = f(minInclusive);
    return f(f(this.frandom() * f(f(maxExclusive) - a)) + a);
  }

  /** frandom(max) using 3.21 random(): random() * max */
  override frandomMax(maxExclusive: number): number {
    return f(this.frandom() * f(maxExclusive));
  }

  /** crandom(): 2.0 * (random() - 0.5), a double. */
  override crandom(): number {
    return 2.0 * (this.frandom() - 0.5);
  }

  /** crandom_open() using 3.21 crandom(). */
  override crandomOpen(): number {
    return this.crandom();
  }

  /** Raw 31-bit rand() output. */
  override irandomUint32(): number {
    return this.rand();
  }

  /** rand() % n, as the game's `rand() % 5` and `rand() & 15` (n a power of two) have it. */
  override irandom(maxExclusive: number): number {
    if (maxExclusive <= 0) return 0;
    return this.rand() % maxExclusive;
  }

  /** min + rand() % (max - min), matching 3.21's `firstframe + (rand() % (lastframe - firstframe + 1))`. */
  override irandomRange(minInclusive: number, maxExclusive: number): number {
    const span = maxExclusive - minInclusive;
    if (span <= 0) return minInclusive;
    return minInclusive + (this.rand() % span);
  }

  /** random_time(min, max) in ms using 3.21 random(). */
  override randomTimeRange(minMs: number, maxMs: number): number {
    if (maxMs <= minMs) return minMs;
    return minMs + Math.trunc(this.frandom() * (maxMs - minMs));
  }
}
