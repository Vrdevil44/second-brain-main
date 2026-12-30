// Pure parsers/builders for the portal's process-event stream and health snapshot. No IO, no imports.
// Every event is built from a real artefact (merge payload, registry row, git-recorded file add);
// labels are counts, stamps and filename words only, never file bodies.

export const EVENT_KINDS = ['merge', 'training', 'arrival', 'birth', 'pipeline', 'ask', 'council', 'promotion', 'demand', 'research'];

const SERVICE_WORDS = ['active', 'inactive', 'failed', 'activating', 'deactivating', 'unknown'];

function validDate(s) {
  if (typeof s !== 'string' || !s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms);
}

export function parseRunsTail(text) {
  if (typeof text !== 'string' || !text) return null;
  const rows = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|'));
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const cell = (row.split('|')[1] || '').trim();
    if (!cell || /^:?-+:?$/.test(cell) || cell.toLowerCase() === 'stamp') continue;
    const gate = /gate pass/i.test(row) ? 'pass' : /gate fail/i.test(row) ? 'fail' : /gate error/i.test(row) ? 'error' : null;
    const wired = gate === 'pass' && /wired/i.test(row) && !/not wired/i.test(row);
    let dateISO = null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(cell);
    if (m) {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      if (d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]) {
        dateISO = m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00.000Z';
      }
    }
    return { stamp: cell, dateISO, gate, wired };
  }
  return null;
}

export function parseMergeRevs(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const rec of text.split('\x1e')) {
    const [t, sha] = rec.trim().split('\x1f');
    if (t && sha && validDate(t.trim()) && sha.trim()) out.push({ t: t.trim(), sha: sha.trim() });
  }
  return out;
}

export function mergeEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const d = validDate(payload.at);
  if (!d) return null;
  const ids = payload.ids;
  const n = Array.isArray(ids) && ids.length ? ids.length : (payload.merged | 0);
  if (!(n > 0)) return null;
  // "N facts merged" is the phrase the acceptance test pins.
  const label = 'Consolidation: ' + n + ' fact' + (n === 1 ? '' : 's') + ' merged'
    + (payload.rejected > 0 ? ', ' + payload.rejected + ' rejected' : '')
    + (payload.duplicates > 0 ? ', ' + payload.duplicates + ' duplicates skipped' : '')
    + (payload.duplicates > 0 ? ' — order grew' : '');
  const fids = (Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string').slice(0, 24);
  return { t: d.toISOString(), kind: 'merge', label, fids };
}

export function trainingEvent(tail) {
  if (!tail || !tail.dateISO) return null;
  const label = 'GPU training ' + tail.stamp + (tail.gate
    ? ' — gate ' + tail.gate.toUpperCase() + (tail.gate === 'pass' ? (tail.wired ? ', wired live' : '') : ', incumbent kept')
    : '');
  return { t: tail.dateISO, kind: 'training', label, fids: [] };
}

// Answered asks from the backend log's `portal-ask` lines (the same lines
// kb-feed's parseAskLog counts for the Flow block). The owner's feed spec
// includes asks (data in AND out); until now they were counted but never
// streamed. Only status-200 asks become events; the log payload carries a
// citation count, never citation ids, so events honestly carry no fids.
export function parseAskEvents(text, cap = 5) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const line of text.split('\n')) {
    const i = line.indexOf('portal-ask ');
    if (i === -1) continue;
    let p = null;
    try { p = JSON.parse(line.slice(i + 'portal-ask '.length).trim()); } catch (e) { continue; }
    if (!p || typeof p !== 'object' || p.status !== 200) continue;
    const d = validDate(p.at);
    if (!d) continue;
    out.push({ t: d.toISOString(), citations: Number.isInteger(p.citation_count) && p.citation_count > 0 ? p.citation_count : 0 });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return cap > 0 ? out.slice(-cap) : out;
}

// The brain-core activity log (/root/brain/repo/.brain/activity.jsonl):
// the awake loop's own record. Its council and promotion lines are real
// brain events (verdicts recorded, nodes promoted on confidence) and are
// the feed's window into the brain's continuous life. Beat lines are
// heartbeat STATE, read separately by the server's readActivity, and are
// never streamed: a beat every cycle would flood the feed and crowd out
// the events that matter. Every other kind, torn lines, missing labels
// and bad timestamps are dropped, never repaired into invented events.
// Each kind is capped (newest kept) so one noisy writer cannot flood
// the stream.
const ACTIVITY_STREAM_KINDS = ['council', 'promotion'];

export function parseActivityLog(text, capPerKind = 6) {
  if (typeof text !== 'string' || !text) return [];
  const byKind = { council: [], promotion: [] };
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let p = null;
    try { p = JSON.parse(s); } catch (e) { continue; }
    if (!p || typeof p !== 'object' || !ACTIVITY_STREAM_KINDS.includes(p.kind)) continue;
    const d = validDate(p.t);
    if (!d) continue;
    const label = typeof p.label === 'string' ? p.label.trim() : '';
    if (!label) continue;
    const rawFids = p.fids ?? p.ids;
    const fids = (Array.isArray(rawFids) ? rawFids : []).filter((x) => typeof x === 'string').slice(0, 24);
    byKind[p.kind].push({ t: d.toISOString(), kind: p.kind, label: label.slice(0, 140), fids });
  }
  const out = [];
  for (const k of ACTIVITY_STREAM_KINDS) out.push(...byKind[k].slice(-capPerKind));
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return out;
}

// Core demands filed (demand-store rows). The label carries id and kind only,
// never statement text. Torn rows are dropped, never repaired.
const DEMAND_LIVE_STATUS = ['proposed', 'approved', 'in-work'];
export function demandEvents(rows, cap = 6) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.source !== 'core') continue;
    if (!DEMAND_LIVE_STATUS.includes(row.status)) continue;
    if (typeof row.id !== 'string' || !row.id) continue;
    const d = validDate(row.created_at);
    if (!d) continue;
    out.push({ t: d.toISOString(), kind: 'demand', label: 'Core demand filed: ' + (row.kind || 'research') + ' ' + row.id, fids: [] });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return cap > 0 ? out.slice(-cap) : [];
}

function hostOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try { return new URL(url).hostname; } catch { return ''; }
}

// Landed research pulls (window-pulls log rows, outcome 'pulled' only).
export function researchEvents(pulls, cap = 6) {
  if (!Array.isArray(pulls)) return [];
  const out = [];
  for (const row of pulls) {
    if (!row || typeof row !== 'object' || row.outcome !== 'pulled') continue;
    const d = validDate(row.ts);
    if (!d) continue;
    const source = row.domain || hostOf(row.url) || 'web';
    out.push({ t: d.toISOString(), kind: 'research', label: 'Research pull: ' + source + ' — pulled', fids: [] });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return cap > 0 ? out.slice(-cap) : [];
}

export function parseAddedLog(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.includes('\x1f')) {
      const [t, sha] = line.replace(/\x1e\s*$/, '').split('\x1f');
      cur = t && sha && validDate(t.trim()) ? { t: t.trim(), sha: sha.trim() } : null;
      if (cur && !cur.sha) cur = null;
    } else if (cur && line.trim()) {
      out.push({ t: cur.t, sha: cur.sha, path: line.trim() });
    }
  }
  return out;
}

export function titleWordsFromPath(p) {
  const base = String(p || '').split('/').pop().replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '');
  return base.replace(/-/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function factIdsFromPageBody(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  const seen = new Set();
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    const m = /^\[(F-\d{4,})\]/.exec(line);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 24) break;
  }
  return out;
}

export function pageIdFromFrontmatter(text) {
  if (typeof text !== 'string') return null;
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const idm = /^id:[ \t]*(.+?)[ \t]*$/m.exec(m[1]);
  return idm && idm[1] ? idm[1] : null;
}

function cleanEvent(e) {
  if (!e || typeof e !== 'object') return null;
  const d = validDate(e.t);
  if (!d || !EVENT_KINDS.includes(e.kind)) return null;
  const label = typeof e.label === 'string' ? e.label.slice(0, 140) : '';
  if (!label.trim()) return null;
  const fids = (Array.isArray(e.fids) ? e.fids : []).filter((x) => typeof x === 'string').slice(0, 24);
  return { t: d.toISOString(), kind: e.kind, label, fids };
}

export function buildEventStream(lists, cap = 12) {
  try {
    const L = lists && typeof lists === 'object' ? lists : {};
    const arr = (x) => (Array.isArray(x) ? x : []);
    const raw = [];
    for (const p of arr(L.merges)) raw.push(mergeEvent(p));
    raw.push(trainingEvent(L.training));
    for (const e of arr(L.arrivals)) {
      const w = e && titleWordsFromPath(e.path);
      if (w) raw.push({ t: e.t, kind: 'arrival', label: 'New in the inbox: ' + w, fids: [] });
    }
    for (const e of arr(L.births)) {
      const w = e && titleWordsFromPath(e.path);
      if (w) {
        const factIds = e && Array.isArray(e.factIds) ? e.factIds.filter((x) => typeof x === 'string').slice(0, 24) : [];
        const fids = factIds.length ? factIds : (e.pageId ? [e.pageId] : []);
        raw.push({ t: e.t, kind: 'birth', label: 'New page born: ' + w, fids });
      }
    }
    for (const e of arr(L.pipeline)) {
      if (!e || typeof e.path !== 'string') continue;
      const dm = /\d{4}-\d{2}-\d{2}/.exec(e.path.split('/').pop());
      const w = dm ? dm[0] : titleWordsFromPath(e.path);
      raw.push({ t: e.t, kind: 'pipeline', label: 'Reuse-gate shadow sweep — ' + w, fids: [] });
    }
    for (const e of arr(L.asks)) {
      if (!e || !validDate(e.t)) continue;
      const n = e.citations | 0;
      raw.push({ t: e.t, kind: 'ask', label: 'Ask answered' + (n > 0 ? ' · ' + n + ' citation' + (n === 1 ? '' : 's') : ''), fids: [] });
    }
    for (const e of arr(L.activityLog)) raw.push(e);
    for (const e of demandEvents(L.demands)) raw.push(e);
    for (const e of researchEvents(L.research)) raw.push(e);
    const events = raw.map(cleanEvent).filter(Boolean);
    const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    events.sort((a, b) => cmp(a.t, b.t) || cmp(a.kind, b.kind) || cmp(a.label, b.label));
    return cap > 0 ? events.slice(-cap) : [];
  } catch (e) {
    return [];
  }
}

export function parseWatchdogOk(tailText) {
  if (typeof tailText !== 'string') return false;
  const lines = tailText.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines[lines.length - 1].includes('watchdog ok');
}

export function parseGhRuns(text) {
  try {
    const a = JSON.parse(text);
    const r = Array.isArray(a) ? a[0] : null;
    if (!r || typeof r !== 'object') return null;
    return { workflow: r.workflowName || '', status: r.status, conclusion: r.conclusion, at: r.createdAt };
  } catch (e) {
    return null;
  }
}

export function parseSystemctl(text, names) {
  const lines = typeof text === 'string' ? text.split('\n').map((l) => l.trim()) : [];
  const out = {};
  (names || []).forEach((name, i) => {
    out[name] = SERVICE_WORDS.includes(lines[i]) ? lines[i] : null;
  });
  return out;
}

export function healthSig(health) {
  const h = health || null;
  return {
    services: h?.services ?? null,
    ci: h?.ci ? { status: h.ci.status, conclusion: h.ci.conclusion } : null,
    tailscale: h?.tailscale ? { ok: true } : null,
    training: h?.training ? { stamp: h.training.stamp, gate: h.training.gate, wired: h.training.wired } : null,
    learn: h?.learn ? {
      stub_nodes: h.learn.gaps?.stub_nodes?.count ?? null,
      missing_places: h.learn.gaps?.missing_places?.count ?? null,
      superseded_wired: h.learn.contradictions?.superseded_wired?.count ?? null,
      parked_questions: h.learn.contradictions?.parked_questions?.count ?? null,
      relationless_nodes: h.learn.weak?.relationless_nodes?.count ?? null,
    } : null,
  };
}
