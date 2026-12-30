/**
 * The write token for the backend (sent as a request header on writes). It lives in sessionStorage only, so it ends with the tab.
 * It is never in source, in the build, in the repo, in a URL, in an error message or in a log line.
 * If sessionStorage is not available it is kept in memory for the page and nowhere else.
 */
const KEY = 'lb.write-token';

export interface TokenStore { get(): string | null; set(token: string): boolean; clear(): void; has(): boolean }

function session(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

export function createTokenStore(store: Storage | null = session()): TokenStore {
  let memory: string | null = null;
  const read = (): string | null => { try { return store ? store.getItem(KEY) : memory; } catch { return memory; } };
  return {
    get() { const t = read(); return t && t.length > 0 ? t : null; },
    set(token: string) {
      const t = token.trim();
      if (t === '' || t.length > 512 || /[\r\n]/.test(t)) return false; // a header value: one line, sane size
      try { if (store) store.setItem(KEY, t); else memory = t; } catch { memory = t; }
      return true;
    },
    clear() { memory = null; try { store?.removeItem(KEY); } catch { /* nothing to clear */ } },
    has() { return this.get() !== null; },
  };
}
