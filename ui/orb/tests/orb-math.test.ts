import { describe, expect, it } from 'vitest';
import { PLACE, factPosition, lift, lobeWeights, seeded, shape, vec, volumePoints } from '../src/scene/math';

const dirs = Object.values(PLACE).map(([x, y]) => vec(x, y));

describe('orb math', () => {
  it('seeded numbers repeat', () => {
    const a = seeded(7), b = seeded(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
  it('lobe weight is 1 at a region centre and 0 on the far side', () => {
    const d = dirs[0]!;
    expect(lobeWeights(dirs, d[0], d[1], d[2])[0]).toBeCloseTo(1, 5);
    expect(lift(dirs, -d[0], -d[1], -d[2])).toBe(0);
  });
  it('surface stays within 0.94..1.06 of the unit sphere', () => {
    for (const d of dirs) {
      const r = shape(dirs, d[0], d[1], d[2]);
      expect(r).toBeGreaterThan(1.03); expect(r).toBeLessThan(1.06);
    }
    expect(shape(dirs, 0, 0, -1)).toBeGreaterThan(0.94);
  });
  it('fact dots sit inside the shell and never move', () => {
    for (let id = 0; id < 40; id++) {
      const p = factPosition(id, PLACE.network!);
      const r = Math.hypot(...p);
      expect(r).toBeGreaterThan(0.8); expect(r).toBeLessThan(1.05);
      expect(factPosition(id, PLACE.network!)).toEqual(p);
    }
  });
  it('volume points fill radius 0.45..1.0, repeat, and cover every region', () => {
    const a = volumePoints(dirs, 320), b = volumePoints(dirs, 320);
    expect(a).toEqual(b);
    for (const p of a) { const r = Math.hypot(...p.v); expect(r).toBeGreaterThanOrEqual(0.449); expect(r).toBeLessThanOrEqual(1.0001); }
    expect(new Set(a.map((p) => p.region)).size).toBe(dirs.length);
  });
});
