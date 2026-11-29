import type { Vec3 } from '@quake2ts/shared';
import type { BspData, BspLeaf } from '../types/bsp.js';

/**
 * Fills in what flattenTree leaves empty or wrong: each leaf's faces (qbsp's marksurfaces), and the
 * bounds of every leaf and node.
 *
 * A Quake 2 renderer finds what to draw through leaves: R_MarkLeaves picks the leaves the eye's
 * cluster can see, R_RecursiveWorldNode marks every face those leaves list, and only marked faces
 * on the nodes are drawn; it also skips a leaf or node whose box is outside the view. With no
 * faces in any leaf and every leaf box at the origin, a compiled map drew nothing at all.
 *
 * A face belongs to the leaf just in front of it. Each face is sampled on a grid (and at its
 * corners, pulled in a little) one unit off its front, and every empty leaf a sample lands in
 * lists it. Leaf bounds are the box the node planes cut out of the world box, which is exact for
 * axial planes and a little large for the others, as a renderer's culling allows.
 */
export function fillLeafFacesAndBounds(bsp: BspData): BspData {
  if (!bsp.nodes.length) return bsp;
  const leafFaces: number[][] = bsp.leafs.map(() => []);
  const bounds = bsp.leafs.map((l) => ({ mins: [...l.mins] as [number, number, number], maxs: [...l.maxs] as [number, number, number] }));

  // Leaf and node bounds: walk the tree, cutting the box by each axial plane. flattenTree's node
  // boxes were not always the space under the node, and a renderer skips a node whose box is out
  // of view, with every face under it.
  const root = bsp.nodes[0]!;
  const nodeBounds = bsp.nodes.map((n) => ({ mins: [...n.mins] as [number, number, number], maxs: [...n.maxs] as [number, number, number] }));
  const walk = (child: number, mins: number[], maxs: number[]) => {
    if (child < 0) {
      const leaf = -child - 1;
      bounds[leaf] = { mins: mins.map(Math.floor) as [number, number, number], maxs: maxs.map(Math.ceil) as [number, number, number] };
      return;
    }
    nodeBounds[child] = { mins: mins.map(Math.floor) as [number, number, number], maxs: maxs.map(Math.ceil) as [number, number, number] };
    const node = bsp.nodes[child]!;
    const plane = bsp.planes[node.planeIndex]!;
    const axis = plane.type < 3 ? plane.type : [plane.normal.x, plane.normal.y, plane.normal.z].findIndex((n) => Math.abs(n) === 1);
    const sign = axis >= 0 ? [plane.normal.x, plane.normal.y, plane.normal.z][axis]! : 0;
    const frontMins = [...mins];
    const frontMaxs = [...maxs];
    const backMins = [...mins];
    const backMaxs = [...maxs];
    if (axis >= 0) {
      const at = plane.dist * sign;
      if (sign > 0) {
        frontMins[axis] = Math.max(frontMins[axis]!, at);
        backMaxs[axis] = Math.min(backMaxs[axis]!, at);
      } else {
        frontMaxs[axis] = Math.min(frontMaxs[axis]!, at);
        backMins[axis] = Math.max(backMins[axis]!, at);
      }
    }
    walk(node.children[0], frontMins, frontMaxs);
    walk(node.children[1], backMins, backMaxs);
  };
  walk(0, [...root.mins], [...root.maxs]);

  const leafAt = (p: Vec3): number => {
    let n = 0;
    while (n >= 0) {
      const node = bsp.nodes[n]!;
      const plane = bsp.planes[node.planeIndex]!;
      const d = plane.normal.x * p.x + plane.normal.y * p.y + plane.normal.z * p.z - plane.dist;
      n = node.children[d >= 0 ? 0 : 1];
    }
    return -n - 1;
  };

  bsp.faces.forEach((face, f) => {
    const points: Vec3[] = [];
    for (let i = 0; i < face.numEdges; i++) {
      const se = bsp.surfEdges[face.firstEdge + i]!;
      const edge = bsp.edges[Math.abs(se)]!;
      points.push(bsp.vertices[se >= 0 ? edge.vertices[0] : edge.vertices[1]]!);
    }
    if (points.length < 3) return;
    const plane = bsp.planes[face.planeIndex]!;
    const s = face.side ? -1 : 1;
    const normal = { x: plane.normal.x * s, y: plane.normal.y * s, z: plane.normal.z * s };
    const centre = points.reduce((a, p) => ({ x: a.x + p.x / points.length, y: a.y + p.y / points.length, z: a.z + p.z / points.length }), { x: 0, y: 0, z: 0 });
    const samples: Vec3[] = [centre];
    // Corners pulled towards the middle, and a grid between the centre and each edge's points.
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 32));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        const edge = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
        const toEdge = Math.hypot(edge.x - centre.x, edge.y - centre.y, edge.z - centre.z);
        const rings = Math.max(1, Math.ceil(toEdge / 32));
        for (let r = 1; r <= rings; r++) {
          const u = Math.min(r / rings, 1 - Math.min(0.5, 1 / Math.max(toEdge, 1)));
          samples.push({ x: centre.x + (edge.x - centre.x) * u, y: centre.y + (edge.y - centre.y) * u, z: centre.z + (edge.z - centre.z) * u });
        }
      }
    }
    const seen = new Set<number>();
    for (const p of samples) {
      const leaf = leafAt({ x: p.x + normal.x, y: p.y + normal.y, z: p.z + normal.z });
      if (seen.has(leaf) || bsp.leafs[leaf]!.cluster < 0) continue;
      seen.add(leaf);
      leafFaces[leaf]!.push(f);
    }
  });

  const leafs: BspLeaf[] = bsp.leafs.map((l, i) => ({ ...l, mins: bounds[i]!.mins, maxs: bounds[i]!.maxs, numLeafFaces: leafFaces[i]!.length }));
  const nodes = bsp.nodes.map((n, i) => ({ ...n, mins: nodeBounds[i]!.mins, maxs: nodeBounds[i]!.maxs }));
  return { ...bsp, nodes, leafs, leafLists: { leafFaces, leafBrushes: bsp.leafLists.leafBrushes } };
}
