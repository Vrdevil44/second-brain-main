/** True when the key press is going into a text field, so shortcuts must stay out of the way. */
export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true);
}

/**
 * Next / previous open question. PageDown, PageUp, ArrowDown and ArrowUp work even inside the answer box
 * (a single-line field does not use them). N or ] and P or [ work when not typing.
 * Ignored with modifier keys.
 */
export function stepDir(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target'>): 1 | -1 | 0 {
  if (e.ctrlKey || e.metaKey || e.altKey) return 0;
  const typing = isTyping(e.target);
  if (e.key === 'PageDown' || (typing && e.key === 'ArrowDown')) return 1;
  if (e.key === 'PageUp' || (typing && e.key === 'ArrowUp')) return -1;
  if (typing) return 0;
  const k = e.key.toLowerCase();
  return k === 'n' || k === ']' ? 1 : k === 'p' || k === '[' ? -1 : 0;
}

export function createKeys(onStep: (dir: 1 | -1) => void, onSearch: () => void = () => {}): () => void {
  const key = (e: KeyboardEvent) => {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) { e.preventDefault(); onSearch(); return; }
    const d = stepDir(e);
    if (!d) return;
    e.preventDefault(); onStep(d);
  };
  window.addEventListener('keydown', key);
  return () => window.removeEventListener('keydown', key);
}
