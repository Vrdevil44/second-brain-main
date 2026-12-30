// window-block.mjs — the outward-window block for live-state (tonight chain
// item 7). Pure builder: the box server feeds it the window flag, the
// window-pulls log rows and the open devhouse questions; the portal's
// outward node and its panel render exactly this, nothing invented.
// State law: off when the owner's window switch is off; active when a
// pull landed within the last day; otherwise idle — always with the why
// in plain words, because the owner asked to see the state AND the reason.
// Clip at a word boundary and mark the cut with an ellipsis; the old hard
// slice left open questions ending mid-word in the outward panel.
const clipWords = (s, n) => {
  const t = String(s);
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut) + '…';
};

export function buildWindowBlock({ enabled, pulls, questions, steps, now } = {}) {
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const pullRows = (Array.isArray(pulls) ? pulls : [])
    .filter((r) => r && typeof r === 'object')
    .slice()
    .sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0))
    .slice(0, 5)
    .map((r) => ({
      at: typeof r.ts === 'string' ? r.ts : null,
      source: String(r.domain || hostOf(r.url) || 'web').slice(0, 80),
      outcome: String(r.outcome || '').slice(0, 40),
    }));
  const openQs = (Array.isArray(questions) ? questions : [])
    .filter((q) => q && typeof q === 'object' && q.q && q.status !== 'answered')
    .slice(0, 5)
    .map((q) => ({
      text: clipWords(q.q, 120),
      status: String(q.status || 'queued').slice(0, 40),
      source: String(q.source || '').slice(0, 80),
    }));
  const questionsOpen = (Array.isArray(questions) ? questions : [])
    .filter((q) => q && typeof q === 'object' && q.q && q.status !== 'answered').length;

  const allSteps = (Array.isArray(steps) ? steps : [])
    .filter((r) => r && typeof r === 'object' && typeof r.step === 'string' && r.step && !Number.isNaN(Date.parse(r.ts)))
    .map((r) => ({
      at: r.ts,
      step: String(r.step).slice(0, 40),
      source: String(r.domain || '').slice(0, 80),
      detail: clipWords(String(r.detail ?? ''), 80),
    }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastAt = (name) => allSteps.reduce((m, r) => (r.step === name ? Date.parse(r.at) : m), null);
  const openAt = lastAt('open');
  const closeAt = lastAt('close');
  const inFlight = openAt !== null && (closeAt === null || openAt > closeAt) && nowMs - openAt <= 15 * 60 * 1000;

  let state;
  let why;
  if (!enabled) {
    state = 'off';
    why = 'The outward window switch is off (owner rule), so the brain is not pulling anything from the web.';
  } else if (inFlight) {
    state = 'active';
    why = 'A research pull is running now — its steps are listed below.';
  } else if (!pullRows.length) {
    state = 'idle';
    why = 'The window is open, but no research pull has run yet.';
  } else if (nowMs - Date.parse(pullRows[0].at || 0) <= 24 * 60 * 60 * 1000) {
    state = 'active';
    why = 'A research pull landed within the last day.';
  } else {
    state = 'idle';
    why = 'The window is open, but no research pull has landed in the last day.';
  }
  return {
    enabled: !!enabled,
    state,
    why,
    pulls: pullRows,
    steps: allSteps.slice(-8),
    questions_open: questionsOpen,
    questions: openQs,
  };
}

function hostOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try { return new URL(url).hostname; } catch { return ''; }
}
