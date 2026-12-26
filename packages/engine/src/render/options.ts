export interface RenderOptions {
  wireframe?: boolean;
  showLightmaps?: boolean; // If false, lightmaps are disabled (fullbright or diffuse only)
  showSkybox?: boolean;
  showBounds?: boolean;
  showNormals?: boolean;
  cullingEnabled?: boolean;
}

export type RenderQualityPreset = 'classic' | 'enhanced';

export interface RenderPresetConfig {
  readonly preset: RenderQualityPreset;
  readonly bloom: boolean;
  readonly bloomIntensity: number;
  readonly enhancedLighting: boolean;
  readonly anisotropy: number;
  readonly tonemap: boolean;
  readonly atmosphericFog: boolean;
  readonly contactShadows: boolean;
  readonly softMaxHeight: number;
  readonly softMaxWidth: number;
  readonly softPixelated: boolean;
  readonly underwaterWarp: boolean;
}

export const RENDER_PRESET_CHOICES: readonly { readonly id: RenderQualityPreset; readonly label: string }[] = [
  { id: 'classic', label: 'Classic (Exact Parity)' },
  { id: 'enhanced', label: 'Enhanced' },
];

export function parseRenderQualityPreset(value: string | null | undefined): RenderQualityPreset {
  return value === 'enhanced' ? 'enhanced' : 'classic';
}

export function getRenderPresetConfig(preset: RenderQualityPreset): RenderPresetConfig {
  if (preset === 'enhanced') {
    return {
      preset: 'enhanced',
      bloom: true,
      bloomIntensity: 0.45,
      enhancedLighting: true,
      anisotropy: 16,
      tonemap: true,
      atmosphericFog: true,
      contactShadows: true,
      softMaxHeight: 540,
      softMaxWidth: 960,
      softPixelated: false,
      underwaterWarp: true,
    };
  }
  return {
    preset: 'classic',
    bloom: false,
    bloomIntensity: 0,
    enhancedLighting: false,
    anisotropy: 1,
    tonemap: false,
    atmosphericFog: false,
    contactShadows: false,
    softMaxHeight: 360,
    softMaxWidth: 640,
    softPixelated: true,
    underwaterWarp: true,
  };
}
