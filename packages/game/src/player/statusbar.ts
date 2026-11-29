/**
 * G_InitStatusbar, ported from the rerelease g_spawn.cpp with the statusbar_t builder of
 * g_statusbar.h: the layout program the client draws the HUD from (CS_STATUSBAR), made once when
 * the level spawns, for the game mode.
 *
 * Not ported: the CTF and team deathmatch layout (G_TeamplayEnabled), which the port does not
 * run from worldspawn.
 */
import {
  STAT_AMMO_ICON,
  STAT_ARMOR_ICON,
  STAT_FRAGS,
  STAT_HEALTH_ICON,
  STAT_HELPICON,
  STAT_KEY_A,
  STAT_PICKUP_ICON,
  STAT_PICKUP_STRING,
  STAT_SELECTED_ICON,
  STAT_SELECTED_ITEM_NAME,
  STAT_SPECTATOR,
  STAT_TIMER,
  STAT_TIMER_ICON,
  STAT_HEALTH_BARS,
} from './hud.js';

const STAT_CHASE = 16;
const STAT_CTF_TECH = 27;
const STAT_KEY_B = STAT_KEY_A + 1;
const STAT_KEY_C = STAT_KEY_A + 2;
const STAT_COOP_RESPAWN = STAT_KEY_A + 4;
const STAT_LIVES = STAT_KEY_A + 5;

/** statusbar_t: each call adds one command and a space. */
class StatusBar {
  private s = '';
  private add(text: string): this {
    this.s += `${text} `;
    return this;
  }
  /** A string argument, quoted when it has a space or a newline (and is not quoted already). */
  private quoted(str: string): string {
    return str[0] !== '"' && (str.includes(' ') || str.includes('\n')) ? `"${str}"` : str;
  }
  yb(n: number) { return this.add(`yb ${n}`); }
  yt(n: number) { return this.add(`yt ${n}`); }
  xl(n: number) { return this.add(`xl ${n}`); }
  xr(n: number) { return this.add(`xr ${n}`); }
  xv(n: number) { return this.add(`xv ${n}`); }
  ifstat(stat: number) { return this.add(`if ${stat}`); }
  endifstat() { return this.add('endif'); }
  pic(stat: number) { return this.add(`pic ${stat}`); }
  anum() { return this.add('anum'); }
  rnum() { return this.add('rnum'); }
  hnum() { return this.add('hnum'); }
  num(width: number, stat: number) { return this.add(`num ${width} ${stat}`); }
  loc_stat_string(stat: number) { return this.add(`loc_stat_string ${stat}`); }
  loc_stat_rstring(stat: number) { return this.add(`loc_stat_rstring ${stat}`); }
  stat_string(stat: number) { return this.add(`stat_string ${stat}`); }
  loc_stat_cstring2(stat: number) { return this.add(`loc_stat_cstring2 ${stat}`); }
  string(str: string) { return this.add(`string ${this.quoted(str)}`); }
  string2(str: string) { return this.add(`string2 ${this.quoted(str)}`); }
  loc_rstring(str: string) { return this.add(`loc_rstring 0 ${this.quoted(str)}`); }
  lives_num(stat: number) { return this.add(`lives_num ${stat}`); }
  health_bars() { return this.add('health_bars'); }
  story() { return this.add('story'); }
  toString() { return this.s; }
}

/** G_InitStatusbar: the statusbar string for the game mode. */
export function statusbarLayout(mode: { deathmatch: boolean; coop: boolean }): string {
  const sb = new StatusBar();

  // ---- shared stuff that every gamemode uses ----
  sb.yb(-24);
  // health
  sb.xv(0).hnum().xv(50).pic(STAT_HEALTH_ICON);
  // ammo
  sb.ifstat(STAT_AMMO_ICON).xv(100).anum().xv(150).pic(STAT_AMMO_ICON).endifstat();
  // armor
  sb.ifstat(STAT_ARMOR_ICON).xv(200).rnum().xv(250).pic(STAT_ARMOR_ICON).endifstat();
  // selected item
  sb.ifstat(STAT_SELECTED_ICON).xv(296).pic(STAT_SELECTED_ICON).endifstat();
  sb.yb(-50);
  // picked up item
  sb.ifstat(STAT_PICKUP_ICON).xv(0).pic(STAT_PICKUP_ICON).xv(26).yb(-42).loc_stat_string(STAT_PICKUP_STRING).yb(-50).endifstat();
  // selected item name
  sb.ifstat(STAT_SELECTED_ITEM_NAME).yb(-34).xv(319).loc_stat_rstring(STAT_SELECTED_ITEM_NAME).yb(-58).endifstat();
  // timer
  sb.ifstat(STAT_TIMER_ICON).xv(262).num(2, STAT_TIMER).xv(296).pic(STAT_TIMER_ICON).endifstat();
  sb.yb(-50);
  // help / weapon icon
  sb.ifstat(STAT_HELPICON).xv(150).pic(STAT_HELPICON).endifstat();

  // ---- gamemode-specific stuff ----
  if (!mode.deathmatch) {
    // SP/coop key display, moved up if the timer is active
    sb.ifstat(STAT_TIMER_ICON).yb(-76).endifstat();
    sb.ifstat(STAT_SELECTED_ITEM_NAME).yb(-58).ifstat(STAT_TIMER_ICON).yb(-84).endifstat().endifstat();
    sb.ifstat(STAT_KEY_A).xv(296).pic(STAT_KEY_A).endifstat();
    sb.ifstat(STAT_KEY_B).xv(272).pic(STAT_KEY_B).endifstat();
    sb.ifstat(STAT_KEY_C).xv(248).pic(STAT_KEY_C).endifstat();
    if (mode.coop) {
      // top of screen coop respawn display
      sb.ifstat(STAT_COOP_RESPAWN).xv(0).yt(0).loc_stat_cstring2(STAT_COOP_RESPAWN).endifstat();
      // coop lives
      sb.ifstat(STAT_LIVES).xr(-16).yt(2).lives_num(STAT_LIVES).xr(0).yt(28).loc_rstring('$g_lives').endifstat();
    }
    sb.ifstat(STAT_HEALTH_BARS).yt(24).health_bars().endifstat();
  } else {
    // dm: frags
    sb.xr(-50).yt(2).num(3, STAT_FRAGS);
    // spectator
    sb.ifstat(STAT_SPECTATOR).xv(0).yb(-58).string2('SPECTATOR MODE').endifstat();
    // chase cam
    sb.ifstat(STAT_CHASE).xv(0).yb(-68).string('CHASING').xv(64).stat_string(STAT_CHASE).endifstat();
  }

  // ---- more shared stuff ----
  if (mode.deathmatch) {
    // tech
    sb.ifstat(STAT_CTF_TECH).yb(-137).xr(-26).pic(STAT_CTF_TECH).endifstat();
  } else {
    sb.story();
  }
  return sb.toString();
}
