import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoutes } from 'strata-react/testing';
import { Camera, getRenderPresetConfig, loadPalette, parseBsp, parseRenderQualityPreset, prepareModels, type FileSource } from '@quake2ts/engine';
import { PakArchive } from '@quake2ts/formats';
import { LocalHost } from '@quake2ts/server';
import { routes } from '../src/routes';
import { PlayScene } from '../src/play/scene';
import {
  SoftAssetCache,
  classifyEnhancedParticle,
  createPlayRendererBackend,
  parseRendererKind,
  softResolution,
} from '../src/play/rendererBackend';
import { demoPak } from './setup';

const render = (route: string) => renderRoutes(routes, { route, toasts: false });
const wait = { timeout: 10_000 };

function makePakFileSource(): FileSource {
  const pak = PakArchive.fromArrayBuffer(
    'pak.pak',
    demoPak.buffer.slice(demoPak.byteOffset, demoPak.byteOffset + demoPak.byteLength) as ArrayBuffer,
  );
  return {
    async readFile(path: string): Promise<Uint8Array> {
      if (!pak.getEntry(path)) throw new Error(`Missing ${path}`);
      return pak.readFile(path);
    },
  };
}

function makeMockCanvas(width = 640, height = 360, with2d = true) {
  let lastImage: { width: number; height: number; data: Uint8ClampedArray } | null = null;
  const ctx2d = with2d
    ? {
        createImageData(w: number, h: number) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData(img: { width: number; height: number; data: Uint8ClampedArray }) {
          lastImage = img;
        },
      }
    : null;
  const canvas = {
    width,
    height,
    getContext(id: string) {
      if (id === '2d') return ctx2d;
      return null;
    },
  } as unknown as HTMLCanvasElement;
  return { canvas, getLastImage: () => lastImage };
}

describe('renderer backend helpers', () => {
  it('parses renderer kind values and defaults unknown values to webgl', () => {
    expect(parseRendererKind(null)).toBe('webgl');
    expect(parseRendererKind(undefined)).toBe('webgl');
    expect(parseRendererKind('webgl')).toBe('webgl');
    expect(parseRendererKind('unknown')).toBe('webgl');
    expect(parseRendererKind('webgpu')).toBe('webgpu');
    expect(parseRendererKind('soft')).toBe('soft');
  });

  it('parses render quality presets and applies classic vs enhanced software resolution caps', () => {
    expect(parseRenderQualityPreset(null)).toBe('classic');
    expect(parseRenderQualityPreset('unknown')).toBe('classic');
    expect(parseRenderQualityPreset('classic')).toBe('classic');
    expect(parseRenderQualityPreset('enhanced')).toBe('enhanced');

    const classic = getRenderPresetConfig('classic');
    expect(classic.bloom).toBe(false);
    expect(classic.softPixelated).toBe(true);
    expect(softResolution(1280, 720, classic.softMaxHeight, classic.softMaxWidth)).toEqual({ width: 640, height: 360 });

    const enhanced = getRenderPresetConfig('enhanced');
    expect(enhanced.bloom).toBe(true);
    expect(enhanced.bloomIntensity).toBeCloseTo(0.45);
    expect(enhanced.softPixelated).toBe(false);
    expect(softResolution(1280, 720, enhanced.softMaxHeight, enhanced.softMaxWidth)).toEqual({ width: 960, height: 540 });
  });

  it('caps software resolution while preserving aspect ratio and avoiding upscaling', () => {
    expect(softResolution(1280, 720)).toEqual({ width: 640, height: 360 });
    expect(softResolution(1920, 1080)).toEqual({ width: 640, height: 360 });
    expect(softResolution(640, 480)).toEqual({ width: 480, height: 360 });
    expect(softResolution(320, 240)).toEqual({ width: 320, height: 240 });
    expect(softResolution(0, -5)).toEqual({ width: 1, height: 1 });
    expect(softResolution(2560, 400)).toEqual({ width: 1024, height: 160 });
  });

  it('caches SoftAssetCache lookups case-insensitively and returns null for missing files', async () => {
    const cache = new SoftAssetCache();
    const files: FileSource = {
      async readFile(path) {
        if (path === 'pics/colormap.pcx') return Uint8Array.from([1, 2, 3]);
        throw new Error('not found');
      },
    };
    await cache.preloadMany(files, ['pics/colormap.pcx', 'pics/missing.pcx']);
    expect(cache.readFile('/PICS/Colormap.PCX')).toEqual(Uint8Array.from([1, 2, 3]));
    expect(cache.readFile('pics/missing.pcx')).toBeNull();
  });

  it('throws a clear error when WebGPU is unavailable', async () => {
    const files = makePakFileSource();
    const bspBytes = await files.readFile('maps/demo1.bsp');
    const bsp = parseBsp(bspBytes.buffer.slice(bspBytes.byteOffset, bspBytes.byteOffset + bspBytes.byteLength) as ArrayBuffer);
    const palette = await loadPalette(files);
    const { canvas } = makeMockCanvas(640, 360, false);

    await expect(
      createPlayRendererBackend('webgpu', { canvas, files, map: 'demo1', bsp, bspBytes, palette }),
    ).rejects.toThrow(/WebGPU/i);
  });

  it('renders a live demo1 PlayScene frame through the ref_soft software backend', async () => {
    const pak = PakArchive.fromArrayBuffer(
      'pak.pak',
      demoPak.buffer.slice(demoPak.byteOffset, demoPak.byteOffset + demoPak.byteLength) as ArrayBuffer,
    );
    const files = makePakFileSource();
    const bspBytes = await files.readFile('maps/demo1.bsp');
    const bsp = parseBsp(bspBytes.buffer.slice(bspBytes.byteOffset, bspBytes.byteOffset + bspBytes.byteLength) as ArrayBuffer);
    const palette = await loadPalette(files);
    const { canvas, getLastImage } = makeMockCanvas(320, 240, true);

    const backend = await createPlayRendererBackend('soft', {
      canvas,
      files,
      map: 'demo1',
      bsp,
      bspBytes,
      palette,
    });
    expect(backend.kind).toBe('soft');

    const host = new LocalHost({ readFile: (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined) });
    host.command('map demo1');
    host.run(1);

    const scene = new PlayScene(host);
    const modelNames = scene.newModels();
    const prepared = await prepareModels(files, modelNames);
    await backend.uploadModels(prepared, modelNames);
    for (const [name, model] of prepared.models) scene.models.set(name, model);
    for (const [name, sprite] of prepared.sprites) scene.sprites.set(name, sprite);

    const frame = scene.build(0.5, 0.025, 500, { pitch: 0, yaw: host.player?.angles.y ?? 0 });
    const camera = new Camera(canvas.width, canvas.height);
    backend.render(frame, camera, 0.025, false);

    const img = getLastImage();
    expect(img).not.toBeNull();
    expect(img!.width).toBe(320);
    expect(img!.height).toBe(240);

    const distinctColors = new Set<number>();
    let nonBlackPixels = 0;
    for (let i = 0; i < img!.data.length; i += 4) {
      const r = img!.data[i]!;
      const g = img!.data[i + 1]!;
      const b = img!.data[i + 2]!;
      const a = img!.data[i + 3]!;
      expect(a).toBe(255);
      if (r || g || b) nonBlackPixels++;
      distinctColors.add((r << 16) | (g << 8) | b);
    }
    expect(nonBlackPixels).toBeGreaterThan(10_000);
    // The committed fixture pak.pak omits demo1's .wal textures, so walls draw r_notexture_mip's 2-color checkerboard (0 / 255).
    expect(distinctColors.size).toBeGreaterThanOrEqual(2);

    backend.resize(1280, 720);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
    backend.render(frame, camera, 0.025, false);
    const resized = getLastImage();
    expect(resized!.width).toBe(640);
    expect(resized!.height).toBe(360);
    backend.dispose();
  }, 30_000);
});

describe('renderer selector UI', () => {
  it('lets /play switch between webgl, webgpu, and soft and syncs the renderer query param', async () => {
    const { router } = render('/play?map=none');
    const select = await screen.findByRole('combobox', { name: 'Renderer' }, wait);
    expect(select).toHaveValue('webgl');
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.value)).toEqual(['webgl', 'webgpu', 'soft']);

    await userEvent.selectOptions(select, 'soft');
    await waitFor(() => expect(router.state.location.search).toContain('renderer=soft'));
    expect(select).toHaveValue('soft');

    await userEvent.selectOptions(select, 'webgpu');
    await waitFor(() => expect(router.state.location.search).toContain('renderer=webgpu'));
    expect(select).toHaveValue('webgpu');

    await userEvent.selectOptions(select, 'webgl');
    await waitFor(() => expect(router.state.location.search).not.toContain('renderer='));
    expect(select).toHaveValue('webgl');
  });

  it('includes the chosen renderer in the /deathmatch Play link', async () => {
    render('/deathmatch');
    const select = await screen.findByRole('combobox', { name: 'Renderer' }, wait);
    expect(select).toHaveValue('webgl');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).not.toContain('renderer=');

    await userEvent.selectOptions(select, 'soft');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).toContain('renderer=soft');

    await userEvent.selectOptions(select, 'webgpu');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).toContain('renderer=webgpu');

    await userEvent.selectOptions(select, 'webgl');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).not.toContain('renderer=');
  });

  it('lets /play and /deathmatch switch render quality between classic and enhanced', async () => {
    const { router } = render('/play?map=none');
    const quality = await screen.findByRole('combobox', { name: 'Render quality' }, wait);
    expect(quality).toHaveValue('classic');
    expect(Array.from((quality as HTMLSelectElement).options).map((o) => o.value)).toEqual(['classic', 'enhanced']);

    await userEvent.selectOptions(quality, 'enhanced');
    await waitFor(() => expect(router.state.location.search).toContain('preset=enhanced'));
    await userEvent.selectOptions(quality, 'classic');
    await waitFor(() => expect(router.state.location.search).not.toContain('preset='));
  });

  it('includes preset=enhanced in the /deathmatch Play link when enhanced is selected', async () => {
    render('/deathmatch');
    const quality = await screen.findByRole('combobox', { name: 'Render quality' }, wait);
    expect(quality).toHaveValue('classic');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).not.toContain('preset=');

    await userEvent.selectOptions(quality, 'enhanced');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).toContain('preset=enhanced');

    await userEvent.selectOptions(quality, 'classic');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).not.toContain('preset=');
  });

  it('lets /play toggle HD textures and syncs the hd=0 query param', async () => {
    const { router } = render('/play?map=none');
    const toggle = await screen.findByRole('button', { name: 'HD' }, wait);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(router.state.location.search).not.toContain('hd=0');

    await userEvent.click(toggle);
    await waitFor(() => expect(router.state.location.search).toContain('hd=0'));
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(toggle);
    await waitFor(() => expect(router.state.location.search).not.toContain('hd=0'));
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it('classifies bright sparks/explosions as additive and blood/smoke as alpha in enhanced mode', () => {
    expect(classifyEnhancedParticle(1.0, 0.7, 0.1)).toEqual({ blendMode: 'additive', size: 3.4 });
    expect(classifyEnhancedParticle(0.2, 0.85, 1.0)).toEqual({ blendMode: 'additive', size: 3.4 });
    expect(classifyEnhancedParticle(0.95, 0.9, 0.7)).toEqual({ blendMode: 'additive', size: 3.4 });
    expect(classifyEnhancedParticle(0.55, 0.05, 0.05)).toEqual({ blendMode: 'alpha', size: 2.5 });
    expect(classifyEnhancedParticle(0.45, 0.45, 0.45)).toEqual({ blendMode: 'alpha', size: 2.5 });
  });
});
