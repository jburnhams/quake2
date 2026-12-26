// What a 3.21 server sends a client each frame (SV_BuildClientFrame): the entities that touch a
// cluster the eye's fat PVS sees. Entities outside it are not in the client's frame, so their events
// (a footstep, a landing) do not fire and their trails and lights are not drawn. Areas are not
// checked (doors closing off a room still let what is behind them through), as a later slice can.
import { boxLeafnums, type CollisionModel } from '@quake2ts/shared';

type Vec = { readonly x: number; readonly y: number; readonly z: number };

export class FramePvs {
  private readonly visible: Uint8Array | null;
  private readonly audible: Uint8Array | null;

  /** SV_FatPVS: the clusters seen from any leaf within 8 units of the eye (null: the map has no vis, so all). */
  constructor(
    private readonly model: CollisionModel,
    eye: Vec,
  ) {
    const vis = model.visibility;
    if (!vis || !vis.numClusters) {
      this.visible = null;
      this.audible = null;
      return;
    }
    const out = new Uint8Array((vis.numClusters + 7) >> 3);
    const leafs = boxLeafnums(model, { x: eye.x - 8, y: eye.y - 8, z: eye.z - 8 }, { x: eye.x + 8, y: eye.y + 8, z: eye.z + 8 });
    for (const l of leafs) {
      const c = model.leaves[l]?.cluster ?? -1;
      if (c < 0) continue;
      const pvs = vis.clusters[c]!.pvs;
      for (let i = 0; i < out.length; i++) out[i]! |= pvs[i] ?? 0;
    }
    this.visible = out;

    let eyeCluster = -1;
    for (const l of boxLeafnums(model, eye, eye)) {
      const c = model.leaves[l]?.cluster ?? -1;
      if (c >= 0) {
        eyeCluster = c;
        break;
      }
    }
    this.audible = eyeCluster >= 0 ? vis.clusters[eyeCluster]!.phs : null;
  }

  /** Whether an entity's box touches a cluster the eye sees (SV_LinkEdict's clusters, then SV_BuildClientFrame's test). */
  touches(ent: { readonly absmin: Vec; readonly absmax: Vec }): boolean {
    const visible = this.visible;
    if (!visible) return true;
    for (const l of boxLeafnums(this.model, ent.absmin, ent.absmax)) {
      const c = this.model.leaves[l]?.cluster ?? -1;
      if (c >= 0 && visible[c >> 3]! & (1 << (c & 7))) return true;
    }
    return false;
  }

  /** Whether an RF_BEAM's first cluster is in the eye's PHS (sv_ents.c:600-604). */
  touchesPhs(ent: { readonly absmin: Vec; readonly absmax: Vec }): boolean {
    const audible = this.audible;
    if (!audible) return !this.model.visibility?.numClusters;
    for (const l of boxLeafnums(this.model, ent.absmin, ent.absmax)) {
      const c = this.model.leaves[l]?.cluster ?? -1;
      if (c >= 0) return Boolean(audible[c >> 3]! & (1 << (c & 7)));
    }
    return false;
  }
}
