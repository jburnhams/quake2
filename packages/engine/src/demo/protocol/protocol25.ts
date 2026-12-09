import { ProtocolHandler, ParsedFrameHeader, ParsedServerData } from './types.js';
import {
    ServerCommand,
    U_ORIGIN1, U_ORIGIN2, U_ORIGIN3,
    U_ANGLE1, U_ANGLE2, U_ANGLE3,
    U_FRAME8, U_FRAME16,
    U_MODEL, U_MODEL2, U_MODEL3, U_MODEL4,
    U_SKIN8, U_SKIN16,
    U_EFFECTS8, U_EFFECTS16,
    U_RENDERFX8, U_RENDERFX16,
    U_OLDORIGIN, U_SOUND, U_EVENT, U_SOLID,
} from '@quake2ts/shared';
import { EntityState, ProtocolPlayerState, createEmptyProtocolPlayerState } from '../state.js';
import { StreamingBuffer } from '../../stream/streamingBuffer.js';

export const PROTOCOL_VERSION_Q2_300 = 25;

/**
 * Quake II 3.00 (protocol 25) server command opcodes mapped to the canonical
 * protocol-34 `ServerCommand` enum.
 *
 * Verified against the original 3.00 shareware demo (`pak.pak:demos/demo1.dm2`,
 * 590 blocks / 583 frames).
 */
const P25_CMD_MAP: Readonly<Record<number, ServerCommand>> = {
    0: ServerCommand.bad,
    1: ServerCommand.nop,
    2: ServerCommand.disconnect,
    3: ServerCommand.reconnect,
    4: ServerCommand.sound,
    5: ServerCommand.print,
    6: ServerCommand.stufftext,
    7: ServerCommand.serverdata,
    8: ServerCommand.configstring,
    9: ServerCommand.spawnbaseline,
    10: ServerCommand.temp_entity,
    11: ServerCommand.centerprint,
    12: ServerCommand.muzzleflash,
    13: ServerCommand.download,
    14: ServerCommand.playerinfo,
    15: ServerCommand.inventory,
    16: ServerCommand.packetentities,
    17: ServerCommand.deltapacketentities,
    18: ServerCommand.frame,
    19: ServerCommand.muzzleflash2,
    20: ServerCommand.layout,
};

/**
 * Protocol handler for Quake II 3.00 (protocol 25).
 *
 * Key wire differences from protocol 26–34:
 * - Different `svc_*` opcode numbering (see `P25_CMD_MAP`).
 * - `svc_frame` carries only `serverFrame (int32)` + `areaBits` (no `deltaFrame` or `suppressCount`).
 * - Entity headers pack the 10-bit entity number (`w0 >>> 6`) and 6 low flag bits (`w0 & 0x3f`)
 *   into a single uint16, followed by an optional uint16 (`w0 & 0x20`) and uint8 (`w0 & 0x10`).
 * - `svc_playerinfo` sends an uncompressed state (origin, viewangles, kick/delta angles, optional
 *   gun/blend/fov, and 32-bit statbits).
 */
export class Protocol25Handler implements ProtocolHandler {
    protocolVersion = PROTOCOL_VERSION_Q2_300;

    translateCommand(cmd: number): ServerCommand {
        return P25_CMD_MAP[cmd] ?? ServerCommand.bad;
    }

    parseServerData(stream: StreamingBuffer): ParsedServerData {
        const protocol = stream.readLong();
        const serverCount = stream.readLong();
        const attractLoop = stream.readByte();
        const gameDir = stream.readString();
        const playerNum = stream.readShort();
        const levelName = stream.readString();
        return { protocol, serverCount, attractLoop, gameDir, playerNum, levelName };
    }

    parseFrameHeader(stream: StreamingBuffer): ParsedFrameHeader {
        const serverFrame = stream.readLong();
        return {
            serverFrame,
            deltaFrame: -1,
            surpressCount: 0,
            extraflags: 0,
            hasExplicitPlayerInfoCmd: true,
            hasExplicitPacketEntitiesCmd: true,
        };
    }

    parseEntityBits(stream: StreamingBuffer): { number: number; bits: number; bitsHigh: number } {
        const w0 = stream.readShort() & 0xffff;
        const number = w0 >>> 6;
        const low = w0 & 0x3f;
        if (number === 0) {
            return { number: 0, bits: 0, bitsHigh: 0 };
        }
        let w1 = 0;
        let b2 = 0;
        if (low & 0x20) {
            w1 = stream.readShort() & 0xffff;
        }
        if (low & 0x10) {
            b2 = stream.readByte();
        }
        // Pack raw wire bits into bits (low 6 + w1 << 6) and bitsHigh (b2)
        return { number, bits: low | (w1 << 6), bitsHigh: b2 };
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

        const low = bits & 0x3f;
        const w1 = (bits >>> 6) & 0xffff;
        const b2 = bitsHigh & 0xff;

        // Translate protocol-25 wire bits to canonical U_* bits so applyEntityDelta works uniformly.
        let stdBits = 0;

        if (w1 & 0x0008) { to.modelindex = stream.readByte(); stdBits |= U_MODEL; }
        if (w1 & 0x0020) { to.modelindex2 = stream.readByte(); stdBits |= U_MODEL2; }
        if (w1 & 0x0040) { to.modelindex3 = stream.readByte(); stdBits |= U_MODEL3; }
        if (w1 & 0x0080) { to.modelindex4 = stream.readByte(); stdBits |= U_MODEL4; }

        if (low & 0x08) { to.frame = stream.readByte(); stdBits |= U_FRAME8; }
        if (w1 & 0x0100) { to.frame = stream.readShort() & 0xffff; stdBits |= U_FRAME16; }

        if (w1 & 0x0010) { to.skinnum = stream.readByte(); stdBits |= U_SKIN8; }
        if (w1 & 0x0200) { to.effects = stream.readShort() & 0xffff; stdBits |= U_EFFECTS16; }
        if (w1 & 0x0400) { to.renderfx = stream.readShort() & 0xffff; stdBits |= U_RENDERFX16; }
        if (w1 & 0x0800) { to.solid = stream.readShort() & 0xffff; stdBits |= U_SOLID; }
        if (w1 & 0x1000) { to.effects = stream.readByte(); stdBits |= U_EFFECTS8; }
        if (w1 & 0x2000) { to.renderfx = stream.readByte(); stdBits |= U_RENDERFX8; }
        if (w1 & 0x8000) { to.skinnum = stream.readLong(); stdBits |= U_SKIN8 | U_SKIN16; }

        if (low & 0x01) { to.origin.x = stream.readShort() * 0.125; stdBits |= U_ORIGIN1; }
        if (low & 0x02) { to.origin.y = stream.readShort() * 0.125; stdBits |= U_ORIGIN2; }
        if (low & 0x04) { to.origin.z = stream.readShort() * 0.125; stdBits |= U_ORIGIN3; }

        if (w1 & 0x0001) { to.angles.x = ((stream.readByte() << 24) >> 24) * (360.0 / 256); stdBits |= U_ANGLE1; }
        if (w1 & 0x0002) { to.angles.y = ((stream.readByte() << 24) >> 24) * (360.0 / 256); stdBits |= U_ANGLE2; }
        if (w1 & 0x0004) { to.angles.z = ((stream.readByte() << 24) >> 24) * (360.0 / 256); stdBits |= U_ANGLE3; }

        if (w1 & 0x4000) {
            to.old_origin.x = stream.readShort() * 0.125;
            to.old_origin.y = stream.readShort() * 0.125;
            to.old_origin.z = stream.readShort() * 0.125;
            stdBits |= U_OLDORIGIN;
        }

        if (b2 & 0x01) { to.sound = stream.readByte(); stdBits |= U_SOUND; }
        if (b2 & 0x02) { to.event = stream.readByte(); stdBits |= U_EVENT; }
        if (b2 & 0x04) { to.solid = stream.readShort() & 0xffff; stdBits |= U_SOLID; }

        to.bits = stdBits;
        to.bitsHigh = 0;
    }

    parsePlayerState(stream: StreamingBuffer): ProtocolPlayerState {
        const ps = createEmptyProtocolPlayerState();
        const flags = stream.readShort() & 0xffff;

        // Unconditional fields in protocol 25: eye origin, viewangles, and kick/delta angles.
        ps.origin.x = stream.readShort() * 0.125;
        ps.origin.y = stream.readShort() * 0.125;
        ps.origin.z = stream.readShort() * 0.125;

        ps.viewangles.x = stream.readShort() * (360.0 / 65536);
        ps.viewangles.y = stream.readShort() * (360.0 / 65536);
        ps.viewangles.z = stream.readShort() * (360.0 / 65536);

        ps.delta_angles.x = stream.readShort() * (180 / 32768);
        ps.delta_angles.y = stream.readShort() * (180 / 32768);
        ps.delta_angles.z = stream.readShort() * (180 / 32768);

        if (flags & 0x0004) {
            ps.gun_index = stream.readShort() & 0xffff;
        }
        if (flags & 0x0008) {
            ps.gun_frame = stream.readShort() & 0xffff;
            ps.gun_offset.x = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_offset.y = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_offset.z = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_angles.x = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_angles.y = ((stream.readByte() << 24) >> 24) * 0.25;
            ps.gun_angles.z = ((stream.readByte() << 24) >> 24) * 0.25;
        }
        if (flags & 0x0001) {
            ps.blend[0] = stream.readByte();
            ps.blend[1] = stream.readByte();
            ps.blend[2] = stream.readByte();
            ps.blend[3] = stream.readByte();
        }
        if (flags & 0x0002) {
            ps.fov = stream.readByte();
        } else {
            ps.fov = 90;
        }

        const statbits = stream.readLong();
        for (let i = 0; i < 32; i++) {
            if (statbits & (1 << i)) {
                ps.stats[i] = stream.readShort();
            }
        }
        // Uncompressed full state: leave ps.bits undefined so deltaPlayerState takes it whole.
        ps.statbits = statbits;
        return ps;
    }
}
