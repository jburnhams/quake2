/**
 * The monsters lab end to end, in a real browser with WebGL: the explorer's own dev server with
 * the full demo pak0.pak, which has the monsters' models (the committed pak.pak has only demo1's
 * soldiers and enforcers). It builds the arena in the page, runs the game in it and draws it from
 * above, through a guard's eyes, from behind and from the free camera, and checks the picture
 * changes as the fight goes on and no page error is thrown.
 *
 * Needs .paks/baseq2/pak0.pak (scripts/fetch-paks.sh; CI's demo-paks action); without it the
 * suite is skipped. MONSTERS_SHOTS=<dir> also writes the screenshots there.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type Plugin, type ViteDevServer } from 'vite';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const explorer = path.join(root, 'apps', 'explorer');
const pak0 = process.env.Q2_DEMO_PAK ?? path.join(root, '.paks', 'baseq2', 'pak0.pak');
const havePak = existsSync(pak0);
const shots = process.env.MONSTERS_SHOTS;

const fullDemoPak = (): Plugin => ({
  name: 'full-demo-pak',
  configureServer(server) {
    server.middlewares.use('/pak.pak', (_req, res) => {
      res.setHeader('content-type', 'application/octet-stream');
      res.setHeader('content-length', String(statSync(pak0).size));
      createReadStream(pak0).pipe(res);
    });
  },
});

describe.skipIf(!havePak)('/labs/monsters runs monsters in an arena', () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let page: Page;
  let base = '';
  const errors: string[] = [];

  beforeAll(async () => {
    vite = await createServer({
      configFile: path.join(explorer, 'vite.config.ts'),
      root: explorer,
      logLevel: 'warn',
      plugins: [fullDemoPak()],
      server: { port: 0 },
    });
    await vite.listen();
    const address = vite.httpServer!.address();
    base = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      // The labs draw with WebGPU, which headless Chromium only offers on its software Vulkan with these.
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface'],
    });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
  });

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  /** The stage's 3D view once the arena is drawn (its section is busy until then), and its picture. */
  const stage = async () => {
    const canvas = page.locator('section[aria-busy="false"]').getByRole('group').filter({ has: page.locator('canvas') });
    await canvas.waitFor({ timeout: 110_000 });
    await page.waitForTimeout(2000); // the models load after the world
    return canvas;
  };
  const open = (url: string) => page.goto(url, { waitUntil: 'commit' });
  const shot = async (name: string) => {
    const png = await (await stage()).screenshot({ timeout: 110_000 }); // software WebGPU draws a near view slowly
    if (shots) {
      mkdirSync(shots, { recursive: true });
      writeFileSync(path.join(shots, `${name}.png`), png);
    }
    return png;
  };

  it('draws the arena from above, and the fight moves on', async () => {
    await open(`${base}/labs/monsters?t=0`);
    const start = await shot('monsters-overview-0s');
    expect(await page.getByRole('row', { name: /Shotgun guard/ }).count()).toBe(1);
    await open(`${base}/labs/monsters?t=60`);
    const later = await shot('monsters-overview-6s');
    expect(later.equals(start)).toBe(false);
    expect(await page.getByText(/noticed the player/).count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it('looks through a guard’s eyes and follows one from behind', async () => {
    await open(`${base}/labs/monsters?camera=eyes&who=2&t=40`);
    await shot('monsters-eyes-guard-4s');
    await open(`${base}/labs/monsters?camera=behind&who=3&t=80`);
    await shot('monsters-behind-enforcer-8s');
    expect(errors).toEqual([]);
  });

  it('flies the free camera with the keyboard', async () => {
    await open(`${base}/labs/monsters?camera=free&t=50`);
    const before = await shot('monsters-free-before');
    const canvas = await stage();
    await canvas.focus();
    // Held, as a person flies: movement is made frame by frame, and software WebGL can take longer over one than a tap lasts.
    await page.keyboard.down('w');
    await page.waitForTimeout(1500);
    await page.keyboard.up('w');
    await page.waitForTimeout(500);
    const after = await shot('monsters-free-after');
    expect(after.equals(before)).toBe(false);
    expect(errors).toEqual([]);
  });

  it('spawns a monster from the controls', async () => {
    await open(`${base}/labs/monsters?t=0`);
    await stage();
    await page.getByRole('combobox', { name: 'Spawn a monster' }).selectOption('gunner');
    await page.getByRole('button', { name: 'Spawn', exact: true }).click();
    await page.waitForTimeout(500);
    expect(new URL(page.url()).searchParams.get('m')).toContain('gunner');
    expect(await page.getByRole('row', { name: /Gunner/ }).count()).toBe(1);
    expect(errors).toEqual([]);
  });
});
