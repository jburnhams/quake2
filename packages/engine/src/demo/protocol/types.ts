
import { EntityState, ProtocolPlayerState } from '../state.js';
import { ServerCommand } from '@quake2ts/shared';
import { StreamingBuffer } from '../../stream/streamingBuffer.js';

export interface ParsedServerData {
    protocol: number;
    serverCount: number;
    attractLoop: number;
    gameDir: string;
    playerNum: number;
    levelName: string;
    tickRate?: number;
    demoType?: number;
    spawnCount?: number;
    minorVersion?: number;
    protocolFlags?: number;
    serverState?: number;
}

export interface ParsedFrameHeader {
    serverFrame: number;
    deltaFrame: number;
    surpressCount: number;
    extraflags: number;
    hasExplicitPlayerInfoCmd: boolean;
    hasExplicitPacketEntitiesCmd: boolean;
}

export interface ProtocolHandler {
    protocolVersion: number;

    translateCommand(cmd: number): ServerCommand;

    parseServerData(stream: StreamingBuffer): ParsedServerData;

    parseFrameHeader?(stream: StreamingBuffer, extrabits: number): ParsedFrameHeader;

    parseEntityBits(stream: StreamingBuffer): { number: number; bits: number; bitsHigh: number };

    parseDelta(
        from: EntityState,
        to: EntityState,
        number: number,
        bits: number,
        bitsHigh: number,
        stream: StreamingBuffer
    ): void;

    parsePlayerState(stream: StreamingBuffer, extraflags?: number): ProtocolPlayerState;
}
