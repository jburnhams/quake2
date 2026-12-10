import { UserCommand } from '../protocol/usercmd.js';

/**
 * Engine gameplay ruleset version.
 * - `'rerelease'` (default): 2023 Quake II Rerelease behavior (40 Hz, `barrel_burn` 0.75s fuse, etc.).
 * - `'v321'`: Classic Quake II v3.20/3.21 behavior (0.20s `barrel_delay` fuse, etc.) for exact
 *   playback of original v3.20/3.21 `.dm2` demos and speedruns.
 */
export type GameRuleset = 'rerelease' | 'v321';

export interface ReplayStartPose {
    origin: { x: number; y: number; z: number };
    yaw: number;
    /**
     * When true, keep the map spawn's `delta_angles` (matching C++ `--start` / `recordDemoUsercmds`)
     * instead of overwriting `delta_angles.y = yaw` via `applyStartPose`.
     */
    preserveDeltaAngles?: boolean;
}

export interface ReplayMovedBrush {
    /** Submodel name (e.g. `'*44'`). */
    model: string;
    /** Displaced origin at replay tick 0. */
    origin: { x: number; y: number; z: number };
}

/**
 * Known mid-level world and player state derived from a `.dm2` recording (or mid-level save)
 * applied to `LocalHost` before tick 0 so replays starting mid-level match open doors,
 * initial player velocity, and starting weapon/vitals.
 */
export interface ReplayInitialState {
    velocity?: { x: number; y: number; z: number };
    health?: number;
    armor?: number;
    /** Armor tier derived from `STAT_ARMOR_ICON` (`'jacket'`, `'combat'`, or `'body'`). */
    armorType?: 'jacket' | 'combat' | 'body';
    weaponCmd?: string;
    /** Extra weapons/ammo (e.g. `'grenades'`, `'shotgun'`) carried over into a mid-campaign `.dm2`. */
    giveItems?: string[];
    /** Exact starting ammo counts keyed by Quake II ammo name (`shells`, `bullets`, `grenades`, `rockets`, `cells`, `slugs`). */
    ammo?: Record<string, number>;
    movedBrushes?: ReplayMovedBrush[];
    /** Spawn origins of monsters already killed/cleared before tick 0 in mid-level `.dm2` recordings. */
    removedMonsters?: Array<{ x: number; y: number; z: number }>;
}

export interface ReplayFrame {
    /**
     * The server frame number this command was executed on.
     */
    serverFrame: number;

    /**
     * The command sent by the client.
     */
    cmd: UserCommand;

    /**
     * The timestamp (in ms) relative to start of recording.
     */
    timestamp: number;

    /**
     * Console commands (e.g. `use Shotgun`, `invuse`) executed on this tick before `cmd`.
     */
    commands?: string[];

    /**
     * The hash of the game state AFTER this frame was executed.
     * Optional for backward compatibility or lightweight recording.
     */
    stateHash?: number;
}

export interface ReplayMetadata {
    /** Format identifier (`'q2rep'` for v2 usercmd replays). */
    format?: 'q2rep';
    /** Schema version (`'2.0'`, or `'1.0'` for legacy recordings). */
    version: string;
    /** Engine/package version string that recorded this replay. */
    engineVersion?: string;
    /** Map short name (e.g. `'demo2'`, `'base1'`). */
    map: string;
    /** Quake II game/mod directory (e.g. `'baseq2'`, `'xatrix'`, `'rogue'`). */
    game?: string;
    /** Deterministic 64-bit FNV-1a hex hash of `maps/<map>.bsp` for exact-asset verification. */
    mapHash?: string;
    /** ISO timestamp when recorded. */
    date: string;
    /** Deterministic PRNG seed used by the game simulation. */
    seed?: number;
    /** Skill level (`0` = easy, `1` = medium, `2` = hard, `3` = nightmare). */
    skill?: number;
    /** Whether deathmatch rules were active. */
    deathmatch?: boolean;
    /** Simulation tick duration in milliseconds (`25` for 40 Hz rerelease). */
    tickMs?: number;
    /** World gravity vector. */
    gravity?: { x: number; y: number; z: number };
    /** Optional custom starting pose (e.g. from random-start or demo conversion). */
    start?: ReplayStartPose;
    /** Optional mid-level world & player state derived from `.dm2` frame 0. */
    initialState?: ReplayInitialState;
    /** Whether godmode was enabled for this recording. */
    god?: boolean;
    /** Engine gameplay ruleset (`'rerelease'` default, or `'v321'` for classic v3.20/3.21 demos). */
    ruleset?: GameRuleset;
    /** Provenance note (e.g. `'recorded'` or source `.dm2` path). */
    source?: string;
}

export interface EmbeddedDm2 {
    /** Original `.dm2` protocol version (25–36 or rerelease), if known. */
    protocol?: number;
    /** Binary encoding of `data` (`'base64'`). */
    encoding: 'base64';
    /** Base64-encoded `.dm2` demo payload for packet-based playback and scrubbing. */
    data: string;
}

export interface ReplaySession {
    /**
     * Metadata about the recording.
     */
    metadata: ReplayMetadata;

    /**
     * The sequence of inputs.
     */
    frames: ReplayFrame[];

    /**
     * Optional embedded `.dm2` server-to-client packet stream so a single `.q2rep`
     * file can support both live usercmd simulation (with seamless takeover) and
     * packet-based `.dm2` playback/scrubbing.
     */
    dm2?: EmbeddedDm2;
}
