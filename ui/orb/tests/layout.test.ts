import { describe, expect, it } from 'vitest';
import { separate } from '../src/ui/layout';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('separate (marker spacing)', () => {
  it('leaves far-apart points exactly where they are', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
    expect(separate(pts)).toEqual(pts);
  });
  it('pushes two close points to the minimum distance, each moving less than the cap', () => {
    const pts = [{ x: 100, y: 100 }, { x: 105, y: 100 }];
    const out = separate(pts, 32, 18);
    expect(dist(out[0]!, out[1]!)).toBeGreaterThanOrEqual(31.9);
    pts.forEach((p, i) => expect(dist(p, out[i]!)).toBeLessThanOrEqual(18.0001));
  });
  it('separates identical points, the same way every time', () => {
    const pts = [{ x: 50, y: 50 }, { x: 50, y: 50 }];
    const a = separate(pts), b = separate(pts);
    expect(a).toEqual(b);
    expect(dist(a[0]!, a[1]!)).toBeGreaterThan(20);
  });
  it('never moves any point past the cap, even in a crowd, and does not change its input', () => {
    const pts = Array.from({ length: 8 }, (_, i) => ({ x: 200 + i, y: 200 }));
    const copy = JSON.parse(JSON.stringify(pts));
    separate(pts, 32, 18).forEach((p, i) => expect(dist(p, pts[i]!)).toBeLessThanOrEqual(18.0001));
    expect(pts).toEqual(copy);
  });
  it('handles no points', () => { expect(separate([])).toEqual([]); });
});
