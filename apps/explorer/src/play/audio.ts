// /play's sound: the page's mixer (audio/mixer.ts) fed by the running game, once a drawn frame with
// the view as the listener, as CL_Frame runs S_Update. Three things make sound:
// - what the game started (gi.sound and gi.positioned_sound, which LocalHost hands over as
//   svc_sound would carry them),
// - what the client's effects start for a muzzle flash, an impact or a footstep (CL_ParseMuzzleFlash,
//   CL_ParseTEnt, CL_EntityEvent), through the EffectAudio that PlayScene's ClientEffects calls,
// - each entity's loop sound (s.sound: a lift's hum, a rocket's flight, a target_speaker).
// Every name the game puts in CS_SOUNDS is read as soon as it is named; nearly all are named while
// the map spawns (precache), long before they play.
import type { FileSource } from '@quake2ts/engine';
import { Solid } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { ConfigStringIndex, inPHS, MAX_SOUNDS } from '@quake2ts/shared';
import { PageMixer, v3, type StartSound, type V3 } from '../audio/mixer';

/** What the client's effects call to play a sound (PlayScene's ClientEffects, through FxHost.startSound). */
export interface EffectAudio {
  soundindex(name: string): number;
  positioned_sound(origin: { x: number; y: number; z: number }, index: number, volume: number, attenuation: number): void;
  sound(entity: number, channel: number, index: number, volume: number, attenuation: number, timeofs: number): void;
}

export class GameAudio {
  /** CS_SOUNDS entries already read. */
  private named = 0;
  /** The effects' own sound list (soundindex), separate from the game's. */
  private readonly effectNames: string[] = [''];
  /** The last sounds started, by name, for a test to read (`takeStarted`). */
  private started: string[] = [];

  private constructor(
    private readonly mixer: PageMixer,
    private readonly host: LocalHost,
  ) {}

  /** The game's sound, or null in a browser with no Web Audio. */
  static create(files: FileSource, host: LocalHost): GameAudio | null {
    const mixer = PageMixer.create(files, {
      playernum: () => (host.player?.index ?? 1) - 1,
      servertime: () => host.timeSeconds * 1000,
      entityOrigin: (n) => {
        const ent = host.map.game.entities.getByIndex(n);
        return ent ? v3(ent.origin) : [0, 0, 0];
      },
      soundName: (index) => host.configstring(ConfigStringIndex.Sounds + index),
      loopSounds: (listener) => loopSounds(host, listener),
    });
    return mixer ? new GameAudio(mixer, host) : null;
  }

  /** Lets the page make sound: call it from a click or key press. */
  resume(): void {
    this.mixer.resume();
  }

  get state(): string {
    return this.mixer.state;
  }

  setMuted(muted: boolean): void {
    this.mixer.setMuted(muted);
  }

  close(): void {
    this.mixer.close();
  }

  /** The sounds started since the last call, by name, oldest first (at most the last 64). */
  takeStarted(): string[] {
    const taken = this.started;
    this.started = [];
    return taken;
  }

  private start(sound: StartSound): void {
    if (!this.mixer.running) return;
    this.started = [...this.started.slice(-63), sound.name];
    this.mixer.start(sound);
  }

  /** S_StopAllSounds, as a new map does. */
  stopAll(): void {
    this.mixer.stopAll();
  }

  /** The bridge the client's effects play muzzle-flash, impact and footstep sounds through. */
  readonly effects: EffectAudio = {
    soundindex: (name) => {
      let i = this.effectNames.indexOf(name);
      if (i < 0) {
        i = this.effectNames.length;
        this.effectNames.push(name);
        this.mixer.preload(name);
      }
      return i;
    },
    // CL_ParseTEnt: S_StartSound (pos, 0, 0, ...), a sound at a point that belongs to no entity
    positioned_sound: (origin, index, volume, attenuation) =>
      this.start({ name: this.effectNames[index] ?? '', origin: v3(origin), entity: 0, channel: 0, volume, attenuation, timeofs: 0 }),
    // CL_ParseMuzzleFlash: S_StartSound (NULL, i, CHAN_WEAPON, ...), following the entity that fired
    sound: (entity, channel, index, volume, attenuation, timeofs) =>
      this.start({ name: this.effectNames[index] ?? '', origin: null, entity, channel, volume, attenuation, timeofs }),
  };

  /** One client frame: plays what the game started since the last, then S_Update from the view. */
  frame(origin: V3, angles: V3): void {
    for (; this.named + 1 < MAX_SOUNDS; this.named++) {
      const name = this.host.configstring(ConfigStringIndex.Sounds + this.named + 1);
      if (name === undefined) break;
      this.mixer.preload(name);
    }
    for (const s of this.host.takeSounds()) this.start({ ...s, origin: v3(s.origin) });
    this.mixer.update(origin, angles);
  }
}

/**
 * CL_AddPacketEntities hands the mixer the entities the server sent this frame, and a server leaves
 * out the ones too far to see or hear (SV_BuildClientFrame); here the listener's PHS stands for
 * that, so a hum on the far side of the map is not summed in.
 */
function loopSounds(host: LocalHost, listener: V3): { origin: V3; sound: number }[] {
  const out: { origin: V3; sound: number }[] = [];
  const at = { x: listener[0], y: listener[1], z: listener[2] };
  const { game, model } = host.map;
  game.entities.forEachEntity((ent) => {
    if (!ent.inUse || !ent.sound) return;
    // a brush model's sound comes from its middle (3.21 used its origin, often the map's)
    const origin =
      ent.solid === Solid.Bsp
        ? { x: ent.origin.x + 0.5 * (ent.mins.x + ent.maxs.x), y: ent.origin.y + 0.5 * (ent.mins.y + ent.maxs.y), z: ent.origin.z + 0.5 * (ent.mins.z + ent.maxs.z) }
        : ent.origin;
    if (!inPHS(at, origin, model)) return;
    out.push({ origin: v3(origin), sound: ent.sound });
  });
  return out;
}
