import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoutes } from 'strata-react/testing';
import { routes } from '../src/routes';
import type { PlanMessage, PlanRequest } from '../src/bot/protocol';

// The bot planner. jsdom has no workers, and the search itself is tested in packages/bot: the page
// is given a worker that records what it was asked and says what the test tells it to.
class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((event: { data: PlanMessage }) => void) | null = null;
  onerror: unknown = null;
  request: PlanRequest | null = null;
  terminated = false;
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage(request: PlanRequest) {
    this.request = request;
  }
  terminate() {
    this.terminated = true;
  }
  say(data: PlanMessage) {
    this.onmessage?.({ data });
  }
}
beforeAll(() => vi.stubGlobal('Worker', FakeWorker));
afterAll(() => vi.unstubAllGlobals());

const render = (route = '/bot') => renderRoutes(routes, { route, toasts: false });
const plan = async () => {
  const before = FakeWorker.made.length;
  await userEvent.click(await screen.findByRole('button', { name: 'Plan run' }));
  await vi.waitFor(() => expect(FakeWorker.made.length).toBe(before + 1));
  const worker = FakeWorker.made.at(-1)!;
  await vi.waitFor(() => expect(worker.request).not.toBeNull());
  return worker;
};

describe('the bot planner', () => {
  it('sets the sliders from a preset, holds them in the URL and sends them to the planner', async () => {
    const { router } = render();
    await userEvent.click(await screen.findByRole('button', { name: 'Most kills' }));
    expect(router.state.location.search).toContain('kills=100');
    expect(router.state.location.search).toContain('time=20');
    const worker = await plan();
    expect(worker.request).toMatchObject({ map: 'demo1', weights: { time: 0.2, kills: 1, health: 0.5, secrets: 0.5 } });
    expect(worker.request!.bsp.byteLength).toBeGreaterThan(1000);
  });

  it('cancels a plan by ending the worker', async () => {
    render();
    const worker = await plan();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(worker.terminated).toBe(true);
    expect(screen.getByRole('button', { name: 'Plan run' })).toBeEnabled();
  });

  it('says why a plan failed', async () => {
    render();
    const worker = await plan();
    worker.say({ type: 'failed', message: 'No route to the exit' });
    expect(await screen.findByRole('alert')).toHaveTextContent('No route to the exit');
  });

  it('lists the ready-made runs', async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      String(input).endsWith('replays/manifest.json')
        ? new Response(JSON.stringify([{ id: 'b', label: 'Bot', map: 'demo1', file: 'bot.q2rep', hasDm2: false, bot: { aim: 'fastest', gameSeconds: 18.5, kills: 6, monsters: 21, health: 98 } }]))
        : new Response('', { status: 404 }),
    );
    try {
      render();
      expect(await screen.findByRole('button', { name: /Watch demo1, fastest/ })).toBeInTheDocument();
    } finally {
      vi.stubGlobal('fetch', realFetch);
    }
  });

  it('shows progress, then what the run achieved', async () => {
    render('/bot?time=100&kills=0&health=20&secrets=0');
    const worker = await plan();
    worker.say({ type: 'route', points: [[0, 0], [100, 50]] });
    worker.say({ type: 'progress', progress: { position: [10, 5], alive: [[80, 40]], gameSeconds: 4, progress: 50, length: 100, health: 90, kills: 1, monsters: 21, secrets: 0, totalSecrets: 3, backtracks: 0, attempt: 1 } });
    expect(await screen.findByText(/4 s of game time, 1 of 21 killed, health 90/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Map from above.*1\smonster/ })).toBeInTheDocument();
    worker.say({
      type: 'done',
      replay: '{}',
      dropped: 0,
      detours: { monsters: 0, secrets: 0, items: 0 },
      result: { finished: true, progress: 100, length: 100, legsDone: 2, gameSeconds: 18.5, wallSeconds: 9, health: 98, armor: 0, kills: 6, monsters: 21, secrets: 0, totalSecrets: 3, segments: 1, candidates: 1, backtracks: 0 },
    });
    expect(await screen.findByText(/Reached the exit on demo1, aiming for: Fastest/)).toBeInTheDocument();
    expect(screen.getByText('6 of 21')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Watch the run' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Download .q2rep' })).toBeEnabled();
    expect(worker.terminated).toBe(true);
  });
});
