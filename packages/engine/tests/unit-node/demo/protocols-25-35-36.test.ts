import { describe, it, expect } from 'vitest';
import { resolve } from 'path';
import { readFileSync } from 'fs';
import * as pako from 'pako';
import {
    BinaryWriter,
    ServerCommand,
    U_ORIGIN1, U_ORIGIN2, U_ORIGIN3, U_ANGLE2, U_MODEL, U_SOLID, U_MOREBITS1, U_MOREBITS2, U_MOREBITS3,
} from '@quake2ts/shared';
import { PakArchive } from '../../../src/assets/pak';
import { DemoReader } from '../../../src/demo/demoReader';
import { NetworkMessageParser, type FrameData, type NetworkMessageHandler } from '../../../src/demo/parser';
import { ClientFrames } from '../../../src/network/frames';
import {
    PROTOCOL_VERSION_R1Q2,
    PROTOCOL_VERSION_Q2PRO,
    PROTOCOL_VERSION_R1Q2_MINIMUM,
    PROTOCOL_VERSION_R1Q2_LONG_SOLID,
    PROTOCOL_VERSION_Q2PRO_SHORT_ANGLES,
    PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS,
    EPS_GUNOFFSET,
    EPS_M_ORIGIN2,
    EPS_VIEWANGLE2,
    EPS_STATS,
    EPS_CLIENTNUM,
    SVC_ENHANCED_ZPACKET,
    SVC_ENHANCED_GAMESTATE,
    SVC_ENHANCED_SETTING,
    SVC_ENHANCED_CONFIGSTRINGSTREAM,
    SVC_ENHANCED_BASELINESTREAM,
    MAX_CONFIGSTRINGS_OLD,
} from '../../../src/demo/protocol/enhanced';

const Q2PRO_U_ANGLE16 = 1 << 13;

function wrapDemoBlocks(blocks: Uint8Array[]): ArrayBuffer {
    const total = blocks.reduce((acc, b) => acc + 4 + b.byteLength, 0) + 4;
    const out = new ArrayBuffer(total);
    const view = new DataView(out);
    const bytes = new Uint8Array(out);
    let off = 0;
    for (const b of blocks) {
        view.setInt32(off, b.byteLength, true);
        off += 4;
        bytes.set(b, off);
        off += b.byteLength;
    }
    view.setInt32(off, -1, true);
    return out;
}

function parseAllBlocks(buffer: ArrayBuffer) {
    let serverData: { protocol: number; levelName: string; gameDir: string; playerNum: number } | null = null;
    const configStrings = new Map<number, string>();
    const baselines = new Map<number, any>();
    const frames: FrameData[] = [];

    const handler = new Proxy({}, {
        get: (_t, name) => {
            if (name === 'onServerData') {
                return (protocol: number, _sc: number, _al: number, gameDir: string, playerNum: number, levelName: string) => {
                    serverData = { protocol, levelName, gameDir, playerNum };
                };
            }
            if (name === 'onConfigString') return (i: number, s: string) => configStrings.set(i, s);
            if (name === 'onSpawnBaseline') return (e: any) => baselines.set(e.number, e);
            if (name === 'onFrame') return (f: FrameData) => frames.push(f);
            return () => {};
        },
    }) as NetworkMessageHandler;

    const reader = new DemoReader(buffer);
    let activeHandler: ReturnType<NetworkMessageParser['getProtocolHandler']> | null = null;
    let errors = 0;
    for (let block = reader.readNextBlock(); block; block = reader.readNextBlock()) {
        const parser = new NetworkMessageParser(block.data, handler, true);
        if (activeHandler) parser.setProtocolHandler(activeHandler);
        parser.parseMessage();
        errors += parser.getErrorCount();
        if (parser.getProtocolVersion() !== 0) {
            activeHandler = parser.getProtocolHandler();
        }
    }
    return { serverData, configStrings, baselines, frames, errors };
}

function writeEntityBits(w: BinaryWriter, number: number, bits: number): void {
    let b = bits;
    if (b & 0xff000000) b |= U_MOREBITS3 | U_MOREBITS2 | U_MOREBITS1;
    else if (b & 0x00ff0000) b |= U_MOREBITS2 | U_MOREBITS1;
    else if (b & 0x0000ff00) b |= U_MOREBITS1;
    w.writeByte(b & 0xff);
    if (b & U_MOREBITS1) w.writeByte((b >>> 8) & 0xff);
    if (b & U_MOREBITS2) w.writeByte((b >>> 16) & 0xff);
    if (b & U_MOREBITS3) w.writeByte((b >>> 24) & 0xff);
    w.writeByte(number);
}

function writePackedFrameCmd(w: BinaryWriter, serverFrame: number, deltaOffset: number, surpress: number, extraflags: number): void {
    const extrabits = (extraflags >>> 4) & 0x07;
    w.writeByte((extrabits << 5) | ServerCommand.frame);
    const packedFrame = (serverFrame & 0x07ffffff) | ((deltaOffset & 0x1f) << 27);
    w.writeLong(packedFrame);
    w.writeByte((surpress & 0x0f) | ((extraflags & 0x0f) << 4));
    w.writeByte(0); // areaBytes = 0
}

describe('Protocol 25 (Quake II 3.00)', () => {
    it('parses real pak.pak:demos/demo1.dm2 cleanly with valid player trajectory and weapon', () => {
        const pakPath = resolve(__dirname, '../../../../../pak.pak');
        const buf = readFileSync(pakPath);
        const pak = PakArchive.fromArrayBuffer(
            pakPath,
            buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
        );
        const demoBytes = pak.readFile('demos/demo1.dm2');
        const demoBuf = demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer;

        const { serverData, configStrings, baselines, frames, errors } = parseAllBlocks(demoBuf);
        expect(errors).toBe(0);
        expect(serverData?.protocol).toBe(25);
        expect(serverData?.levelName).toBe('Comm Center');
        expect(configStrings.size).toBeGreaterThan(200);
        expect(baselines.size).toBeGreaterThan(100);
        expect(frames.length).toBe(583);

        const history = new ClientFrames();
        const first = history.parse(frames[0], baselines);
        expect(first.valid).toBe(true);
        expect(first.playerState.origin.x).toBeCloseTo(42, 2);
        expect(first.playerState.origin.y).toBeCloseTo(518.125, 2);
        expect(first.playerState.stats[1]).toBe(100); // STAT_HEALTH
        expect(configStrings.get(32 + first.playerState.gun_index)).toBe('models/weapons/v_shotg/tris.md2');
    });
});

describe('Protocol 35 (R1Q2)', () => {
    it('parses serverdata, svc_setting, svc_zpacket, and delta packed svc_frame (minor 1905)', () => {
        // Block 0: svc_serverdata + svc_setting + svc_zpacket(configstring + baseline with 32-bit solid)
        const b0 = new BinaryWriter();
        b0.writeByte(ServerCommand.serverdata);
        b0.writeLong(PROTOCOL_VERSION_R1Q2);
        b0.writeLong(1); // serverCount
        b0.writeByte(1); // attractLoop
        b0.writeString('baseq2');
        b0.writeShort(0); // playerNum
        b0.writeString('q2dm1');
        b0.writeByte(0); // enhanced = 0
        b0.writeShort(PROTOCOL_VERSION_R1Q2_LONG_SOLID); // minorVersion 1905
        b0.writeByte(0); // advDeltas
        b0.writeByte(1); // strafejumpHack

        // svc_setting (SVS_FPS = 1, value = 10)
        b0.writeByte(SVC_ENHANCED_SETTING);
        b0.writeLong(1);
        b0.writeLong(10);

        // Inner payload for svc_zpacket: configstring + spawnbaseline (32-bit solid)
        const inner = new BinaryWriter();
        inner.writeByte(ServerCommand.configstring);
        inner.writeShort(32 + 1);
        inner.writeString('maps/q2dm1.bsp');
        inner.writeByte(ServerCommand.spawnbaseline);
        const baseBits = U_MODEL | U_ORIGIN1 | U_SOLID;
        writeEntityBits(inner, 7, baseBits);
        inner.writeByte(1); // modelindex
        inner.writeShort(100 * 8); // origin.x = 100
        inner.writeLong(0x00010203); // 32-bit solid (R1Q2 >= 1905)
        const rawInner = inner.getData();
        const compressed = pako.deflate(rawInner);

        b0.writeByte(SVC_ENHANCED_ZPACKET);
        b0.writeShort(compressed.byteLength);
        b0.writeShort(rawInner.byteLength);
        b0.writeBytes(compressed);

        // Block 1: uncompressed frame #10 with EPS_M_ORIGIN2 | EPS_VIEWANGLE2 | EPS_STATS | EPS_GUNOFFSET
        const b1 = new BinaryWriter();
        const ef1 = EPS_M_ORIGIN2 | EPS_VIEWANGLE2 | EPS_STATS | EPS_GUNOFFSET;
        writePackedFrameCmd(b1, 10, 31, 0, ef1);
        const psFlags1 = 2 | 256 | 8192; // PS_M_ORIGIN (x,y) | PS_VIEWANGLES (p,y) | PS_WEAPONFRAME
        b1.writeShort(psFlags1);
        b1.writeShort(160 * 8); // origin.x
        b1.writeShort(240 * 8); // origin.y
        b1.writeShort(64 * 8);  // origin.z (EPS_M_ORIGIN2)
        b1.writeShort(Math.round((15 * 65536) / 360)); // pitch
        b1.writeShort(Math.round((90 * 65536) / 360)); // yaw
        b1.writeShort(Math.round((5 * 65536) / 360));  // roll (EPS_VIEWANGLE2)
        b1.writeByte(4); // gun_frame
        b1.writeByte(4); b1.writeByte(-4); b1.writeByte(8); // gun_offset (EPS_GUNOFFSET)
        b1.writeLong(1 << 1); // statbits: STAT_HEALTH
        b1.writeShort(95);
        // Packet entities: ent 7 moves origin.y, then terminator 0
        writeEntityBits(b1, 7, U_ORIGIN2);
        b1.writeShort(32 * 8);
        b1.writeByte(0); b1.writeByte(0); // end of packetentities

        // Block 2: delta frame #11 (delta from #10) updating ONLY origin.z (EPS_M_ORIGIN2) and pitch/yaw (PS_VIEWANGLES)
        const b2 = new BinaryWriter();
        writePackedFrameCmd(b2, 11, 1, 0, EPS_M_ORIGIN2);
        b2.writeShort(256); // PS_VIEWANGLES only (no PS_M_ORIGIN!)
        b2.writeShort(80 * 8); // origin.z = 80 (origin.x/y must remain 160/240!)
        b2.writeShort(Math.round((20 * 65536) / 360));
        b2.writeShort(Math.round((100 * 65536) / 360));
        b2.writeByte(0); b2.writeByte(0); // no entity deltas

        const { serverData, configStrings, baselines, frames, errors } = parseAllBlocks(
            wrapDemoBlocks([b0.getData(), b1.getData(), b2.getData()]),
        );

        expect(errors).toBe(0);
        expect(serverData?.protocol).toBe(PROTOCOL_VERSION_R1Q2);
        expect(configStrings.get(33)).toBe('maps/q2dm1.bsp');
        expect(baselines.get(7)?.solid).toBe(0x00010203);
        expect(frames).toHaveLength(2);

        const history = new ClientFrames();
        const f1 = history.parse(frames[0], baselines);
        expect(f1.valid).toBe(true);
        expect(f1.playerState.origin).toEqual({ x: 160, y: 240, z: 64 });
        expect(f1.playerState.gun_frame).toBe(4);
        expect(f1.playerState.gun_offset).toEqual({ x: 1, y: -1, z: 2 });
        expect(f1.playerState.stats[1]).toBe(95);
        expect(f1.entities.get(7)?.origin).toEqual({ x: 100, y: 32, z: 0 });

        const f2 = history.parse(frames[1], baselines);
        expect(f2.valid).toBe(true);
        // Delta preserved origin.x/y, viewangles.z, and stats from frame 10 while updating origin.z!
        expect(f2.playerState.origin).toEqual({ x: 160, y: 240, z: 80 });
        expect(f2.playerState.viewangles.x).toBeCloseTo(20, 1);
        expect(f2.playerState.viewangles.y).toBeCloseTo(100, 1);
        expect(f2.playerState.viewangles.z).toBeCloseTo(5, 1);
        expect(f2.playerState.stats[1]).toBe(95);
    });

    it('uses 16-bit solid on R1Q2 minor 1903', () => {
        const b0 = new BinaryWriter();
        b0.writeByte(ServerCommand.serverdata);
        b0.writeLong(PROTOCOL_VERSION_R1Q2);
        b0.writeLong(1);
        b0.writeByte(1);
        b0.writeString('baseq2');
        b0.writeShort(0);
        b0.writeString('q2dm1');
        b0.writeByte(0);
        b0.writeShort(PROTOCOL_VERSION_R1Q2_MINIMUM); // 1903 (< 1905 => 16-bit solid)
        b0.writeByte(0);
        b0.writeByte(0);

        b0.writeByte(ServerCommand.spawnbaseline);
        writeEntityBits(b0, 3, U_SOLID);
        b0.writeShort(0x1234);

        const { baselines, errors } = parseAllBlocks(wrapDemoBlocks([b0.getData()]));
        expect(errors).toBe(0);
        expect(baselines.get(3)?.solid).toBe(0x1234);
    });
});

describe('Protocol 36 (Q2PRO)', () => {
    it('parses serverdata, svc_gamestate, U_ANGLE16, configstringstream, baselinestream, and EPS_CLIENTNUM (minor 1024)', () => {
        const b0 = new BinaryWriter();
        b0.writeByte(ServerCommand.serverdata);
        b0.writeLong(PROTOCOL_VERSION_Q2PRO);
        b0.writeLong(42); // serverCount
        b0.writeByte(1); // attractLoop
        b0.writeString('baseq2');
        b0.writeShort(0); // playerNum
        b0.writeString('q2dm8');
        b0.writeShort(PROTOCOL_VERSION_Q2PRO_EXTENDED_LIMITS); // minor 1024
        b0.writeByte(2); // serverState = ss_game
        b0.writeShort(1); // protocolFlags = Q2PRO_PF_STRAFEJUMP_HACK (not extended)

        // svc_gamestate: configstrings terminated by 2080, baselines terminated by entity 0
        b0.writeByte(SVC_ENHANCED_GAMESTATE);
        b0.writeShort(32 + 1);
        b0.writeString('maps/q2dm8.bsp');
        b0.writeShort(MAX_CONFIGSTRINGS_OLD); // end of configstrings
        writeEntityBits(b0, 5, U_MODEL | U_ANGLE2 | Q2PRO_U_ANGLE16 | U_SOLID);
        b0.writeByte(2); // modelindex
        b0.writeShort(Math.round((135 * 65536) / 360)); // 16-bit yaw (U_ANGLE16)
        b0.writeLong(0x00112233); // 32-bit solid
        b0.writeByte(0); b0.writeByte(0); // end of baselines

        // svc_configstringstream + svc_baselinestream
        b0.writeByte(SVC_ENHANCED_CONFIGSTRINGSTREAM);
        b0.writeShort(0);
        b0.writeString('The Warehouse');
        b0.writeShort(MAX_CONFIGSTRINGS_OLD);

        b0.writeByte(SVC_ENHANCED_BASELINESTREAM);
        writeEntityBits(b0, 6, U_ORIGIN3);
        b0.writeShort(-128 * 8);
        b0.writeByte(0); b0.writeByte(0);

        // Block 1: svc_zpacket wrapping a Q2PRO frame with EPS_CLIENTNUM (short clientNum)
        const inner = new BinaryWriter();
        const ef = EPS_M_ORIGIN2 | EPS_STATS | EPS_CLIENTNUM;
        writePackedFrameCmd(inner, 100, 31, 0, ef);
        inner.writeShort(2); // PS_M_ORIGIN (x,y)
        inner.writeShort(-50 * 8);
        inner.writeShort(75 * 8);
        inner.writeShort(12 * 8); // origin.z
        inner.writeLong(1 << 1); // STAT_HEALTH
        inner.writeShort(100);
        inner.writeShort(0); // clientNum (short because minor 1024 >= 1022)
        inner.writeByte(0); inner.writeByte(0); // empty packetentities
        const rawInner = inner.getData();
        const compressed = pako.deflate(rawInner);

        const b1 = new BinaryWriter();
        b1.writeByte(SVC_ENHANCED_ZPACKET);
        b1.writeShort(compressed.byteLength);
        b1.writeShort(rawInner.byteLength);
        b1.writeBytes(compressed);

        const { serverData, configStrings, baselines, frames, errors } = parseAllBlocks(
            wrapDemoBlocks([b0.getData(), b1.getData()]),
        );

        expect(errors).toBe(0);
        expect(serverData?.protocol).toBe(PROTOCOL_VERSION_Q2PRO);
        expect(serverData?.levelName).toBe('q2dm8');
        expect(configStrings.get(0)).toBe('The Warehouse');
        expect(configStrings.get(33)).toBe('maps/q2dm8.bsp');
        expect(baselines.get(5)?.angles.y).toBeCloseTo(135, 1);
        expect(baselines.get(5)?.solid).toBe(0x00112233);
        expect(baselines.get(6)?.origin.z).toBe(-128);
        expect(frames).toHaveLength(1);
        expect(frames[0].serverFrame).toBe(100);
        expect(frames[0].playerState.origin).toEqual({ x: -50, y: 75, z: 12 });
        expect(frames[0].playerState.stats[1]).toBe(100);
    });

    it('parses Q2PRO minor 1018 (3-byte flags and 1-byte clientNum)', () => {
        const b0 = new BinaryWriter();
        b0.writeByte(ServerCommand.serverdata);
        b0.writeLong(PROTOCOL_VERSION_Q2PRO);
        b0.writeLong(1);
        b0.writeByte(1);
        b0.writeString('baseq2');
        b0.writeShort(0);
        b0.writeString('q2dm1');
        b0.writeShort(PROTOCOL_VERSION_Q2PRO_SHORT_ANGLES); // minor 1018
        b0.writeByte(0); // serverState / reserved byte
        b0.writeByte(1); // strafejump
        b0.writeByte(0); // qwMode
        b0.writeByte(0); // waterjump

        writePackedFrameCmd(b0, 1, 31, 0, EPS_CLIENTNUM);
        b0.writeShort(2); // PS_M_ORIGIN (x,y)
        b0.writeShort(10 * 8);
        b0.writeShort(20 * 8);
        b0.writeByte(0); // 1-byte clientNum (minor 1018 < 1022)
        b0.writeByte(0); b0.writeByte(0); // end of packetentities

        const { frames, errors } = parseAllBlocks(wrapDemoBlocks([b0.getData()]));
        expect(errors).toBe(0);
        expect(frames).toHaveLength(1);
        expect(frames[0].playerState.origin).toEqual({ x: 10, y: 20, z: 0 });
    });
});
