// The client's sound on a page: id's mixer (ClientSound, the port of snd_dma.c, snd_mem.c and
// snd_mix.c that the demo lockstep holds to id's client sample for sample) painting into a Web Audio
// device. /play feeds it from the running game (play/audio.ts), /watch from a recording
// (labs/demo/sound.ts); each says what the mixer asks of a client through a `MixerWorld`.
//
// The mixer reads a file at once (FS_LoadFile) and the pak is read asynchronously, so a sound is
// read ahead with `preload` as soon as its name is known; one asked for before its bytes arrive
// stays silent that once, as S_LoadSound's "Couldn't load" does.
//
// A browser lets a page make sound only after the person has pressed something on it, so the
// context starts suspended and `resume` is called from a press. Nothing is started before then, so
// no burst of queued sound comes out at the first click.
import { ClientSound, webAudioDevice, type SoundHost, type WebAudioDevice } from '@quake2ts/client';
import { decodeOgg, type FileSource } from '@quake2ts/engine';
import { Original } from '@quake2ts/shared';

/** Encodes decoded multi-channel float PCM into a standard mono 16-bit little-endian RIFF WAV. */
export function encodeMonoWav16(channelData: readonly Float32Array[], sampleRate: number): Uint8Array {
  const channels = channelData.length;
  const numSamples = channels > 0 ? channelData[0]!.length : 0;
  const dataSize = numSamples * 2;
  const out = new Uint8Array(44 + dataSize);
  const dv = new DataView(out.buffer);
  const writeTag = (off: number, tag: string) => {
    for (let i = 0; i < 4; i++) out[off + i] = tag.charCodeAt(i);
  };
  const rate = Math.max(1, Math.round(sampleRate));
  writeTag(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeTag(36, 'data');
  dv.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      sum += channelData[c]![i] ?? 0;
    }
    const clamped = Math.max(-1, Math.min(1, sum / channels));
    dv.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return out;
}

/**
 * Reads a sound file preferring the exact requested path (`.wav` wins for original paks/mods),
 * falling back to `.ogg` decoded via WASM Ogg Vorbis and re-wrapped as 16-bit mono PCM WAV.
 */
export async function readSoundWithOggFallback(source: FileSource, path: string): Promise<Uint8Array | null> {
  if (!source.hasFile || source.hasFile(path)) {
    try {
      return await source.readFile(path);
    } catch {
      // fall through to Ogg Vorbis fallback
    }
  }
  if (!path.toLowerCase().endsWith('.wav')) {
    return null;
  }
  const oggPath = path.slice(0, -4) + '.ogg';
  if (source.hasFile && !source.hasFile(oggPath)) {
    return null;
  }
  let oggBytes: Uint8Array;
  try {
    oggBytes = await source.readFile(oggPath);
  } catch {
    return null;
  }
  try {
    const exactBuffer = oggBytes.buffer.slice(oggBytes.byteOffset, oggBytes.byteOffset + oggBytes.byteLength) as ArrayBuffer;
    const decoded = await decodeOgg(exactBuffer);
    return encodeMonoWav16(decoded.channelData, decoded.sampleRate);
  } catch (err) {
    console.warn(`Failed to decode Ogg sound ${oggPath}:`, err);
    return null;
  }
}

export type V3 = [number, number, number];
export const v3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

/** s_mixahead: the original's 0.2 s suits a sound card's DMA; a page draws often enough for half of it. */
const MIX_AHEAD = 0.1;
/** s_volume's default. */
const VOLUME = 0.7;

/** What the mixer reads from the client (cl, cl_entities, CS_SOUNDS). */
export interface MixerWorld {
  /** cl.playernum: the listener's own entity is playernum + 1, always at full volume. */
  playernum(): number;
  /** cl.frame.servertime, in milliseconds. */
  servertime(): number;
  /** Where an entity is, for a sound that follows it. */
  entityOrigin(entity: number): V3;
  /** The sound a CS_SOUNDS index names ("world/amb7.wav"). */
  soundName(index: number): string | undefined;
  /** The entities in this frame with a loop sound (s.sound), as the server sent them to this listener. */
  loopSounds(listener: V3): { origin: V3; sound: number }[];
}

/** A sound to start, as S_StartSound takes it, by name. */
export interface StartSound {
  readonly name: string;
  /** A fixed point, or null to follow the entity. */
  readonly origin: V3 | null;
  readonly entity: number;
  readonly channel: number;
  /** 0 to 1. */
  readonly volume: number;
  /** ATTN_NONE 0, ATTN_NORM 1, ATTN_IDLE 2, ATTN_STATIC 3. */
  readonly attenuation: number;
  /** Seconds after the frame's time. */
  readonly timeofs: number;
}

export class PageMixer {
  private readonly snd: ClientSound;
  private readonly device: WebAudioDevice;
  private readonly gain: GainNode;
  private readonly files = new Map<string, Uint8Array>();
  private readonly reading = new Set<string>();

  private constructor(
    private readonly context: AudioContext,
    private readonly source: FileSource,
    world: MixerWorld,
  ) {
    this.gain = context.createGain();
    this.gain.connect(context.destination);
    this.device = webAudioDevice(context, 1 << 17, this.gain);
    const host: SoundHost = {
      active: true,
      disableScreen: false,
      soundPrepped: true,
      get playernum() {
        return world.playernum();
      },
      get servertime() {
        return world.servertime();
      },
      entityOrigin: (n) => world.entityOrigin(n),
      entityNumber: (n) => n,
      frameEntities: () => world.loopSounds(this.snd.listener_origin),
      soundPrecache: (index) => {
        const name = world.soundName(index);
        return name ? this.snd.registerSound(name) : null;
      },
      // Only the player's skin is read (S_RegisterSexedSound); with none, the male's sounds play.
      configstring: () => '',
      loadFile: (path) => this.read(path),
    };
    this.snd = new ClientSound(host, this.device, { volume: VOLUME, mixahead: MIX_AHEAD });
  }

  /** A suspended context and the mixer, or null in a browser with no Web Audio. */
  static create(source: FileSource, world: MixerWorld): PageMixer | null {
    const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return null;
    try {
      return new PageMixer(new Context({ latencyHint: 'interactive' }), source, world);
    } catch {
      return null;
    }
  }

  /** Lets the page make sound: call it from a click or key press. */
  resume(): void {
    if (this.context.state !== 'running') void this.context.resume().catch(() => undefined);
  }

  /** The AudioContext's state: "suspended" until a press, then "running". */
  get state(): string {
    return this.context.state;
  }

  get running(): boolean {
    return this.context.state === 'running';
  }

  setMuted(muted: boolean): void {
    this.gain.gain.value = muted ? 0 : 1;
  }

  /** Stops the sound for good, as the page is left. */
  close(): void {
    void this.context.close().catch(() => undefined);
  }

  /** S_StopAllSounds, as a new map or a seek does. */
  stopAll(): void {
    this.snd.stopAllSounds();
  }

  /**
   * Starts reading a sound so it is there when it plays: `name` as CS_SOUNDS has it, the player
   * model's own ("*pain50_1.wav") read as the male's (players/ is not in the demo's pak).
   */
  preload(name: string): void {
    this.read(name.startsWith('*') ? `sound/player/male/${name.slice(1)}` : `sound/${name}`);
  }

  /** S_StartSound. */
  start(s: StartSound): void {
    if (!s.name || !this.running) return;
    this.preload(s.name);
    this.snd.startSound(s.origin, s.entity, s.channel, this.snd.registerSound(s.name), s.volume, s.attenuation, s.timeofs);
  }

  /** S_Update with the listener at `origin`, looking along `angles` (pitch, yaw, roll in degrees), and the painted span played. */
  update(origin: V3, angles: V3): void {
    if (!this.running) return;
    const { forward, right, up } = Original.angleVectors(angles);
    const from = this.snd.paintedtime;
    this.snd.update(origin, forward, right, up);
    this.device.submit(Math.max(from, this.snd.soundtime), this.snd.paintedtime);
  }

  /** The bytes of a file read already, or null after starting to read it. */
  private read(path: string): Uint8Array | null {
    const bytes = this.files.get(path);
    if (bytes) return bytes;
    if (!this.reading.has(path)) {
      this.reading.add(path);
      readSoundWithOggFallback(this.source, path).then(
        (data) => {
          if (data) this.files.set(path, data);
        },
        () => undefined, // a missing sound stays silent
      );
    }
    return null;
  }
}
