import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { FileSource } from '@quake2ts/engine';
import { PakArchive } from '@quake2ts/formats';
import { LocalHost } from '@quake2ts/server';
import { hudDigitNames, readPlayerHud, type PlayerHudSnapshot } from '../src/play/hud';
import { HudPicCache, normalizePicStem } from '../src/play/hudPics';
import { StatusBar } from '../src/play/StatusBar';
import { demoPak } from './setup';

function startDemo1(): LocalHost {
  const pak = PakArchive.fromArrayBuffer(
    'pak.pak',
    demoPak.buffer.slice(demoPak.byteOffset, demoPak.byteOffset + demoPak.byteLength) as ArrayBuffer,
  );
  const host = new LocalHost({ readFile: (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined) });
  host.command('map demo1');
  host.run(1);
  return host;
}

function makeEmptyFiles(): FileSource {
  return {
    hasFile: () => false,
    readFile: async (p) => {
      throw new Error(`missing: ${p}`);
    },
  };
}

describe('hud helpers', () => {
  it('converts values to Quake II num_/anum_ digit sprite names and clamps to [-99, 999]', () => {
    expect(hudDigitNames(100, false)).toEqual(['num_1', 'num_0', 'num_0']);
    expect(hudDigitNames(15, true)).toEqual(['anum_1', 'anum_5']);
    expect(hudDigitNames(-5, true)).toEqual(['anum_minus', 'anum_5']);
    expect(hudDigitNames(-500, false)).toEqual(['num_minus', 'num_9', 'num_9']);
    expect(hudDigitNames(1200, false)).toEqual(['num_9', 'num_9', 'num_9']);
    expect(hudDigitNames(Number.NaN, false)).toEqual(['num_0']);
  });

  it('normalizes pic stems across extensions and pics/ prefix', () => {
    expect(normalizePicStem('pics/I_Health.PCX')).toBe('i_health');
    expect(normalizePicStem('/pics/num_0.webp')).toBe('num_0');
    expect(normalizePicStem('a_shells')).toBe('a_shells');
  });

  it('reads live LocalHost stats for health, ammo, armor, keys, and powerup timers', () => {
    const host = startDemo1();
    const initial = readPlayerHud(host);
    expect(initial).toBeDefined();
    expect(initial!.health).toBe(100);
    expect(initial!.healthIcon).toBe('i_health');
    expect(initial!.ammo).toBe(0);
    expect(initial!.ammoIcon).toBeUndefined();
    expect(initial!.armor).toBe(0);
    expect(initial!.armorIcon).toBeUndefined();
    expect(initial!.keys).toEqual([]);

    host.command('give shotgun');
    host.command('give jacket armor');
    host.command('give quad damage');
    host.command('give data cd');
    host.command('use shotgun');
    host.run(20);

    const equipped = readPlayerHud(host);
    expect(equipped!.ammo).toBeGreaterThan(0);
    expect(equipped!.ammoIcon).toBe('a_shells');
    expect(equipped!.armor).toBeGreaterThan(0);
    expect(equipped!.armorIcon).toBe('i_jacketarmor');
    expect(equipped!.keys).toContain('k_datacd');

    host.command('use quad damage');
    host.run(2);
    const boosted = readPlayerHud(host);
    expect(boosted!.timer).toBeGreaterThan(0);
    expect(boosted!.timerIcon).toBe('p_quad');
  });
});

describe('HudPicCache', () => {
  it('prefers hi-res webp when hiResTextures is true, falls back cleanly when disabled or missing', async () => {
    const store = new Map<string, Uint8Array>([
      ['pics/i_health.webp', new Uint8Array([0x52, 0x49, 0x46, 0x46])],
    ]);
    const files: FileSource = {
      hasFile: (p) => store.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = store.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };

    const hdCache = new HudPicCache(files, true);
    const hdPic = await hdCache.load('i_health');
    expect(hdPic?.hiRes).toBe(true);
    expect(hdPic?.url).toBeTruthy();
    expect(await hdCache.load('missing_icon')).toBeNull();
    hdCache.dispose();

    const classicCache = new HudPicCache(files, false);
    // No .pcx exists in store, so hiResTextures=false must skip .webp and return null cleanly.
    expect(await classicCache.load('i_health')).toBeNull();
    classicCache.dispose();
  });
});

describe('<StatusBar />', () => {
  const baseHud: PlayerHudSnapshot = {
    health: 100,
    healthIcon: 'i_health',
    ammo: 0,
    armor: 0,
    timer: 0,
    keys: [],
    frags: 0,
    flashes: 0,
  };

  it('renders health and hides ammo/armor when unarmed or unarmored', () => {
    render(<StatusBar hud={baseHud} files={makeEmptyFiles()} hiResTextures={false} />);
    expect(screen.getByRole('region', { name: 'Status bar' })).toBeInTheDocument();
    expect(screen.getByLabelText('Health 100')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Ammo /)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Armor /)).not.toBeInTheDocument();
  });

  it('renders ammo, armor, pickup toast, timer, keys, and low-health styling', () => {
    const hud: PlayerHudSnapshot = {
      health: 20,
      healthIcon: 'i_health',
      ammo: 4,
      ammoIcon: 'a_shells',
      armor: 50,
      armorIcon: 'i_jacketarmor',
      selectedIcon: 'i_pack',
      selectedName: 'Ammo Pack',
      pickupIcon: 'a_shells',
      pickupName: 'Shells',
      timer: 5,
      timerIcon: 'p_quad',
      keys: ['k_datacd'],
      frags: 3,
      flashes: 3,
    };
    const { container } = render(
      <StatusBar hud={hud} files={makeEmptyFiles()} hiResTextures={false} showCrosshair />,
    );
    expect(screen.getByLabelText('Health 20')).toBeInTheDocument();
    expect(screen.getByLabelText('Ammo 4')).toBeInTheDocument();
    expect(screen.getByLabelText('Armor 50')).toBeInTheDocument();
    expect(screen.getByLabelText('Picked up Shells')).toBeInTheDocument();
    expect(screen.getByText('Ammo Pack')).toBeInTheDocument();
    expect(screen.getByLabelText('Powerup timer 5')).toBeInTheDocument();
    expect(screen.getByLabelText('Keys')).toBeInTheDocument();
    expect(screen.getByLabelText('Selected Ammo Pack')).toBeInTheDocument();
    expect(screen.getByLabelText('Health 20').className).toContain('ring-destructive');
    expect(screen.getByLabelText('Armor 50').className).toContain('ring-amber-400');
    expect(container.querySelector('.fixed.inset-0')).not.toBeNull();
  });

  it('hides the crosshair when dead', () => {
    const { container } = render(
      <StatusBar hud={{ ...baseHud, health: 0 }} files={makeEmptyFiles()} hiResTextures={false} dead showCrosshair />,
    );
    expect(container.querySelector('.fixed.inset-0')).toBeNull();
  });
});
