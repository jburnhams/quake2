// The PAK files the explorer has open, mounted in one strata-vfs file system. A file opened later
// overrides the same path in an earlier one, as the game's own search path does (pak0 < pak1 < mod).
// `version` goes up on every mount, so every read keyed by it is fetched again.
import { PakArchive } from '@quake2ts/formats';
import { VirtualFileSystem, ZipArchive, isZipBuffer, type Archive } from 'strata-vfs';

export type MountedPak = { name: string; files: number; bytes: number };

export class Library {
  readonly vfs = new VirtualFileSystem();
  private paks: MountedPak[] = [];
  private listeners = new Set<() => void>();
  private ver = 0;
  private gameId: string | null = null;

  /** Next priority for mounts without an explicit priority (above built-in packs). */
  private nextUserPriority = 200;

  /**
   * Mounts a PAK or ZIP-based pack (.pk2, .pk3, .pkz, .zip). Pass `priority` for deterministic
   * layering across async loads; omitted priorities mount above earlier and built-in packs.
   */
  mount(name: string, buffer: ArrayBuffer, priority?: number): MountedPak {
    const archive = isZipBuffer(buffer)
      ? ZipArchive.fromArrayBuffer(name, buffer)
      : PakArchive.fromArrayBuffer(name, buffer);
    return this.mountArchive(archive, priority);
  }

  /**
   * Mounts any strata-vfs Archive (e.g. a local PAK or an on-demand RemoteArchive).
   * Pass `priority` for deterministic layering; otherwise mounts above all currently mounted packs.
   */
  mountArchive(archive: Archive, priority?: number): MountedPak {
    const resolved =
      priority !== undefined
        ? priority
        : Math.max(this.nextUserPriority, ...this.vfs.getPaks().map((m) => m.priority + 1));
    if (priority === undefined || resolved >= this.nextUserPriority) {
      this.nextUserPriority = resolved + 1;
    }
    this.vfs.mount(archive, resolved);
    const pak = { name: archive.name, files: archive.listEntries().length, bytes: archive.size };
    this.paks = [...this.paks, pak];
    this.ver += 1;
    this.listeners.forEach((l) => l());
    return pak;
  }

  /** Unmounts everything currently open (used when switching between local catalog games). */
  clear(): void {
    this.vfs.clear();
    this.paks = [];
    this.gameId = null;
    this.nextUserPriority = 200;
    this.ver += 1;
    this.listeners.forEach((l) => l());
  }

  setActiveGame(id: string | null): void {
    this.gameId = id;
  }

  get activeGame(): string | null {
    return this.gameId;
  }

  get mounted(): readonly MountedPak[] {
    return this.paks;
  }

  get version(): number {
    return this.ver;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** A file's bytes as an ArrayBuffer of its own (the parsers take ArrayBuffers). */
  async read(path: string): Promise<ArrayBuffer> {
    const bytes = await this.vfs.readFile(path);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
}
