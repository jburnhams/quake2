import { DemoReader } from './demoReader.js';
import { NetworkMessageParser, NetworkMessageHandler, FrameData, EntityState, ProtocolPlayerState } from './parser.js';
import { ClientFrames } from '../network/frames.js';
import { FrameDiff, DemoEvent, DemoEventType, EventSummary, DemoHeader, ServerInfo, DemoStatistics, PlayerStatistics, WeaponStatistics } from './analysis.js';
import { DemoAnalyzer } from './analyzer.js';
import { Vec3 } from '@quake2ts/shared';
import { DemoCameraMode } from './camera.js';
import { ResourceLoadTracker, ResourceLoadLog } from '../assets/resourceTracker.js';

export enum PlaybackState {
  Stopped,
  Playing,
  Paused,
  Finished
}

export interface DemoMetadata {
  mapName: string;
  playerName: string;
  serverName?: string;
  recordingDate?: Date;
  demoVersion: number;
  tickRate: number;
}

export interface DemoPlaybackCallbacks {
  onPlaybackStateChange?: (state: PlaybackState) => void;
  onTimeUpdate?: (time: number) => void;
  onPlaybackComplete?: () => void;
  onSeekComplete?: () => void;
  onCaptureSnapshot?: (frame: number) => any;
  onRestoreSnapshot?: (snapshot: any) => void;
  // Forwarded events
  onFrameUpdate?: (frame: FrameData) => void;
  onPlaybackError?: (error: Error) => void;
}

export type FrameOffset = { type: 'frame'; frame: number };
export type TimeOffset = { type: 'time'; seconds: number };
export type PlaybackOffset = FrameOffset | TimeOffset;

const createNoOpHandler = (): NetworkMessageHandler => ({
    onServerData: () => {},
    onConfigString: () => {},
    onSpawnBaseline: () => {},
    onFrame: () => {},
    onCenterPrint: () => {},
    onStuffText: () => {},
    onPrint: () => {},
    onSound: () => {},
    onTempEntity: () => {},
    onLayout: () => {},
    onInventory: () => {},
    onMuzzleFlash: () => {},
    onMuzzleFlash2: () => {},
    onDisconnect: () => {},
    onReconnect: () => {},
    onDownload: () => {}
});

export class DemoPlaybackController {
  private reader: DemoReader | null = null;
  private buffer: ArrayBuffer | null = null; // Keep reference for analysis
  private state: PlaybackState = PlaybackState.Stopped;
  private playbackSpeed: number = 1.0;
  private handler?: NetworkMessageHandler;
  private callbacks?: DemoPlaybackCallbacks;

  private currentProtocolVersion: number = 0;
  private currentProtocolHandler: ReturnType<NetworkMessageParser['getProtocolHandler']> | null = null;
  /**
   * The frames read so far, for their player states: a recorded frame carries only the fields
   * that changed since the frame it deltas from (CL_ParsePlayerstate), so the accessors and the
   * frame callback get the state rebuilt from that frame, not the packet's fields alone.
   */
  private readonly playerFrames = new ClientFrames();
  private currentFrameIndex: number = -1; // -1 means no frames processed yet

  // Last parsed frame data for accessors
  private lastFrameData: FrameData | null = null;

  // Timing
  private accumulatedTime: number = 0;
  private frameDuration: number = 100; // ms (10Hz default)

  // Snapshots
  private snapshotInterval: number = 100; // frames
  private snapshots: Map<number, any> = new Map();

  // Analysis Cache
  private cachedEvents: DemoEvent[] | null = null;
  private cachedSummary: EventSummary | null = null;
  private cachedHeader: DemoHeader | null = null;
  private cachedConfigStrings: Map<number, string> | null = null;
  private cachedServerInfo: ServerInfo | null = null;
  private cachedStatistics: DemoStatistics | null = null;
  private cachedPlayerStats: Map<number, PlayerStatistics> | null = null;
  private cachedWeaponStats: Map<number, WeaponStatistics[]> | null = null;

  // Resource Tracking
  private tracker: ResourceLoadTracker | null = null;

  // Camera State
  private cameraMode: DemoCameraMode = DemoCameraMode.FirstPerson;
  private thirdPersonDistance: number = 80;
  private thirdPersonOffset: Vec3 = { x: 0, y: 0, z: 0 };

  constructor() {}

  public setHandler(handler: NetworkMessageHandler) {
      this.handler = handler;
  }

  public setCallbacks(callbacks: DemoPlaybackCallbacks) {
      this.callbacks = callbacks;
  }

  public loadDemo(buffer: ArrayBuffer) {
    this.buffer = buffer;
    this.reader = new DemoReader(buffer);
    this.transitionState(PlaybackState.Stopped);
    this.accumulatedTime = 0;
    this.currentProtocolVersion = 0;
    this.currentProtocolHandler = null;
    this.playerFrames.reset();
    this.currentFrameIndex = -1;
    this.snapshots.clear();
    this.lastFrameData = null;

    // Clear cache
    this.cachedEvents = null;
    this.cachedSummary = null;
    this.cachedHeader = null;
    this.cachedConfigStrings = null;
    this.cachedServerInfo = null;
    this.cachedStatistics = null;
    this.cachedPlayerStats = null;
    this.cachedWeaponStats = null;
  }

  public play() {
    if (this.reader && this.state !== PlaybackState.Playing) {
      this.transitionState(PlaybackState.Playing);
    }
  }

  public pause() {
    if (this.state === PlaybackState.Playing) {
      this.transitionState(PlaybackState.Paused);
    }
  }

  public stop() {
    this.transitionState(PlaybackState.Stopped);
    if (this.reader) {
      this.reader.reset();
    }
    this.accumulatedTime = 0;
    this.currentProtocolVersion = 0;
    this.currentProtocolHandler = null;
    this.playerFrames.reset();
    this.currentFrameIndex = -1;
    this.lastFrameData = null;
  }

  private transitionState(newState: PlaybackState) {
      if (this.state !== newState) {
          this.state = newState;
          if (this.callbacks?.onPlaybackStateChange) {
              this.callbacks.onPlaybackStateChange(newState);
          }
      }
  }

  public setFrameDuration(ms: number) {
      this.frameDuration = ms;
  }

  public setSpeed(speed: number) {
      this.playbackSpeed = Math.max(0.1, Math.min(speed, 16.0));
  }

  public getSpeed(): number {
      return this.playbackSpeed;
  }

  public getPlaybackSpeed(): number {
      return this.playbackSpeed;
  }

  /**
   * Returns the interpolation factor (0.0 to 1.0) for the current frame.
   * Used for smooth rendering between demo frames.
   */
  public getInterpolationFactor(): number {
      if (this.frameDuration <= 0) return 0;
      return Math.max(0, Math.min(1, this.accumulatedTime / this.frameDuration));
  }

  public update(dt: number) {
    if (this.state !== PlaybackState.Playing || !this.reader) {
      return;
    }

    this.accumulatedTime += dt * 1000 * this.playbackSpeed; // Convert to ms

    while (this.accumulatedTime >= this.frameDuration) {
        const hasMore = this.processNextFrame();
        if (!hasMore) {
            return;
        }
        this.accumulatedTime -= this.frameDuration;

        if (this.callbacks?.onTimeUpdate) {
            this.callbacks.onTimeUpdate(this.getCurrentTime());
        }
    }
  }

  public stepForward() {
    if (!this.reader) return;
    this.processNextFrame();
    if (this.callbacks?.onTimeUpdate) {
        this.callbacks.onTimeUpdate(this.getCurrentTime());
    }
  }

  public stepBackward() {
      if (!this.reader) return;

      // Seek to current - 1
      if (this.currentFrameIndex > 0) {
          this.seek(this.currentFrameIndex - 1);
      }
  }

  public seekToTime(seconds: number) {
      const frameIndex = this.timeToFrame(seconds);
      this.seek(frameIndex);
  }

  public seekToFrame(frameIndex: number) {
      this.seek(frameIndex);
  }

  public frameToTime(frame: number): number {
      return (frame * this.frameDuration) / 1000;
  }

  public timeToFrame(seconds: number): number {
      return Math.floor((seconds * 1000) / this.frameDuration);
  }

  public playFrom(offset: PlaybackOffset): void {
      if (offset.type === 'frame') {
          this.seek(offset.frame);
      } else if (offset.type === 'time') {
          this.seekToTime(offset.seconds);
      } else {
          // Should not happen with TS, but runtime check
          throw new Error(`Invalid offset type: ${(offset as any).type}`);
      }
      this.play();
  }

  public playRange(start: PlaybackOffset, end: PlaybackOffset): void {
      // Validate bounds
      const startFrame = start.type === 'frame' ? start.frame : this.timeToFrame(start.seconds);
      const endFrame = end.type === 'frame' ? end.frame : this.timeToFrame(end.seconds);
      const totalFrames = this.getTotalFrames();
      const maxFrame = Math.max(0, totalFrames - 1);

      // We allow startFrame == totalFrames (which means start at end, i.e., finish immediately)
      // but generally we should clamp or error if out of reasonable bounds.
      if (startFrame < 0) {
        throw new Error(`Invalid start offset: ${startFrame}`);
      }
      // Note: We don't strictly enforce endFrame <= totalFrames because the demo might be streaming or length unknown (though here we know length).
      // But if endFrame < startFrame, that's invalid.
      if (endFrame < startFrame) {
          throw new Error(`End offset (${endFrame}) cannot be before start offset (${startFrame})`);
      }

      this.playFrom(start);

      // We need to stop playback when we reach endFrame
      // We can achieve this by hooking into onFrameUpdate or checking in update()
      // For now, let's wrap the callbacks to intercept the stop condition
      const originalOnFrameUpdate = this.callbacks?.onFrameUpdate;

      const rangeCallback: DemoPlaybackCallbacks = {
          ...this.callbacks,
          onFrameUpdate: (frame) => {
              if (originalOnFrameUpdate) originalOnFrameUpdate(frame);
              if (this.currentFrameIndex >= endFrame) {
                  this.pause();

                  // Capture the callback BEFORE resetting callbacks.
                  // In the context of playRangeWithTracking, this.callbacks IS rangeCallback (which has the wrapper onPlaybackComplete).
                  const completeCallback = this.callbacks?.onPlaybackComplete;

                  // Reset callbacks to remove interception
                  if (this.callbacks === rangeCallback) {
                       this.setCallbacks({ ...this.callbacks, onFrameUpdate: originalOnFrameUpdate });
                  }

                  if (completeCallback) {
                      completeCallback();
                  }
              }
          }
      };

      this.setCallbacks(rangeCallback);
  }

  /**
   * Seeks to a specific frame number.
   */
  public seek(frameNumber: number) {
      if (!this.reader) return;

      const total = this.getTotalFrames();

      // Allow seeking to total (end state), but clamp if > total
      // Actually standard behavior is clamp to [0, total-1] usually, but if we want to seek to "end", maybe total is fine.
      // However, processNextFrame checks hasMore().
      if (total > 0 && frameNumber >= total) frameNumber = total - 1;
      if (frameNumber < 0) frameNumber = 0;

      // Optimization: If seeking to next frame, just process it
      if (frameNumber === this.currentFrameIndex + 1) {
          this.processNextFrame();
          if (this.callbacks?.onSeekComplete) this.callbacks.onSeekComplete();
          return;
      }

      // If seeking to current frame, do nothing
      if (frameNumber === this.currentFrameIndex) {
          if (this.callbacks?.onSeekComplete) this.callbacks.onSeekComplete();
          return;
      }

      // 1. Determine best start point
      let startIndex = -1;
      let snapshotData: any = null;

      // Check current position (only if we are before target)
      if (frameNumber > this.currentFrameIndex && this.currentFrameIndex !== -1) {
          startIndex = this.currentFrameIndex;
      }

      // Check snapshots (find closest snapshot <= frameNumber)
      if (this.callbacks?.onRestoreSnapshot) {
          // Iterate snapshots to find best match
          for (const [frame, data] of this.snapshots) {
              if (frame <= frameNumber && frame > startIndex) {
                  startIndex = frame;
                  snapshotData = data;
              }
          }
      }

      // If no better start point found, restart from 0
      if (startIndex === -1 && this.currentFrameIndex > frameNumber) {
          this.reader.reset();
          this.currentFrameIndex = -1;
          this.currentProtocolVersion = 0;
    this.currentProtocolHandler = null;
          this.playerFrames.reset();
      } else if (startIndex === -1) {
          this.reader.reset();
          this.currentFrameIndex = -1;
          this.currentProtocolVersion = 0;
    this.currentProtocolHandler = null;
          this.playerFrames.reset();
      }

      // Restore snapshot if we found one better than current
      if (snapshotData && this.callbacks?.onRestoreSnapshot) {
          this.callbacks.onRestoreSnapshot(snapshotData);
          if (this.reader.seekToMessage(startIndex + 1)) {
              this.currentFrameIndex = startIndex;
          } else {
               this.reader.reset();
               this.currentFrameIndex = -1;
               this.currentProtocolVersion = 0;
    this.currentProtocolHandler = null;
               this.playerFrames.reset();
          }
      }

      // 2. Fast forward loop
      while (this.currentFrameIndex < frameNumber) {
          if (this.callbacks?.onCaptureSnapshot && (this.currentFrameIndex + 1) % this.snapshotInterval === 0) {
             // Capture happens in processNextFrame
          }

          if (!this.processNextFrame()) {
              break;
          }
      }

      this.accumulatedTime = 0;

      if (this.callbacks?.onSeekComplete) {
          this.callbacks.onSeekComplete();
      }

      if (this.callbacks?.onTimeUpdate) {
          this.callbacks.onTimeUpdate(this.getCurrentTime());
      }
  }

  private processNextFrame(): boolean {
      if (!this.reader || !this.reader.hasMore()) {
          this.transitionState(PlaybackState.Finished);
          if (this.callbacks?.onPlaybackComplete) {
              this.callbacks.onPlaybackComplete();
          }
          return false;
      }

      const block = this.reader.readNextBlock();
      if (!block) {
          this.transitionState(PlaybackState.Finished);
          if (this.callbacks?.onPlaybackComplete) {
              this.callbacks.onPlaybackComplete();
          }
          return false;
      }

      this.currentFrameIndex++;

      // Update tracker
      if (this.tracker) {
          this.tracker.setCurrentFrame(this.currentFrameIndex);
          this.tracker.setCurrentTime(this.getCurrentTime());
      }

      // Parsing
      try {
          // Wrap handler to capture onFrame
          const proxyHandler: NetworkMessageHandler = {
              ...(this.handler || createNoOpHandler()),
              onFrame: (frame: FrameData) => {
                  // The handler rebuilds the frame itself (as the client's does); what is kept here
                  // and given to the callback has the whole player state. A bare packetentities
                  // (serverFrame 0) names no frame and is kept as it came.
                  const whole = frame.serverFrame > 0
                      ? { ...frame, playerState: this.playerFrames.parse(frame, new Map()).playerState }
                      : frame;
                  this.lastFrameData = whole;
                  if (this.handler?.onFrame) this.handler.onFrame(frame);
                  if (this.callbacks?.onFrameUpdate) this.callbacks.onFrameUpdate(whole);
              }
          };

          const parser = new NetworkMessageParser(block.data, proxyHandler);
          if (this.currentProtocolHandler && this.currentProtocolVersion !== 0) {
              parser.setProtocolHandler(this.currentProtocolHandler);
          } else {
              parser.setProtocolVersion(this.currentProtocolVersion);
          }
          parser.parseMessage();
          this.currentProtocolVersion = parser.getProtocolVersion();
          if (this.currentProtocolVersion !== 0) {
              this.currentProtocolHandler = parser.getProtocolHandler();
          }

          // Snapshot capture
          if (this.callbacks?.onCaptureSnapshot && this.currentFrameIndex % this.snapshotInterval === 0 && this.currentFrameIndex > 0) {
              const snapshot = this.callbacks.onCaptureSnapshot(this.currentFrameIndex);
              if (snapshot) {
                  this.snapshots.set(this.currentFrameIndex, snapshot);
              }
          }

      } catch (e) {
          console.error("Error processing demo frame", e);
          if (this.callbacks?.onPlaybackError) {
              this.callbacks.onPlaybackError(e instanceof Error ? e : new Error(String(e)));
          }
          return false;
      }

      return true;
  }

  public getState(): PlaybackState {
      return this.state;
  }

  public getCurrentTime(): number {
      if (this.currentFrameIndex < 0) return this.accumulatedTime / 1000;
      return ((this.currentFrameIndex * this.frameDuration) + this.accumulatedTime) / 1000;
  }

  public getFrameCount(): number {
      return this.reader ? this.reader.getMessageCount() : 0;
  }

  public getTotalFrames(): number {
      return this.getFrameCount();
  }

  public getCurrentFrame(): number {
      return this.currentFrameIndex < 0 ? 0 : this.currentFrameIndex;
  }

  public getDuration(): number {
      return (this.getFrameCount() * this.frameDuration) / 1000;
  }

  public getTotalBytes(): number {
      return this.reader ? this.reader.getProgress().total : 0;
  }

  public getProcessedBytes(): number {
      return this.reader ? this.reader.getOffset() : 0;
  }

  // 3.2.1 Frame Data Extraction

  public getFrameData(frameIndex: number): FrameData | null {
      // If requesting current frame, return cached
      if (frameIndex === this.currentFrameIndex && this.lastFrameData) {
          return this.lastFrameData;
      }

      const previousState = this.state;
      this.pause(); // Pause while seeking

      this.seek(frameIndex);

      if (previousState === PlaybackState.Playing) {
          this.play();
      }

      return this.lastFrameData;
  }

  public getFramePlayerState(frameIndex: number): ProtocolPlayerState | null {
      if (frameIndex === this.currentFrameIndex && this.handler?.getPlayerState) {
          const state = this.handler.getPlayerState();
          if (state) return state;
      }

      const frame = this.getFrameData(frameIndex);
      return frame ? frame.playerState : null;
  }

  public getFrameEntities(frameIndex: number): EntityState[] {
      if (frameIndex === this.currentFrameIndex && this.handler?.getEntities) {
          const entitiesMap = this.handler.getEntities();
          if (entitiesMap) return Array.from(entitiesMap.values());
      }

      this.seek(frameIndex);

      if (this.handler?.getEntities) {
          const entitiesMap = this.handler.getEntities();
          return entitiesMap ? Array.from(entitiesMap.values()) : [];
      }

      return [];
  }

  // 3.2.2 Frame Comparison

  public compareFrames(frameA: number, frameB: number): FrameDiff {
      const stateA = this.getFramePlayerState(frameA);
      const entitiesA = this.getFrameEntities(frameA); // This seeks to A

      // Need to capture entities map for efficient diffing
      const mapA = new Map<number, EntityState>();
      entitiesA.forEach(e => mapA.set(e.number, e));

      const stateB = this.getFramePlayerState(frameB); // This seeks to B
      const entitiesB = this.getFrameEntities(frameB);
      const mapB = new Map<number, EntityState>();
      entitiesB.forEach(e => mapB.set(e.number, e));

      const diff: FrameDiff = {
          frameA,
          frameB,
          playerStateDiff: {
              origin: null,
              viewangles: null,
              health: null,
              ammo: null
          },
          entityDiffs: {
              added: [],
              removed: [],
              moved: []
          }
      };

      if (stateA && stateB) {
          if (stateA.origin.x !== stateB.origin.x || stateA.origin.y !== stateB.origin.y || stateA.origin.z !== stateB.origin.z) {
             diff.playerStateDiff.origin = { x: stateB.origin.x - stateA.origin.x, y: stateB.origin.y - stateA.origin.y, z: stateB.origin.z - stateA.origin.z };
          }
          // Simple health/ammo diff
          if (stateA.stats[1] !== stateB.stats[1]) diff.playerStateDiff.health = stateB.stats[1] - stateA.stats[1];
          if (stateA.stats[2] !== stateB.stats[2]) diff.playerStateDiff.ammo = stateB.stats[2] - stateA.stats[2];
      }

      // Entity diffs
      for (const [id, entB] of mapB) {
          const entA = mapA.get(id);
          if (!entA) {
              diff.entityDiffs.added.push(id);
          } else {
              if (entA.origin.x !== entB.origin.x || entA.origin.y !== entB.origin.y || entA.origin.z !== entB.origin.z) {
                  diff.entityDiffs.moved.push({
                      id,
                      delta: { x: entB.origin.x - entA.origin.x, y: entB.origin.y - entA.origin.y, z: entB.origin.z - entA.origin.z }
                  });
              }
          }
      }

      for (const [id, entA] of mapA) {
          if (!mapB.has(id)) {
              diff.entityDiffs.removed.push(id);
          }
      }

      return diff;
  }

  public getEntityTrajectory(entityId: number, startFrame: number, endFrame: number): Vec3[] {
      const trajectory: Vec3[] = [];
      const originalFrame = this.getCurrentFrame();

      this.seek(startFrame);

      while (this.getCurrentFrame() <= endFrame) {
          // Check if we are done
          if (this.state === PlaybackState.Finished) break;

          let pos: Vec3 | null = null;

          if (entityId === -1) { // Player
               const ps = this.getFramePlayerState(this.getCurrentFrame());
               if (ps) pos = { ...ps.origin };
          } else {
              // Entities
              if (this.handler?.getEntities) {
                  const ent = this.handler.getEntities().get(entityId);
                  if (ent) pos = { ...ent.origin };
              }
          }

          if (pos) trajectory.push(pos);

          if (this.getCurrentFrame() === endFrame) break;

          this.stepForward();
      }

      this.seek(originalFrame); // Restore
      return trajectory;
  }

  // 3.2.3 Event Log Extraction & 3.3 Metadata

  /**
   * Extract notable events from demo for timeline markers
   */
  public getEvents(): DemoEvent[] {
      this.ensureAnalysis();
      return this.cachedEvents || [];
  }

  public getDemoEvents(): DemoEvent[] {
      return this.getEvents();
  }

  public filterEvents(type: DemoEventType, entityId?: number): DemoEvent[] {
      const events = this.getDemoEvents();
      return events.filter(e => {
          if (e.type !== type) return false;
          if (entityId !== undefined && e.entityId !== entityId) return false;
          return true;
      });
  }

  public getEventSummary(): EventSummary {
      this.ensureAnalysis();
      return this.cachedSummary || {
          totalKills: 0,
          totalDeaths: 0,
          damageDealt: 0,
          damageReceived: 0,
          weaponUsage: new Map()
      };
  }

  public getMetadata(): DemoMetadata | null {
      const header = this.getDemoHeader();
      if (!header) return null;

      const serverInfo = this.getDemoServerInfo();
      // Try to find player name from userinfo or config strings if possible
      // This is a best-effort implementation based on available data

      // In a real implementation we might want to scan userinfo updates for the playerNum
      let playerName = "Unknown";

      // If we have analyzing capabilities
      if (this.cachedConfigStrings) {
          // Look for player info... implementation dependent
      }

      return {
          mapName: header.levelName,
          playerName: playerName,
          serverName: serverInfo['hostname'],
          demoVersion: header.protocolVersion,
          tickRate: header.tickRate || 10
      };
  }

  public getDemoHeader(): DemoHeader | null {
      this.ensureAnalysis();
      return this.cachedHeader;
  }

  public getDemoConfigStrings(): Map<number, string> {
      this.ensureAnalysis();
      return this.cachedConfigStrings || new Map();
  }

  public getDemoServerInfo(): ServerInfo {
      this.ensureAnalysis();
      return this.cachedServerInfo || {};
  }

  public getDemoStatistics(): DemoStatistics | null {
      this.ensureAnalysis();
      return this.cachedStatistics;
  }

  public getPlayerStatistics(playerIndex: number): PlayerStatistics | null {
      this.ensureAnalysis();
      return this.cachedPlayerStats?.get(playerIndex) || null;
  }

  public getWeaponStatistics(entityId: number): WeaponStatistics[] | null {
      this.ensureAnalysis();
      return this.cachedWeaponStats?.get(entityId) || null;
  }

  private ensureAnalysis() {
      if (!this.cachedEvents && this.buffer) {
          const analyzer = new DemoAnalyzer(this.buffer);
          const result = analyzer.analyze();
          this.cachedEvents = result.events;
          this.cachedSummary = result.summary;
          this.cachedHeader = result.header;
          this.cachedConfigStrings = result.configStrings;
          this.cachedServerInfo = result.serverInfo;
          this.cachedStatistics = result.statistics;
          this.cachedPlayerStats = result.playerStats;
          this.cachedWeaponStats = result.weaponStats;
      }
  }

  public setCameraMode(mode: DemoCameraMode) {
      this.cameraMode = mode;
  }

  public getCameraMode(): DemoCameraMode {
      return this.cameraMode;
  }

  public setThirdPersonDistance(distance: number) {
      this.thirdPersonDistance = distance;
  }

  public setThirdPersonOffset(offset: Vec3) {
      this.thirdPersonOffset = offset;
  }

  public async playWithTracking(tracker: ResourceLoadTracker, options: { fastForward?: boolean } = {}): Promise<ResourceLoadLog> {
      this.tracker = tracker;
      tracker.startTracking();

      if (options.fastForward) {
          // Fast forward mode: run as fast as possible without waiting for update()
          try {
              // Ensure we are in a clean state
              if (this.state === PlaybackState.Stopped && this.reader) {
                   // Initial frame if needed
              }
              this.transitionState(PlaybackState.Playing);

              const CHUNK_SIZE = 100; // Process 100 frames per tick to avoid blocking UI too much

              const processChunk = async (): Promise<ResourceLoadLog> => {
                  if (this.state !== PlaybackState.Playing) {
                      throw new Error("Playback stopped unexpectedly during fast forward");
                  }

                  let count = 0;
                  while (count < CHUNK_SIZE) {
                      if (!this.processNextFrame()) {
                          // Finished
                          this.transitionState(PlaybackState.Stopped);
                          const log = tracker.stopTracking();
                          this.tracker = null;
                          if (this.callbacks?.onPlaybackComplete) this.callbacks.onPlaybackComplete();
                          return log;
                      }
                      count++;
                  }

                  // Yield to event loop
                  await new Promise(resolve => setTimeout(resolve, 0));
                  return processChunk();
              };

              return await processChunk();
          } catch (e) {
              this.transitionState(PlaybackState.Stopped);
              tracker.stopTracking();
              this.tracker = null;
              throw e;
          }
      } else {
          return new Promise((resolve, reject) => {
              const originalComplete = this.callbacks?.onPlaybackComplete;
              const originalError = this.callbacks?.onPlaybackError;

              const cleanup = () => {
                  this.setCallbacks({ ...this.callbacks, onPlaybackComplete: originalComplete, onPlaybackError: originalError });
                  this.tracker = null;
              };

              this.setCallbacks({
                  ...this.callbacks,
                  onPlaybackComplete: () => {
                      const log = tracker.stopTracking();
                      if (originalComplete) originalComplete();
                      cleanup();
                      resolve(log);
                  },
                  onPlaybackError: (err) => {
                      tracker.stopTracking(); // Stop anyway
                      if (originalError) originalError(err);
                      cleanup();
                      reject(err);
                  }
              });

              this.play();
          });
      }
  }

  public async playRangeWithTracking(
      start: PlaybackOffset,
      end: PlaybackOffset,
      tracker: ResourceLoadTracker,
      options: { fastForward?: boolean } = {}
  ): Promise<ResourceLoadLog> {
      this.tracker = tracker;
      tracker.startTracking();

      const startFrame = start.type === 'frame' ? start.frame : this.timeToFrame(start.seconds);
      const endFrame = end.type === 'frame' ? end.frame : this.timeToFrame(end.seconds);

      if (options.fastForward) {
          try {
              this.playFrom(start);
              this.transitionState(PlaybackState.Playing);

              const CHUNK_SIZE = 100;

              const processChunk = async (): Promise<ResourceLoadLog> => {
                  if (this.state !== PlaybackState.Playing) {
                       throw new Error("Playback stopped unexpectedly during fast forward");
                  }

                  let count = 0;
                  while (count < CHUNK_SIZE) {
                      if (this.currentFrameIndex >= endFrame || !this.processNextFrame()) {
                          this.transitionState(PlaybackState.Stopped);
                          const log = tracker.stopTracking();
                          this.tracker = null;
                          if (this.callbacks?.onPlaybackComplete) this.callbacks.onPlaybackComplete();
                          return log;
                      }
                      count++;
                  }

                  await new Promise(resolve => setTimeout(resolve, 0));
                  return processChunk();
              };

              return await processChunk();

          } catch (e) {
              this.transitionState(PlaybackState.Stopped);
              tracker.stopTracking();
              this.tracker = null;
              throw e;
          }
      } else {
          return new Promise((resolve, reject) => {
              const originalComplete = this.callbacks?.onPlaybackComplete;
              const originalError = this.callbacks?.onPlaybackError;

              const cleanup = () => {
                  this.setCallbacks({ ...this.callbacks, onPlaybackComplete: originalComplete, onPlaybackError: originalError });
                  this.tracker = null;
              };

              this.setCallbacks({
                  ...this.callbacks,
                  onPlaybackComplete: () => {
                      const log = tracker.stopTracking();
                      if (originalComplete) originalComplete();
                      cleanup();
                      resolve(log);
                  },
                  onPlaybackError: (err) => {
                      tracker.stopTracking();
                      if (originalError) originalError(err);
                      cleanup();
                      reject(err);
                  }
              });

              this.playRange(start, end);
          });
      }
  }
}
