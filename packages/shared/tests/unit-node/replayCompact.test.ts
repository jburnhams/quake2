import { describe, expect, it } from 'vitest';
import { addReplayFrame, createReplaySession, deserializeReplay, serializeReplay } from '../../src/replay/io.js';
import { packFrames } from '../../src/replay/compact.js';
import type { ReplaySession } from '../../src/replay/schema.js';

const session = (): ReplaySession => {
    const s = createReplaySession('demo1', 1);
    for (let i = 0; i < 6; i++) {
        s.frames.push({
            serverFrame: i,
            cmd: { msec: 25, buttons: i === 4 ? 1 : 0, angles: { x: 0, y: 45, z: 0 }, forwardmove: 400, sidemove: 0, upmove: 0, impulse: 0, lightlevel: 128, sequence: i },
            timestamp: i * 25,
            ...(i === 2 ? { commands: ['use shotgun'] } : {}),
        });
    }
    return s;
};

describe('packed replays', () => {
    it('writes one row per run of identical inputs and reads the same frames back', () => {
        const text = serializeReplay(session());
        expect(JSON.parse(text).inputs.rows.map((r: number[]) => r[0])).toEqual([2, 1, 1, 1, 1]);
        expect(deserializeReplay(text).frames).toEqual(session().frames);
    });

    it('does not pack more than the reader will expand', () => {
        const { cmd } = session().frames[0]!;
        const frames = Array.from({ length: 1_000_001 }, (_, i) => ({ serverFrame: i, cmd: { ...cmd, sequence: i }, timestamp: i * cmd.msec }));
        expect(packFrames(frames.slice(0, 2))).toBeDefined();
        expect(packFrames(frames)).toBeUndefined();
    });

    it('refuses a count it should not expand', () => {
        for (const ticks of [1e12, 0, 1.5]) {
            const text = JSON.stringify({ metadata: session().metadata, inputs: { msec: 25, lightlevel: 0, rows: [[ticks, 0, 0, 0, 0, 0, 0]] } });
            expect(() => deserializeReplay(text)).toThrow(/packed frames/);
        }
    });

    it('keeps frames it cannot say in full', () => {
        const s = createReplaySession('demo1');
        const cmd = { msec: 25, buttons: 0, angles: { x: 0, y: 0, z: 0 }, forwardmove: 0, sidemove: 0, upmove: 0 };
        addReplayFrame(s, cmd, 7, Date.now() - 1000, undefined, 123);
        const text = serializeReplay(s);
        expect(JSON.parse(text).frames).toHaveLength(1);
        expect(deserializeReplay(text)).toEqual(s);
    });
});
