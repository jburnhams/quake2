/**
 * A level's movement map for the smarter monsters: places to stand, and the steps between them
 * that walking, dropping or jumping can make. It is worked out beforehand (packages/bot proves
 * each step with the player's own movement) and handed to the game by its host. Each monster
 * searches only the steps it can make.
 */
import type { Vec3 } from '@quake2ts/shared';

/** The map as stored: node positions (x, y, z each) and edges (from, to, kind each), both flat. */
export interface NavData {
  readonly nodes: readonly number[];
  readonly edges: readonly number[];
}

export const NAV_WALK = 0;
export const NAV_DROP = 1;
export const NAV_JUMP = 2;

const Q2NV_MAGIC = 0x564e3251; // 'Q2NV' little-endian
const Q2NV_VERSION = 1;
const Q2NV_FLAG_DEFLATE_RAW = 1;
const Q2NV_HEADER_BYTES = 8;

function encodeNavPayload(data: NavData): Uint8Array {
  const nodeCount = Math.floor(data.nodes.length / 3);
  const edgeCount = Math.floor(data.edges.length / 3);
  if (nodeCount > 0xffff) {
    throw new RangeError(`NavData has ${nodeCount} nodes, exceeding uint16 limit (65535)`);
  }
  const size = 8 + nodeCount * 6 + edgeCount * 5;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, nodeCount, true);
  view.setUint32(4, edgeCount, true);

  let off = 8;
  // Columnar layout groups x, y, z, from, to, and kind separately for strong deflate ratios.
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < nodeCount; i++) {
      const v = Math.round(data.nodes[i * 3 + axis]!);
      if (v < -32768 || v > 32767) {
        throw new RangeError(`NavData coordinate ${v} out of int16 range`);
      }
      view.setInt16(off, v, true);
      off += 2;
    }
  }
  for (let i = 0; i < edgeCount; i++) {
    const from = data.edges[i * 3]!;
    if (from < 0 || from >= nodeCount) throw new RangeError(`NavData edge 'from' out of range: ${from}`);
    view.setUint16(off, from, true);
    off += 2;
  }
  for (let i = 0; i < edgeCount; i++) {
    const to = data.edges[i * 3 + 1]!;
    if (to < 0 || to >= nodeCount) throw new RangeError(`NavData edge 'to' out of range: ${to}`);
    view.setUint16(off, to, true);
    off += 2;
  }
  for (let i = 0; i < edgeCount; i++) {
    out[off++] = data.edges[i * 3 + 2]! & 0xff;
  }
  return out;
}

/** Encodes {@link NavData} into an uncompressed `.q2nav` columnar binary buffer (`Q2NV` v1). */
export function encodeNavBinary(data: NavData): Uint8Array {
  return packNavBinary(data);
}

/**
 * Encodes {@link NavData} into a `.q2nav` binary buffer (`Q2NV` v1). When `deflate` is supplied
 * (e.g. `zlib.deflateRawSync` in Node scripts) and shrinks the payload, wraps it with flag bit 0.
 */
export function packNavBinary(data: NavData, deflate?: (raw: Uint8Array) => Uint8Array): Uint8Array {
  const rawPayload = encodeNavPayload(data);
  const compressed = deflate ? deflate(rawPayload) : null;
  const useDeflate = compressed !== null && compressed.byteLength < rawPayload.byteLength;
  const body = useDeflate ? compressed : rawPayload;
  const out = new Uint8Array(Q2NV_HEADER_BYTES + body.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, Q2NV_MAGIC, true);
  out[4] = Q2NV_VERSION;
  out[5] = useDeflate ? Q2NV_FLAG_DEFLATE_RAW : 0;
  view.setUint16(6, 0, true);
  out.set(body, Q2NV_HEADER_BYTES);
  return out;
}

/** Decodes a `.q2nav` binary buffer (`Q2NV` v1, stored or `deflate-raw`) back into {@link NavData}. */
export async function decodeNavBinary(bytes: Uint8Array): Promise<NavData> {
  if (bytes.byteLength < Q2NV_HEADER_BYTES) {
    throw new Error('Invalid .q2nav file: truncated header');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== Q2NV_MAGIC) {
    throw new Error('Invalid .q2nav file: bad magic header');
  }
  const version = bytes[4]!;
  if (version !== Q2NV_VERSION) {
    throw new Error(`Unsupported .q2nav version: ${version}`);
  }
  const flags = bytes[5]!;
  if ((flags & ~Q2NV_FLAG_DEFLATE_RAW) !== 0) {
    throw new Error(`Unsupported .q2nav flags: 0x${flags.toString(16)}`);
  }
  const reserved = view.getUint16(6, true);
  if (reserved !== 0) {
    throw new Error(`Invalid .q2nav file: non-zero reserved header bytes (${reserved})`);
  }
  let payload = bytes.subarray(Q2NV_HEADER_BYTES);
  if ((flags & Q2NV_FLAG_DEFLATE_RAW) !== 0) {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    });
    const inflated = source.pipeThrough(
      new DecompressionStream('deflate-raw') as TransformStream<Uint8Array, Uint8Array>,
    );
    payload = new Uint8Array(await new Response(inflated).arrayBuffer());
  }
  if (payload.byteLength < 8) {
    throw new Error('Invalid .q2nav file: truncated payload');
  }
  const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const nodeCount = pv.getUint32(0, true);
  const edgeCount = pv.getUint32(4, true);
  const expected = 8 + nodeCount * 6 + edgeCount * 5;
  if (payload.byteLength !== expected) {
    throw new Error(`Invalid .q2nav file: expected ${expected} payload bytes, got ${payload.byteLength}`);
  }

  const nodes = new Array<number>(nodeCount * 3);
  let off = 8;
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < nodeCount; i++) {
      nodes[i * 3 + axis] = pv.getInt16(off, true);
      off += 2;
    }
  }
  const edges = new Array<number>(edgeCount * 3);
  for (let i = 0; i < edgeCount; i++) {
    edges[i * 3] = pv.getUint16(off, true);
    off += 2;
  }
  for (let i = 0; i < edgeCount; i++) {
    edges[i * 3 + 1] = pv.getUint16(off, true);
    off += 2;
  }
  for (let i = 0; i < edgeCount; i++) {
    edges[i * 3 + 2] = payload[off++]!;
  }
  return { nodes, edges };
}

/** How high a monster can jump and how far it will drop, in units; 0 for not at all. */
export interface Leap {
  readonly up: number;
  readonly down: number;
}

export interface NavStep {
  readonly to: number;
  readonly at: Vec3;
  /** how the step into `at` is made */
  readonly kind: number;
}

interface Edge {
  readonly to: number;
  readonly kind: number;
  readonly cost: number;
  readonly rise: number;
}

const CELL = 64;

export class NavGraph {
  private readonly points: Vec3[] = [];
  private readonly out: Edge[][] = [];
  private readonly cells = new Map<string, number[]>();

  constructor(data: NavData) {
    for (let i = 0; i + 2 < data.nodes.length; i += 3) {
      const p = { x: data.nodes[i]!, y: data.nodes[i + 1]!, z: data.nodes[i + 2]! };
      const id = this.points.push(p) - 1;
      this.out.push([]);
      const k = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
      const cell = this.cells.get(k);
      if (cell) cell.push(id);
      else this.cells.set(k, [id]);
    }
    for (let i = 0; i + 2 < data.edges.length; i += 3) {
      const from = data.edges[i]!;
      const to = data.edges[i + 1]!;
      const kind = data.edges[i + 2]!;
      const a = this.points[from];
      const b = this.points[to];
      if (!a || !b) continue;
      // a leap costs a little more than the ground it covers, so walking is taken where it will do
      const cost = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) + (kind === NAV_WALK ? 0 : 32);
      this.out[from]!.push({ to, kind, cost, rise: b.z - a.z });
    }
  }

  point(id: number): Vec3 {
    return this.points[id]!;
  }

  /** The node nearest `p`, counting height for more (the floor above is not near); undefined off the map. */
  nearest(p: Vec3): number | undefined {
    let best: number | undefined;
    let distance = 160;
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (const id of this.cells.get(`${Math.floor(p.x / CELL) + x},${Math.floor(p.y / CELL) + y}`) ?? []) {
          const q = this.points[id]!;
          const d = Math.hypot(q.x - p.x, q.y - p.y, 3 * (q.z - p.z));
          if (d < distance) [best, distance] = [id, d];
        }
      }
    }
    return best;
  }

  /** The nodes a body with these leaps can both get to from `from` and get back from. */
  roundTrip(from: number, leap: Leap): Set<number> {
    const back: Edge[][] = this.out.map(() => []);
    this.out.forEach((edges, node) => {
      for (const e of edges) back[e.to]!.push({ ...e, to: node });
    });
    const can = (e: Edge) => e.kind === NAV_WALK || (e.rise <= leap.up && -e.rise <= leap.down && (e.kind !== NAV_JUMP || leap.up > 0));
    const flood = (edges: Edge[][]) => {
      const seen = new Set([from]);
      for (const node of seen) for (const e of edges[node]!) if (can(e)) seen.add(e.to);
      return seen;
    };
    const home = flood(back);
    return new Set([...flood(this.out)].filter((node) => home.has(node)));
  }

  /**
   * The steps from node `from` to node `goal` for a body with these leaps, or to the nearest it can
   * get; at most `limit` nodes are looked at. `avoid` holds leaps ("from>to") that failed before.
   */
  route(from: number, goal: number, leap: Leap, limit: number, avoid?: ReadonlySet<string>): NavStep[] {
    const target = this.points[goal]!;
    const estimate = (id: number) => {
      const p = this.points[id]!;
      return Math.hypot(target.x - p.x, target.y - p.y, target.z - p.z);
    };
    const cost = new Map<number, number>([[from, 0]]);
    const via = new Map<number, { from: number; kind: number }>();
    const done = new Set<number>();
    // [total, node], kept as a binary heap
    const open: [number, number][] = [[estimate(from), from]];
    const push = (entry: [number, number]) => {
      let i = open.push(entry) - 1;
      for (let up = (i - 1) >> 1; i > 0 && open[up]![0] > entry[0]; i = up, up = (i - 1) >> 1) open[i] = open[up]!;
      open[i] = entry;
    };
    const pop = (): number => {
      const top = open[0]![1];
      const last = open.pop()!;
      if (open.length) {
        let i = 0;
        for (;;) {
          let child = i * 2 + 1;
          if (child >= open.length) break;
          if (child + 1 < open.length && open[child + 1]![0] < open[child]![0]) child++;
          if (open[child]![0] >= last[0]) break;
          open[i] = open[child]!;
          i = child;
        }
        open[i] = last;
      }
      return top;
    };
    let best = from;
    while (open.length && done.size < limit) {
      const node = pop();
      if (done.has(node)) continue;
      done.add(node);
      if (estimate(node) < estimate(best)) best = node;
      if (node === goal) break;
      for (const e of this.out[node]!) {
        if (e.kind !== NAV_WALK) {
          if (e.rise > leap.up || -e.rise > leap.down || (e.kind === NAV_JUMP && !leap.up)) continue;
          if (avoid?.has(`${node}>${e.to}`)) continue;
        }
        const next = cost.get(node)! + e.cost;
        if (next >= (cost.get(e.to) ?? Infinity)) continue;
        cost.set(e.to, next);
        via.set(e.to, { from: node, kind: e.kind });
        push([next + estimate(e.to), e.to]);
      }
    }
    const steps: NavStep[] = [];
    for (let n = best; n !== from; n = via.get(n)!.from) steps.push({ to: n, at: this.points[n]!, kind: via.get(n)!.kind });
    return steps.reverse();
  }
}
