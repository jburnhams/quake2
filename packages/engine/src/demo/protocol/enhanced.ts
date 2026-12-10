import { ProtocolHandler, ParsedFrameHeader, ParsedServerData } from './types.js';
import {
    ServerCommand,
    U_ORIGIN1, U_ORIGIN2, U_ANGLE2, U_ANGLE3, U_FRAME8, U_EVENT, U_REMOVE, U_MOREBITS1,
    U_NUMBER16, U_ORIGIN3, U_ANGLE1, U_MODEL, U_RENDERFX8, U_ALPHA, U_EFFECTS8, U_MOREBITS2,
    U_SKIN8, U_FRAME16, U_RENDERFX16, U_EFFECTS16, U_MODEL2, U_MODEL3, U_MODEL4, U_MOREBITS3,
    U_OLDORIGIN, U_SKIN16, U_SOUND, U_SOLID, U_SCALE,
} from '@quake2ts/shared';
import { EntityState, ProtocolPlayerState, createEmptyProtocolPlayerState } from '../state.js';
import { StreamingBuffer } from '../../stream/streamingBuffer.js';

export const PROTOCOL_VERSION_R1Q2 = 35;
export const PROTOCOL_VERSION_Q2PRO = 36;

export const PROTOCOL_VERSION_R1Q2_MINIMUM = 1903;
export const PROTOCOL_VERSION_R1Q2_LONG_SOLID = 1905;

export const PROTOCOL_VERSION_Q2PRO_MINIMUM = 1015;
export const PROTOCOL_VERSION_Q2PRO_BEAM_ORIGIN = 1017;
export const PROTOCOL_VERSION_Q2PRO_SHORT_ANGLES = 1018;
export const PROTOCOL_VERSION_Q2PRO_SERVER_STATE = 1019;
export const PROTOCOL_VERSION_Q2PRO_CLIENTNUM_SHORT = 1022;
export const PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS = 1024;
export const PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS_2 = 1025;
export const PROTOCOL_VERSION_Q2PRO_PLAYERFOG = 1026;

// Q2PRO protocol flags (minor >= 1024)
export const Q2PRO_PF_STRAFEJUMP_HACK = 1 << 0;
export const Q2PRO_PF_QW_MODE = 1 << 1;
export const Q2PRO_PF_WATERJUMP_HACK = 1 << 2;
export const Q2PRO_PF_EXTENSIONS = 1 << 3;
export const Q2PRO_PF_EXTENSIONS_2 = 1 << 4;

// Enhanced playerstate extraflags (carried in svc_frame header)
export const EPS_GUNOFFSET = 1 << 0;
export const EPS_GUNANGLES = 1 << 1;
export const EPS_M_VELOCITY2 = 1 << 2;
export const EPS_M_ORIGIN2 = 1 << 3;
export const EPS_VIEWANGLE2 = 1 << 4;
export const EPS_STATS = 1 << 5;
export const EPS_CLIENTNUM = 1 << 6;

// Q2PRO-specific entity delta bits
const Q2PRO_U_ANGLE16 = 1 << 13;
const Q2PRO_U_MODEL16 = 1 << 28;
const Q2PRO_U_MOREFX8 = 1 << 29;
const Q2PRO_U_ALPHA = 1 << 30;
const Q2PRO_U_MOREBITS4 = 1 << 31;
// Fifth-byte bits (stored in bitsHigh)
const Q2PRO_U_SCALE_HIGH = 1 << 0;
const Q2PRO_U_MOREFX16_HIGH = 1 << 1;

// Enhanced server command opcodes (21..26 on top of base 0..20)
export const SVC_ENHANCED_ZPACKET = 21;
export const SVC_ENHANCED_ZDOWNLOAD = 22;
export const SVC_ENHANCED_GAMESTATE = 23; // Q2PRO: svc_gamestate; R1Q2: svc_playerupdate
export const SVC_ENHANCED_SETTING = 24;
export const SVC_ENHANCED_CONFIGSTRINGSTREAM = 25;
export const SVC_ENHANCED_BASELINESTREAM = 26;

export const MAX_CONFIGSTRINGS_OLD = 2080;
export const MAX_CONFIGSTRINGS_NEW = 13630;

const FRAMENUM_MASK = 0x07ffffff;
const SUPPRESSCOUNT_MASK = 0x0f;

/**
 * Protocol handler for R1Q2 (protocol 35) and Q2PRO (protocol 36).
 *
 * Implements the enhanced wire format defined in Q2PRO/R1Q2 (`src/client/parse.c`
 * and `src/common/msg.c`):
 * - Extended `svc_serverdata` trailing metadata (minor version, server state, flags).
 * - Packed `svc_frame` header with 27-bit frame number, 5-bit delta offset,
 *   4-bit suppress/frame flags, and 7-bit `extraflags` (`EPS_*`), with implicit
 *   playerstate and packetentities (no inner `svc_playerinfo` / `svc_packetentities` bytes).
 * - `MSG_ParseDeltaPlayerstate_Enhanced` splitting origin.z, velocity.z, viewangles.z,
 *   gunoffset, gunangles, stats, and Q2PRO `clientNum` onto `extraflags`.
 * - Long solid (32-bit for R1Q2 >= 1905 and all Q2PRO), 16-bit entity angles
 *   (`U_ANGLE16` for Q2PRO >= 1018), and Q2PRO extended limits (`Q2PRO_PF_EXTENSIONS`
 *   / `Q2PRO_PF_EXTENSIONS_2`).
 */
export class EnhancedProtocolHandler implements ProtocolHandler {
    protocolVersion: number;
    minorVersion: number;
    longSolid: boolean;
    shortAngles: boolean;
    extensions: boolean;
    extensions2: boolean;
    morePsBits: boolean;

    constructor(version: number, minorVersion?: number, protocolFlags: number = 0) {
        this.protocolVersion = version;
        if (version === PROTOCOL_VERSION_R1Q2) {
            this.minorVersion = minorVersion ?? PROTOCOL_VERSION_R1Q2_LONG_SOLID;
            this.longSolid = this.minorVersion >= PROTOCOL_VERSION_R1Q2_LONG_SOLID;
            this.shortAngles = false;
            this.extensions = false;
            this.extensions2 = false;
            this.morePsBits = false;
        } else {
            this.minorVersion = minorVersion ?? PROTOCOL_VERSION_Q2PRO_MINIMUM;
            this.longSolid = true;
            this.shortAngles = this.minorVersion >= PROTOCOL_VERSION_Q2PRO_SHORT_ANGLES;
            this.extensions =
                this.minorVersion >= PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS &&
                (protocolFlags & Q2PRO_PF_EXTENSIONS) !== 0;
            this.extensions2 =
                this.extensions &&
                this.minorVersion >= PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS_2 &&
                (protocolFlags & Q2PRO_PF_EXTENSIONS_2) !== 0;
            this.morePsBits =
                this.extensions2 && this.minorVersion >= PROTOCOL_VERSION_Q2PRO_PLAYERFOG;
        }
    }

    get maxConfigStrings(): number {
        return this.extensions ? MAX_CONFIGSTRINGS_NEW : MAX_CONFIGSTRINGS_OLD;
    }

    translateCommand(cmd: number): ServerCommand {
        const base = cmd & 0x1f;
        if (base >= 0 && base <= ServerCommand.frame) {
            return base as ServerCommand;
        }
        return ServerCommand.bad;
    }

    parseServerData(stream: StreamingBuffer): ParsedServerData {
        const protocol = stream.readLong();
        const serverCount = stream.readLong();
        const attractLoop = stream.readByte();
        const gameDir = stream.readString();
        const playerNum = stream.readShort();
        const levelName = stream.readString();

        return parseEnhancedServerDataTail(stream, {
            protocol,
            serverCount,
            attractLoop,
            gameDir,
            playerNum,
            levelName,
        });
    }

    parseFrameHeader(stream: StreamingBuffer, extrabits: number = 0): ParsedFrameHeader {
        const bits = stream.readLong();
        const serverFrame = bits & FRAMENUM_MASK;
        const delta = bits >>> 27;
        const deltaFrame = delta === 31 ? -1 : serverFrame - delta;

        const bits2 = stream.readByte();
        const surpressCount = bits2 & SUPPRESSCOUNT_MASK;
        const extraflags = (extrabits << 4) | (bits2 >>> 4);

        return {
            serverFrame,
            deltaFrame,
            surpressCount,
            extraflags,
            hasExplicitPlayerInfoCmd: false,
            hasExplicitPacketEntitiesCmd: false,
        };
    }

    parseEntityBits(stream: StreamingBuffer): { number: number; bits: number; bitsHigh: number } {
        let total = stream.readByte();
        if (total & U_MOREBITS1) total |= stream.readByte() << 8;
        if (total & U_MOREBITS2) total |= stream.readByte() << 16;
        if (total & U_MOREBITS3) total |= stream.readByte() << 24;

        let bitsHigh = 0;
        if (this.extensions && (total & Q2PRO_U_MOREBITS4)) {
            bitsHigh = stream.readByte();
        }

        const number = (total & U_NUMBER16) ? (stream.readShort() & 0xffff) : stream.readByte();
        return { number, bits: total, bitsHigh };
    }

    parseDelta(
        from: EntityState,
        to: EntityState,
        number: number,
        bits: number,
        bitsHigh: number,
        stream: StreamingBuffer
    ): void {
        to.number = number;
        to.modelindex = from.modelindex;
        to.modelindex2 = from.modelindex2;
        to.modelindex3 = from.modelindex3;
        to.modelindex4 = from.modelindex4;
        to.frame = from.frame;
        to.skinnum = from.skinnum;
        to.effects = from.effects;
        to.renderfx = from.renderfx;
        to.origin.x = from.origin.x;
        to.origin.y = from.origin.y;
        to.origin.z = from.origin.z;
        to.old_origin.x = from.origin.x;
        to.old_origin.y = from.origin.y;
        to.old_origin.z = from.origin.z;
        to.angles.x = from.angles.x;
        to.angles.y = from.angles.y;
        to.angles.z = from.angles.z;
        to.sound = from.sound;
        to.event = 0;
        to.solid = from.solid;
        to.alpha = from.alpha;
        to.scale = from.scale;
        to.bits = bits;
        to.bitsHigh = bitsHigh;

        if (!bits && !bitsHigh) {
            return;
        }

        if (this.extensions && (bits & Q2PRO_U_MODEL16)) {
            if (bits & U_MODEL) to.modelindex = stream.readShort() & 0xffff;
            if (bits & U_MODEL2) to.modelindex2 = stream.readShort() & 0xffff;
            if (bits & U_MODEL3) to.modelindex3 = stream.readShort() & 0xffff;
            if (bits & U_MODEL4) to.modelindex4 = stream.readShort() & 0xffff;
        } else {
            if (bits & U_MODEL) to.modelindex = stream.readByte();
            if (bits & U_MODEL2) to.modelindex2 = stream.readByte();
            if (bits & U_MODEL3) to.modelindex3 = stream.readByte();
            if (bits & U_MODEL4) to.modelindex4 = stream.readByte();
        }

        if (bits & U_FRAME8) to.frame = stream.readByte();
        if (bits & U_FRAME16) to.frame = stream.readShort() & 0xffff;

        if ((bits & U_SKIN8) && (bits & U_SKIN16)) to.skinnum = stream.readLong();
        else if (bits & U_SKIN8) to.skinnum = stream.readByte();
        else if (bits & U_SKIN16) to.skinnum = stream.readShort() & 0xffff;

        if ((bits & U_EFFECTS8) && (bits & U_EFFECTS16)) to.effects = stream.readLong();
        else if (bits & U_EFFECTS8) to.effects = stream.readByte();
        else if (bits & U_EFFECTS16) to.effects = stream.readShort() & 0xffff;

        if ((bits & U_RENDERFX8) && (bits & U_RENDERFX16)) to.renderfx = stream.readLong();
        else if (bits & U_RENDERFX8) to.renderfx = stream.readByte();
        else if (bits & U_RENDERFX16) to.renderfx = stream.readShort() & 0xffff;

        if (this.extensions2) {
            if (bits & U_ORIGIN1) to.origin.x = readDeltaCoord23(stream, to.origin.x);
            if (bits & U_ORIGIN2) to.origin.y = readDeltaCoord23(stream, to.origin.y);
            if (bits & U_ORIGIN3) to.origin.z = readDeltaCoord23(stream, to.origin.z);
        } else {
            if (bits & U_ORIGIN1) to.origin.x = stream.readShort() * 0.125;
            if (bits & U_ORIGIN2) to.origin.y = stream.readShort() * 0.125;
            if (bits & U_ORIGIN3) to.origin.z = stream.readShort() * 0.125;
        }

        if (this.shortAngles && (bits & Q2PRO_U_ANGLE16)) {
            if (bits & U_ANGLE1) to.angles.x = stream.readShort() * (360.0 / 65536);
            if (bits & U_ANGLE2) to.angles.y = stream.readShort() * (360.0 / 65536);
            if (bits & U_ANGLE3) to.angles.z = stream.readShort() * (360.0 / 65536);
        } else {
            if (bits & U_ANGLE1) to.angles.x = ((stream.readByte() << 24) >> 24) * (360.0 / 256);
            if (bits & U_ANGLE2) to.angles.y = ((stream.readByte() << 24) >> 24) * (360.0 / 256);
            if (bits & U_ANGLE3) to.angles.z = ((stream.readByte() << 24) >> 24) * (360.0 / 256);
        }

        if (bits & U_OLDORIGIN) {
            if (this.extensions2) {
                to.old_origin.x = readExtCoord(stream);
                to.old_origin.y = readExtCoord(stream);
                to.old_origin.z = readExtCoord(stream);
            } else {
                to.old_origin.x = stream.readShort() * 0.125;
                to.old_origin.y = stream.readShort() * 0.125;
                to.old_origin.z = stream.readShort() * 0.125;
            }
        }

        if (bits & U_SOUND) {
            if (this.extensions) {
                const w = stream.readShort() & 0xffff;
                to.sound = w & 0x3fff;
                if (w & 0x4000) to.loopVolume = stream.readByte() / 255.0;
                if (w & 0x8000) {
                    const b = stream.readByte();
                    to.loopAttenuation = b === 192 ? 0 : b / 64.0;
                }
            } else {
                to.sound = stream.readByte();
            }
        }

        if (bits & U_EVENT) to.event = stream.readByte();

        if (bits & U_SOLID) {
            to.solid = this.longSolid ? stream.readLong() : (stream.readShort() & 0xffff);
        }

        if (this.extensions) {
            const hasMoreFx8 = (bits & Q2PRO_U_MOREFX8) !== 0;
            const hasMoreFx16 = (bitsHigh & Q2PRO_U_MOREFX16_HIGH) !== 0;
            if (hasMoreFx8 && hasMoreFx16) stream.readLong();
            else if (hasMoreFx8) stream.readByte();
            else if (hasMoreFx16) stream.readShort();

            if (bits & Q2PRO_U_ALPHA) to.alpha = stream.readByte() / 255.0;
            if (bitsHigh & Q2PRO_U_SCALE_HIGH) to.scale = stream.readByte() / 16.0;
        }

        // Translate Q2PRO-specific bits to canonical @quake2ts/shared U_* flags so applyEntityDelta
        // does not confuse Q2PRO_U_ANGLE16 (bit 13) with rerelease U_ALPHA (bit 13).
        let canonicalBits =
            bits & ~(Q2PRO_U_ANGLE16 | Q2PRO_U_MODEL16 | Q2PRO_U_MOREFX8 | Q2PRO_U_ALPHA | Q2PRO_U_MOREBITS4);
        if (this.extensions) {
            if (bits & Q2PRO_U_ALPHA) canonicalBits |= U_ALPHA;
            if (bitsHigh & Q2PRO_U_SCALE_HIGH) canonicalBits |= U_SCALE;
        }
        to.bits = canonicalBits;
        to.bitsHigh = 0;
    }

    parsePlayerState(stream: StreamingBuffer, extraflags: number = 0): ProtocolPlayerState {
        const ps = createEmptyProtocolPlayerState();
        let flags = stream.readShort() & 0xffff;
        if (this.morePsBits && (flags & 0x8000)) {
            flags |= stream.readByte() << 16;
        }

        if (flags & 1) ps.pm_type = stream.readByte();

        if (this.extensions2) {
            if (flags & 2) {
                ps.origin.x = readDeltaCoord23(stream, 0);
                ps.origin.y = readDeltaCoord23(stream, 0);
            }
            if (extraflags & EPS_M_ORIGIN2) {
                ps.origin.z = readDeltaCoord23(stream, 0);
            }
            if (flags & 4) {
                ps.velocity.x = readDeltaCoord23(stream, 0);
                ps.velocity.y = readDeltaCoord23(stream, 0);
            }
            if (extraflags & EPS_M_VELOCITY2) {
                ps.velocity.z = readDeltaCoord23(stream, 0);
            }
            if (flags & 8) ps.pm_time = stream.readShort() & 0xffff;
            if (flags & 16) ps.pm_flags = stream.readShort() & 0xffff;
        } else {
            if (flags & 2) {
                ps.origin.x = stream.readShort() * 0.125;
                ps.origin.y = stream.readShort() * 0.125;
            }
            if (extraflags & EPS_M_ORIGIN2) {
                ps.origin.z = stream.readShort() * 0.125;
            }
            if (flags & 4) {
                ps.velocity.x = stream.readShort() * 0.125;
                ps.velocity.y = stream.readShort() * 0.125;
            }
            if (extraflags & EPS_M_VELOCITY2) {
                ps.velocity.z = stream.readShort() * 0.125;
            }
            if (flags & 8) ps.pm_time = stream.readByte();
            if (flags & 16) ps.pm_flags = stream.readByte();
        }

        if (flags & 32) ps.gravity = stream.readShort();
        if (flags & 64) {
            ps.delta_angles.x = stream.readShort() * (180 / 32768);
            ps.delta_angles.y = stream.readShort() * (180 / 32768);
            ps.delta_angles.z = stream.readShort() * (180 / 32768);
        }

        if (flags & 128) {
            ps.viewoffset.x = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.viewoffset.y = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.viewoffset.z = ((stream.readByte() << 24) >> 24) * 0.25;
        }
        if (flags & 256) {
            ps.viewangles.x = stream.readShort() * (360.0 / 65536);
            ps.viewangles.y = stream.readShort() * (360.0 / 65536);
        }
        if (extraflags & EPS_VIEWANGLE2) {
            ps.viewangles.z = stream.readShort() * (360.0 / 65536);
        }
        if (flags & 512) {
            ps.kick_angles.x = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.kick_angles.y = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.kick_angles.z = ((stream.readByte() << 24) >> 24) * 0.25;
        }

        if (flags & 4096) {
            ps.gun_index = this.extensions ? (stream.readShort() & 0xffff) : stream.readByte();
        }
        if (flags & 8192) {
            ps.gun_frame = stream.readByte();
        }
        if (extraflags & EPS_GUNOFFSET) {
            ps.gun_offset.x = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_offset.y = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_offset.z = ((stream.readByte() << 24) >> 24) * 0.25;
        }
        if (extraflags & EPS_GUNANGLES) {
            ps.gun_angles.x = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_angles.y = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_angles.z = ((stream.readByte() << 24) >> 24) * 0.25;
        }

        if (flags & 1024) {
            if (this.extensions2) {
                const bflags = stream.readByte();
                for (let i = 0; i < 4; i++) {
                    if (bflags & (1 << i)) ps.blend[i] = stream.readByte();
                }
                for (let i = 0; i < 4; i++) {
                    if (bflags & (1 << (4 + i))) ps.damage_blend[i] = stream.readByte();
                }
            } else {
                ps.blend[0] = stream.readByte();
                ps.blend[1] = stream.readByte();
                ps.blend[2] = stream.readByte();
                ps.blend[3] = stream.readByte();
            }
        }

        // PS_FOG (BIT 16, only when morePsBits / Q2PRO >= 1026)
        if (flags & 0x10000) {
            skipPlayerFog(stream);
        }

        if (flags & 2048) ps.fov = stream.readByte();
        if (flags & 16384) ps.rdflags = stream.readByte();

        let statbits = 0;
        if (extraflags & EPS_STATS) {
            if (this.extensions2) {
                const bigBits = readVarInt64(stream);
                statbits = Number(bigBits & 0xffffffffn);
                for (let i = 0; i < 64; i++) {
                    if ((bigBits & (1n << BigInt(i))) !== 0n) {
                        const val = stream.readShort();
                        if (i < 32) ps.stats[i] = val;
                    }
                }
            } else {
                statbits = stream.readLong();
                for (let i = 0; i < 32; i++) {
                    if (statbits & (1 << i)) ps.stats[i] = stream.readShort();
                }
            }
        }

        // Q2PRO clientNum follows playerstate when EPS_CLIENTNUM is set
        if (this.protocolVersion === PROTOCOL_VERSION_Q2PRO && (extraflags & EPS_CLIENTNUM)) {
            if (this.minorVersion < PROTOCOL_VERSION_Q2PRO_CLIENTNUM_SHORT) {
                stream.readByte();
            } else {
                stream.readShort();
            }
        }

        ps.bits = flags & 0xffff;
        ps.extraBits = extraflags;
        ps.statbits = statbits;
        return ps;
    }
}

/**
 * Parses the R1Q2 (protocol 35) or Q2PRO (protocol 36) trailing fields after `levelName`
 * in `svc_serverdata`. Shared by `BootstrapProtocolHandler` and `EnhancedProtocolHandler`.
 */
export function parseEnhancedServerDataTail(
    stream: StreamingBuffer,
    base: ParsedServerData
): ParsedServerData {
    if (base.protocol === PROTOCOL_VERSION_R1Q2) {
        const enhanced = stream.readByte();
        if (enhanced) {
            throw new Error("'Enhanced' R1Q2 servers are not supported");
        }
        const minorVersion = stream.readShort() & 0xffff;
        stream.readByte(); // advanced deltas (unused)
        stream.readByte(); // strafejump hack
        return { ...base, minorVersion, protocolFlags: 0 };
    }

    if (base.protocol === PROTOCOL_VERSION_Q2PRO) {
        const minorVersion = stream.readShort() & 0xffff;
        const serverState = stream.readByte();
        let protocolFlags = 0;
        if (minorVersion >= PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS) {
            protocolFlags = stream.readShort() & 0xffff;
        } else {
            if (stream.readByte()) protocolFlags |= Q2PRO_PF_STRAFEJUMP_HACK;
            if (stream.readByte()) protocolFlags |= Q2PRO_PF_QW_MODE;
            if (stream.readByte()) protocolFlags |= Q2PRO_PF_WATERJUMP_HACK;
        }
        return { ...base, minorVersion, serverState, protocolFlags };
    }

    return base;
}

function readVarInt64(stream: StreamingBuffer): bigint {
    let v = 0n;
    let shift = 0n;
    while (shift < 64n) {
        const c = stream.readByte();
        v |= BigInt(c & 0x7f) << shift;
        shift += 7n;
        if ((c & 0x80) === 0) break;
    }
    return v;
}

export function readExtCoord(stream: StreamingBuffer): number {
    let v = stream.readShort() & 0xffff;
    if (v & 1) {
        v |= stream.readByte() << 16;
        let s = v >>> 1;
        if (s & 0x400000) s |= ~0x7fffff;
        return s * 0.125;
    }
    let s = v >>> 1;
    if (s & 0x4000) s |= ~0x7fff;
    return s * 0.125;
}

function readDeltaCoord23(stream: StreamingBuffer, from: number): number {
    let v = stream.readShort() & 0xffff;
    if (v & 1) {
        v |= stream.readByte() << 16;
        let s = v >>> 1;
        if (s & 0x400000) s |= ~0x7fffff;
        return s * 0.125;
    }
    let delta = v >>> 1;
    if (delta & 0x4000) delta |= ~0x7fff;
    return from + delta * 0.125;
}

function skipPlayerFog(stream: StreamingBuffer): void {
    const bits = stream.readByte();
    if (bits & (1 << 0)) { stream.readByte(); stream.readByte(); stream.readByte(); }
    if (bits & (1 << 1)) { stream.readShort(); stream.readShort(); }
    if (bits & (1 << 2)) stream.readShort();
    if (bits & (1 << 3)) stream.readShort();
    if (bits & (1 << 4)) { stream.readByte(); stream.readByte(); stream.readByte(); }
    if (bits & (1 << 5)) { stream.readByte(); stream.readByte(); stream.readByte(); }
    if (bits & (1 << 6)) readExtCoord(stream);
    if (bits & (1 << 7)) readExtCoord(stream);
}
