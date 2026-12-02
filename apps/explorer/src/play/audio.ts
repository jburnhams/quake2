// The game's sound in the browser: the client's own mixer (ClientSound, the port of id's snd_dma.c,
// snd_mem.c and snd_mix.c the demo lockstep holds to id's client) painting into a Web Audio device,
// fed by what LocalHost says the game started (gi.sound, as svc_sound would carry it), the sounds the
// client's effects play for muzzle flashes and impacts (CL_ParseMuzzleFlash, CL_ParseTEnt), and each
// entity's looping sound (s.sound: a lift's hum, a rocket's flight), as CL_Frame runs S_Update once
// a drawn frame with the view as the listener.
//
// The mixer reads files at once (FS_LoadFile) and the pak is read asynchronously, so every sound the
// game names in CS_SOUNDS is read as soon as it is named; nearly all are named while the map spawns
// (precache), long before they play. One named mid-game misses its first play.
//
// A browser lets a page make sound only after the person has pressed something on it, so the
// context starts suspended and `resume` is called from the click that captures the mouse.
import { ClientSound, webAudioDevice, type Sfx, type SoundHost, type WebAudioDevice } from '@quake2ts/client';
import type { FileSource } from '@quake2ts/engine';
import { Solid } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { ConfigStringIndex, inPHS, MAX_SOUNDS, Original } from '@quake2ts/shared';

type V3 = [number, number, number];
const v3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

/** s_mixahead: the original's 0.2 s suits a sound card's DMA; a browser draws often enough for half of it. */
const MIX_AHEAD = 0.1;
/** s_volume's default. */
const VOLUME = 0.7;

/** What the client's effect system calls to play a sound (EngineImports.audio, as ClientEffectSystem uses it). */
export interface EffectAudio {
  soundindex(name: string): number;
  positioned_sound(origin: { x: number; y: number; z: number }, index: number, volume: number, attenuation: number): void;
  sound(entity: number, channel: number, index: number, volume: number, attenuation: number, timeofs: number): void;
}

export class GameAudio {
  private readonly snd: ClientSound;
  private readonly device: WebAudioDevice;
  private readonly gain: GainNode;
  /** Files read from the pak so far, by path, and the paths being read. */
  private readonly files = new Map<string, Uint8Array>();
  private readonly reading = new Set<string>();
  /** CS_SOUNDS entries already asked for. */
  private named = 0;
  /** The effects' own sound list (soundindex), separate from the game's. */
  private readonly effectNames: string[] = [''];
  private muted = false;

  private constructor(
    private readonly context: AudioContext,
    private readonly source: FileSource,
    private readonly host: LocalHost,
  ) {
    this.gain = context.createGain();
    this.gain.connect(context.destination);
    this.device = webAudioDevice(context, 1 << 17, this.gain);
    const soundHost: SoundHost = {
      active: true,
      disableScreen: false,
      soundPrepped: true,
      get playernum() {
        return (host.player?.index ?? 1) - 1;
      },
      get servertime() {
        return host.timeSeconds * 1000;
      },
      entityOrigin: (n) => {
        const ent = host.map.game.entities.getByIndex(n);
        return ent ? v3(ent.origin) : [0, 0, 0];
      },
      entityNumber: (n) => n,
      frameEntities: () => this.loopSounds(),
      soundPrecache: (index) => {
        const name = host.configstring(ConfigStringIndex.Sounds + index);
        return name ? this.snd.registerSound(name) : null;
      },
      // Only the player's skin is read (S_RegisterSexedSound); with none, the male's sounds play.
      configstring: () => '',
      loadFile: (path) => this.read(path),
    };
    this.snd = new ClientSound(soundHost, this.device, { volume: VOLUME, mixahead: MIX_AHEAD });
  }

  /** A suspended context and the mixer, or null in a browser with no Web Audio. */
  static create(source: FileSource, host: LocalHost): GameAudio | null {
    const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return null;
    try {
      return new GameAudio(new Context({ latencyHint: 'interactive' }), source, host);
    } catch {
      return null;
    }
  }

  /** Lets the page make sound: call it from a click or key press. */
  resume(): void {
    if (this.context.state !== 'running') void this.context.resume().catch(() => undefined);
  }

  /** Stops the sound for good, as the page is left. */
  close(): void {
    void this.context.close().catch(() => undefined);
  }

  get running(): boolean {
    return this.context.state === 'running';
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.gain.gain.value = muted ? 0 : 1;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** The bridge ClientEffectSystem plays muzzle-flash and impact sounds through. */
  readonly effects: EffectAudio = {
    soundindex: (name) => {
      let i = this.effectNames.indexOf(name);
      if (i < 0) {
        i = this.effectNames.length;
        this.effectNames.push(name);
        this.read(`sound/${name}`);
      }
      return i;
    },
    // CL_ParseTEnt: S_StartSound (pos, 0, 0, ...), a sound at a point that belongs to no entity
    positioned_sound: (origin, index, volume, attenuation) => this.play(this.effectNames[index], v3(origin), 0, 0, volume, attenuation, 0),
    // CL_ParseMuzzleFlash: S_StartSound (NULL, i, CHAN_WEAPON, ...), following the entity that fired
    sound: (entity, channel, index, volume, attenuation, timeofs) => this.play(this.effectNames[index], null, entity, channel, volume, attenuation, timeofs),
  };

  /** S_StopAllSounds, as a new map does. */
  stopAll(): void {
    this.snd.stopAllSounds();
  }

  /**
   * One client frame: plays what the game started since the last, then S_Update with the view as the
   * listener. `angles` are the view's pitch, yaw and roll in degrees.
   */
  frame(origin: V3, angles: V3): void {
    this.readNewNames();
    for (const s of this.host.takeSounds()) this.play(s.name, v3(s.origin), s.entity, s.channel, s.volume, s.attenuation, s.timeofs);
    if (!this.running) return;
    const { forward, right, up } = Original.angleVectors(angles);
    const from = this.snd.paintedtime;
    this.snd.update(origin, forward, right, up);
    this.device.submit(Math.max(from, this.snd.soundtime), this.snd.paintedtime);
  }

  private play(name: string | undefined, origin: V3 | null, entity: number, channel: number, volume: number, attenuation: number, timeofs: number): void {
    // Before the person has let the page make sound, nothing queues up to burst out at the first click.
    if (!name || !this.running) return;
    const sfx: Sfx | null = this.snd.registerSound(name);
    this.snd.startSound(origin, entity, channel, sfx, volume, attenuation, timeofs);
  }

  /** Starts reading every sound the game has named since the last frame. */
  private readNewNames(): void {
    for (; this.named + 1 < MAX_SOUNDS; this.named++) {
      const name = this.host.configstring(ConfigStringIndex.Sounds + this.named + 1);
      if (name === undefined) break;
      // "*pain50_1.wav": the player model's own, which is the male's here (players/ is not in the pak)
      this.read(name.startsWith('*') ? `sound/player/male/${name.slice(1)}` : `sound/${name}`);
    }
  }

  /** The bytes of a file read already, or null after starting to read it. */
  private read(path: string): Uint8Array | null {
    const bytes = this.files.get(path);
    if (bytes) return bytes;
    if (!this.reading.has(path)) {
      this.reading.add(path);
      this.source.readFile(path).then(
        (data) => this.files.set(path, data),
        () => undefined, // a missing sound stays silent, as S_LoadSound's "Couldn't load" does
      );
    }
    return null;
  }

  /**
   * CL_AddPacketEntities hands the mixer the entities the server sent this frame, and a server
   * leaves out the ones too far to see or hear (SV_BuildClientFrame); here the listener's PHS
   * stands for that, so a hum on the far side of the map is not summed in.
   */
  private loopSounds(): { origin: V3; sound: number }[] {
    const out: { origin: V3; sound: number }[] = [];
    const listener = this.snd.listener_origin;
    const at = { x: listener[0], y: listener[1], z: listener[2] };
    const { game, model } = this.host.map;
    game.entities.forEachEntity((ent) => {
      if (!ent.inUse || !ent.sound) return;
      // a brush model's sound comes from its middle, as the rerelease plays it (3.21 used its origin, often the map's)
      const origin =
        ent.solid === Solid.Bsp
          ? { x: ent.origin.x + 0.5 * (ent.mins.x + ent.maxs.x), y: ent.origin.y + 0.5 * (ent.mins.y + ent.maxs.y), z: ent.origin.z + 0.5 * (ent.mins.z + ent.maxs.z) }
          : ent.origin;
      if (!inPHS(at, origin, model)) return;
      out.push({ origin: v3(origin), sound: ent.sound });
    });
    return out;
  }
}
