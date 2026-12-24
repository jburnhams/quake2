import { describe, it, expect, vi } from 'vitest';
import { PlayerStat } from '@quake2ts/shared';
import { Draw_HealthBars } from '../src/hud/healthbars.js';

describe('Draw_HealthBars', () => {
  const cgi = () => ({
    SCR_DrawFill: vi.fn(),
    SCR_DrawCenterString: vi.fn(),
    SCR_FontLineHeight: () => 8,
    Localize: (s: string) => s,
    get_configstring: () => 'Makron',
  });
  const stats = (word: number) => {
    const s = new Array(64).fill(0);
    s[PlayerStat.STAT_HEALTH_BARS] = word;
    return { stats: s } as never;
  };

  it('draws nothing without a bar', () => {
    const c = cgi();
    Draw_HealthBars(c as never, stats(0), 640, 1);
    expect(c.SCR_DrawCenterString).not.toHaveBeenCalled();
  });

  it('draws the name and the share of health in red over half the screen', () => {
    const c = cgi();
    Draw_HealthBars(c as never, stats(0x80 | 127), 640, 1);
    expect(c.SCR_DrawCenterString).toHaveBeenCalledWith(24, 'Makron');
    expect(c.SCR_DrawFill).toHaveBeenCalledWith(160, 32, 320, 4, [1, 0, 0, 1]);
  });

  it('greys what is gone, draws no red on an empty bar, and stacks a second boss', () => {
    const c = cgi();
    Draw_HealthBars(c as never, stats(0x80 | ((0x80 | 127) << 8)), 640, 1);
    const colours = c.SCR_DrawFill.mock.calls.map((call) => [call[1], call[4][0]]);
    expect(colours).toEqual([[32, 0], [32, 80 / 255], [44, 0], [44, 1]]);
  });
});
