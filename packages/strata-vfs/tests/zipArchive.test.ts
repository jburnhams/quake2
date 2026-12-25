import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { VirtualFileSystem, ZipArchive, ZipError, isZipBuffer, listZip, readZipMember, type Archive, type ArchiveEntry } from '../src/index.js';

function makeZip(entries: readonly { name: string | Buffer; data: Buffer | string; deflate?: boolean; flags?: number }[], prefixStub?: Buffer): ArrayBuffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBuf = typeof entry.name === 'string' ? Buffer.from(entry.name, 'utf8') : entry.name;
    const flags = entry.flags ?? 0;
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? deflateRawSync(raw) : raw;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(localOffset, 42);
    cdParts.push(cd, nameBuf);

    localOffset += local.length + nameBuf.length + payload.length;
  }

  const cdSize = cdParts.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(localOffset, 16);

  const combined = Buffer.concat([...(prefixStub ? [prefixStub] : []), ...localParts, ...cdParts, eocd]);
  return combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength) as ArrayBuffer;
}

function fakeArchive(name: string, files: Record<string, string>): Archive {
  const entries: ArchiveEntry[] = Object.entries(files).map(([p, v]) => ({ name: p, offset: 0, length: v.length }));
  return {
    name,
    size: entries.reduce((n, e) => n + e.length, 0),
    listEntries: () => entries,
    readFile: (p) => new TextEncoder().encode(files[p] ?? ''),
  };
}

describe('ZipArchive and ZIP helpers', () => {
  it('reads stored and deflated entries and normalizes backslashes and case', async () => {
    const buf = makeZip([
      { name: 'Env/', data: '' },
      { name: 'Env\\Unit1_RT.PNG', data: 'png-stored-bytes', deflate: false },
      { name: 'textures/e1u1/floor.jpg', data: 'repeat-me-'.repeat(100), deflate: true },
    ]);
    expect(isZipBuffer(buf)).toBe(true);

    const archive = ZipArchive.fromArrayBuffer('hd.pk2', buf);
    expect(archive.listEntries().map((e) => e.name)).toEqual([
      'env/unit1_rt.png',
      'textures/e1u1/floor.jpg',
    ]);

    const stored = await archive.readFile('ENV/unit1_rt.png');
    expect(new TextDecoder().decode(stored)).toBe('png-stored-bytes');

    const inflated = await archive.readFile('Textures\\E1U1\\Floor.JPG');
    expect(new TextDecoder().decode(inflated)).toBe('repeat-me-'.repeat(100));

    await expect(archive.readFile('missing.txt')).rejects.toBeInstanceOf(ZipError);
  });

  it('handles self-extracting archives with leading stub bytes', async () => {
    const stub = Buffer.from('MZ-installer-stub-padding-1234567890', 'ascii');
    const buf = makeZip([{ name: 'Install/Data/readme.txt', data: 'hello sfx', deflate: true }], stub);
    expect(listZip(buf).map((m) => m.name)).toEqual(['Install/Data/readme.txt']);
    const data = await readZipMember(buf, 'Install/Data/readme.txt');
    expect(new TextDecoder().decode(data)).toBe('hello sfx');
  });

  it('layers over another archive in VirtualFileSystem by priority', async () => {
    const base = fakeArchive('base.pak', { 'textures/wall.wal': 'wal', 'shared.txt': 'from-pak' });
    const override = ZipArchive.fromArrayBuffer(
      'override.pk2',
      makeZip([{ name: 'shared.txt', data: 'from-pk2', deflate: true }, { name: 'env/skyrt.png', data: 'sky' }]),
    );
    const vfs = new VirtualFileSystem();
    vfs.mount(base, 0);
    vfs.mount(override, 1);

    expect(new TextDecoder().decode(await vfs.readFile('shared.txt'))).toBe('from-pk2');
    expect(new TextDecoder().decode(await vfs.readFile('textures/wall.wal'))).toBe('wal');
    expect(vfs.hasFile('env/skyrt.png')).toBe(true);
  });

  it('decodes CP437 member names when UTF-8 flag is unset and UTF-8 when bit 11 is set', async () => {
    const buf = makeZip([
      { name: Buffer.from([0x63, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]), data: 'cp437', flags: 0 },
      { name: 'café-utf8.txt', data: 'utf8', flags: 0x0800 },
    ]);
    expect(listZip(buf).map((m) => m.name)).toEqual(['café.txt', 'café-utf8.txt']);
    const archive = ZipArchive.fromArrayBuffer('enc.pk2', buf);
    expect(new TextDecoder().decode(await archive.readFile('café.txt'))).toBe('cp437');
    expect(new TextDecoder().decode(await archive.readFile('café-utf8.txt'))).toBe('utf8');
  });
});
