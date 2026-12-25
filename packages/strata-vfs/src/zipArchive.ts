/*
 * Zero-dependency ZIP archive reader and `Archive` adapter for VirtualFileSystem (browser and Node).
 * Supports stored (method 0) and raw-deflated (method 8, via DecompressionStream('deflate-raw'))
 * entries, plus self-extracting archives with leading installer stub bytes (the offset shift is
 * measured from where the central directory actually sits against where the end record claims).
 */
import { normalizePath, type Archive, type ArchiveEntry } from './vfs.js';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const UTF8_FLAG = 0x0800;

/** Code page 437 Unicode mappings for bytes 0x80..0xFF (default ZIP filename encoding when bit 11 is unset). */
const CP437_HIGH: readonly string[] = [
  'Ç', 'ü', 'é', 'â', 'ä', 'à', 'å', 'ç', 'ê', 'ë', 'è', 'ï', 'î', 'ì', 'Ä', 'Å',
  'É', 'æ', 'Æ', 'ô', 'ö', 'ò', 'û', 'ù', 'ÿ', 'Ö', 'Ü', '¢', '£', '¥', '₧', 'ƒ',
  'á', 'í', 'ó', 'ú', 'ñ', 'Ñ', 'ª', 'º', '¿', '⌐', '¬', '½', '¼', '¡', '«', '»',
  '░', '▒', '▓', '│', '┤', '╡', '╢', '╖', '╕', '╣', '║', '╗', '╝', '╜', '╛', '┐',
  '└', '┴', '┬', '├', '─', '┼', '╞', '╟', '╚', '╔', '╩', '╦', '╠', '═', '╬', '╧',
  '╨', '╤', '╥', '╙', '╘', '╒', '╓', '╫', '╪', '┘', '┌', '█', '▄', '▌', '▐', '▀',
  'α', 'ß', 'Γ', 'π', 'Σ', 'σ', 'µ', 'τ', 'Φ', 'Θ', 'Ω', 'δ', '∞', 'φ', 'ε', '∩',
  '≡', '±', '≥', '≤', '⌠', '⌡', '÷', '≈', '°', '∙', '·', '√', 'ⁿ', '²', '■', '\u00a0',
];

const utf8Decoder = new TextDecoder('utf-8');

/** Decodes a ZIP member filename using UTF-8 when general-purpose bit 11 is set, otherwise CP437. */
export function decodeZipFilename(bytes: Uint8Array, flags: number): string {
  if ((flags & UTF8_FLAG) !== 0) {
    return utf8Decoder.decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80]!;
  }
  return out;
}

export class ZipError extends Error {
  override name = 'ZipError';
}

export type ZipMember = {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly dataOffset: number;
};

/** Returns true if the leading bytes match a ZIP local file header (`PK\x03\x04`) or empty EOCD (`PK\x05\x06`). */
export function isZipBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const view = new DataView(buffer);
  const sig = view.getUint32(0, true);
  return sig === LOCAL_HEADER || sig === END_OF_DIRECTORY;
}

/** Every member of the archive, with where its stored bytes start in `buffer`. */
export function listZip(buffer: ArrayBuffer): ZipMember[] {
  const view = new DataView(buffer);
  const end = findEndOfDirectory(view);
  const count = view.getUint16(end + 10, true);
  const dirSize = view.getUint32(end + 12, true);
  const dirOffset = view.getUint32(end + 16, true);
  const shift = end - dirSize - dirOffset;
  if (shift < 0) throw new ZipError('The ZIP directory points past the end of the file.');
  const members: ZipMember[] = [];
  let at = dirOffset + shift;
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== DIRECTORY_ENTRY) throw new ZipError(`ZIP directory entry ${i} is damaged.`);
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true) + shift;
    const name = decodeZipFilename(new Uint8Array(buffer, at + 46, nameLength), flags);
    if (view.getUint32(local, true) !== LOCAL_HEADER) throw new ZipError(`${name}: its local header is missing.`);
    const dataOffset = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    members.push({ name, method, compressedSize, size, dataOffset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return members;
}

async function readMemberBytes(buffer: ArrayBuffer, member: ZipMember): Promise<Uint8Array> {
  const stored = new Uint8Array(buffer, member.dataOffset, member.compressedSize);
  if (member.method === 0) return stored.slice();
  if (member.method !== 8) {
    throw new ZipError(`${member.name} is compressed with method ${member.method}, which only deflate and store are read.`);
  }
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(stored);
      controller.close();
    },
  });
  const inflated = source.pipeThrough(new DecompressionStream('deflate-raw') as TransformStream<Uint8Array, Uint8Array>);
  const out = new Uint8Array(await new Response(inflated).arrayBuffer());
  if (out.byteLength !== member.size) {
    throw new ZipError(`${member.name} inflated to ${out.byteLength} bytes, not ${member.size}.`);
  }
  return out;
}

/** The bytes of the member called `name` (stored or deflated). Throws a ZipError naming what is wrong. */
export async function readZipMember(buffer: ArrayBuffer, name: string): Promise<ArrayBuffer> {
  const member = listZip(buffer).find((m) => m.name === name);
  if (!member) throw new ZipError(`${name} is not in the archive.`);
  const bytes = await readMemberBytes(buffer, member);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Mountable `.pk2`/`.pk3`/`.pkz`/`.zip` archive backed by an in-memory ArrayBuffer. */
export class ZipArchive implements Archive {
  readonly name: string;
  readonly size: number;
  private readonly buffer: ArrayBuffer;
  private readonly entries: ArchiveEntry[];
  private readonly members = new Map<string, ZipMember>();

  private constructor(name: string, buffer: ArrayBuffer, members: readonly ZipMember[]) {
    this.name = name;
    this.size = buffer.byteLength;
    this.buffer = buffer;
    this.entries = [];
    for (const member of members) {
      if (member.name.endsWith('/') || member.name.endsWith('\\')) continue;
      const key = normalizePath(member.name);
      if (!key) continue;
      this.members.set(key, member);
      this.entries.push({ name: key, offset: member.dataOffset, length: member.size });
    }
  }

  static fromArrayBuffer(name: string, buffer: ArrayBuffer): ZipArchive {
    return new ZipArchive(name, buffer, listZip(buffer));
  }

  listEntries(): ArchiveEntry[] {
    return this.entries;
  }

  async readFile(path: string): Promise<Uint8Array> {
    const key = normalizePath(path);
    const member = this.members.get(key);
    if (!member) throw new ZipError(`${path} is not in ${this.name}.`);
    return readMemberBytes(this.buffer, member);
  }
}

function findEndOfDirectory(view: DataView): number {
  // The end record is 22 bytes plus a comment of up to 65,535 bytes, so it is in the last 64 KiB.
  const stop = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let at = view.byteLength - 22; at >= stop; at -= 1) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) return at;
  }
  throw new ZipError('Not a ZIP archive: it has no end-of-directory record.');
}
