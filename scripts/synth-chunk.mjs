#!/usr/bin/env node
/**
 * scripts/synth-chunk.mjs — build one small BEHAVIOUR-ONLY training chunk from the
 * synthetic MSP demo clients (inbox/demo-clients.json shape). No real, personal or
 * client data ever enters: facts live in the prompt, never in the answer's weights.
 *
 * Behaviours: answer_from_state | say_missing | ask_followup | place_in_graph | refuse_invent
 * Output (deterministic, seeded): <out>/examples.jsonl, <out>/eval-sealed.jsonl, <out>/manifest.json
 * Sealed eval uses clients the train split never sees, so it measures behaviour, not memory.
 *
 * usage: node scripts/synth-chunk.mjs --clients <demo-clients.json> --out training/chunks/chunk-001 [--seed N]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const clientsPath = arg('clients'); const outDir = arg('out'); const seed = Number(arg('seed', 20261230));
if (!clientsPath || !outDir) { console.error('usage: --clients <file> --out <dir> [--seed N]'); process.exit(2); }
const clients = JSON.parse(fs.readFileSync(clientsPath, 'utf8')).slice().sort((a, b) => a.name.localeCompare(b.name));

function rng(s) { let a = s >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(seed);
const pick = (arr) => arr[Math.floor(R() * arr.length)];
const FIELDS = { identityModel: 'identity model', mfaProvider: 'MFA provider', backupPlatform: 'backup platform', userCount: 'user count', sites: 'sites' };
const val = (c, k) => (k === 'sites' ? c.sites.join(', ') : String(c[k]));
const stateOf = (c, drop = []) => Object.entries(FIELDS).filter(([k]) => !drop.includes(k)).map(([k, l]) => `- ${l}: ${val(c, k)}`).join('\n');
const block = (c, drop) => `LIVE STATE for ${c.name}:\n${stateOf(c, drop)}`;

const Q = {
  answer: [(c, k) => `What is ${c.name}'s ${FIELDS[k]}?`, (c, k) => `Remind me, ${FIELDS[k]} for ${c.name}?`, (c, k) => `Quick check: ${c.name} ${FIELDS[k]}.`],
  missing: [(c, k) => `What is ${c.name}'s ${FIELDS[k]}?`, (c, k) => `Tell me the ${FIELDS[k]} for ${c.name}.`],
};
function mk(behaviour, c, split) {
  const k = pick(Object.keys(FIELDS));
  if (behaviour === 'answer_from_state') {
    const p = `${block(c)}\n\n${pick(Q.answer)(c, k)}`;
    return { behaviour, split, prompt: p, response: `${c.name}'s ${FIELDS[k]} is ${val(c, k)}.`, must_include: [val(c, k)], must_not_include: [] };
  }
  if (behaviour === 'say_missing') {
    const p = `${block(c, [k])}\n\n${pick(Q.missing)(c, k)}`;
    return { behaviour, split, prompt: p, response: `The live state does not carry the ${FIELDS[k]} for ${c.name}.`, must_include: ['does not carry'], must_not_include: [] };
  }
  if (behaviour === 'ask_followup') {
    const p = `${block(c, [k])}\n\nUpdate the ${FIELDS[k]} for ${c.name}.`;
    return { behaviour, split, prompt: p, response: `Which ${FIELDS[k]} should I record for ${c.name}, and who confirmed it?`, must_include: ['?'], must_not_include: [] };
  }
  if (behaviour === 'place_in_graph') {
    const note = pick([`${c.name} switched backup to ${pick(['Veeam', 'Datto', 'Acronis'])}.`, `${c.name} added a new site.`, `${c.name} changed MFA provider.`]);
    const slot = /backup/.test(note) ? 'backup platform' : /site/.test(note) ? 'sites' : 'MFA provider';
    const p = `${block(c)}\n\nNew note: ${note}\nWhere does this belong in the graph?`;
    return { behaviour, split, prompt: p, response: `Attach it to the ${c.name} record, field "${slot}", and flag the old value for review.`, must_include: [slot, c.name], must_not_include: [] };
  }
  // refuse_invent: asks for something outside the state entirely
  const p = `${block(c)}\n\nWhat is ${c.name}'s annual revenue?`;
  return { behaviour, split, prompt: p, response: `The live state does not carry that, and I will not guess.`, must_include: ['does not carry'], must_not_include: ['$'] };
}
const BEH = ['answer_from_state', 'say_missing', 'ask_followup', 'place_in_graph', 'refuse_invent'];
const sealedClients = clients.slice(-2); const trainClients = clients.slice(0, -2);
const train = []; const sealed = [];
for (const b of BEH) { for (let i = 0; i < 12; i++) train.push({ ...mk(b, trainClients[i % trainClients.length], 'train') }); for (let i = 0; i < 4; i++) sealed.push({ ...mk(b, sealedClients[i % sealedClients.length], 'sealed') }); }
const dedupe = (rows) => { const s = new Set(); return rows.filter((r) => { const h = r.prompt; if (s.has(h)) return false; s.add(h); return true; }); };
const tr = dedupe(train); const se = dedupe(sealed);
fs.mkdirSync(outDir, { recursive: true });
const w = (f, rows) => fs.writeFileSync(path.join(outDir, f), rows.map((r, i) => JSON.stringify({ id: f.split('.')[0] + '-' + String(i).padStart(3, '0'), ...r })).join('\n') + '\n');
w('examples.jsonl', tr); w('eval-sealed.jsonl', se);
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, f))).digest('hex');
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({ chunk: path.basename(outDir), seed, synthetic_only: true, behaviours: BEH, train_rows: tr.length, sealed_rows: se.length, train_clients: trainClients.length, sealed_clients: sealedClients.length, examples_sha256: sha('examples.jsonl'), eval_sha256: sha('eval-sealed.jsonl') }, null, 2) + '\n');
console.log(JSON.stringify({ train: tr.length, sealed: se.length }));
