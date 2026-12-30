import type { Health } from '../data/types';
import type { Summary } from './summary';

const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/** Visible, enabled things inside `el` that Tab can reach, in order. */
export function focusables(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => {
    if ((n as HTMLButtonElement).disabled) return false;
    for (let p: HTMLElement | null = n; p && p !== el.parentElement; p = p.parentElement) {
      if (p.hidden || p.style.display === 'none' || p.style.visibility === 'hidden') return false;
    }
    return true;
  });
}

/** Keep Tab and Shift+Tab inside `el`. Returns true when it moved focus. */
export function trapTab(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>, el: HTMLElement): boolean {
  if (e.key !== 'Tab') return false;
  const list = focusables(el);
  if (list.length === 0) { e.preventDefault(); return true; }
  const first = list[0]!, last = list[list.length - 1]!, active = document.activeElement as HTMLElement | null;
  const inside = !!active && el.contains(active);
  if (e.shiftKey && (!inside || active === first)) { e.preventDefault(); last.focus(); return true; }
  if (!e.shiftKey && (!inside || active === last)) { e.preventDefault(); first.focus(); return true; }
  return false;
}

/**
 * Reduced motion as a class on the page: `lb-calm`. The orb reads the same media query for the heart, ripples and idle turn;
 * the class lets the page's own CSS (marker hover, panel slide) go still too. Layout never changes.
 */
export function watchCalm(root: HTMLElement, mq: MediaQueryList | null = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null) {
  const apply = () => { const on = !!mq?.matches; root.classList.toggle('lb-calm', on); root.dataset['calm'] = String(on); };
  apply(); mq?.addEventListener?.('change', apply);
  return { isCalm: () => !!mq?.matches, dispose() { mq?.removeEventListener?.('change', apply); } };
}

/** One quiet sentence for screen readers: the counts, what is showing, and where the data comes from. */
export function summaryText(counts: Summary, base: Summary, mode: 'live' | 'mock', health: Health | null): string {
  const parts = [`${counts.fresh} fresh`, `${counts.stale} stale`, `${counts.missing} missing`];
  if (base.alarm > 0) parts.push(`${counts.alarm} flagged`);
  const bits = [parts.join(', ')];
  if (counts.total !== base.total) bits.push(`Showing ${counts.total} of ${base.total}`);
  bits.push(mode === 'live' ? 'Live data' : 'Sample data');
  if (mode === 'live' && health && health.kind !== 'mock') {
    bits.push(health.kind === 'ok' ? ['Healthy', health.uptimeSeconds !== null ? `up ${Math.round(health.uptimeSeconds / 60) >= 90 ? `${Math.round(health.uptimeSeconds / 3600)}h` : `${Math.max(1, Math.round(health.uptimeSeconds / 60))}m`}` : null].filter(Boolean).join(', ') : health.kind === 'down' ? 'Backend not healthy' : 'No health report yet');
  }
  return `${bits.join('. ')}.`;
}
