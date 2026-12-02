// The browser's device for the mixer: its position is the AudioContext's clock, and each span the
// mixer paints is scheduled to start when its first sample is due, end to end.
import { describe, expect, it } from 'vitest';
import { webAudioDevice, type AudioOut } from '../../src/cl/snd-webaudio.js';

type Scheduled = { at: number; left: Float32Array; right: Float32Array };

function fakeOut(rate = 48000) {
  const scheduled: Scheduled[] = [];
  const out = {
    currentTime: 0,
    sampleRate: rate,
    destination: {} as AudioNode,
    createBuffer(_channels: number, length: number) {
      const data = [new Float32Array(length), new Float32Array(length)];
      return { length, getChannelData: (c: number) => data[c] } as unknown as AudioBuffer;
    },
    createBufferSource() {
      const node = {
        buffer: null as AudioBuffer | null,
        connect() {},
        start(at: number) {
          scheduled.push({ at, left: node.buffer!.getChannelData(0), right: node.buffer!.getChannelData(1) });
        },
      };
      return node as unknown as AudioBufferSourceNode;
    },
  };
  return { out: out as AudioOut & { currentTime: number }, scheduled };
}

describe('webAudioDevice', () => {
  it("reads the context's clock as the position in the ring", () => {
    const { out } = fakeOut();
    const device = webAudioDevice(out, 1 << 12);
    expect(device.speed).toBe(48000);
    out.currentTime = 0.01; // 480 pairs
    expect(device.getDmaPos()).toBe(960);
    out.currentTime = 0.02;
    expect(device.getDmaPos()).toBe(1920);
    out.currentTime = 0.03; // 1440 pairs: round the ring of 2048 mono samples
    expect(device.getDmaPos()).toBe((1440 * 2) % 4096);
  });

  it('schedules painted spans end to end, each at the time its first pair is due', () => {
    const { out, scheduled } = fakeOut();
    const device = webAudioDevice(out, 1 << 12);
    for (let i = 0; i < 400; i++) device.buffer[i] = i * 10;
    device.submit(0, 100);
    device.submit(100, 200);
    device.submit(150, 200); // already queued
    expect(scheduled.map((s) => s.at)).toEqual([0, 100 / 48000]);
    expect(scheduled[1]!.left[0]).toBeCloseTo(2000 / 32768, 6);
    expect(scheduled[1]!.right[0]).toBeCloseTo(2010 / 32768, 6);
  });

  it('drops what is already due, and moves on past time the page did not run without missing a wrap', () => {
    const { out, scheduled } = fakeOut();
    const device = webAudioDevice(out, 1 << 12); // 2048 pairs, so at most 512 a call
    out.currentTime = 0.002; // 96 pairs in
    device.submit(0, 200);
    expect(scheduled[0]!.at).toBeCloseTo(96 / 48000);
    expect(scheduled[0]!.left.length).toBe(104);

    out.currentTime = 10; // a hidden tab: the clock ran on
    device.getDmaPos();
    // the device moved 512 pairs, and pair 96 + 512 is due now
    device.submit(608, 700);
    expect(scheduled[1]!.at).toBeCloseTo(10);
    expect(scheduled[1]!.left.length).toBe(92);
  });

  it("follows the mixer when it chops its count after 2^30 pairs (GetSoundtime)", () => {
    const { out, scheduled } = fakeOut();
    const device = webAudioDevice(out); // 65,536 pairs
    const step = 16384 / 48000; // a quarter of the ring a call, so no wrap is missed
    while (out.currentTime * 48000 < 2 ** 30 + 1000) {
      out.currentTime += step;
      device.getDmaPos();
    }
    const long = Math.ceil(out.currentTime * 48000);
    device.submit(long + 10, long + 110); // still on the long count
    // the chop: the mixer's count is now the position in the ring, and it paints on from one ring (S_Update_)
    const pos = device.getDmaPos() / 2;
    device.submit(65536, 65536 + 100);
    expect(scheduled).toHaveLength(2);
    expect(scheduled[1]!.at - out.currentTime).toBeCloseTo((65536 - pos) / 48000, 4);
    expect(scheduled[1]!.left.length).toBe(100);
  });
});
