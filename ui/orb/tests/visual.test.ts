// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CORTEX_PALETTE, HEAT, cortexAt, domainBlend, meshEdges, noise3, regionHeat, surfacePoints, worley } from '../src/scene/cortex';
import { PLACE, vec } from '../src/scene/math';
import { SyntheticSource } from '../src/data/SyntheticSource';
import { createShell, MODES, type ShellHandlers } from '../src/ui/shell';
import { createStrip } from '../src/ui/strip';
import { summarize } from '../src/ui/summary';

afterEach(() => { document.body.replaceChildren(); });

describe('cortex surface', () => {
  it('noise and worley are deterministic and stay in range', () => {
    expect(noise3(1.3, 2.1, 0.4)).toBe(noise3(1.3, 2.1, 0.4));
    for (let i = 0; i < 200; i++) { const n = noise3(i * 0.37, i * 0.11, i * 0.73); expect(n).toBeGreaterThanOrEqual(0); expect(n).toBeLessThanOrEqual(1); }
    const w = worley(2.2, 1.1, 0.3); expect(w.f1).toBeLessThanOrEqual(w.f2); expect(w).toEqual(worley(2.2, 1.1, 0.3));
  });
  it('is folded, not a smooth ball: the radius varies, with creased seams between regions', () => {
    const pts = surfacePoints(3000, 5), c = pts.map((p) => cortexAt(...p));
    const r = c.map((x) => x.r), mean = r.reduce((a, b) => a + b, 0) / r.length;
    const sd = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length);
    expect(Math.min(...r)).toBeGreaterThan(0.9); expect(Math.max(...r)).toBeLessThan(1.1); // still reads as a round orb
    expect(sd).toBeGreaterThan(0.01);                                                    // but visibly folded
    const seams = c.filter((x) => x.seam > 0.5).length / c.length;
    expect(seams).toBeGreaterThan(0.03); expect(seams).toBeLessThan(0.5);
    expect(new Set(c.map((x) => x.cell)).size).toBeGreaterThanOrEqual(5);               // several regions
    expect(new Set(c.map((x) => x.hue)).size).toBeGreaterThanOrEqual(4);               // in several colours
  });
  it('palette is teal, violet, pink, magenta and blue first (no geography colours)', () => {
    expect(CORTEX_PALETTE.length).toBeGreaterThanOrEqual(5);
    const [teal, violet, pink] = CORTEX_PALETTE as unknown as [number[], number[], number[]];
    expect(teal[1]).toBeGreaterThan(teal[0]!); expect(violet[2]).toBeGreaterThan(violet[1]!); expect(pink[0]).toBeGreaterThan(pink[1]!);
  });
  it('surface points sit on the unit sphere; mesh edges are short, unique and not a hairball', () => {
    const pts = surfacePoints(600); pts.forEach((p) => expect(Math.hypot(...p)).toBeCloseTo(1, 5));
    const e = meshEdges(pts, 3, 0.2), keys = new Set(e.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
    expect(keys.size).toBe(e.length); expect(e.length).toBeGreaterThan(500); expect(e.length).toBeLessThan(600 * 3);
  });
  it('domain blend sums to one and prefers the nearest domain', () => {
    const dirs = Object.values(PLACE).map(([x, y]) => vec(x, y));
    const w = domainBlend(dirs, ...dirs[2]!); expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6); expect(w.indexOf(Math.max(...w))).toBe(2);
  });
  it('Analyze heat: all fresh is the fresh colour; open items pull a region to their colour', () => {
    expect(regionHeat({ fresh: 5, stale: 0, missing: 0, alarm: 0 })).toEqual([...HEAT.fresh]);
    const stale = regionHeat({ fresh: 1, stale: 3, missing: 0, alarm: 0 }), missing = regionHeat({ fresh: 1, stale: 0, missing: 3, alarm: 0 }), alarm = regionHeat({ fresh: 1, stale: 0, missing: 0, alarm: 3 });
    expect(stale[0]).toBeGreaterThan(stale[2]!);   // amber leaning
    expect(missing[2]).toBeGreaterThan(missing[0]!); // blue leaning
    expect(alarm[0]).toBeGreaterThan(alarm[1]!);   // red leaning
    expect(regionHeat({ fresh: 0, stale: 0, missing: 0, alarm: 0 })).toEqual([...HEAT.fresh]);
  });
});

describe('shell: the composition around the orb', () => {
  const mount = async () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const src = new SyntheticSource(); const st = await src.loadState();
    const calls: string[] = [];
    const h: ShellHandlers = {
      onQueue: () => calls.push('queue'), onChanges: () => calls.push('changes'), onMode: (m) => calls.push(`mode:${m}`),
      onDomain: (n) => calls.push(`domain:${n}`), onSync: () => calls.push('sync'),
      onDump: async (t) => { calls.push(`dump:${t}`); return 'Saved: X'; }, onAsk: async (t) => { calls.push(`ask:${t}`); return '2 found'; },
    };
    const shell = createShell(root, h);
    shell.setDomains(st, new Set()); shell.setFocusIdle(true, summarize(st));
    return { root, shell, st, calls, q: <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)! };
  };
  it('has a left icon sidebar, a top bar with title, Dump and Sync, the domains panel, the Focus card, the Ask box and the mode bar', async () => {
    const t = await mount();
    expect(t.q('nav.lb-side').querySelectorAll('button').length).toBeGreaterThanOrEqual(4);
    expect(t.q('.lb-top h1').textContent).toBe('Second Brain');
    expect(t.q('.lb-top [aria-label="Dump a note"]').textContent).toContain('Dump');
    expect(t.q('.lb-top [aria-label="Sync"]').textContent).toContain('Sync');
    expect(t.q('.lb-doms')).toBeTruthy(); expect(t.q('.lb-idle').textContent).toContain('Focus');
    expect(t.q('form.lb-ask input[data-ask]').getAttribute('placeholder')).toBe('Ask your brain');
    expect([...t.root.querySelectorAll('.lb-modes button')].map((b) => b.textContent)).toEqual(['Explore', 'Map', 'Connect', 'Analyze']);
    expect(MODES.map((m) => m.id)).toEqual(['explore', 'map', 'connect', 'analyze']);
  });
  it('the domains panel lists each domain with a colour dot and a count, then the relations legend', async () => {
    const t = await mount();
    const rows = [...t.root.querySelectorAll('.lb-doms li button')];
    expect(rows).toHaveLength(t.st.regions.length);
    expect(rows.map((r) => r.querySelector('.n')!.textContent)).toEqual(t.st.regions.map((r) => String(t.st.facts.filter((f) => f.region === r.name).length)));
    rows.forEach((r) => expect((r.querySelector('i.dot') as HTMLElement).style.background).toMatch(/rgb/));
    expect(t.root.querySelectorAll('.lb-doms .rel span').length).toBeGreaterThan(3);
    expect(t.q('.lb-doms .sh').textContent).toBe('Domains');
  });
  it('a domain click is reported, and a selected domain shows as pressed', async () => {
    const t = await mount();
    (t.root.querySelector('.lb-doms li button') as HTMLButtonElement).click(); expect(t.calls).toContain(`domain:${t.st.regions[0]!.name}`);
    t.shell.setDomains(t.st, new Set([t.st.regions[0]!.name]));
    expect((t.root.querySelector('.lb-doms li button') as HTMLElement).getAttribute('aria-pressed')).toBe('true');
  });
  it('the domains and relations sections fold, and the sidebar toggle hides the whole panel', async () => {
    const t = await mount();
    const [dT, rT] = [...t.root.querySelectorAll<HTMLButtonElement>('.lb-doms .sh')];
    dT!.click(); expect(t.q('.lb-doms ul').hidden).toBe(true); expect(dT!.getAttribute('aria-expanded')).toBe('false');
    rT!.click(); expect(t.q('.lb-doms .rel').hidden).toBe(true);
    (t.root.querySelector('nav [aria-label="Domains"]') as HTMLButtonElement).click();
    expect(t.q('.lb-doms').hidden).toBe(true);
  });
  it('mode buttons switch (one pressed at a time) and report the mode', async () => {
    const t = await mount();
    const b = (m: string) => t.q<HTMLButtonElement>(`.lb-modes [data-mode="${m}"]`);
    expect(b('explore').getAttribute('aria-pressed')).toBe('true');
    b('analyze').click(); expect(t.calls).toContain('mode:analyze');
    t.shell.setMode('analyze');
    expect(['explore', 'map', 'connect', 'analyze'].map((m) => b(m).getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true']);
  });
  it('Ask sends the text and shows the short answer; an empty box does nothing', async () => {
    const t = await mount(); const input = t.q<HTMLInputElement>('input[data-ask]'), form = t.q<HTMLFormElement>('form.lb-ask');
    form.dispatchEvent(new Event('submit', { cancelable: true })); await Promise.resolve();
    expect(t.calls.filter((c) => c.startsWith('ask'))).toHaveLength(0);
    input.value = 'vpn'; form.dispatchEvent(new Event('submit', { cancelable: true })); await new Promise((r) => setTimeout(r, 0));
    expect(t.calls).toContain('ask:vpn'); expect(t.q('.lb-msg').textContent).toBe('2 found');
    input.value = 'x'; input.dispatchEvent(new Event('input')); expect(t.q('.lb-msg').textContent).toBe('');
  });
  it('Dump switches the box to dump mode and sends the text as a dump', async () => {
    const t = await mount(); const input = t.q<HTMLInputElement>('input[data-ask]');
    (t.root.querySelector('[aria-label="Dump a note"]') as HTMLButtonElement).click();
    expect(t.q('form.lb-ask').dataset['mode']).toBe('dump'); expect(input.placeholder).toMatch(/^Dump a note/);
    input.value = 'Wifi is guest'; t.q('form.lb-ask').dispatchEvent(new Event('submit', { cancelable: true })); await new Promise((r) => setTimeout(r, 0));
    expect(t.calls).toContain('dump:Wifi is guest'); expect(t.q('form.lb-ask').dataset['mode']).toBe('ask'); expect(input.value).toBe('');
  });
  it('the idle Focus card shows the four states and gives way to the panel', async () => {
    const t = await mount();
    expect([...t.root.querySelectorAll('.lb-idle .st div')].map((d) => d.textContent)).toEqual(['8Fresh', '7Stale', '3Missing', '1Flagged']);
    t.shell.setFocusIdle(false); expect(t.q('.lb-idle').hidden).toBe(true);
  });
  it('sidebar queue and changes buttons report, and show pressed state', async () => {
    const t = await mount();
    t.q<HTMLButtonElement>('nav [aria-label="Open questions"]').click(); t.q<HTMLButtonElement>('nav [aria-label="Recent changes"]').click();
    expect(t.calls).toEqual(expect.arrayContaining(['queue', 'changes']));
    t.shell.setPressed({ queue: true, changes: false });
    expect(t.q('nav [aria-label="Open questions"]').getAttribute('aria-pressed')).toBe('true');
    t.q<HTMLButtonElement>('[aria-label="Sync"]').click(); expect(t.calls).toContain('sync');
  });
});

describe('top-right status strip inside the shell', () => {
  it('slim strip: search lives in the domains panel, queue, changes and search buttons are hidden, status reads Synced when live', async () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const host = document.createElement('div'); root.appendChild(host);
    const onQuery = vi.fn();
    const strip = createStrip(root, { onToken: () => true, onQueue() {}, onRetry() {}, onChanges() {}, onChip() {}, onQuery }, { searchHost: host, slim: true });
    expect(host.querySelector('input[data-search]')).toBeTruthy(); expect((host.firstElementChild as HTMLElement).style.display).toBe('flex');
    expect(root.querySelector('.lb-strip')!.classList.contains('lb-slim')).toBe(true);
    ['Open questions', 'Recent changes', 'Search'].forEach((l) => expect((root.querySelector(`.lb-strip [aria-label^="${l}"]`) as HTMLElement).dataset['slim']).toBe('hide'));
    expect(root.querySelector('.lb-sync')!.textContent).toBe('Sample');
    strip.setMode('live'); expect(root.querySelector('.lb-sync')!.textContent).toBe('Synced');
    const input = host.querySelector('input')!; input.value = 'vpn'; input.dispatchEvent(new Event('input')); expect(onQuery).toHaveBeenCalledWith('vpn');
    strip.setQuery('abc'); expect(strip.query()).toBe('abc');
    expect(root.querySelector('style')!.textContent).toContain('.lb-slim');
  });
});

describe('source: the rebuilt orb and its rules', () => {
  const read = (f: string) => readFileSync(f, 'utf8');
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  it('has no latitude or longitude, no grid, no map backdrop anywhere in src', () => {
    const bad = /\b(latitude|longitude|graticule|lat\/lon|lat-lon|meridian|parallels?)\b/i;
    for (const f of walk('src')) expect([f, bad.test(read(f))]).toEqual([f, false]);
    expect(read('src/scene/orb.ts')).not.toMatch(/GridHelper|PolarGrid|\bLAT\b|\bLON\b/);
  });
  it('the orb has the four modes and each one changes something visible', () => {
    const orb = read('src/scene/orb.ts');
    expect(orb).toContain("export type OrbMode = 'explore' | 'map' | 'connect' | 'analyze'");
    expect(orb).toMatch(/heat: m === 'analyze' \? 1 : 0/); // Analyze: staleness colours take over
    expect(orb).toMatch(/dom: m === 'map' \? 1 : 0/);      // Map: domain colours, names, spread
    expect(orb).toMatch(/arc: m === 'connect' \? 1 : 0/);  // Connect: relation arcs
    expect(orb).toContain('setMode(m: OrbMode)');
  });
  it('has the cortex pieces: folded body, node mesh, edges, star-heart with ripples, dust, atmosphere', () => {
    const orb = read('src/scene/orb.ts');
    ['cortexAt', 'surfacePoints', 'meshEdges', 'LineSegments', 'RingGeometry', 'ATMO_FS', 'seam', 'crease'].forEach((w) => expect(orb).toContain(w));
    expect(orb).toMatch(/SphereGeometry\(1, [23]\d\d,/); // dense enough to show folds
  });
  it('node names show only on hover, focus or selection', () => {
    const orb = read('src/scene/orb.ts');
    expect(orb).toContain('hoverFact'); expect(orb).toContain('selId'); expect(orb).toContain("className = 'lb-tag'");
    expect(orb).not.toMatch(/\.textContent = f\.key.*forEach/);
  });
});
