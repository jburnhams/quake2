
import { ProtocolHandler, ParsedServerData } from './types.js';
import { Quake2ProtocolHandler } from './quake2.js';
import { RereleaseProtocolHandler, PROTOCOL_VERSION_RERELEASE } from './rerelease.js';
import { LegacyProtocolHandler } from './legacy.js';
import { Protocol25Handler, PROTOCOL_VERSION_Q2_300 } from './protocol25.js';
import {
    EnhancedProtocolHandler,
    PROTOCOL_VERSION_R1Q2,
    PROTOCOL_VERSION_Q2PRO,
    parseEnhancedServerDataTail,
} from './enhanced.js';
import { ServerCommand } from '@quake2ts/shared';
import { EntityState, ProtocolPlayerState } from '../parser.js';
import { StreamingBuffer } from '../../stream/streamingBuffer.js';

export class BootstrapProtocolHandler implements ProtocolHandler {
    protocolVersion = 0;

    // We assume standard Q2 opcodes for bootstrap to find serverdata
    // but we can also check for legacy serverdata (12 vs 13 vs 7)
    translateCommand(cmd: number): ServerCommand {
        if (cmd === 7) return ServerCommand.serverdata;
        if (cmd === 12) return ServerCommand.serverdata; // Legacy Q2TS
        if (cmd === 13) return ServerCommand.serverdata; // Standard Q2

        // Allow stufftext (11 in Rerelease/Ops) for tunneled handshake challenges
        // Standard Q2 uses 11 for print, but standard Q2 doesn't send In-Band packets before serverdata.
        if (cmd === ServerCommand.stufftext) return ServerCommand.stufftext;

        return ServerCommand.bad;
    }

    parseServerData(stream: StreamingBuffer) {
        // We peek/read to detect protocol, then subsequent logic handles full read
        // But parseServerData is called AFTER translateCommand returned serverdata.
        // We need to read enough to determine version.

        // This method shouldn't really be called directly for full parsing
        // because we want to switch handlers.
        // But NetworkMessageParser calls this.

        const protocol = stream.readLong();

        // Reset stream position? No, we consume it.
        // But we need to return the data structure.
        // The structure depends on protocol.

        if (protocol === PROTOCOL_VERSION_RERELEASE) {
            // Rerelease structure
            const spawnCount = stream.readLong();
            const demoType = stream.readByte();
            const tickRate = stream.readByte();
            const gameDir = stream.readString();
            let playerNum = stream.readShort();
            if (playerNum === -2) {
                 const numSplits = stream.readShort();
                 for (let i = 0; i < numSplits; i++) stream.readShort();
                 playerNum = 0;
            } else if (playerNum === -1) {
                playerNum = -1;
            }
            const levelName = stream.readString();
            return {
                protocol,
                serverCount: spawnCount,
                spawnCount,
                attractLoop: 0,
                gameDir,
                playerNum,
                levelName,
                tickRate,
                demoType
            };
        } else {
            // Standard/Legacy/Enhanced structure
            const serverCount = stream.readLong();
            const attractLoop = stream.readByte();
            const gameDir = stream.readString();
            const playerNum = stream.readShort();
            const levelName = stream.readString();
            const base: ParsedServerData = {
                protocol,
                serverCount,
                attractLoop,
                gameDir,
                playerNum,
                levelName
            };
            if (protocol === PROTOCOL_VERSION_R1Q2 || protocol === PROTOCOL_VERSION_Q2PRO) {
                return parseEnhancedServerDataTail(stream, base);
            }
            return base;
        }
    }

    parseEntityBits(stream: StreamingBuffer): { number: number; bits: number; bitsHigh: number } {
        throw new Error("Bootstrap handler cannot parse entities");
    }

    parseDelta(from: EntityState, to: EntityState, number: number, bits: number, bitsHigh: number, stream: StreamingBuffer): void {
        throw new Error("Bootstrap handler cannot parse delta");
    }

    parsePlayerState(stream: StreamingBuffer): ProtocolPlayerState {
        throw new Error("Bootstrap handler cannot parse player state");
    }
}

export function createProtocolHandler(
    version: number,
    options?: { minorVersion?: number; protocolFlags?: number }
): ProtocolHandler {
    if (version === 0) {
        return new BootstrapProtocolHandler();
    }
    if (version === PROTOCOL_VERSION_Q2_300) {
        return new Protocol25Handler();
    }
    if (version === PROTOCOL_VERSION_RERELEASE) {
        return new RereleaseProtocolHandler();
    }
    if (version === PROTOCOL_VERSION_R1Q2 || version === PROTOCOL_VERSION_Q2PRO) {
        return new EnhancedProtocolHandler(version, options?.minorVersion, options?.protocolFlags);
    }
    if (version === 34) {
        return new Quake2ProtocolHandler();
    }
    // Pass version to LegacyProtocolHandler
    return new LegacyProtocolHandler(version);
}
