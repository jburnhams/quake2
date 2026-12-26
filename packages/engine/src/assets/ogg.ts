import { OggVorbisDecoder } from '@wasm-audio-decoders/ogg-vorbis';

export interface OggAudio {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitDepth: number;
  readonly channelData: readonly Float32Array[];
}

export class OggDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OggDecodeError';
  }
}

export async function decodeOgg(buffer: ArrayBuffer, decoder?: OggVorbisDecoder): Promise<OggAudio> {
  const ownsDecoder = !decoder;
  const instance = decoder ?? new OggVorbisDecoder();
  try {
    await instance.ready;
    const result = await instance.decode(new Uint8Array(buffer));

    const errors = (result as { errors?: { message: string }[] }).errors;
    if (errors && errors.length > 0) {
      throw new OggDecodeError(errors.map((err) => err.message).join('; '));
    }

    return {
      sampleRate: result.sampleRate,
      channels: result.channelData.length,
      bitDepth: result.bitDepth,
      channelData: result.channelData,
    };
  } finally {
    if (ownsDecoder && typeof (instance as { free?: () => void }).free === 'function') {
      (instance as { free: () => void }).free();
    }
  }
}
