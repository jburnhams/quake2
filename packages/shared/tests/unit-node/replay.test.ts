import { describe, expect, it } from 'vitest';
import {
  addReplayFrame,
  createReplaySession,
  decodeDm2Base64,
  deserializeReplay,
  encodeDm2Base64,
  hashBytesHex,
  parseRouteTextToReplay,
  serializeReplay,
} from '../../src/replay/index.js';

describe('q2rep replay format', () => {
  it('computes stable 64-bit FNV-1a hex hashes for bytes', () => {
    expect(hashBytesHex(new Uint8Array([]))).toBe('cbf29ce484222325');
    expect(hashBytesHex(new TextEncoder().encode('quake2ts'))).toHaveLength(16);
    expect(hashBytesHex(new Uint8Array([1, 2, 3]))).not.toBe(hashBytesHex(new Uint8Array([1, 2, 4])));
  });

  it('roundtrips embedded .dm2 bytes via base64', () => {
    const raw = new Uint8Array(257);
    for (let i = 0; i < raw.length; i++) raw[i] = i & 0xff;
    const encoded = encodeDm2Base64(raw);
    const decoded = decodeDm2Base64({ protocol: 34, encoding: 'base64', data: encoded });
    expect(decoded).toEqual(raw);
  });

  it('roundtrips v2 ReplaySession with metadata, commands, and embedded dm2', () => {
    const session = createReplaySession('demo1', 42, {
      game: 'baseq2',
      skill: 2,
      mapHash: '0123456789abcdef',
      start: { origin: { x: 100, y: -200, z: 32 }, yaw: 90 },
      initialState: {
        velocity: { x: -300, y: 15, z: 0 },
        weaponCmd: 'use shotgun',
        movedBrushes: [{ model: '*44', origin: { x: 0, y: -66, z: 0 } }],
      },
      god: true,
      source: 'test.dm2',
    });
    addReplayFrame(
      session,
      {
        msec: 25,
        buttons: 1,
        angles: { x: 5, y: 90, z: 0 },
        forwardmove: 400,
        sidemove: 0,
        upmove: 0,
        impulse: 0,
        lightlevel: 0,
        sequence: 0,
      },
      0,
      Date.now(),
      ['use shotgun'],
      123456,
    );
    const dm2Bytes = new Uint8Array([0x10, 0x00, 0x00, 0x00, 0x0b, 0x22, 0x00, 0x00, 0x00]);
    session.dm2 = { protocol: 34, encoding: 'base64', data: encodeDm2Base64(dm2Bytes) };

    const json = serializeReplay(session);
    const parsed = deserializeReplay(json);

    expect(parsed.metadata.format).toBe('q2rep');
    expect(parsed.metadata.version).toBe('2.0');
    expect(parsed.metadata.map).toBe('demo1');
    expect(parsed.metadata.seed).toBe(42);
    expect(parsed.metadata.skill).toBe(2);
    expect(parsed.metadata.mapHash).toBe('0123456789abcdef');
    expect(parsed.metadata.start).toEqual({ origin: { x: 100, y: -200, z: 32 }, yaw: 90 });
    expect(parsed.metadata.initialState?.velocity).toEqual({ x: -300, y: 15, z: 0 });
    expect(parsed.metadata.initialState?.weaponCmd).toBe('use shotgun');
    expect(parsed.metadata.initialState?.movedBrushes).toEqual([{ model: '*44', origin: { x: 0, y: -66, z: 0 } }]);
    expect(parsed.frames).toHaveLength(1);
    expect(parsed.frames[0]!.commands).toEqual(['use shotgun']);
    expect(parsed.frames[0]!.stateHash).toBe(123456);
    expect(parsed.dm2?.protocol).toBe(34);
    expect(decodeDm2Base64(parsed.dm2!)).toEqual(dm2Bytes);
  });

  it('parses legacy # fuzz route text via deserializeReplay and parseRouteTextToReplay', () => {
    const route = [
      '# fuzz {"map":"demo2","game":"baseq2","seed":7,"start":"10,20,30,180","god":true,"source":"q2demo1.dm2"}',
      '25 0 1.5 180 0 300 0 0',
      '25 1 2.0 185 0 300 -100 0 | use blaster | wave 1',
    ].join('\n');

    const viaAuto = deserializeReplay(route);
    const viaDirect = parseRouteTextToReplay(route);

    expect(viaAuto).toMatchObject({
      metadata: {
        format: 'q2rep',
        map: 'demo2',
        game: 'baseq2',
        seed: 7,
        god: true,
        source: 'q2demo1.dm2',
        start: { origin: { x: 10, y: 20, z: 30 }, yaw: 180 },
      },
    });
    expect(viaAuto.frames).toHaveLength(2);
    expect(viaAuto.frames[1]!.cmd.buttons).toBe(1);
    expect(viaAuto.frames[1]!.cmd.sidemove).toBe(-100);
    expect(viaAuto.frames[1]!.commands).toEqual(['use blaster', 'wave 1']);
    expect(viaDirect.frames).toHaveLength(2);
  });

  it('preserves explicit lightlevel and replay-start metadata through the route encoder', () => {
    const route = [
      '# fuzz {"map":"bunk1","game":"baseq2","ruleset":"v321","tickMs":8,"initialState":{"hand":2,"initialActors":[{"id":453,"origin":{"x":196.125,"y":-1163.75,"z":-103.875},"frame":217}]}}',
      '8 0 0 180 0 100 -100 0 6',
      '8 0 0 180 0 100 -100 0',
    ].join('\n');
    const replay = parseRouteTextToReplay(route);
    expect(replay.frames.map((frame) => frame.cmd.lightlevel)).toEqual([6, 0]);
    expect(replay.metadata.ruleset).toBe('v321');
    expect(replay.metadata.tickMs).toBe(8);
    expect(replay.metadata.initialState?.hand).toBe(2);
    expect(replay.metadata.initialState?.initialActors?.[0]).toMatchObject({ id: 453, frame: 217 });
    expect(replay.frames[0]!.cmd.forwardmove).toBe(100);
  });
});
