// Pure helpers for the orb. No Three.js here, so they are easy to test.
export type V3 = [number, number, number];

// Where each region sits on the orb face (x, y in -1..1, view only).
export const PLACE: Record<string, [number, number]> = {
  people: [-0.6, -0.36],
  network: [0, -0.69],
  security: [0.6, -0.36],
  backup: [0.6, 0.36],
  projects: [0, 0.69],
  licences: [-0.6, 0.36],
};

// Approved colours per region (r,g,b 0..255), before the calm mix.
export const HUE: Record<string, string> = {
  people: '255,135,50',
  network: '0,225,215',
  security: '160,75,255',
  backup: '55,125,255',
  projects: '255,60,165',
  licences: '35,230,125',
};

export const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Unit vector for a point on the face at (x, y). */
export function vec(x: number, y: number): V3 {
  const z = Math.sqrt(Math.max(0.05, 1 - x * x - y * y));
  return norm([x, y, z]);
}

/** Small deterministic random generator (same numbers every load). */
export function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export function jit(c: V3, spread: number, rnd: () => number): V3 {
  return norm([c[0] + (rnd() - 0.5) * spread, c[1] + (rnd() - 0.5) * spread, c[2] + (rnd() - 0.5) * spread]);
}

/** Weight 0..1 of each region lobe at a unit direction. */
export function lobeWeights(dirs: V3[], x: number, y: number, z: number): number[] {
  return dirs.map((d) => {
    const u = Math.max(0, Math.min(1, ((x * d[0] + y * d[1] + z * d[2]) - 0.72) / 0.24));
    return u * u * (3 - 2 * u);
  });
}

export const lift = (dirs: V3[], x: number, y: number, z: number): number =>
  Math.max(0, ...lobeWeights(dirs, x, y, z));

/** Surface radius: one fixed lobe per region, amplitude 0.1, never morphs. */
export const shape = (dirs: V3[], x: number, y: number, z: number): number =>
  0.95 + 0.1 * lift(dirs, x, y, z) + 0.006 * Math.sin(8 * x + 5 * y) * Math.sin(7 * y - 6 * z);

/** Fixed position of a fact near its region (scene space, y flipped). */
export function factPosition(id: number, place: [number, number]): V3 {
  const rnd = seeded(1000 + id * 97);
  for (let i = 0; i < 4; i++) rnd();
  const p = jit(vec(place[0], place[1]), 0.42, rnd);
  const r2 = seeded(5000 + id * 131);
  for (let i = 0; i < 4; i++) r2();
  const k = 0.82 + 0.22 * r2();
  return [p[0] * k, -p[1] * k, p[2] * k];
}

/** Softer colour: 60% own hue, 40% grey of the same brightness. */
export function calm(rgb: string): [number, number, number] {
  const a = rgb.split(',').map(Number) as V3;
  const m = 0.3 * a[0] + 0.59 * a[1] + 0.11 * a[2];
  return a.map((n) => Math.round(n * 0.6 + m * 0.4) / 255) as V3;
}

/** Decorative points filling the volume (radius 0.45..1.0) so the orb has depth. Fixed, never moves. */
export function volumePoints(dirs: V3[], n: number, seed = 11): { v: V3; region: number }[] {
  const rnd = seeded(seed);
  const out: { v: V3; region: number }[] = [];
  for (let i = 0; i < n; i++) {
    const z = 1 - 2 * rnd(), q = rnd() * Math.PI * 2, h = Math.sqrt(1 - z * z);
    const d: V3 = [Math.cos(q) * h, Math.sin(q) * h, z];
    const rad = 0.45 + 0.55 * Math.pow(rnd(), 0.6);
    let region = 0, best = -2;
    dirs.forEach((c, j) => { const s = c[0] * d[0] + c[1] * d[1] + c[2] * d[2]; if (s > best) { best = s; region = j; } });
    out.push({ v: [d[0] * rad, -d[1] * rad, d[2] * rad], region });
  }
  return out;
}
