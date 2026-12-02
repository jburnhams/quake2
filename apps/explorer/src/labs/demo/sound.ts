// /watch's sound: the page's mixer (audio/mixer.ts) playing what the recording heard, as the
// player's clock moves. Each sound the timeline kept (svc_sound, and the client's own for muzzle
// flashes and impacts) starts when the clock passes its frame's time, and each entity's loop sound
// (s.sound) in the frame at the clock is summed in, from where the recorded player stood and looked.
//
// The recording is a video here, so the sound behaves as a video's does: it plays only while the
// clock plays, a pause or a seek stops everything that was sounding (S_StopAllSounds), and playing on
// from a seek starts with what comes next rather than replaying what was skipped.
import type { FileSource } from '@quake2ts/engine';
import { PageMixer, v3 } from '../../audio/mixer';
import { frameIndexAt, type DemoTimeline, type DemoView } from './timeline';

/** A jump in the clock longer than this between two updates is a seek, not playing. */
const SEEK_SECONDS = 0.5;

export class DemoAudio {
  /** The clock at the last update, or null when stopped. */
  private last: number | null = null;
  /** The frame the clock is in, whose entities sound. */
  private frame = 0;

  private constructor(
    private readonly mixer: PageMixer,
    private readonly demo: DemoTimeline,
  ) {
    for (const s of demo.sounds) mixer.preload(s.name);
    for (const f of demo.frames) {
      for (const e of f.entities.values()) {
        const name = e.sound ? demo.soundName(e.sound) : undefined;
        if (name) mixer.preload(name);
      }
    }
  }

  /** The recording's sound, or null in a browser with no Web Audio. */
  static create(files: FileSource, demo: DemoTimeline): DemoAudio | null {
    let audio: DemoAudio | null = null;
    const entities = () => audio ? demo.frames[audio.frame]!.entities : new Map();
    const mixer = PageMixer.create(files, {
      playernum: () => demo.viewer - 1,
      servertime: () => (audio?.last ?? 0) * 1000,
      entityOrigin: (n) => {
        const e = entities().get(n);
        return e ? v3(e.origin) : [0, 0, 0];
      },
      soundName: (index) => demo.soundName(index),
      loopSounds: () => [...entities().values()].filter((e) => e.sound).map((e) => ({ origin: v3(e.origin), sound: e.sound })),
    });
    if (mixer) audio = new DemoAudio(mixer, demo);
    return audio;
  }

  resume(): void {
    this.mixer.resume();
  }

  setMuted(muted: boolean): void {
    this.mixer.setMuted(muted);
  }

  close(): void {
    this.mixer.close();
  }

  /** The clock is at `time` and playing or not; `view` is the recording there (the listener's place). */
  at(time: number, playing: boolean, view: DemoView): void {
    if (!playing) {
      if (this.last !== null) this.mixer.stopAll();
      this.last = null;
      return;
    }
    const last = this.last;
    this.last = time;
    this.frame = frameIndexAt(this.demo.frames, time);
    if (last !== null && (time < last || time - last > SEEK_SECONDS)) {
      this.mixer.stopAll();
    } else {
      // from a standstill, what was recorded on the frame the clock stands on is heard too
      const after = last ?? time - 0.001;
      for (const s of this.demo.sounds) {
        if (s.time <= after) continue;
        if (s.time > time) break;
        this.mixer.start({ ...s, origin: s.origin ? v3(s.origin) : null });
      }
    }
    this.mixer.update(v3(view.eye), v3(view.angles));
  }
}
