// The "Smarter monsters" switch beside the monster skills. Skills make monsters smarter whatever the
// switch says, so everywhere the two are shown it is on while skills are, and turning it off clears them.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoutes } from 'strata-react/testing';
import { routes } from '../src/routes';

const render = (route: string) => renderRoutes(routes, { route, toasts: false });
const wait = { timeout: 10_000 };

describe('smarter monsters and monster skills', () => {
  it('switches off in the deathmatch setup, skills and all', async () => {
    render('/deathmatch');
    const smart = await screen.findByRole('switch', { name: /Smarter monsters/ }, wait);
    const skills = screen.getByRole('combobox', { name: /Monster skills/ });
    await userEvent.selectOptions(skills, 'veteran');
    expect(smart).toBeChecked();
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).toContain('skills=veteran');

    await userEvent.click(smart);
    expect(smart).not.toBeChecked();
    expect(skills).toHaveValue('');
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('href')).not.toMatch(/smart|skills/);
  });

  it('is on with the skills in the monsters lab, and switches both off', async () => {
    const { router } = render('/labs/monsters?skills=veteran&god=1');
    const smart = await screen.findByRole('switch', { name: /Smarter monsters/ }, wait);
    expect(smart).toBeChecked();
    await userEvent.click(smart);
    await waitFor(() => expect(smart).not.toBeChecked());
    expect(router.state.location.search).toBe('?god=1');
  });

  it('is on with the skills while playing, and switches both off', async () => {
    const { router } = render('/play?smart=1&skills=veteran&map=none');
    const smart = await screen.findByRole('button', { name: 'Smarter monsters' }, wait);
    expect(smart).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(smart);
    await waitFor(() => expect(smart).toHaveAttribute('aria-pressed', 'false'));
    expect(router.state.location.search).toBe('?map=none');
  });

  it('shows an unknown skills name from a link as chosen by hand', async () => {
    render('/labs/monsters?skills=constructor');
    expect(await screen.findByRole('combobox', { name: /Monster skills/ }, wait)).toHaveValue('custom');
    expect(screen.getByRole('slider', { name: 'Aim' })).toHaveValue('5');
  });
});
