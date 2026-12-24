/**
 * The usercmds a bot may send: only what a real client's usercmd_t can express (byte msec,
 * buttons and lightlevel, short angles and moves), plus `use <weapon>`.
 */
import type { UserCommand, Vec3 } from '@quake2ts/shared';

export const BUTTON_ATTACK = 1;
export const BUTTON_USE = 2;
/** BUTTON_ANY, which leaves an intermission. */
export const BUTTON_ANY = 128;

/** A usercmd as a planner writes it. `angles` are usercmd (client-relative) angles; see BotSim.look. */
export interface BotCmd {
  msec?: number;
  buttons?: number;
  angles?: Vec3;
  forwardmove?: number;
  sidemove?: number;
  upmove?: number;
}

/**
 * Light at the player, which a client's renderer reports and monsters see by (below 6 they are
 * blind to the player). Fixed at LocalHost's live-client default so a bot cannot hide with it.
 */
export const LIGHT_LEVEL = 128;

const SHORT_DEGREES = 360 / 65536;

const f = Math.fround;

/** An angle as it survives ANGLE2SHORT: 32-bit floats, truncated (as BinaryWriter.writeAngle16). */
export const quantizeAngle = (degrees: number): number => (Math.trunc(f(f(f(degrees) * 65536) / 360)) << 16 >> 16) * SHORT_DEGREES;

const short = (v: number): number => Math.max(-32767, Math.min(32767, Math.round(v))) || 0;

export function toUserCommand(cmd: BotCmd, msec: number, angles: Vec3, sequence: number): UserCommand {
  const m = cmd.msec ?? msec;
  if (!Number.isInteger(m) || m < 1 || m > 250) throw new RangeError(`usercmd msec must be an integer in 1..250, got ${m}`);
  const a = cmd.angles ?? angles;
  if (![a.x, a.y, a.z, cmd.forwardmove ?? 0, cmd.sidemove ?? 0, cmd.upmove ?? 0].every(Number.isFinite)) {
    throw new RangeError('usercmd values must be finite');
  }
  return {
    msec: m,
    buttons: (cmd.buttons ?? 0) & 255,
    angles: { x: quantizeAngle(a.x), y: quantizeAngle(a.y), z: quantizeAngle(a.z) },
    forwardmove: short(cmd.forwardmove ?? 0),
    sidemove: short(cmd.sidemove ?? 0),
    upmove: short(cmd.upmove ?? 0),
    impulse: 0,
    lightlevel: LIGHT_LEVEL,
    sequence,
  };
}

const WEAPON_COMMAND =
  /^use (blaster|shotgun|super shotgun|machinegun|chaingun|grenades|grenade launcher|rocket launcher|hyperblaster|railgun|bfg10k)$/i;

/** Throws unless the line is `use <weapon>`, the only console command a bot sends. */
export function assertBotCommand(line: string): void {
  if (!WEAPON_COMMAND.test(line)) throw new Error(`A bot may only send "use <weapon>", not "${line}"`);
}
