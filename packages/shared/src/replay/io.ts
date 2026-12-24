import { EmbeddedDm2, ReplayMetadata, ReplaySession } from './schema.js';
import { UserCommand } from '../protocol/usercmd.js';
import { packFrames, unpackFrames } from './compact.js';

/**
 * Deterministic 64-bit FNV-1a hash of raw bytes formatted as 16 lowercase hex chars.
 * Works synchronously in both Node and browsers for BSP / asset verification.
 */
export function hashBytesHex(bytes: Uint8Array): string {
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (let i = 0; i < bytes.length; i++) {
        hash ^= BigInt(bytes[i]!);
        hash = (hash * prime) & mask;
    }
    return hash.toString(16).padStart(16, '0');
}

/** Encodes raw `.dm2` bytes to base64 (works in both Node and browsers). */
export function encodeDm2Base64(bytes: Uint8Array): string {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
}

/** Decodes a base64-encoded embedded `.dm2` payload back into raw bytes. */
export function decodeDm2Base64(input: string | EmbeddedDm2): Uint8Array {
    const b64 = typeof input === 'string' ? input : input.data;
    if (typeof Buffer !== 'undefined') {
        const buf = Buffer.from(b64, 'base64');
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export function serializeReplay(session: ReplaySession): string {
    const { frames, ...rest } = session;
    const inputs = packFrames(frames);
    return inputs ? JSON.stringify({ ...rest, inputs }) : JSON.stringify(session, null, 2);
}

/**
 * Parses either a `.q2rep` / `.q2rep.json` JSON replay or a `# fuzz {...}` 40 Hz text route.
 */
export function deserializeReplay(text: string): ReplaySession {
    const trimmed = text.trimStart();
    if (trimmed.startsWith('#')) {
        return parseRouteTextToReplay(trimmed);
    }
    const session = JSON.parse(trimmed);

    if (session && typeof session === 'object' && Array.isArray(session.inputs?.rows)) {
        session.frames = unpackFrames(session.inputs);
        delete session.inputs;
    }

    if (!session || typeof session !== 'object' || !session.metadata || !Array.isArray(session.frames)) {
        throw new Error('Invalid replay format: missing metadata or frames');
    }

    return session as ReplaySession;
}

/**
 * Converts a `# fuzz {...}` 40 Hz text route (as produced by `demo:to-route`) into a `ReplaySession`.
 */
export function parseRouteTextToReplay(text: string): ReplaySession {
    const lines = text.split(/\r?\n/);
    let meta: Partial<ReplayMetadata> & { start?: string | ReplayMetadata['start'] } = {};
    const frames: ReplaySession['frames'] = [];
    let serverFrame = 0;
    let timeMs = 0;

    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#')) {
            if (line.startsWith('# fuzz ')) {
                try {
                    meta = JSON.parse(line.slice('# fuzz '.length));
                } catch {
                    // ignore malformed comment line
                }
            }
            continue;
        }
        const [cmdPart, ...extraParts] = line.split('|');
        const nums = cmdPart!.trim().split(/\s+/).map(Number);
        if (nums.length < 8 || nums.some((n) => !Number.isFinite(n))) continue;
        const [msec, buttons, pitch, yaw, roll, forwardmove, sidemove, upmove, lightlevel = 0] = nums as [
            number, number, number, number, number, number, number, number, number?,
        ];
        const commands = extraParts
            .map((s) => s.trim())
            .filter(Boolean);
        const cmd: UserCommand = {
            msec,
            buttons,
            angles: { x: pitch, y: yaw, z: roll },
            forwardmove,
            sidemove,
            upmove,
            impulse: 0,
            lightlevel,
            sequence: serverFrame,
        };
        frames.push({
            serverFrame: serverFrame++,
            cmd,
            timestamp: timeMs,
            ...(commands.length > 0 ? { commands } : {}),
        });
        timeMs += msec;
    }

    if (!meta.map) {
        throw new Error('Invalid route replay: missing map in # fuzz header');
    }

    let start: ReplayMetadata['start'];
    if (typeof meta.start === 'string') {
        const parts = meta.start.split(',').map(Number);
        if (parts.length >= 4 && parts.every(Number.isFinite)) {
            start = {
                origin: { x: parts[0]!, y: parts[1]!, z: parts[2]! },
                yaw: parts[3]!,
                preserveDeltaAngles: true,
            };
        }
    } else if (meta.start && typeof meta.start === 'object') {
        start = { ...meta.start, preserveDeltaAngles: meta.start.preserveDeltaAngles ?? true };
    }

    return {
        metadata: {
            format: 'q2rep',
            version: '2.0',
            map: meta.map,
            game: meta.game ?? 'baseq2',
            date: new Date().toISOString(),
            seed: meta.seed ?? 1,
            skill: meta.skill ?? 1,
            deathmatch: meta.deathmatch ?? false,
            tickMs: 25,
            ...(start ? { start } : {}),
            ...(meta.god ? { god: true } : {}),
            ...(meta.initialState ? { initialState: meta.initialState } : {}),
            ...(meta.ruleset ? { ruleset: meta.ruleset } : {}),
            ...(meta.smartMonsters ? { smartMonsters: true } : {}),
            ...(typeof meta.monsterSkills === 'string' ? { monsterSkills: meta.monsterSkills } : {}),
            ...(meta.tickMs !== undefined ? { tickMs: meta.tickMs } : {}),
            ...(meta.source ? { source: meta.source } : {}),
            ...(meta.mapHash ? { mapHash: meta.mapHash } : {}),
        },
        frames,
    };
}

export function createReplaySession(
    map: string,
    seed?: number,
    extra?: Partial<Omit<ReplayMetadata, 'map' | 'date' | 'version' | 'seed'>>
): ReplaySession {
    return {
        metadata: {
            format: 'q2rep',
            version: '2.0',
            map,
            date: new Date().toISOString(),
            seed,
            tickMs: 25,
            ...extra,
        },
        frames: [],
    };
}

export function addReplayFrame(
    session: ReplaySession,
    cmd: UserCommand,
    serverFrame: number,
    startTime: number,
    commands?: string[],
    stateHash?: number
) {
    session.frames.push({
        serverFrame,
        cmd: {
            msec: cmd.msec,
            buttons: cmd.buttons,
            angles: { x: cmd.angles.x, y: cmd.angles.y, z: cmd.angles.z },
            forwardmove: cmd.forwardmove,
            sidemove: cmd.sidemove,
            upmove: cmd.upmove,
            impulse: cmd.impulse ?? 0,
            lightlevel: cmd.lightlevel ?? 0,
            sequence: cmd.sequence ?? serverFrame,
        },
        timestamp: Date.now() - startTime,
        ...(commands && commands.length > 0 ? { commands: [...commands] } : {}),
        ...(stateHash !== undefined ? { stateHash } : {}),
    });
}
