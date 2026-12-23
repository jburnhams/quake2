/** SP_item_foodcube (xatrix/g_xatrix_items.cpp): the health a trap leaves of what it ate. */
import { ITEMLIST, ItemId } from '../../items/itemlist.js';
import { EntityEffects, type Entity } from '../entity.js';
import type { EntitySystem } from '../system.js';
import { spawnItem } from './spawnItem.js';
import { SPAWNFLAG_ITEM_DROPPED, Touch_Item } from './touch.js';

/** HEALTH_IGNORE_MAX (g_local.h health_style_t). */
const HEALTH_IGNORE_MAX = 1;

/** The caller sets `count` (the health) and `scale` first. */
export function SP_item_foodcube(self: Entity, sys: EntitySystem): void {
  // g_no_health is not ported
  self.model = 'models/objects/trapfx/tris.md2';
  spawnItem(self, ITEMLIST[ItemId.IT_HEALTH_SMALL]!, sys, (ent, other) => Touch_Item(ent, other, sys));
  self.spawnflags |= SPAWNFLAG_ITEM_DROPPED;
  self.style = HEALTH_IGNORE_MAX;
  self.classname = 'item_foodcube';
  self.effects |= EntityEffects.Gib;

  // [Paril-KEX] pickup noise by amount
  const noise = self.count < 10 ? 's' : self.count < 25 ? 'n' : self.count < 50 ? 'l' : 'm';
  self.noise_index = sys.soundIndex(`items/${noise}_health.wav`);
}
