import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoutes } from 'strata-react/testing';
import { routes } from '../src/routes';
import { resolveDemoMapPath } from '../src/labs/demo/WatchScreen';

// /watch on the committed pak.pak, which has no q2demo1.dm2 and only the 3.00 demo1.dm2: the
// page says which recording is missing, offers the ones there are, and says why 3.00 cannot play.
// The recording itself plays in packages/e2e-tests/watch-demo.test.ts, on the full demo pak.
const render = (route = '/watch') => renderRoutes(routes, { route, toasts: false });

describe('the demo player', () => {
  it('says the 3.14 recording is not open', async () => {
    render();
    expect(await screen.findByText('demos/q2demo1.dm2 is not open')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Through the player's eyes/ })).toBeChecked();
  });

  it('offers the recordings in the open PAKs and parses a 3.00 demo', async () => {
    const { router } = render();
    const select = await screen.findByRole('combobox', { name: 'Recording' });
    await screen.findByRole('option', { name: 'demos/demo1.dm2' });
    await userEvent.selectOptions(select, 'demos/demo1.dm2');
    expect(router.state.location.search).toBe('?demo=demos%2Fdemo1.dm2');
    expect(await screen.findByText(/it was recorded on maps\/demo3\.bsp, which no open PAK has/)).toBeInTheDocument();
  });

  it('keeps the camera in the URL', async () => {
    const { router } = render('/watch?camera=behind');
    expect(await screen.findByRole('radio', { name: /Behind the player/ })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: /Through the player's eyes/ }));
    expect(router.state.location.search).toBe('');
  });
});

describe('a recording in the explorer', () => {
  it('links to the player', async () => {
    render('/explore?file=demos%2Fdemo1.dm2');
    expect(await screen.findByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?demo=demos%2Fdemo1.dm2');
  });
});

describe('built-in speedruns on /watch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists hasDm2 manifest entries in the speedruns optgroup and selects replay:<id> in the URL', async () => {
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('replays/manifest.json')) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { id: 'trial-q2dq2-demo1', label: 'Q2dQ2 — Outer Base (demo1)', map: 'demo1', file: 'trial-q2dq2-demo1.q2rep.json', hasDm2: true },
              { id: 'usercmd-only', label: 'Usercmd Only', map: 'demo3', file: 'usercmd.q2rep.json', hasDm2: false },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (url.includes('trial-q2dq2-demo1.q2rep.json')) {
        return Promise.resolve(new Response('not found', { status: 404 }));
      }
      return origFetch(input, init);
    });

    const { router } = render();
    const select = await screen.findByRole('combobox', { name: 'Recording' });
    const speedrunOpt = await screen.findByRole('option', { name: 'Q2dQ2 — Outer Base (demo1)' });
    expect(speedrunOpt).toHaveValue('replay:trial-q2dq2-demo1');
    expect(screen.queryByRole('option', { name: 'Usercmd Only' })).not.toBeInTheDocument();

    await userEvent.selectOptions(select, 'replay:trial-q2dq2-demo1');
    expect(router.state.location.search).toBe('?demo=replay%3Atrial-q2dq2-demo1');
    // PAK optgroup must not duplicate the replay:<id> value
    expect(screen.getAllByRole('option', { name: /Outer Base|replay:/ })).toHaveLength(1);
    expect(await screen.findByText(/Q2dQ2 — Outer Base \(demo1\) cannot be played/)).toBeInTheDocument();
  });
});

describe('resolveDemoMapPath', () => {
  it('falls back between trial demo1-3 and retail base1-3 maps', () => {
    const retailFiles = new Set(['maps/base1.bsp', 'maps/base2.bsp', 'maps/base3.bsp']);
    expect(resolveDemoMapPath('maps/base1.bsp', 'maps/demo1.bsp', (p) => retailFiles.has(p))).toBe('maps/base1.bsp');
    expect(resolveDemoMapPath('maps/demo2.bsp', 'maps/demo2.bsp', (p) => retailFiles.has(p))).toBe('maps/base2.bsp');

    const trialFiles = new Set(['maps/demo1.bsp', 'maps/demo2.bsp', 'maps/demo3.bsp']);
    expect(resolveDemoMapPath('maps/base1.bsp', 'maps/demo1.bsp', (p) => trialFiles.has(p))).toBe('maps/demo1.bsp');
    expect(resolveDemoMapPath('maps/base3.bsp', undefined, (p) => trialFiles.has(p))).toBe('maps/demo3.bsp');
    expect(resolveDemoMapPath('maps/q2dm1.bsp', undefined, (p) => trialFiles.has(p))).toBeNull();
  });
});
