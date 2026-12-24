/** The dead left lying in a deathmatch or coop game (p_client.cpp): a queue of eight bodies. */
import { ATTN_NORM, EntityEvent, PmFlag, SoundChannel } from '@quake2ts/shared';
import { DamageMod } from '../combat/damageMods.js';
import { MoveType, ServerFlags, Solid, type Entity } from '../entities/entity.js';
import { ThrowGibs } from '../entities/monsters/support.js';
import { ThrowClientHead } from '../entities/player.js';
import type { EntitySystem } from '../entities/system.js';
import { bound } from '../save/saveable.js';

const bodyDie = bound('player/bodyque:body_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, _inflictor, _attacker, damage, _point, mod) => {
  // MODELINDEX_PLAYER: still a whole body
  if (self.modelindex === 255 && self.health < (self.gib_health ?? 0)) {
    sys.sound(self, SoundChannel.Body, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    ThrowGibs(self, damage, [{ count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' }], sys);
    self.origin = { ...self.origin, z: self.origin.z - 48 };
    ThrowClientHead(self, damage, sys);
  }
  if (mod === DamageMod.CRUSH) {
    self.svflags = ServerFlags.NoClient;
    self.takedamage = false;
    self.solid = Solid.Not;
    self.movetype = MoveType.Noclip;
    sys.linkentity(self);
  }
});

/** CopyToBodyQue: what is left of `ent` takes the next place in the queue. */
export function copyToBodyQue(ent: Entity, sys: EntitySystem): void {
  if (!ent.modelindex || !sys.bodyQueueSize) return;
  const level = sys.level as { body_que?: number };
  const at = level.body_que ?? 0;
  const body = sys.getByIndex(sys.clientSlots + at + 1);
  if (!body) return;
  level.body_que = (at + 1) % sys.bodyQueueSize;

  sys.unlink(ent);
  sys.unlink(body);
  body.origin = { ...ent.origin };
  body.angles = { ...ent.angles };
  body.old_origin = { ...ent.old_origin };
  body.modelindex = ent.modelindex;
  body.modelindex2 = ent.modelindex2;
  body.frame = ent.frame;
  body.skin = ent.skin & 0xff; // only the client number
  body.effects = 0;
  body.renderfx = 0;
  body.sound = ent.sound;
  body.alpha = ent.alpha;
  body.scale = ent.scale;
  body.event = EntityEvent.OtherTeleport;

  body.svflags = ent.svflags;
  body.absmin = { ...ent.absmin };
  body.absmax = { ...ent.absmax };
  body.size = { ...ent.size };
  body.solid = ent.solid;
  body.clipmask = ent.clipmask;
  body.owner = ent.owner;
  body.movetype = ent.movetype;
  body.health = ent.health;
  body.gib_health = ent.gib_health;
  body.velocity = { ...ent.velocity };
  body.avelocity = { ...ent.avelocity };
  body.groundentity = ent.groundentity;
  body.groundentity_linkcount = ent.groundentity_linkcount;
  const zero = { x: 0, y: 0, z: 0 };
  body.mins = ent.takedamage ? { ...ent.mins } : zero;
  body.maxs = ent.takedamage ? { ...ent.maxs } : { ...zero };
  body.die = bodyDie(sys);
  body.takedamage = true;
  sys.linkentity(body);
}

/** G_PostRespawn: the teleport effect, and held in place for a moment. */
export function postRespawn(ent: Entity, sys: EntitySystem): void {
  if (!ent.client || ent.svflags & ServerFlags.NoClient) return;
  ent.event = EntityEvent.PlayerTeleport;
  ent.client.pm_flags = PmFlag.TimeTeleport;
  ent.client.pm_time = 112;
  const ps = ent.client.ps as { pmove?: { pm_flags?: number; pm_time?: number } } | undefined;
  if (ps?.pmove) Object.assign(ps.pmove, { pm_flags: PmFlag.TimeTeleport, pm_time: 112 });
  ent.client.respawn_time = sys.timeSeconds;
}
