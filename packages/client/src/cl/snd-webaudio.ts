// A browser's sound card for ClientSound: SNDDMA_* over the Web Audio API.
//
// id's DMA drivers hand the mixer a ring the hardware plays round and say how far it has played
// (SNDDMA_GetDMAPos). A page cannot read where the audio thread is in a buffer it shares, short of an
// AudioWorklet and SharedArrayBuffer (which needs cross-origin isolation), so the ring here is played
// the other way round: the position is the AudioContext's clock, and each span the mixer paints is
// copied out and scheduled to start at the exact time its first sample is due. Spans are scheduled
// end to end on the context's own sample clock, so they join without a gap.
//
// The mixer paints s_mixahead ahead of the clock, which is how far ahead a span is queued. When the
// page stops drawing (a hidden tab) the clock runs on without it; the device lets its position move
// at most a quarter of the ring between calls, and slides its start time forward by what it skipped,
// so GetSoundtime never misses a wrap and the next spans are scheduled from now, not in the past.
// When GetSoundtime chops its count (after 2^30 pairs, about six hours at 48 kHz) this count is
// moved back by the same whole rings.
import type { SoundDevice } from './snd.js';

/** The parts of an AudioContext the device uses (so a test can give it a fake). */
export interface AudioOut {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
}

export interface WebAudioDevice extends SoundDevice {
  /**
   * Plays what the mixer painted from `from` up to `to` (ClientSound's sample count, in stereo pairs):
   * call it after each ClientSound.update with the paintedtime from before the update and after it.
   */
  submit(from: number, to: number): void;
}

/** A device at the context's rate whose ring holds `samples` mono samples (a power of two). */
export function webAudioDevice(out: AudioOut, samples = 1 << 17, gain?: AudioNode): WebAudioDevice {
  const speed = Math.round(out.sampleRate);
  const buffer = new Int16Array(samples);
  const pairs = samples >> 1;
  const mask = pairs - 1;
  const maxStep = pairs >> 2;
  const destination = gain ?? out.destination;
  /** The context time pair 0 plays at; moved forward past any time the page did not run. */
  let base = out.currentTime;
  /** Pairs played, counted from `base`. */
  let played = 0;
  /** The pair the next submitted span starts at, so spans are never queued twice. */
  let queued = 0;

  const startOf = (pair: number) => base + pair / speed;

  return {
    channels: 2,
    samples,
    submissionChunk: 1,
    speed,
    buffer,
    getDmaPos() {
      let now = Math.floor((out.currentTime - base) * speed);
      if (now - played > maxStep) {
        base = out.currentTime - (played + maxStep) / speed;
        now = played + maxStep;
      }
      if (now > played) played = now;
      return (played * 2) % samples;
    },
    submit(from, to) {
      // ClientSound's count started again (GetSoundtime chops it after 2^30 pairs, keeping only the
      // position in the ring): move this count back by the same whole rings, so the two agree again
      if (from < queued - pairs) {
        const shift = played - (played & mask);
        base += shift / speed;
        played -= shift;
        queued = Math.max(0, queued - shift);
      }
      let start = Math.max(from, queued);
      // whatever is already due has missed its time
      const due = Math.ceil((out.currentTime - base) * speed);
      if (start < due) start = due;
      if (to <= start) return;
      const length = Math.min(to - start, pairs);
      const chunk = out.createBuffer(2, length, speed);
      const left = chunk.getChannelData(0);
      const right = chunk.getChannelData(1);
      for (let i = 0; i < length; i++) {
        const at = ((start + i) & mask) * 2;
        left[i] = buffer[at]! / 32768;
        right[i] = buffer[at + 1]! / 32768;
      }
      const source = out.createBufferSource();
      source.buffer = chunk;
      source.connect(destination);
      source.start(startOf(start));
      queued = start + length;
    },
  };
}
