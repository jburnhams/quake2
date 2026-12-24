import { ConfigStringIndex, G_GetHealthBars, type PlayerState } from '@quake2ts/shared';
import type { CGameImport } from '../types.js';

/** The boss health bars (cg_screen.cpp's "health_bars"): the name, then a bar per boss, half the screen wide. */
export function Draw_HealthBars(cgi: CGameImport, ps: PlayerState, width: number, scale: number): void {
    const bars = G_GetHealthBars(ps.stats);
    if (!bars.length) return;

    let y = 24 * scale;
    cgi.SCR_DrawCenterString(y, cgi.Localize(cgi.get_configstring(ConfigStringIndex.HealthBarName)));
    y += cgi.SCR_FontLineHeight() * scale;

    const barWidth = width * 0.5;
    const barHeight = 4 * scale;
    const x = width * 0.5 - barWidth * 0.5;
    for (const share of bars) {
        cgi.SCR_DrawFill(x, y, barWidth + scale, barHeight + scale, [0, 0, 0, 1]);
        if (share > 0) cgi.SCR_DrawFill(x, y, barWidth * share, barHeight, [1, 0, 0, 1]);
        if (share < 1) cgi.SCR_DrawFill(x + barWidth * share, y, barWidth * (1 - share), barHeight, [80 / 255, 80 / 255, 80 / 255, 1]);
        y += barHeight * 3;
    }
}
