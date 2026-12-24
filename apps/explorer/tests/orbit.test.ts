// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { frameFor } from 'strata-react/scene';
import { describeOrbit, following, framePoints, fromCamera, ownTurn, toCamera, type Orbit } from '../src/labs/orbit';

// The lab's camera: framed on the run from its side, and said to strata-react's viewport, whose
// angles turn the other way. Turning and zooming are the viewport's, tested in strata-react.
const frame = (x: number, y: number, z: number) => ({ x, y, z });
const seen = (o: Orbit, standing = false) => frameFor(toCamera(o, standing), 800, 450, { up: 'z' });

describe('the lab orbit', () => {
  it('frames a run along +x from its right side and above, looking at its middle', () => {
    const o = framePoints([frame(0, 0, 0), frame(400, 0, 40)]);
    expect(o.target).toEqual({ x: 200, y: 0, z: 20 });
    expect(o.yaw).toBe(90);
    expect(o.pitch).toBe(35);
    const { eye } = seen(o);
    expect(eye[1]).toBeLessThan(0); // right of the run (-y), looking towards +y
    expect(eye[2]).toBeGreaterThan(o.target.z); // above it
    expect(Math.hypot(eye[0] - 200, eye[1], eye[2] - 20)).toBeCloseTo(o.distance, 6);
  });

  it("looks along Quake's yaw and pitch: yaw 90 is +y, a positive pitch looks down", () => {
    const { forward } = seen({ target: frame(0, 0, 0), yaw: 90, pitch: 30, distance: 100 });
    expect(forward[0]).toBeCloseTo(0);
    expect(forward[1]).toBeCloseTo(Math.cos(Math.PI / 6));
    expect(forward[2]).toBeCloseTo(-0.5);
  });

  it('stands at the target, and comes back with the distance it had', () => {
    const o: Orbit = { target: frame(1, 2, 3), yaw: 40, pitch: -10, distance: 64 };
    expect([...seen(o, true).eye]).toEqual([1, 2, 3]);
    expect(fromCamera(toCamera(o, true), o.distance)).toEqual(o);
  });

  it("adds the person's turn to what the camera follows, and takes it off again", () => {
    const own: Orbit = { target: frame(0, 0, 0), yaw: 15, pitch: 5, distance: 160 };
    const follow = { target: frame(100, 0, 24), yaw: 90, pitch: 10 };
    const both = following(own, follow);
    expect(both).toEqual({ target: follow.target, yaw: 105, pitch: 15, distance: 160 });
    expect(ownTurn(both, follow, own)).toEqual(own);
    expect(following(own, { ...follow, pitch: 88 }).pitch).toBe(89); // never over the top
    expect(following(own, undefined)).toBe(own);
  });

  it('says the view in words', () => {
    expect(describeOrbit({ target: { x: 0, y: 0, z: 0 }, yaw: -90, pitch: 20, distance: 600 })).toBe('Facing south, looking down 20°, 600 units from the middle of what is drawn.');
  });
});
