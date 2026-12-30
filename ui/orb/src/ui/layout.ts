export interface Pt { x: number; y: number }

/**
 * Nudge screen points apart so markers closer than minDist stay readable.
 * Pure and deterministic (same input, same output), so markers glide, never jitter.
 * Each point moves at most maxShift from where it started.
 */
export function separate(pts: Pt[], minDist = 32, maxShift = 18, iterations = 8): Pt[] {
  const out = pts.map((p) => ({ x: p.x, y: p.y }));
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]!, b = out[j]!;
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        if (d >= minDist) continue;
        const ang = i * 2.399963 + j;
        const ux = d < 1e-6 ? Math.cos(ang) : dx / d, uy = d < 1e-6 ? Math.sin(ang) : dy / d;
        const push = (minDist - d) / 2;
        a.x -= ux * push; a.y -= uy * push; b.x += ux * push; b.y += uy * push;
      }
    }
    out.forEach((p, k) => {
      const o = pts[k]!, dx = p.x - o.x, dy = p.y - o.y, d = Math.hypot(dx, dy);
      if (d > maxShift) { p.x = o.x + (dx / d) * maxShift; p.y = o.y + (dy / d) * maxShift; }
    });
  }
  return out;
}
