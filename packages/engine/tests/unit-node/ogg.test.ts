import { describe, expect, it, vi } from 'vitest';
import { decodeOgg, OggDecodeError } from '../../src/assets/ogg.js';
import { OggVorbisDecoder } from '@wasm-audio-decoders/ogg-vorbis';

class StubDecoder implements Partial<OggVorbisDecoder> {
  readonly ready = Promise.resolve();
  readonly free = vi.fn();
  decode(): unknown {
    return {
      channelData: [new Float32Array([0, 1, 0])],
      samplesDecoded: 3,
      sampleRate: 22050,
      bitDepth: 16,
      errors: [],
    };
  }
}

class ErrorDecoder implements Partial<OggVorbisDecoder> {
  readonly ready = Promise.resolve();
  readonly free = vi.fn();
  decode(): unknown {
    return {
      channelData: [],
      samplesDecoded: 0,
      sampleRate: 0,
      bitDepth: 0,
      errors: [{ message: 'decode failed' }],
    };
  }
}

describe('OGG loader', () => {
  it('decodes via injected decoder without freeing caller-owned decoder', async () => {
    const decoder = new StubDecoder();
    const audio = await decodeOgg(new Uint8Array([1, 2, 3]).buffer, decoder as unknown as OggVorbisDecoder);
    expect(audio.sampleRate).toBe(22050);
    expect(audio.channelData[0]).toHaveLength(3);
    expect(decoder.free).not.toHaveBeenCalled();
  });

  it('throws on decoder errors without freeing caller-owned decoder', async () => {
    const decoder = new ErrorDecoder();
    await expect(decodeOgg(new ArrayBuffer(0), decoder as unknown as OggVorbisDecoder)).rejects.toBeInstanceOf(OggDecodeError);
    expect(decoder.free).not.toHaveBeenCalled();
  });

  it('frees internally constructed decoder on success and on error', async () => {
    const proto = OggVorbisDecoder.prototype as unknown as {
      ready: Promise<void>;
      decode: () => unknown;
      free: () => void;
    };
    const freeSpy = vi.spyOn(proto, 'free').mockImplementation(() => undefined);
    const decodeSpy = vi.spyOn(proto, 'decode').mockReturnValueOnce({
      channelData: [new Float32Array([0, 1])],
      samplesDecoded: 2,
      sampleRate: 22050,
      bitDepth: 16,
      errors: [],
    }).mockReturnValueOnce({
      channelData: [],
      samplesDecoded: 0,
      sampleRate: 0,
      bitDepth: 0,
      errors: [{ message: 'bad ogg' }],
    });
    const origReady = Object.getOwnPropertyDescriptor(proto, 'ready');
    Object.defineProperty(proto, 'ready', { configurable: true, get: () => Promise.resolve() });
    try {
      const ok = await decodeOgg(new Uint8Array([1, 2]).buffer);
      expect(ok.sampleRate).toBe(22050);
      expect(freeSpy).toHaveBeenCalledTimes(1);

      await expect(decodeOgg(new Uint8Array([3, 4]).buffer)).rejects.toBeInstanceOf(OggDecodeError);
      expect(freeSpy).toHaveBeenCalledTimes(2);
    } finally {
      freeSpy.mockRestore();
      decodeSpy.mockRestore();
      if (origReady) Object.defineProperty(proto, 'ready', origReady);
      else delete (proto as { ready?: unknown }).ready;
    }
  });
});
