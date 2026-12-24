/**
 * The short way a `.q2rep` can hold its frames: one row per run of identical inputs, instead of an
 * object per tick. A row is `[ticks, pitch, yaw, forward, side, up, buttons]`, with an object on the
 * end where something else differs. Lossless: a session whose frames hold more than this can say
 * (recorded wall-clock timestamps, state hashes) is not packed.
 */
import type { ReplayFrame } from './schema.js';

export interface PackedFrames {
    readonly msec: number;
    readonly lightlevel: number;
    readonly rows: readonly PackedRow[];
}

interface Rare {
    msec?: number;
    lightlevel?: number;
    roll?: number;
    impulse?: number;
    commands?: string[];
}

type PackedRow = readonly [number, number, number, number, number, number, number, Rare?];

const FRAME_KEYS = new Set(['serverFrame', 'cmd', 'timestamp', 'commands']);
const CMD_KEYS = new Set(['msec', 'buttons', 'angles', 'forwardmove', 'sidemove', 'upmove', 'impulse', 'lightlevel', 'sequence']);

/** about seven hours at 40 ticks a second: a few bytes of a hostile file must not fill the memory */
const MAX_FRAMES = 1_000_000;

export function packFrames(frames: readonly ReplayFrame[]): PackedFrames | undefined {
    const first = frames[0]?.cmd;
    // more than the reader will expand stays written in full
    if (!first || frames.length > MAX_FRAMES) return undefined;
    const msec = first.msec;
    const lightlevel = first.lightlevel ?? 0;
    const rows: [number, number, number, number, number, number, number, Rare?][] = [];
    let previous: string | undefined;
    let time = 0;
    for (let i = 0; i < frames.length; i++) {
        const frame = frames[i]!;
        const { cmd, commands } = frame;
        const derivable =
            frame.serverFrame === i &&
            frame.timestamp === time &&
            cmd.sequence === i &&
            cmd.impulse !== undefined &&
            cmd.lightlevel !== undefined &&
            (commands === undefined || commands.length > 0) &&
            Object.keys(frame).every((k) => FRAME_KEYS.has(k)) &&
            Object.keys(cmd).every((k) => CMD_KEYS.has(k));
        if (!derivable) return undefined;
        time += cmd.msec;
        const rare: Rare = {
            ...(cmd.msec !== msec ? { msec: cmd.msec } : {}),
            ...(cmd.lightlevel !== lightlevel ? { lightlevel: cmd.lightlevel } : {}),
            ...(cmd.angles.z ? { roll: cmd.angles.z } : {}),
            ...(cmd.impulse ? { impulse: cmd.impulse } : {}),
            ...(commands ? { commands } : {}),
        };
        const values = [cmd.angles.x, cmd.angles.y, cmd.forwardmove, cmd.sidemove, cmd.upmove, cmd.buttons] as const;
        const same = JSON.stringify([values, rare]);
        // a row with commands stands alone: they are said once
        if (same === previous && !commands) rows[rows.length - 1]![0]++;
        else rows.push(Object.keys(rare).length ? [1, ...values, rare] : [1, ...values]);
        previous = commands ? undefined : same;
    }
    return { msec, lightlevel, rows };
}

export function unpackFrames(packed: PackedFrames): ReplayFrame[] {
    let total = 0;
    for (const row of packed.rows) {
        const ticks = row?.[0];
        if (!Number.isSafeInteger(ticks) || ticks! < 1 || (total += ticks!) > MAX_FRAMES) {
            throw new Error('Invalid replay: bad or oversized packed frames');
        }
    }
    const frames: ReplayFrame[] = [];
    let timestamp = 0;
    for (const [ticks, pitch, yaw, forwardmove, sidemove, upmove, buttons, rare = {}] of packed.rows) {
        for (let n = 0; n < ticks; n++) {
            const serverFrame = frames.length;
            const msec = rare.msec ?? packed.msec;
            frames.push({
                serverFrame,
                cmd: {
                    msec,
                    buttons,
                    angles: { x: pitch, y: yaw, z: rare.roll ?? 0 },
                    forwardmove,
                    sidemove,
                    upmove,
                    impulse: rare.impulse ?? 0,
                    lightlevel: rare.lightlevel ?? packed.lightlevel,
                    sequence: serverFrame,
                },
                timestamp,
                ...(rare.commands ? { commands: [...rare.commands] } : {}),
            });
            timestamp += msec;
        }
    }
    return frames;
}
