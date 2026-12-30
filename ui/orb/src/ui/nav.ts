import type { QueueItem } from './summary';

/**
 * Next or previous open question, in queue order (oldest first), wrapping at the ends.
 * `current` is the node now open (or null). If it was just answered and has left the queue,
 * `lastIndex` is where it used to sit, so "next" lands on whatever moved into its place.
 */
export function step(queue: QueueItem[], current: number | null, dir: 1 | -1, lastIndex = -1): QueueItem | null {
  const n = queue.length;
  if (n === 0) return null;
  const at = current === null ? -1 : queue.findIndex((q) => q.factId === current);
  if (at >= 0) return queue[(at + dir + n) % n]!;
  if (current !== null && lastIndex >= 0) return dir === 1 ? queue[Math.min(lastIndex, n - 1)]! : queue[(Math.min(lastIndex, n) - 1 + n) % n]!;
  return dir === 1 ? queue[0]! : queue[n - 1]!;
}
