import { Entity, ServerFlags, Solid, MoveType, AiFlags } from './entity.js';
import { EntityEffects } from './enums.js';
import type { SpawnRegistry } from './spawn.js';
import { TempEntity, ServerCommand, scaleVec3, normalizeVec3, subtractVec3, addVec3, copyVec3, ZERO_VEC3, CONTENTS_SOLID, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_DEADMONSTER, RenderFx, ConfigStringIndex } from '@quake2ts/shared';
import { MulticastType } from '../imports.js';
import { setMovedir } from './utils.js';
import { createBlasterBolt } from './projectiles.js';
import { DamageMod } from '../combat/damageMods.js';
import { T_Damage, Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { T_RadiusDamage } from '../combat/radius.js';
import { EntitySystem } from './system.js';
import { useTargetChangelevel } from '../player/intermission.js';
import { registerTargetLaser } from './laser.js';
import { FoundTarget } from '../ai/g_ai.js';
import { AIFlags } from '../ai/constants.js';

const ATTN_NONE = 0;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;
const ATTN_STATIC = 3;
const CHAN_VOICE = 2;
const SPAWNFLAG_GOAL_KEEP_MUSIC = 1;

const SPEAKER_SPAWNFLAGS = {
  LoopedOn: 1 << 0,
  LoopedOff: 1 << 1,
  Reliable: 1 << 2,
} as const;

/** target_speaker's sound, by name: the port's sound call takes the name (noise_index holds its index). */
const speakerNoise = new WeakMap<Entity, string>();

/** Use_Target_Speaker: a looped speaker toggles; any other plays its sound once where it stands. */
function targetSpeakerUse(self: Entity, _other: Entity | null, _activator: Entity | null, context: any) {
  const entities = context.entities;
  if (self.spawnflags & (SPEAKER_SPAWNFLAGS.LoopedOn | SPEAKER_SPAWNFLAGS.LoopedOff)) {
    // looping sound toggles
    self.sound = self.sound ? 0 : self.noise_index;
    return;
  }
  // normal sound: CHAN_VOICE, | CHAN_RELIABLE for a reliable speaker, positioned because the speaker
  // itself is never sent to a client
  const chan = self.spawnflags & SPEAKER_SPAWNFLAGS.Reliable ? 2 | 16 : 2;
  const noise = speakerNoise.get(self);
  if (noise) entities.positionedSound(self.origin, self, chan, noise, self.volume, self.attenuation, 0);
}

function useTargetTempEntity(self: Entity, context: any) {
  const entities = context.entities;
  const type = self.style as TempEntity;

  // Generic target_temp_entity behavior (mirrors g_target.c)
  entities.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, type, self.origin);
}

/** use_target_splash */
function useTargetSplash(self: Entity, context: any, activator: Entity | null) {
  const entities = context.entities as EntitySystem;
  // TE_SPLASH: count, origin, movedir, color
  entities.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPLASH, self.count, self.origin, self.movedir, self.sounds);
  if (self.dmg) T_RadiusDamage(self, activator, self.dmg, null, self.dmg + 40, DamageFlags.NONE, DamageMod.SPLASH, entities);
}

function useTargetSpawner(self: Entity, other: Entity | null, activator: Entity | null, context: any, registry: SpawnRegistry) {
    if (!self.target) {
        return;
    }

    const spawnFunc = registry.get(self.target);
    if (!spawnFunc) {
        context.warn(`${self.classname} at ${self.origin}: unknown target ${self.target}`);
        return;
    }

    const ent = context.entities.spawn();
    ent.classname = self.target;
    ent.origin = { ...self.origin };
    ent.angles = { ...self.angles };

    ent.flags = self.flags;

    const spawnContext = {
        keyValues: { classname: self.target },
        entities: context.entities,
        warn: context.warn,
        free: context.free,
        health_multiplier: 1.0,
    };

    // [Paril-KEX] Don't count these monsters so they don't inflate the monster count.
    ent.monsterinfo.aiflags |= AiFlags.DoNotCount;

    spawnFunc(ent, spawnContext);
    context.entities.finalizeSpawn(ent);
    context.entities.linkentity(ent);

    context.entities.killBox(ent); // If something is in the way

    if (self.speed) {
        ent.velocity = { ...self.movedir };
    }

    ent.renderfx |= RenderFx.IrVisible;
}

const SPAWNFLAG_BLASTER_NOTRAIL = 1;
const SPAWNFLAG_BLASTER_NOEFFECTS = 2;

function useTargetBlaster(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    let effect = 0;
    if (self.spawnflags & SPAWNFLAG_BLASTER_NOEFFECTS) {
        effect = 0;
    } else if (self.spawnflags & SPAWNFLAG_BLASTER_NOTRAIL) {
        effect = EntityEffects.HyperBlaster; // EF_HYPERBLASTER
    } else {
        effect = EntityEffects.Blaster; // EF_BLASTER
    }

    const bolt = createBlasterBolt(context.entities, self, self.origin, self.movedir, self.dmg, self.speed, DamageMod.TARGET_BLASTER);
    if (bolt) {
        if (effect) {
            bolt.effects |= effect;
        } else if (self.spawnflags & SPAWNFLAG_BLASTER_NOEFFECTS) {
            bolt.effects = 0; // Clear default effects?
        }
    }

    context.entities.sound(self, 2, 'weapons/laser2.wav', 1, ATTN_NORM, 0);
}

// target_earthquake implementation

const SPAWNFLAG_EARTHQUAKE_SILENT = 1;
const SPAWNFLAG_EARTHQUAKE_TOGGLE = 2;
const SPAWNFLAG_EARTHQUAKE_ONE_SHOT = 8;

const roundMs = (t: number) => Math.round(t * 1000) / 1000;

function target_earthquake_think(self: Entity, context: any) {
    if (context.entities.ruleset === 'v321') {
        const now = context.entities.timeSeconds;
        if (self.last_move_time < now) {
            context.entities.positionedSound(self.origin, self, 0 /* CHAN_AUTO */, 'world/quake.wav', 1.0, ATTN_NONE, 0);
            self.last_move_time = roundMs(now + 0.5);
        }

        const rng = context.entities.rng;
        context.entities.forEachEntity((ent: Entity) => {
            if (!ent.inUse || !ent.client || !ent.groundentity) return;
            ent.groundentity = null;
            const mass = ent.mass || 200;
            ent.velocity = {
                x: Math.fround(ent.velocity.x + Math.fround(rng.crandom() * 150)),
                y: Math.fround(ent.velocity.y + Math.fround(rng.crandom() * 150)),
                z: Math.fround(self.speed * Math.fround(100 / mass)),
            };
        });

        if (now < self.timestamp) {
            self.nextthink = roundMs(now + 0.1);
        }
        return;
    }

    if (!(self.spawnflags & SPAWNFLAG_EARTHQUAKE_SILENT)) {
        if (self.last_move_time < context.entities.timeSeconds) {
            context.entities.positionedSound(self.origin, self, 2, 'world/quake.wav', 1.0, ATTN_NONE, 0);
            self.last_move_time = context.entities.timeSeconds + 6.5;
        }
    }

    context.entities.forEachEntity((ent: Entity) => {
        if (!ent.client) return;

        ent.client.quake_time = context.entities.timeSeconds + 0.2;
    });

    if (context.entities.timeSeconds < self.timestamp) {
        self.nextthink = context.entities.timeSeconds + 0.1;
    }
}

function useTargetEarthquake(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    if (context.entities.ruleset === 'v321') {
        const now = context.entities.timeSeconds;
        self.timestamp = roundMs(now + (self.count || 5));
        self.nextthink = roundMs(now + 0.1);
        self.last_move_time = 0;
        self.activator = activator;
        return;
    }

    if (self.spawnflags & SPAWNFLAG_EARTHQUAKE_ONE_SHOT) {
        context.entities.forEachEntity((ent: Entity) => {
            if (!ent.client) return;
            if (ent.client) {
                if (!ent.client.kick_angles) ent.client.kick_angles = { x: 0, y: 0, z: 0 };
                ent.client.kick_angles = { ...ent.client.kick_angles, x: -self.speed * 0.1 };
            }
        });
        return;
    }

    self.timestamp = context.entities.timeSeconds + self.count;

    if (self.spawnflags & SPAWNFLAG_EARTHQUAKE_TOGGLE) {
        if (self.style) {
            self.nextthink = 0;
        } else {
            self.nextthink = context.entities.timeSeconds + 0.1;
        }
        self.style = !self.style ? 1 : 0;
    } else {
        self.nextthink = context.entities.timeSeconds + 0.1;
        self.last_move_time = 0;
    }

    self.activator = activator;
}

// target_lightramp implementation

const SPAWNFLAG_LIGHTRAMP_TOGGLE = 1;

function target_lightramp_think(self: Entity, context: any) {
    const timeDelta = context.entities.timeSeconds - self.timestamp;

    const val = self.movedir.x + (timeDelta / 0.1) * self.movedir.z;
    let charCode = Math.floor('a'.charCodeAt(0) + val);

    const styleStr = String.fromCharCode(charCode);

    if (self.enemy && self.enemy.style !== undefined) {
        context.entities.imports.configstring(ConfigStringIndex.Lights + self.enemy.style, styleStr);
    }

    if (timeDelta < self.speed) {
        self.nextthink = context.entities.timeSeconds + 0.1;
    } else if (self.spawnflags & SPAWNFLAG_LIGHTRAMP_TOGGLE) {
        // Toggle direction
        const temp = self.movedir.x;
        self.movedir = { ...self.movedir, x: self.movedir.y, y: temp, z: self.movedir.z * -1 };
    }
}

function useTargetLightramp(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    if (!self.enemy) {
        let e: Entity | null = null;
        let found = false;

        context.entities.forEachEntity((ent: Entity) => {
            if (ent.targetname === self.target) {
                if (ent.classname === 'light') {
                    self.enemy = ent;
                    found = true;
                } else {
                    context.warn(`${self.classname} target ${self.target} is not a light`);
                }
            }
        });

        if (!found) {
            context.warn(`${self.classname} target ${self.target} not found`);
            return;
        }
    }

    self.timestamp = context.entities.timeSeconds;
    target_lightramp_think(self, context);
}


// target_gravity implementation
function useTargetGravity(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    context.entities.imports.cvar_set("sv_gravity", `${self.gravity}`);
    context.entities.level.gravity = self.gravity;
}

// target_soundfx implementation
function updateTargetSoundfx(self: Entity, context: any) {
    context.entities.imports.positioned_sound?.(self.origin, self, 2, self.noise_index, self.volume, self.attenuation, 0);
}

function useTargetSoundfx(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    self.think = (s) => updateTargetSoundfx(s, context);
    self.nextthink = context.entities.timeSeconds + self.delay;
}

// target_help implementation
const SPAWNFLAG_HELP_HELP1 = 1;
const SPAWNFLAG_SET_POI = 2;

function useTargetHelp(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    const level = context.entities.level;
    if (self.spawnflags & SPAWNFLAG_HELP_HELP1) {
        if (level.helpmessage1 !== self.message) {
            level.helpmessage1 = self.message || "";
            level.help1changed++;
        }
    } else {
        if (level.helpmessage2 !== self.message) {
            level.helpmessage2 = self.message || "";
            level.help2changed++;
        }
    }
}

// target_sky implementation
function useTargetSky(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    if (self.map) {
        context.entities.imports.configstring(ConfigStringIndex.Sky, self.map);
    }

    if (self.count & 3) {
        let rotate = 0;
        let autorotate = 0;

        if (self.count & 1) rotate = self.accel;
        if (self.count & 2) autorotate = self.style;

        context.entities.imports.configstring(ConfigStringIndex.SkyRotate, `${rotate} ${autorotate}`);
    }

    if (self.count & 4) {
        context.entities.imports.configstring(ConfigStringIndex.SkyAxis, `${self.movedir.x} ${self.movedir.y} ${self.movedir.z}`);
    }
}

// target_achievement implementation
function useTargetAchievement(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    context.entities.multicast(ZERO_VEC3, MulticastType.All, ServerCommand.achievement, self.map);
}

// target_story implementation
function useTargetStory(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    context.entities.imports.configstring(ConfigStringIndex.Story, self.message || "");
}

// target_delay implementation
function target_delay_think(self: Entity, context: any) {
    context.entities.useTargets(self, self.activator);
}

function useTargetDelay(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    self.activator = activator;
    self.think = (s) => target_delay_think(s, context);
    // Use delay or wait if delay not set (or wait is primary?)
    // In g_spawn: ent->delay = st.delay.
    // In g_target.c: self->nextthink = level.time + self->wait;
    // But 'wait' is usually seconds to wait before resetting?
    // For target_delay, 'wait' or 'delay' keyvalue sets the time.
    // Standard Q2 entities often use 'delay' key mapped to 'delay' field, but target_delay uses 'wait' field in C?
    // Actually:
    // if (st.delay) self->wait = st.delay; (g_spawn.c generic?)
    // No, usually specific spawn function.
    // SP_target_delay: if (!self->wait) self->wait = 1;

    // We'll support both, prioritizing wait if set, else delay.
    let time = self.wait;
    if (!time && self.delay) time = self.delay;
    if (!time) time = 1;

    self.nextthink = context.entities.timeSeconds + time;
}


// target_light implementation
const SPAWNFLAG_TARGET_LIGHT_START_ON = 1;
const SPAWNFLAG_TARGET_LIGHT_NO_LERP = 2;
const SPAWNFLAG_TARGET_LIGHT_FLICKER = 4;

function targetLightFlickerThink(self: Entity, context: any) {
    if (context.entities.rng.random() < 0.5) {
        self.svflags ^= ServerFlags.NoClient;
    }
    self.nextthink = context.entities.timeSeconds + 0.1;
}

function targetLightThink(self: Entity, context: any) {
    if (self.spawnflags & SPAWNFLAG_TARGET_LIGHT_FLICKER) {
        targetLightFlickerThink(self, context);
    }

    const styleStr = context.entities.imports.get_configstring(ConfigStringIndex.Lights + self.style);
    if (!styleStr) return;

    self.delay += self.speed;
    const len = styleStr.length;
    const index = Math.floor(self.delay) % len;

    const styleValue = styleStr.charCodeAt(index);
    const currentLerp = (styleValue - 97) / 25.0; // 'a' is 97

    let lerp = currentLerp;

    if (!(self.spawnflags & SPAWNFLAG_TARGET_LIGHT_NO_LERP)) {
        const nextIndex = (index + 1) % len;
        const nextStyleValue = styleStr.charCodeAt(nextIndex);
        const nextLerp = (nextStyleValue - 97) / 25.0;

        const modLerp = self.delay % 1.0;
        lerp = (nextLerp * modLerp) + (currentLerp * (1.0 - modLerp));
    }

    if (self.chain) {
        const targetRgb = self.chain.skin; // Assuming skin holds color
        const myRgb = self.count;

        // Extract RGB
        const myB = (myRgb >> 8) & 0xff;
        const myG = (myRgb >> 16) & 0xff;
        const myR = (myRgb >> 24) & 0xff;

        const targetB = (targetRgb >> 8) & 0xff;
        const targetG = (targetRgb >> 16) & 0xff;
        const targetR = (targetRgb >> 24) & 0xff;

        const backLerp = 1.0 - lerp;

        const b = Math.floor(targetB * lerp + myB * backLerp);
        const g = Math.floor(targetG * lerp + myG * backLerp);
        const r = Math.floor(targetR * lerp + myR * backLerp);

        self.skin = (b << 8) | (g << 16) | (r << 24);
    }

    self.nextthink = context.entities.timeSeconds + 0.1;
}

function useTargetLight(self: Entity, other: Entity | null, activator: Entity | null, context: any) {
    self.health = self.health ? 0 : 1; // Toggle

    if (self.health) {
        self.svflags &= ~ServerFlags.NoClient;
    } else {
        self.svflags |= ServerFlags.NoClient;
        self.think = undefined; // Stop thinking
        self.nextthink = 0;
        return;
    }

    if (self.chain) {
        self.think = (s) => targetLightThink(s, context);
        self.nextthink = context.entities.timeSeconds + 0.1;
    } else if (self.spawnflags & SPAWNFLAG_TARGET_LIGHT_FLICKER) {
        self.think = (s) => targetLightFlickerThink(s, context);
        self.nextthink = context.entities.timeSeconds + 0.1;
    }
}


// Per-EntitySystem monotonic TE_STEAM id counter (matches C++ `static int nextid` in use_target_steam)
const steamNextIds = new WeakMap<EntitySystem, number>();

function nextSteamId(sys: EntitySystem): number {
  let prev = steamNextIds.get(sys) ?? 0;
  if (prev > 20000) prev = 0;
  const next = prev + 1;
  steamNextIds.set(sys, next);
  return next;
}

/** use_target_steam (g_rogue_newtarg.cpp) */
function useTargetSteam(self: Entity, other: Entity | null, _activator: Entity | null, sys: EntitySystem): void {
  if (!self.wait) {
    self.wait = other ? other.wait * 1000 : 1000;
  }

  if (self.enemy) {
    const point = {
      x: (self.enemy.absmin.x + self.enemy.absmax.x) * 0.5,
      y: (self.enemy.absmin.y + self.enemy.absmax.y) * 0.5,
      z: (self.enemy.absmin.z + self.enemy.absmax.z) * 0.5,
    };
    self.movedir = normalizeVec3(subtractVec3(point, self.origin));
  }

  // TempEntity.STEAM wire format: [nextId, count, pos, dir, color, magnitude, duration?]
  // Native use_target_steam always increments nextid before checking wait.
  const id = nextSteamId(sys);
  const nextId = self.wait > 0 ? id : -1;
  if (nextId !== -1) {
    sys.multicast(
      self.origin,
      MulticastType.Pvs,
      ServerCommand.temp_entity,
      TempEntity.STEAM,
      nextId,
      self.count & 0xff,
      self.origin,
      self.movedir,
      self.sounds & 0xff,
      self.style,
      Math.trunc(self.wait),
    );
  } else {
    sys.multicast(
      self.origin,
      MulticastType.Pvs,
      ServerCommand.temp_entity,
      TempEntity.STEAM,
      -1,
      self.count & 0xff,
      self.origin,
      self.movedir,
      self.sounds & 0xff,
      self.style,
    );
  }
}

function targetSteamStart(self: Entity, sys: EntitySystem, warn: (msg: string) => void): void {
  self.use = (ent, other, activator) => useTargetSteam(ent, other ?? null, activator ?? null, sys);

  if (self.target) {
    const ent = sys.findByTargetName(self.target)[0] ?? null;
    if (!ent) {
      warn(`${self.classname}: target ${self.target} not found`);
    }
    self.enemy = ent;
  } else {
    self.movedir = setMovedir(self.angles);
    self.angles = { x: 0, y: 0, z: 0 };
  }

  if (!self.count) self.count = 32;
  if (!self.style) self.style = 75;
  if (!self.sounds) self.sounds = 8;
  if (self.wait) self.wait *= 1000;

  self.sounds &= 0xff;
  self.count &= 0xff;
  self.svflags = ServerFlags.NoClient;
  sys.linkentity(self);
}

/** target_anger_use (g_rogue_newtarg.cpp) */
function targetAngerUse(self: Entity, _other: Entity | null, _activator: Entity | null, sys: EntitySystem, warn: (msg: string) => void): void {
  if (!self.killtarget || !self.target) return;
  const target = sys.findByTargetName(self.killtarget)[0] ?? null;
  if (!target) return;

  // Make whatever a "good guy" so the monster will try to kill it!
  if (!(target.svflags & ServerFlags.Monster)) {
    target.monsterinfo.aiflags |= AIFlags.GoodGuy | AIFlags.DoNotCount;
    target.svflags |= ServerFlags.Monster;
    target.health = 300;
  }

  for (const t of sys.findByTargetName(self.target)) {
    if (t === self) {
      warn('WARNING: entity used itself.');
    } else if (t.use) {
      if (t.health <= 0) return;
      t.enemy = target;
      t.monsterinfo.aiflags |= AIFlags.TargetAnger;
      FoundTarget(t, sys);
    }
    if (!self.inUse) {
      warn('entity was removed while using targets');
      return;
    }
  }
}

export function registerTargetSpawns(registry: SpawnRegistry) {
  registry.register('target_temp_entity', (entity, context) => {
    entity.style = context.keyValues.style ? parseInt(context.keyValues.style) : 0;
    entity.use = (self) => useTargetTempEntity(self, context);
    entity.svflags |= ServerFlags.NoClient;
  });

  // SP_target_speaker
  registry.register('target_speaker', (entity, context) => {
    const noise = context.keyValues.noise;
    if (!noise) {
      context.warn?.(`${entity.classname}: no noise set`);
      return;
    }
    const name = noise.includes('.wav') ? noise : `${noise}.wav`;
    speakerNoise.set(entity, name);
    entity.noise_index = context.entities.soundIndex(name);

    if (!entity.volume) entity.volume = 1.0;

    const looped = entity.spawnflags & (SPEAKER_SPAWNFLAGS.LoopedOn | SPEAKER_SPAWNFLAGS.LoopedOff);
    if (!entity.attenuation) entity.attenuation = looped ? 3 /* ATTN_STATIC */ : ATTN_NORM;
    else if (entity.attenuation === -1) {
      // use -1 so 0 defaults to 1
      if (looped) {
        entity.attenuation = -1; // ATTN_LOOP_NONE
        entity.svflags |= ServerFlags.NoCull;
      } else entity.attenuation = 0; // ATTN_NONE
    }
    entity.loop_attenuation = entity.attenuation;

    // check for prestarted looping sound
    if (entity.spawnflags & SPEAKER_SPAWNFLAGS.LoopedOn) entity.sound = entity.noise_index;
    if (entity.spawnflags & 8 /* SPAWNFLAG_SPEAKER_NO_STEREO */) entity.renderfx |= RenderFx.WeaponModel; // RF_NO_STEREO

    entity.use = (self, other, activator) => targetSpeakerUse(self, other, activator ?? null, context);

    // must link the entity so we get areas and clusters so
    // the server can determine who to send updates to
    context.entities.linkentity(entity);
  });

  // SP_target_explosion (g_target.cpp): after its delay an explosion, its radius damage (dmg, to
  // dmg + 40 units) and its targets, which are used without the delay a second time.
  registry.register('target_explosion', (entity, { entities }) => {
    const explode = (self: Entity) => {
      entities.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
      T_RadiusDamage(self, self.activator, self.dmg, null, self.dmg + 40, DamageFlags.NONE, DamageMod.EXPLOSIVE, entities);
      const save = self.delay;
      self.delay = 0;
      entities.useTargets(self, self.activator);
      self.delay = save;
    };
    entity.use = (self, _other, activator) => {
      self.activator = activator ?? null;
      if (!self.delay) {
        explode(self);
        return;
      }
      self.think = explode;
      entities.scheduleThink(self, Math.round((entities.timeSeconds + self.delay) * 1000) / 1000);
    };
    entity.svflags = ServerFlags.NoClient;
  });

  registry.register('target_splash', (entity, context) => {
    entity.count = context.keyValues.count ? parseInt(context.keyValues.count) : 0;
    entity.sounds = context.keyValues.sounds ? parseInt(context.keyValues.sounds) : 0;
    entity.use = (self, _other, activator) => useTargetSplash(self, context, activator ?? null);
    entity.movedir = setMovedir(entity.angles);
    entity.angles = { x: 0, y: 0, z: 0 }; // G_SetMovedir clears the angles
    if (!entity.count) entity.count = 32;
    entity.svflags = ServerFlags.NoClient;
  });

  // SP_target_secret: counts a secret found; single use.
  registry.register('target_secret', (entity, { entities, keyValues, free }) => {
    if (entities.deathmatch) {
      // auto-remove for deathmatch
      free(entity);
      return;
    }
    // G_VerifyTargetted only warns
    entity.think = () => {};
    entity.nextthink = entities.timeSeconds + 0.01;
    entity.use = (self, _other, activator) => {
      entities.sound(self, CHAN_VOICE, keyValues.noise || 'misc/secret.wav', 1, ATTN_NORM, 0);
      entities.level.found_secrets = (entities.level.found_secrets ?? 0) + 1;
      entities.useTargets(self, activator ?? null);
      entities.free(self);
    };
    entity.noise_index = entities.soundIndex(keyValues.noise || 'misc/secret.wav');
    entity.svflags = ServerFlags.NoClient;
    entities.level.total_secrets = (entities.level.total_secrets ?? 0) + 1;
  });

  // SP_target_goal: counts a goal completed; single use. (N64 goals are not ported.)
  registry.register('target_goal', (entity, { entities, keyValues, free }) => {
    if (entities.deathmatch) {
      // auto-remove for deathmatch
      free(entity);
      return;
    }
    entity.use = (self, _other, activator) => {
      entities.sound(self, CHAN_VOICE, keyValues.noise || 'misc/secret.wav', 1, ATTN_NORM, 0);
      const level = entities.level;
      level.found_goals = (level.found_goals ?? 0) + 1;
      if (level.found_goals === level.total_goals && !(self.spawnflags & SPAWNFLAG_GOAL_KEEP_MUSIC)) {
        entities.imports.configstring(ConfigStringIndex.CdTrack, self.sounds ? `${self.sounds}` : '0');
      }
      entities.useTargets(self, activator ?? null);
      entities.free(self);
    };
    entity.noise_index = entities.soundIndex(keyValues.noise || 'misc/secret.wav');
    entity.svflags = ServerFlags.NoClient;
    entities.level.total_goals = (entities.level.total_goals ?? 0) + 1;
  });

  registry.register('target_changelevel', (entity, context) => {
    const { keyValues, free } = context;
    if (!keyValues.map) {
      free(entity);
      return;
    }
    entity.map = keyValues.map;
    entity.use = (self, other, activator) => useTargetChangelevel(self, other ?? null, activator ?? null, context.entities);
    entity.svflags = ServerFlags.NoClient;
  });

  registry.register('target_spawner', (entity, context) => {
      entity.use = (self, other, activator) => useTargetSpawner(self, other, activator ?? null, context, registry);
      entity.svflags |= ServerFlags.NoClient;
      if (entity.speed) {
          entity.movedir = setMovedir(entity.angles);
          entity.angles = { x: 0, y: 0, z: 0 }; // G_SetMovedir clears the angles
          entity.movedir = scaleVec3(entity.movedir, entity.speed);
      }
  });

  registry.register('target_blaster', (entity, context) => {
      entity.use = (self, other, activator) => useTargetBlaster(self, other, activator ?? null, context);
      entity.movedir = setMovedir(entity.angles);
      entity.angles = { x: 0, y: 0, z: 0 }; // G_SetMovedir clears the angles

      if (!entity.dmg) entity.dmg = 15;
      if (!entity.speed) entity.speed = 1000;

      entity.svflags |= ServerFlags.NoClient;
  });

  registerTargetLaser(registry);

  registry.register('target_crosslevel_trigger', (entity, context) => {
    entity.svflags |= ServerFlags.NoClient;
    entity.use = (self) => {
        context.entities.crossLevelFlags |= self.spawnflags;
        context.free(self);
    };
  });

  registry.register('target_crosslevel_target', (entity, context) => {
    entity.svflags |= ServerFlags.NoClient;
    if (!entity.delay) {
        entity.delay = 1;
    }
    const SFL_CROSS_TRIGGER_MASK = 0xFFFFFFFF; // Assume full mask for now, TODO: refine if needed
    entity.think = (self) => {
        const flags = self.spawnflags & SFL_CROSS_TRIGGER_MASK;
        if ((context.entities.crossLevelFlags & flags) === flags) {
            context.entities.useTargets(self, self);
            context.free(self);
        }
    };
    context.entities.scheduleThink(entity, context.entities.timeSeconds + entity.delay);
  });

  registry.register('target_crossunit_trigger', (entity, context) => {
    entity.svflags |= ServerFlags.NoClient;
    entity.use = (self) => {
        context.entities.crossUnitFlags |= self.spawnflags;
        context.free(self);
    };
  });

  registry.register('target_crossunit_target', (entity, context) => {
    entity.svflags |= ServerFlags.NoClient;
    if (!entity.delay) {
        entity.delay = 1;
    }
    const SFL_CROSS_TRIGGER_MASK = 0xFFFFFFFF;
    entity.think = (self) => {
        const flags = self.spawnflags & SFL_CROSS_TRIGGER_MASK;
        if ((context.entities.crossUnitFlags & flags) === flags) {
            context.entities.useTargets(self, self);
            context.free(self);
        }
    };
    context.entities.scheduleThink(entity, context.entities.timeSeconds + entity.delay);
  });

  registry.register('target_earthquake', (entity, context) => {
      if (!entity.count) entity.count = 5;
      if (!entity.speed) entity.speed = 200;

      entity.svflags |= ServerFlags.NoClient;
      entity.think = (self) => target_earthquake_think(self, context);
      entity.use = (self, other, activator) => useTargetEarthquake(self, other, activator ?? null, context);

      if (!(entity.spawnflags & SPAWNFLAG_EARTHQUAKE_SILENT)) {
          entity.noise_index = context.entities.soundIndex('world/quake.wav');
      }
  });

  registry.register('target_lightramp', (entity, context) => {
      // Message validation "bad ramp" logic skipped for now or assume checked.
      // Message format: "az", "mm", etc. 2 chars.

      entity.svflags |= ServerFlags.NoClient;
      entity.use = (self, other, activator) => useTargetLightramp(self, other, activator ?? null, context);
      entity.think = (self) => target_lightramp_think(self, context);

      if (entity.message && entity.message.length === 2 && entity.speed) {
          const start = entity.message.charCodeAt(0) - 'a'.charCodeAt(0);
          const end = entity.message.charCodeAt(1) - 'a'.charCodeAt(0);
          // movedir usage:
          // [0] = start offset
          // [1] = end offset (not used in think directly, but good for storage)
          // [2] = slope per second

          // Frames per second is implicitly 10Hz in physics but configstrings are generic.
          // slope = (end - start) / (speed / frame_time) ?
          // Re-reading original:
          // self->movedir[2] = (self->movedir[1] - self->movedir[0]) / (self->speed / gi.frame_time_s);
          // frame_time_s is 0.1 usually.

          const slope = (end - start) / (entity.speed / 0.1);
          entity.movedir = { x: start, y: end, z: slope };
      }
  });

  registry.register('target_music', (entity, { entities, keyValues }) => {
      entity.sounds = keyValues.sounds ? parseInt(keyValues.sounds) : 0;
      entity.use = (self) => {
          entities.imports.configstring(ConfigStringIndex.CdTrack, `${self.sounds}`);
      };
  });

  registry.register('target_autosave', (entity, context) => {
    entity.use = (self) => {
      // TODO: Implement CVar access via imports or engine when available.
      // Default to 60 seconds.
      const saveTime = 60;

      if (context.entities.timeSeconds - context.entities.level.next_auto_save > saveTime) {
          context.entities.imports.serverCommand('autosave\n');
          context.entities.level.next_auto_save = context.entities.timeSeconds;
      }
    };
  });

  registry.register('target_healthbar', (entity, { entities, warn, free }) => {
      // Logic for target_healthbar use
      // needs to: pick target, verify it matches spawn_count (health), set in level.health_bar_entities
      entity.use = (self) => {
          const target = entities.pickTarget(self.target);
          if (!target || self.health !== target.spawn_count) {
              if (target) {
                  warn(`${self.classname}: target ${target.classname} changed from what it used to be`);
              } else {
                  warn(`${self.classname}: no target`);
              }
              entities.free(self);
              return;
          }

          const level = entities.level;
          // Note: health_bar_entities initialized in EntitySystem

          let found = false;
          for (let i = 0; i < 4; i++) {
              if (!level.health_bar_entities[i]) {
                  self.enemy = target;
                  level.health_bar_entities[i] = self;
                  entities.imports.configstring(ConfigStringIndex.HealthBarName, self.message || "");
                  found = true;
                  break;
              }
          }

          if (!found) {
              warn(`${self.classname}: too many health bars`);
              entities.free(self);
          }
      };

      // Think to check validity periodically
      entity.think = (self) => {
          const target = entities.pickTarget(self.target);
          if (!target || !(target.svflags & ServerFlags.Monster)) {
               if (target) {
                   warn(`${self.classname}: target ${target.classname} does not appear to be a monster`);
               }
               entities.free(self);
               return;
          }

          // Re-register if needed (e.g. after load)
          const level = entities.level;
          if (level.health_bar_entities) {
              let registered = false;
              for (let i = 0; i < 4; i++) {
                  if (level.health_bar_entities[i] === self) {
                      registered = true;
                      break;
                  }
              }
              if (!registered) {
                  for (let i = 0; i < 4; i++) {
                      if (!level.health_bar_entities[i]) {
                          level.health_bar_entities[i] = self;
                          entities.imports.configstring(ConfigStringIndex.HealthBarName, self.message || "");
                          break;
                      }
                  }
              }
          }

          self.health = target.spawn_count; // sync spawn count?
          self.nextthink = entities.timeSeconds + 0.1;
      };

      // Delay think start like Rerelease
      entity.nextthink = entities.timeSeconds + 0.1;
  });

  registry.register('target_gravity', (entity, context) => {
      entity.gravity = context.keyValues.gravity ? Number.parseFloat(context.keyValues.gravity) : 1;
      entity.use = (self, other, activator) => useTargetGravity(self, other, activator ?? null, context);
  });

  registry.register('target_soundfx', (entity, context) => {
      if (!entity.volume) entity.volume = 1.0;
      if (!entity.attenuation) entity.attenuation = 1.0;
      else if (entity.attenuation === -1) entity.attenuation = 0;

      let idx = context.keyValues.noise ? parseInt(context.keyValues.noise) : 0;
      // Map index to sound name/index
      let soundName = "";
      switch(idx) {
          case 1: soundName = "world/x_alarm.wav"; break;
          case 2: soundName = "world/flyby1.wav"; break;
          case 4: soundName = "world/amb12.wav"; break;
          case 5: soundName = "world/amb17.wav"; break;
          case 7: soundName = "world/bigpump2.wav"; break;
          default:
             context.warn(`${entity.classname}: unknown noise ${idx}`);
             return;
      }
      entity.noise_index = context.entities.soundIndex(soundName);

      entity.use = (self, other, activator) => useTargetSoundfx(self, other, activator ?? null, context);
  });

  registry.register('target_help', (entity, context) => {
      if (context.entities.deathmatch) {
          context.free(entity);
          return;
      }
      if (!entity.message) {
          context.warn(`${entity.classname}: no message`);
          context.free(entity);
          return;
      }
      entity.use = (self, other, activator) => useTargetHelp(self, other, activator ?? null, context);
      // Spawnflags 2 = SET_POI
      if (entity.spawnflags & 2) {
          // Image loading
      }
  });

  registry.register('target_sky', (entity, context) => {
      entity.use = (self, other, activator) => useTargetSky(self, other, activator ?? null, context);

      if (context.keyValues.sky) entity.map = context.keyValues.sky;
      if (context.keyValues.skyaxis) {
          entity.count |= 4;
          // Parse vector
          const parts = context.keyValues.skyaxis.split(' ').map(Number);
          if (parts.length === 3) entity.movedir = { x: parts[0], y: parts[1], z: parts[2] };
      }
      if (context.keyValues.skyrotate) {
          entity.count |= 1;
          entity.accel = Number.parseFloat(context.keyValues.skyrotate);
      }
      if (context.keyValues.skyautorotate) {
          entity.count |= 2;
          entity.style = Number.parseInt(context.keyValues.skyautorotate);
      }
  });

  registry.register('target_achievement', (entity, context) => {
      if (context.entities.deathmatch) {
          context.free(entity);
          return;
      }
      entity.map = context.keyValues.achievement;
      entity.use = (self, other, activator) => useTargetAchievement(self, other, activator ?? null, context);
  });

  registry.register('target_story', (entity, context) => {
      if (context.entities.deathmatch) {
          context.free(entity);
          return;
      }
      entity.use = (self, other, activator) => useTargetStory(self, other, activator ?? null, context);
  });

  registry.register('target_delay', (entity, context) => {
      if (!entity.wait) entity.wait = 1;
      entity.use = (self, other, activator) => useTargetDelay(self, other, activator ?? null, context);
      entity.svflags |= ServerFlags.NoClient;
  });

  registry.register('target_light', (entity, context) => {
      entity.modelindex = 1;
      entity.renderfx = RenderFx.CustomLight;
      // entity.frame = radius
      entity.count = entity.skin; // Store original skin/color
      entity.svflags |= ServerFlags.NoClient;
      entity.health = 0; // Off

      if (entity.target) {
          // entity.chain = pickTarget ... deferred until use or think?
          // Rerelease picks in spawn, but we might not have all entities.
          // We can pick in use.
      }

      if (entity.spawnflags & SPAWNFLAG_TARGET_LIGHT_START_ON) {
           // useTargetLight(entity, entity, entity, context); // Will trigger logic
           // But we need to defer to after spawn
           entity.nextthink = context.entities.timeSeconds + 0.1;
           entity.think = (self) => {
               // Initial lookup
               if (self.target && !self.chain) {
                   self.chain = context.entities.pickTarget(self.target);
               }
               useTargetLight(self, self, self, context);
           };
      } else {
          entity.use = (self, other, activator) => {
               if (self.target && !self.chain) {
                   self.chain = context.entities.pickTarget(self.target);
               }
               useTargetLight(self, other, activator ?? null, context);
          };
      }

      if (!entity.speed) entity.speed = 1.0;
      else entity.speed = 0.1 / entity.speed;

      // N64 hack
      // if (level.is_n64) self.style += 10;

      context.entities.linkentity(entity);
  });

  registry.register('target_steam', (entity, context) => {
    const sys = context.entities;
    entity.style = Math.trunc(entity.speed);

    if (entity.target) {
      entity.think = (ent) => targetSteamStart(ent, sys, context.warn);
      sys.scheduleThink(entity, sys.timeSeconds + 1.0);
    } else {
      targetSteamStart(entity, sys, context.warn);
    }
  });

  registry.register('target_anger', (entity, context) => {
    if (!entity.target) {
      context.warn('target_anger without target!');
      context.free(entity);
      return;
    }
    if (!entity.killtarget) {
      context.warn('target_anger without killtarget!');
      context.free(entity);
      return;
    }

    entity.use = (self, other, activator) => targetAngerUse(self, other ?? null, activator ?? null, context.entities, context.warn);
    entity.svflags = ServerFlags.NoClient;
  });
}
