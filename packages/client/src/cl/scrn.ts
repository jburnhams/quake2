/**
 * The original Quake 2 client's 2D screen, HUD, inventory, and console notify overlay, ported from
 * id's 3.21 source (client/cl_scrn.c, client/cl_inv.c, client/console.c, client/cl_view.c's
 * SCR_DrawCrosshair, and game/q_shared.c's COM_Parse).
 */
import * as d from './defs.js';

const f = Math.fround;

const MAX_TOKEN_CHARS = 128;
const CHAR_WIDTH = 16;
const STAT_MINUS = 10;
const DISPLAY_ITEMS = 17;

const SB_NUMS: readonly (readonly string[])[] = [
  ['num_0', 'num_1', 'num_2', 'num_3', 'num_4', 'num_5', 'num_6', 'num_7', 'num_8', 'num_9', 'num_minus'],
  ['anum_0', 'anum_1', 'anum_2', 'anum_3', 'anum_4', 'anum_5', 'anum_6', 'anum_7', 'anum_8', 'anum_9', 'anum_minus'],
];

/** A single 2D draw call matching the oracle harness's `draw` stream. */
export type DrawCmd =
  | ['pic', number, number, string]
  | ['stretch', number, number, number, number, string]
  | ['char', number, number, number]
  | ['tile', number, number, number, number, string]
  | ['fill', number, number, number, number, number]
  | ['fade'];

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenClientInfo {
  name: string;
  icon: string | null;
  iconname: string;
}

export interface ScreenState {
  active: boolean;
  refreshPrepped: boolean;
  frametime: number;
  realtime: number;
  serverframe: number;
  playernum: number;
  stats: readonly number[];
  configstrings: readonly string[];
  layout: string;
  inventory: ArrayLike<number>;
  clientinfo: readonly ScreenClientInfo[];
  baseclientinfo: ScreenClientInfo;
  vrect: Rect;
  seq: number;
  ack: number;
  picSize?: (name: string) => { width: number; height: number } | null;
}

export interface ScreenOptions {
  viewsize?: number;
  crosshair?: number;
  conNotifyTime?: number;
  centerTime?: number;
  showPause?: number;
  paused?: boolean;
  drawAll?: number;
  getBinding?: (cmd: string) => string;
}

interface DirtyRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function atoi(s: string): number {
  const n = parseInt(s, 10);
  return Number.isNaN(n) ? 0 : n | 0;
}

/**
 * COM_Parse (game/q_shared.c): skips bytes <= 32, skips `//` comments to `\n`, handles `"..."`
 * quoted tokens, otherwise reads until byte <= 32. Returns `null` when skipping whitespace hits EOF
 * (representing `*data_p = NULL; return "";`).
 */
export function parseToken(input: string, start: number): { token: string; next: number } | null {
  let i = start;
  const n = input.length;

  // skip whitespace and // comments
  while (true) {
    let c = 0;
    while (i < n) {
      c = input.charCodeAt(i);
      if (c === 0) return null;
      if (c > 32) break;
      i++;
    }
    if (i >= n) return null;

    if (c === 47 && i + 1 < n && input.charCodeAt(i + 1) === 47) {
      while (i < n && input.charCodeAt(i) !== 0 && input.charCodeAt(i) !== 10) i++;
      continue;
    }
    break;
  }

  const first = input.charCodeAt(i);
  // quoted string
  if (first === 34) {
    i++;
    let token = '';
    while (true) {
      if (i >= n) return { token, next: i };
      const c = input.charCodeAt(i++);
      if (c === 34 || c === 0) return { token, next: i };
      if (token.length < MAX_TOKEN_CHARS) token += input[i - 1];
    }
  }

  // regular word
  let token = '';
  let len = 0;
  let c = first;
  do {
    if (len < MAX_TOKEN_CHARS) {
      token += input[i];
      len++;
    }
    i++;
    c = i < n ? input.charCodeAt(i) : 0;
  } while (c > 32);

  if (len === MAX_TOKEN_CHARS) token = '';
  return { token, next: i };
}

function drawString(x: number, y: number, s: string, cmds: DrawCmd[]): void {
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0) break;
    cmds.push(['char', x, y, ch & 255]);
    x += 8;
  }
}

function drawAltString(x: number, y: number, s: string, cmds: DrawCmd[]): void {
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0) break;
    cmds.push(['char', x, y, (ch ^ 0x80) & 255]);
    x += 8;
  }
}

function drawHighBitString(x: number, y: number, s: string, cmds: DrawCmd[]): void {
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0) break;
    cmds.push(['char', x, y, (ch | 128) & 255]);
    x += 8;
  }
}

function drawHUDString(str: string, x: number, y: number, centerwidth: number, xor: number, cmds: DrawCmd[]): void {
  const margin = x;
  let pos = 0;
  while (pos < str.length && str.charCodeAt(pos) !== 0) {
    let end = pos;
    while (end < str.length) {
      const ch = str.charCodeAt(end);
      if (ch === 0 || ch === 10) break;
      end++;
    }
    const width = end - pos;
    x = centerwidth ? margin + Math.trunc((centerwidth - width * 8) / 2) : margin;
    for (let i = 0; i < width; i++) {
      cmds.push(['char', x, y, (str.charCodeAt(pos + i) ^ xor) & 255]);
      x += 8;
    }
    pos = end;
    if (pos < str.length && str.charCodeAt(pos) !== 0) {
      pos++; // skip '\n'
      x = margin;
      y += 8;
    }
  }
}

export class ClientScreen {
  width: number;
  height: number;
  viewsize: number;
  crosshair: number;
  conNotifyTime: number;
  centerTime: number;
  showPause: number;
  paused: boolean;
  drawAll: number;
  private readonly getBinding?: (cmd: string) => string;

  // center print state (cl_scrn.c)
  private centerString = '';
  private centerTimeStart = 0;
  private centerTimeOff = 0;
  private centerLines = 0;

  // dirty region tracking (cl_scrn.c)
  private dirty: DirtyRect = { x1: 0, y1: 0, x2: 0, y2: 0 };
  private oldDirty: [DirtyRect, DirtyRect] = [
    { x1: 0, y1: 0, x2: 0, y2: 0 },
    { x1: 0, y1: 0, x2: 0, y2: 0 },
  ];

  // console ring buffer (console.c)
  private conText: Uint8Array = new Uint8Array(d.CON_TEXTSIZE).fill(32);
  private conTimes: Int32Array = new Int32Array(d.NUM_CON_TIMES);
  private conLinewidth = -1;
  private conTotallines = 0;
  private conCurrent = 0;
  private conDisplay = 0;
  private conX = 0;
  private conCr = false;

  constructor(width: number, height: number, options: ScreenOptions = {}) {
    this.width = width;
    this.height = height;
    this.viewsize = options.viewsize ?? 100;
    this.crosshair = options.crosshair ?? 0;
    this.conNotifyTime = options.conNotifyTime ?? 3;
    this.centerTime = options.centerTime ?? 2.5;
    this.showPause = options.showPause ?? 1;
    this.paused = options.paused ?? false;
    this.drawAll = options.drawAll ?? 0;
    this.getBinding = options.getBinding;
    this.checkResize();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.checkResize();
  }

  /** Resets centerprint, notify, and dirty state on CL_ClearState. */
  clear(): void {
    this.centerString = '';
    this.centerTimeStart = 0;
    this.centerTimeOff = 0;
    this.centerLines = 0;
    this.dirty = { x1: 0, y1: 0, x2: 0, y2: 0 };
    this.oldDirty = [
      { x1: 0, y1: 0, x2: 0, y2: 0 },
      { x1: 0, y1: 0, x2: 0, y2: 0 },
    ];
    this.clearNotify();
  }

  /** SCR_CalcVrect. */
  calcVrect(): Rect {
    let size = this.viewsize;
    if (size < 40) size = 40;
    if (size > 100) size = 100;
    this.viewsize = size;
    size = Math.trunc(size);

    const width = Math.trunc((this.width * size) / 100) & ~7;
    const height = Math.trunc((this.height * size) / 100) & ~1;
    const x = Math.trunc((this.width - width) / 2);
    const y = Math.trunc((this.height - height) / 2);
    return { x, y, width, height };
  }

  /** SCR_AddDirtyPoint. */
  addDirtyPoint(x: number, y: number): void {
    if (x < this.dirty.x1) this.dirty.x1 = x;
    if (x > this.dirty.x2) this.dirty.x2 = x;
    if (y < this.dirty.y1) this.dirty.y1 = y;
    if (y > this.dirty.y2) this.dirty.y2 = y;
  }

  /** SCR_DirtyScreen. */
  dirtyScreen(): void {
    this.addDirtyPoint(0, 0);
    this.addDirtyPoint(this.width - 1, this.height - 1);
  }

  /** SCR_TileClear. */
  tileClear(vrect: Rect, cmds: DrawCmd[], conCurrent = 0, cinematicTime = 0): void {
    if (this.drawAll) this.dirtyScreen();
    if (conCurrent === 1.0) return;
    if (this.viewsize === 100) return;
    if (cinematicTime > 0) return;

    let x1 = this.dirty.x1;
    let x2 = this.dirty.x2;
    let y1 = this.dirty.y1;
    let y2 = this.dirty.y2;
    for (let i = 0; i < 2; i++) {
      if (this.oldDirty[i].x1 < x1) x1 = this.oldDirty[i].x1;
      if (this.oldDirty[i].x2 > x2) x2 = this.oldDirty[i].x2;
      if (this.oldDirty[i].y1 < y1) y1 = this.oldDirty[i].y1;
      if (this.oldDirty[i].y2 > y2) y2 = this.oldDirty[i].y2;
    }

    this.oldDirty[1] = { ...this.oldDirty[0] };
    this.oldDirty[0] = { ...this.dirty };

    this.dirty = { x1: 9999, y1: 9999, x2: -9999, y2: -9999 };

    let top = Math.trunc(conCurrent * this.height);
    if (top >= y1) y1 = top;
    if (y2 <= y1) return;

    top = vrect.y;
    const bottom = top + vrect.height - 1;
    const left = vrect.x;
    const right = left + vrect.width - 1;

    if (y1 < top) {
      const i = y2 < top - 1 ? y2 : top - 1;
      cmds.push(['tile', x1, y1, x2 - x1 + 1, i - y1 + 1, 'backtile']);
      y1 = top;
    }
    if (y2 > bottom) {
      const i = y1 > bottom + 1 ? y1 : bottom + 1;
      cmds.push(['tile', x1, i, x2 - x1 + 1, y2 - i + 1, 'backtile']);
      y2 = bottom;
    }
    if (x1 < left) {
      const i = x2 < left - 1 ? x2 : left - 1;
      cmds.push(['tile', x1, y1, i - x1 + 1, y2 - y1 + 1, 'backtile']);
      x1 = left;
    }
    if (x2 > right) {
      const i = x1 > right + 1 ? x1 : right + 1;
      cmds.push(['tile', i, y1, x2 - i + 1, y2 - y1 + 1, 'backtile']);
      x2 = right;
    }
  }

  // ------------------------------------------------------------------ console (console.c)

  /** Con_CheckResize. */
  checkResize(): void {
    const width = (this.width >> 3) - 2;
    if (width === this.conLinewidth) return;

    if (width < 1) {
      this.conLinewidth = 38;
      this.conTotallines = Math.trunc(d.CON_TEXTSIZE / this.conLinewidth);
      this.conText.fill(32);
    } else {
      const oldwidth = this.conLinewidth;
      const oldtotallines = this.conTotallines;
      this.conLinewidth = width;
      this.conTotallines = Math.trunc(d.CON_TEXTSIZE / this.conLinewidth);
      let numlines = oldtotallines;
      if (this.conTotallines < numlines) numlines = this.conTotallines;
      let numchars = oldwidth;
      if (this.conLinewidth < numchars) numchars = this.conLinewidth;

      const tbuf = this.conText.slice();
      this.conText.fill(32);

      if (oldtotallines > 0 && oldwidth > 0) {
        for (let i = 0; i < numlines; i++) {
          for (let j = 0; j < numchars; j++) {
            this.conText[(this.conTotallines - 1 - i) * this.conLinewidth + j] =
              tbuf[((this.conCurrent - i + oldtotallines) % oldtotallines) * oldwidth + j];
          }
        }
      }
      this.clearNotify();
    }

    this.conCurrent = this.conTotallines - 1;
    this.conDisplay = this.conCurrent;
  }

  /** Con_Linefeed. */
  private conLinefeed(): void {
    this.conX = 0;
    if (this.conDisplay === this.conCurrent) this.conDisplay++;
    this.conCurrent++;
    const row = (this.conCurrent % this.conTotallines) * this.conLinewidth;
    this.conText.fill(32, row, row + this.conLinewidth);
  }

  /** Con_Print. */
  conPrint(txt: string, realtime: number, ormask = 0): void {
    let idx = 0;
    let mask = 0;
    if (txt.length > 0 && (txt.charCodeAt(0) === 1 || txt.charCodeAt(0) === 2)) {
      mask = 128;
      idx = 1;
    }

    while (idx < txt.length) {
      const c = txt.charCodeAt(idx);
      if (c === 0) break;

      // count word length
      let l = 0;
      for (; l < this.conLinewidth; l++) {
        if (idx + l >= txt.length || txt.charCodeAt(idx + l) <= 32) break;
      }

      // word wrap
      if (l !== this.conLinewidth && this.conX + l > this.conLinewidth) {
        this.conX = 0;
      }

      idx++;

      if (this.conCr) {
        this.conCurrent--;
        this.conCr = false;
      }

      if (this.conX === 0) {
        this.conLinefeed();
        if (this.conCurrent >= 0) {
          this.conTimes[this.conCurrent % d.NUM_CON_TIMES] = realtime;
        }
      }

      if (c === 10) {
        this.conX = 0;
      } else if (c === 13) {
        this.conX = 0;
        this.conCr = true;
      } else {
        const y = this.conCurrent % this.conTotallines;
        this.conText[y * this.conLinewidth + this.conX] = (c | mask | ormask) & 0xff;
        this.conX++;
        if (this.conX >= this.conLinewidth) this.conX = 0;
      }
    }
  }

  /** Con_ClearNotify. */
  clearNotify(): void {
    this.conTimes.fill(0);
  }

  /** Con_DrawNotify. Emits every column `0..linewidth-1` matching console.c:523. */
  drawNotify(realtime: number, cmds: DrawCmd[]): void {
    let v = 0;
    const maxTime = f(this.conNotifyTime) * 1000;
    for (let i = this.conCurrent - d.NUM_CON_TIMES + 1; i <= this.conCurrent; i++) {
      if (i < 0) continue;
      const time = this.conTimes[i % d.NUM_CON_TIMES];
      if (time === 0) continue;
      const elapsed = realtime - time;
      if (elapsed > maxTime) continue;
      const base = (i % this.conTotallines) * this.conLinewidth;
      for (let x = 0; x < this.conLinewidth; x++) {
        cmds.push(['char', (x + 1) << 3, v, this.conText[base + x] & 255]);
      }
      v += 8;
    }

    if (v) {
      this.addDirtyPoint(0, 0);
      this.addDirtyPoint(this.width - 1, v);
    }
  }

  // ------------------------------------------------------------------ center print (cl_scrn.c)

  /** SCR_CenterPrint. */
  centerPrint(str: string, clTime: number): void {
    this.centerString = str.slice(0, 1023);
    this.centerTimeOff = f(this.centerTime);
    this.centerTimeStart = clTime;

    this.centerLines = 1;
    for (let i = 0; i < str.length && str.charCodeAt(i) !== 0; i++) {
      if (str.charCodeAt(i) === 10) this.centerLines++;
    }

    // Echoed to console in C, then immediately cleared by Con_ClearNotify().
    this.clearNotify();
  }

  /** SCR_DrawCenterString. */
  drawCenterString(cmds: DrawCmd[]): void {
    const start = this.centerString;
    let pos = 0;
    let y = this.centerLines <= 4 ? Math.trunc(this.height * 0.35) : 48;

    while (true) {
      let l = 0;
      while (l < 40 && pos + l < start.length) {
        const ch = start.charCodeAt(pos + l);
        if (ch === 10 || ch === 0) break;
        l++;
      }

      let x = Math.trunc((this.width - l * 8) / 2);
      this.addDirtyPoint(x, y);
      for (let j = 0; j < l; j++, x += 8) {
        cmds.push(['char', x, y, start.charCodeAt(pos + j) & 255]);
      }
      this.addDirtyPoint(x, y + 8);

      y += 8;

      while (pos < start.length) {
        const ch = start.charCodeAt(pos);
        if (ch === 0 || ch === 10) break;
        pos++;
      }
      if (pos >= start.length || start.charCodeAt(pos) === 0) break;
      pos++; // skip '\n'
    }
  }

  /** SCR_CheckDrawCenterString. */
  checkDrawCenterString(frametime: number, cmds: DrawCmd[]): void {
    this.centerTimeOff = f(this.centerTimeOff - frametime);
    if (this.centerTimeOff <= 0) return;
    this.drawCenterString(cmds);
  }

  // ------------------------------------------------------------------ HUD / layout (cl_scrn.c)

  /** SCR_DrawField. */
  private drawField(x: number, y: number, color: number, width: number, value: number, cmds: DrawCmd[]): void {
    if (width < 1) return;
    if (width > 5) width = 5;

    this.addDirtyPoint(x, y);
    this.addDirtyPoint(x + width * CHAR_WIDTH + 2, y + 23);

    const num = String(value | 0);
    const l = num.length > width ? width : num.length;
    x += 2 + CHAR_WIDTH * (width - l);

    for (let i = 0; i < l; i++) {
      const ch = num.charCodeAt(i);
      const frame = ch === 45 ? STAT_MINUS : ch - 48;
      cmds.push(['pic', x, y, SB_NUMS[color][frame]]);
      x += CHAR_WIDTH;
    }
  }

  /** SCR_ExecuteLayoutString. */
  executeLayoutString(s: string, state: ScreenState, cmds: DrawCmd[]): void {
    if (!state.active || !state.refreshPrepped) return;
    if (!s || s.charCodeAt(0) === 0) return;

    let x = 0;
    let y = 0;
    let width = 3;
    let pos = 0;
    let hasMore = true;

    const readToken = (): string => {
      if (!hasMore) return '';
      const t = parseToken(s, pos);
      if (!t) {
        hasMore = false;
        return '';
      }
      pos = t.next;
      return t.token;
    };

    while (hasMore) {
      const token = readToken();
      if (!hasMore && !token) break;

      if (token === 'xl') {
        x = atoi(readToken());
        continue;
      }
      if (token === 'xr') {
        x = this.width + atoi(readToken());
        continue;
      }
      if (token === 'xv') {
        x = Math.trunc(this.width / 2) - 160 + atoi(readToken());
        continue;
      }
      if (token === 'yt') {
        y = atoi(readToken());
        continue;
      }
      if (token === 'yb') {
        y = this.height + atoi(readToken());
        continue;
      }
      if (token === 'yv') {
        y = Math.trunc(this.height / 2) - 120 + atoi(readToken());
        continue;
      }
      if (token === 'pic') {
        const value = state.stats[atoi(readToken())] ?? 0;
        if (value >= d.MAX_IMAGES) throw new Error('Pic >= MAX_IMAGES');
        const name = state.configstrings[d.CS_IMAGES + value] ?? '';
        this.addDirtyPoint(x, y);
        this.addDirtyPoint(x + 23, y + 23);
        cmds.push(['pic', x, y, name]);
        continue;
      }
      if (token === 'client') {
        x = Math.trunc(this.width / 2) - 160 + atoi(readToken());
        y = Math.trunc(this.height / 2) - 120 + atoi(readToken());
        this.addDirtyPoint(x, y);
        this.addDirtyPoint(x + 159, y + 31);

        const value = atoi(readToken());
        if (value >= d.MAX_CLIENTS || value < 0) throw new Error('client >= MAX_CLIENTS');
        const ci = state.clientinfo[value];
        const score = atoi(readToken());
        const ping = atoi(readToken());
        const time = atoi(readToken());

        drawAltString(x + 32, y, ci.name, cmds);
        drawString(x + 32, y + 8, 'Score: ', cmds);
        drawAltString(x + 32 + 7 * 8, y + 8, String(score), cmds);
        drawString(x + 32, y + 16, `Ping:  ${ping}`, cmds);
        drawString(x + 32, y + 24, `Time:  ${time}`, cmds);

        const iconCi = ci.icon ? ci : state.baseclientinfo;
        cmds.push(['pic', x, y, iconCi.iconname]);
        continue;
      }
      if (token === 'ctf') {
        x = Math.trunc(this.width / 2) - 160 + atoi(readToken());
        y = Math.trunc(this.height / 2) - 120 + atoi(readToken());
        this.addDirtyPoint(x, y);
        this.addDirtyPoint(x + 159, y + 31);

        const value = atoi(readToken());
        if (value >= d.MAX_CLIENTS || value < 0) throw new Error('client >= MAX_CLIENTS');
        const ci = state.clientinfo[value];
        const score = atoi(readToken());
        let ping = atoi(readToken());
        if (ping > 999) ping = 999;

        const block = `${String(score).padStart(3, ' ')} ${String(ping).padStart(3, ' ')} ${ci.name.slice(0, 12).padEnd(12, ' ')}`;
        if (value === state.playernum) drawAltString(x, y, block, cmds);
        else drawString(x, y, block, cmds);
        continue;
      }
      if (token === 'picn') {
        const name = readToken();
        this.addDirtyPoint(x, y);
        this.addDirtyPoint(x + 23, y + 23);
        cmds.push(['pic', x, y, name]);
        continue;
      }
      if (token === 'num') {
        width = atoi(readToken());
        const value = state.stats[atoi(readToken())] ?? 0;
        this.drawField(x, y, 0, width, value, cmds);
        continue;
      }
      if (token === 'hnum') {
        width = 3;
        const value = state.stats[d.STAT_HEALTH] ?? 0;
        const color = value > 25 ? 0 : value > 0 ? (state.serverframe >> 2) & 1 : 1;
        if ((state.stats[d.STAT_FLASHES] ?? 0) & 1) cmds.push(['pic', x, y, 'field_3']);
        this.drawField(x, y, color, width, value, cmds);
        continue;
      }
      if (token === 'anum') {
        width = 3;
        const value = state.stats[d.STAT_AMMO] ?? 0;
        if (value < 0) continue;
        const color = value > 5 ? 0 : (state.serverframe >> 2) & 1;
        if ((state.stats[d.STAT_FLASHES] ?? 0) & 4) cmds.push(['pic', x, y, 'field_3']);
        this.drawField(x, y, color, width, value, cmds);
        continue;
      }
      if (token === 'rnum') {
        width = 3;
        const value = state.stats[d.STAT_ARMOR] ?? 0;
        if (value < 1) continue;
        if ((state.stats[d.STAT_FLASHES] ?? 0) & 2) cmds.push(['pic', x, y, 'field_3']);
        this.drawField(x, y, 0, width, value, cmds);
        continue;
      }
      if (token === 'stat_string') {
        let index = atoi(readToken());
        if (index < 0 || index >= d.MAX_CONFIGSTRINGS) throw new Error('Bad stat_string index');
        index = state.stats[index] ?? 0;
        if (index < 0 || index >= d.MAX_CONFIGSTRINGS) throw new Error('Bad stat_string index');
        drawString(x, y, state.configstrings[index] ?? '', cmds);
        continue;
      }
      if (token === 'cstring') {
        drawHUDString(readToken(), x, y, 320, 0, cmds);
        continue;
      }
      if (token === 'string') {
        drawString(x, y, readToken(), cmds);
        continue;
      }
      if (token === 'cstring2') {
        drawHUDString(readToken(), x, y, 320, 0x80, cmds);
        continue;
      }
      if (token === 'string2') {
        drawAltString(x, y, readToken(), cmds);
        continue;
      }
      if (token === 'if') {
        let tok = readToken();
        const value = state.stats[atoi(tok)] ?? 0;
        if (!value) {
          while (hasMore && tok !== 'endif') {
            tok = readToken();
          }
        }
        continue;
      }
    }
  }

  // ------------------------------------------------------------------ inventory (cl_inv.c)

  /** CL_DrawInventory. */
  drawInventory(state: ScreenState, cmds: DrawCmd[]): void {
    const selected = state.stats[d.STAT_SELECTED_ITEM] ?? 0;
    const index: number[] = [];
    let num = 0;
    let selectedNum = 0;

    for (let i = 0; i < d.MAX_ITEMS; i++) {
      if (i === selected) selectedNum = num;
      if (state.inventory[i]) {
        index.push(i);
        num++;
      }
    }

    let top = selectedNum - Math.trunc(DISPLAY_ITEMS / 2);
    if (num - top < DISPLAY_ITEMS) top = num - DISPLAY_ITEMS;
    if (top < 0) top = 0;

    let x = Math.trunc((this.width - 256) / 2);
    let y = Math.trunc((this.height - 240) / 2);

    this.dirtyScreen();
    cmds.push(['pic', x, y + 8, 'inventory']);

    y += 24;
    x += 24;
    drawString(x, y, 'hotkey ### item', cmds);
    drawString(x, y + 8, '------ --- ----', cmds);
    y += 16;

    for (let i = top; i < num && i < top + DISPLAY_ITEMS; i++) {
      const item = index[i];
      const itemName = state.configstrings[d.CS_ITEMS + item] ?? '';
      const bind = this.getBinding?.(`use ${itemName}`) ?? '';
      const qty = String(state.inventory[item]).padStart(3, ' ');
      const line = `${bind.padStart(6, ' ')} ${qty} ${itemName}`;

      if (item !== selected) {
        drawHighBitString(x, y, line, cmds);
      } else {
        if ((Math.imul(state.realtime | 0, 10) & 1) !== 0) {
          cmds.push(['char', x - 8, y, 15]);
        }
        drawString(x, y, line, cmds);
      }
      y += 8;
    }
  }

  // ------------------------------------------------------------------ crosshair / net / pause

  /** SCR_DrawCrosshair (cl_view.c). */
  drawCrosshair(
    vrect: Rect,
    picSize: ((name: string) => { width: number; height: number } | null) | undefined,
    cmds: DrawCmd[],
  ): void {
    if (!this.crosshair) return;
    let ch = this.crosshair;
    if (ch > 3 || ch < 0) ch = 3;
    const pic = `ch${Math.trunc(ch)}`;
    const size = picSize?.(pic);
    if (!size || !size.width) return;
    cmds.push([
      'pic',
      vrect.x + ((vrect.width - size.width) >> 1),
      vrect.y + ((vrect.height - size.height) >> 1),
      pic,
    ]);
  }

  /** SCR_DrawNet (cl_scrn.c). */
  drawNet(vrect: Rect, seq: number, ack: number, cmds: DrawCmd[]): void {
    if (seq - ack < d.CMD_BACKUP - 1) return;
    cmds.push(['pic', vrect.x + 64, vrect.y, 'net']);
  }

  /** SCR_DrawPause (cl_scrn.c). */
  drawPause(
    picSize: ((name: string) => { width: number; height: number } | null) | undefined,
    cmds: DrawCmd[],
  ): void {
    if (!this.showPause) return;
    if (!this.paused) return;
    const size = picSize?.('pause') ?? { width: 0, height: 0 };
    cmds.push([
      'pic',
      Math.trunc((this.width - size.width) / 2),
      Math.trunc(this.height / 2) + 8,
      'pause',
    ]);
  }

  // ------------------------------------------------------------------ screen update order

  /**
   * Post-3D portion of V_RenderView + SCR_UpdateScreen: dirty vrect, crosshair, status bar,
   * layout, inventory, net icon, centerprint, pause, and console notify.
   */
  drawOverlay(state: ScreenState, cmds: DrawCmd[]): void {
    this.addDirtyPoint(state.vrect.x, state.vrect.y);
    this.addDirtyPoint(state.vrect.x + state.vrect.width - 1, state.vrect.y + state.vrect.height - 1);

    this.drawCrosshair(state.vrect, state.picSize, cmds);

    this.executeLayoutString(state.configstrings[d.CS_STATUSBAR] ?? '', state, cmds);
    if ((state.stats[d.STAT_LAYOUTS] ?? 0) & 1) {
      this.executeLayoutString(state.layout, state, cmds);
    }
    if ((state.stats[d.STAT_LAYOUTS] ?? 0) & 2) {
      this.drawInventory(state, cmds);
    }

    this.drawNet(state.vrect, state.seq, state.ack, cmds);
    this.checkDrawCenterString(state.frametime, cmds);
    this.drawPause(state.picSize, cmds);
    this.drawNotify(state.realtime, cmds);
  }

  /** Full SCR_UpdateScreen 2D order (tileClear before 3D, then drawOverlay after 3D). */
  updateScreen(state: ScreenState, cmds: DrawCmd[]): void {
    this.tileClear(state.vrect, cmds);
    this.drawOverlay(state, cmds);
  }
}
