// Pure maths for the folded cortex surface. No Three.js, so it is easy to test. Same numbers every load.
import { norm, seeded, type V3 } from './math';

const hash = (x: number, y: number, z: number, s = 0): number => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 1274126177) + Math.imul(s | 0, 144665)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** Smooth value noise in 0..1. */
export function noise3(x: number, y: number, z: number, s = 0): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const h = (a: number, b: number, c: number) => hash(ix + a, iy + b, iz + c, s);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(h(0, 0, 0), h(1, 0, 0), u), l(h(0, 1, 0), h(1, 1, 0), u), v),
    l(l(h(0, 0, 1), h(1, 0, 1), u), l(h(0, 1, 1), h(1, 1, 1), u), v), w);
}

/** Cell id and the two nearest feature distances (F1, F2) of a 3D Worley field. */
export function worley(x: number, y: number, z: number): { id: number; f1: number; f2: number } {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let f1 = 9, f2 = 9, id = 0;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
    const cx = ix + a, cy = iy + b, cz = iz + c;
    const px = cx + hash(cx, cy, cz, 1), py = cy + hash(cx, cy, cz, 2), pz = cz + hash(cx, cy, cz, 3);
    const d = Math.hypot(px - x, py - y, pz - z);
    if (d < f1) { f2 = f1; f1 = d; id = (cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791); } else if (d < f2) f2 = d;
  }
  return { id, f1, f2 };
}

/** Cortex palette (r,g,b 0..1): teal, violet, pink, magenta, blue, amber, green. */
export const CORTEX_PALETTE: V3[] = [
  [0.1, 0.88, 0.84], [0.63, 0.3, 1], [1, 0.4, 0.7], [0.86, 0.24, 0.86], [0.27, 0.47, 1], [1, 0.6, 0.28], [0.16, 0.86, 0.58],
];

export interface Cortex { r: number; seam: number; crease: number; cell: number; hue: V3 }
export const CORTEX_FREQ = 1.5;
export const FOLD_DEPTH = 0.075;
/** Half-axes of the brain: width (x), height (y), length (z). The whole orb group is scaled by these, so dots and arcs follow. */
export const BRAIN_AXES: V3 = [1.0, 0.72, 1.2];

/** Longitudinal fissure: a deep notch along the top where x is near 0, splitting the cortex into two hemispheres. 1 = no notch. */
export function fissure(x: number, y: number): number {
  const t = Math.max(0, Math.min(1, (y + 0.3) / 0.7)), top = t * t * (3 - 2 * t);
  return 1 - 0.26 * Math.exp(-((x / 0.09) ** 2)) * top;
}

/** The folded surface at a unit direction: radius (gyri with narrow sulci, a fissure between two hemispheres), seam strength (0..1), crease (1 on a gyrus, 0 in a sulcus) and the region colour. */
export function cortexAt(x: number, y: number, z: number): Cortex {
  const [wx, wy, wz] = [noise3(x * 1.7 + 5, y * 1.7, z * 1.7, 4) - 0.5, noise3(x * 1.7, y * 1.7 + 9, z * 1.7, 5) - 0.5, noise3(x * 1.7, y * 1.7, z * 1.7 + 13, 6) - 0.5];
  const k = CORTEX_FREQ, wp = 0.55;
  const w = worley((x + wx * wp) * k + 3, (y + wy * wp) * k + 3, (z + wz * wp) * k + 3);
  const edge = w.f2 - w.f1;
  const seam = 1 - Math.min(1, edge / 0.16), ridge = Math.pow(1 - Math.min(1, edge / 0.09), 2);
  // gyri: broad ridges with narrow winding grooves (sulci) where a warped noise field crosses its midline, two scales
  const q = 0.6, wxs = (noise3(x * 2.2, y * 2.2, z * 2.2, 11) - 0.5) * q, wys = (noise3(x * 2.2 + 7, y * 2.2, z * 2.2, 12) - 0.5) * q, wzs = (noise3(x * 2.2, y * 2.2 + 3, z * 2.2, 13) - 0.5) * q;
  const f1 = noise3((x + wxs) * 4.2, (y + wys) * 4.2, (z + wzs) * 4.2, 7) * 2 - 1, f2 = noise3((x + wxs) * 9, (y + wys) * 9, (z + wzs) * 9, 8) * 2 - 1;
  const groove = Math.max(Math.exp(-((f1 / 0.16) ** 2)), 0.65 * Math.exp(-((f2 / 0.14) ** 2)));
  const crease = (1 - groove) * Math.max(0, 1 - (1 - fissure(x, y)) * 4); // the fissure itself is dark
  const bulge = Math.min(1, edge / 0.5);
  const r = (1 + FOLD_DEPTH * (0.18 * bulge + 0.6 * crease - 0.5) - 0.008 * seam * seam) * fissure(x, y);
  const a = (w.id >>> 0) % CORTEX_PALETTE.length;
  return { r, seam: Math.max(seam * 0.4, ridge * 0.8), crease, cell: (w.id >>> 0) % 997, hue: CORTEX_PALETTE[a]! };
}

/** Fixed points on the sphere (Fibonacci lattice, a little jitter), so the mesh looks organic and never moves. */
export function surfacePoints(n: number, seed = 3): V3[] {
  const rnd = seeded(seed), out: V3[] = [], ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i + 0.5) / n * 2, rad = Math.sqrt(1 - y * y), th = ga * i;
    out.push(norm([Math.cos(th) * rad + (rnd() - 0.5) * 0.05, y + (rnd() - 0.5) * 0.05, Math.sin(th) * rad + (rnd() - 0.5) * 0.05]));
  }
  return out;
}

/** Thin edges between each point and its nearest neighbours (no duplicates). Index pairs. */
export function meshEdges(pts: V3[], per = 3, maxDist = 0.2): Array<[number, number]> {
  const seen = new Set<number>(), out: Array<[number, number]> = [];
  pts.forEach((p, i) => {
    const d = pts.map((q, j) => ({ j, d: j === i ? 9 : Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) })).sort((a, b) => a.d - b.d);
    for (let k = 0; k < per; k++) {
      const n = d[k]!; if (n.d > maxDist) break;
      const key = Math.min(i, n.j) * 100000 + Math.max(i, n.j);
      if (!seen.has(key)) { seen.add(key); out.push([i, n.j]); }
    }
  });
  return out;
}

export interface Counts { fresh: number; stale: number; missing: number; alarm: number }
export const HEAT = { fresh: [0.2, 0.86, 0.66], stale: [1, 0.7, 0.3], missing: [0.55, 0.69, 1], alarm: [1, 0.32, 0.32] } as const;
/** Analyze mode colour of one region: the fresh colour when all is well, turning towards the colour of the commonest open state as the share of open items grows. */
export function regionHeat(c: Counts): V3 {
  const open = c.stale + c.missing + c.alarm * 2, total = c.fresh + c.stale + c.missing + c.alarm;
  if (total === 0 || open === 0) return [...HEAT.fresh] as V3;
  const dom = c.alarm * 2 >= Math.max(c.stale, c.missing) ? HEAT.alarm : c.stale >= c.missing ? HEAT.stale : HEAT.missing;
  const k = Math.min(1, ((c.stale + c.missing + c.alarm) / total) * 1.7);
  return HEAT.fresh.map((n, j) => n + (dom[j]! - n) * k) as V3;
}

/** Soft blend weights of each region at a unit direction (sums to 1), so colours flow from one domain into the next. */
export function domainBlend(dirs: V3[], x: number, y: number, z: number, sharp = 7): number[] {
  const e = dirs.map((d) => Math.exp(sharp * (x * d[0] + y * d[1] + z * d[2])));
  const t = e.reduce((a, b) => a + b, 0) || 1;
  return e.map((v) => v / t);
}

/**
 * Soften an attribute laid out on a sphere grid ((w+1) x (h+1) vertices, `comps` numbers each): a few box-blur passes,
 * wrapping around the seam. Used so region colours melt into each other instead of ending at a hard line.
 */
export function blurGrid(a: ArrayLike<number>, w: number, h: number, comps: number, passes = 2): Float32Array {
  const cols = w + 1;
  let src = Float32Array.from(a as ArrayLike<number>), dst = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let iy = 0; iy <= h; iy++) for (let ix = 0; ix < w; ix++) {
      for (let c = 0; c < comps; c++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const y = iy + dy; if (y < 0 || y > h) continue;
          for (let dx = -1; dx <= 1; dx++) { const x = (ix + dx + w) % w; sum += src[(y * cols + x) * comps + c]!; n++; }
        }
        dst[(iy * cols + ix) * comps + c] = sum / n;
      }
    }
    for (let iy = 0; iy <= h; iy++) for (let c = 0; c < comps; c++) dst[(iy * cols + w) * comps + c] = dst[(iy * cols) * comps + c]!; // the seam column repeats column 0
    [src, dst] = [dst, src];
  }
  return src;
}
