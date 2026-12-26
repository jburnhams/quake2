import { describe, it, expect } from 'vitest';
import { BinaryWriter, ServerCommand } from '@quake2ts/shared';
import { OriginalClient, type ClientAssets } from '../../src/cl/client.js';
import { CS_MODELS } from '../../src/cl/defs.js';

function makePacket(write: (w: BinaryWriter) => void): Uint8Array {
  const writer = new BinaryWriter();
  write(writer);
  return writer.getData();
}

function makeStuffTextPacket(text: string): Uint8Array {
  return makePacket((w) => {
    w.writeByte(ServerCommand.stufftext);
    w.writeString(text);
  });
}

describe('OriginalClient stuffText cvars', () => {
  it('parses hand, cl_gun, and precache from svc_stufftext packets', () => {
    const assets: ClientAssets = {
      hasModel: () => false,
      hasSkin: () => false,
      hasPic: () => false,
    };
    const client = new OriginalClient({ assets });
    expect(client.hand).toBe(0);
    expect(client.gun).toBe(true);
    expect(client.refreshPrepped).toBe(false);

    let realtime = 0;
    const send = (...data: Uint8Array[]) => {
      realtime += 100;
      client.runFrame({
        msec: 100,
        realtime,
        messages: data.map((bytes, i) => ({ data: bytes, ack: i + 1 })),
        ack: data.length,
        seq: data.length,
      });
    };

    const serverdata = makePacket((w) => {
      w.writeByte(ServerCommand.serverdata);
      w.writeLong(34);
      w.writeLong(1);
      w.writeByte(0);
      w.writeString('');
      w.writeShort(0);
      w.writeString('base1');
      w.writeByte(ServerCommand.configstring);
      w.writeShort(CS_MODELS + 1);
      w.writeString('maps/base1.bsp');
    });

    send(serverdata, makeStuffTextPacket('hand 2\n'));
    expect(client.hand).toBe(2);
    expect(client.refreshPrepped).toBe(false);

    send(makeStuffTextPacket('bind x "hand 0; cl_gun 0; precache"\n'));
    expect(client.hand).toBe(2);
    expect(client.gun).toBe(true);
    expect(client.refreshPrepped).toBe(false);

    send(makeStuffTextPacket('setu hand "1"; cl_gun 0; precache\n'));
    expect(client.hand).toBe(1);
    expect(client.gun).toBe(false);
    expect(client.refreshPrepped).toBe(true);

    send(makeStuffTextPacket('set cl_gun 1\n'));
    expect(client.gun).toBe(true);
  });
});
