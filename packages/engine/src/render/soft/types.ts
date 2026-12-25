export type SoftImageType = 'skin' | 'sprite' | 'wall' | 'pic' | 'sky';

export interface SoftImage {
  name: string;
  type: SoftImageType;
  width: number;
  height: number;
  transparent: boolean;
  registrationSequence: number;
  pixels: Uint8Array[];
}

export interface SoftVidDef {
  width: number;
  height: number;
  rowbytes: number;
  buffer: Uint8Array;
  colormap: Uint8Array;
  alphamap: Uint8Array;
}

export interface SoftFileSource {
  readFile(path: string): Uint8Array | null;
}

export type SoftDrawCmd =
  | ['pic', number, number, string]
  | ['stretch', number, number, number, number, string]
  | ['char', number, number, number]
  | ['tile', number, number, number, number, string]
  | ['fill', number, number, number, number, number]
  | ['fade'];

export interface VidModeInfo {
  readonly description: string;
  readonly width: number;
  readonly height: number;
  readonly mode: number;
}

export const VID_MODES: readonly VidModeInfo[] = [
  { description: 'Mode 0: 320x240', width: 320, height: 240, mode: 0 },
  { description: 'Mode 1: 400x300', width: 400, height: 300, mode: 1 },
  { description: 'Mode 2: 512x384', width: 512, height: 384, mode: 2 },
  { description: 'Mode 3: 640x480', width: 640, height: 480, mode: 3 },
  { description: 'Mode 4: 800x600', width: 800, height: 600, mode: 4 },
  { description: 'Mode 5: 960x720', width: 960, height: 720, mode: 5 },
  { description: 'Mode 6: 1024x768', width: 1024, height: 768, mode: 6 },
  { description: 'Mode 7: 1152x864', width: 1152, height: 864, mode: 7 },
  { description: 'Mode 8: 1280x960', width: 1280, height: 960, mode: 8 },
  { description: 'Mode 9: 1600x1200', width: 1600, height: 1200, mode: 9 },
];

export function getVidModeInfo(mode: number): VidModeInfo | null {
  const m = Math.trunc(mode);
  if (m < 0 || m >= VID_MODES.length) {
    return null;
  }
  return VID_MODES[m]!;
}

export const TRANSPARENT_COLOR = 255;
export const VID_CBITS = 6;
export const VID_GRADES = 1 << VID_CBITS; // 64
export const MAX_RIMAGES = 1024;
export const MAX_QPATH = 64;
