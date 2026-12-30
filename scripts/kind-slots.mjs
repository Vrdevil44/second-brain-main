// kind-slots.mjs — the dynamic node-kind registry (design-system §2.6 / §3.4).
// Append-only ordered list of {kind, hex}. Seed slots carry the §2.6 hexes forever;
// slots >= 8 get a generated hex (golden-angle steps in OKLCH L .80 C .12), stored once.
// Pure and dependency-free. File format: {"v":1,"slots":[{"kind":"people","hex":"#43d5dc"},...]}
import { readFileSync, existsSync } from 'node:fs';

export const SEED_KINDS = ['people', 'projects', 'topics', 'places', 'skills', 'patterns', 'library', 'systems'];
export const SEED_HEXES = ['#43d5dc', '#f3ad66', '#bdb0ff', '#c2c564', '#eea0dc', '#78c6ff', '#7ad59c', '#8fa3b8'];

const GOLDEN = 137.5;
const MIN_HUE_GAP = 18;
const OK_L = 0.80;
const OK_C = 0.12;

export const normKind = (k) => String(k).trim().toLowerCase();

const norm360 = (h) => ((h % 360) + 360) % 360;
// Reserved status/alarm family in OKLCH hue (design §2.6/§3.4.4): the alarm colour
// #ff8f7a sits at ~27° OKLCH, so generated kinds stay out of h < 45° / h >= 335° —
// a generated pale coral (#ff9f93, ~28°) would be mistaken for an alert. Seeds are exempt.
const inRedFamily = (h) => h >= 335 || h < 45;
const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

function srgbEncode(c) {
  const v = Math.min(1, Math.max(0, c));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}
const srgbDecode = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

// OKLCH (L 0–1, C, hue degrees) → '#rrggbb' (out-of-gamut channels clamped).
export function oklchToHex(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.2914855480 * b, 3);
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return '#' + [r, g, bl].map((c) => Math.round(srgbEncode(c) * 255).toString(16).padStart(2, '0')).join('');
}

// '#rrggbb' → OKLCH hue in degrees, 0–360.
export function hueOf(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  const r = srgbDecode(((n >> 16) & 255) / 255), g = srgbDecode(((n >> 8) & 255) / 255), b = srgbDecode((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return norm360((Math.atan2(bb, a) * 180) / Math.PI);
}

const seedRegistry = () => SEED_KINDS.map((kind, i) => ({ kind, hex: SEED_HEXES[i] }));

// Ordered [{kind, hex}]; seeds when the file is absent. Reads {v,slots} or a bare array.
export function loadRegistry(path) {
  if (!existsSync(path)) return seedRegistry();
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const slots = Array.isArray(raw) ? raw : raw && raw.slots;
  if (!Array.isArray(slots)) throw new Error(`kind-slots: ${path} is not a registry`);
  return slots.map((s) => ({ kind: s.kind, hex: s.hex }));
}

// Next hex per §3.4.4: 137.5° steps from the last assigned hue until one is clear.
export function generateHex(registry) {
  const hues = registry.map((s) => hueOf(s.hex));
  const used = new Set(registry.map((s) => s.hex.toLowerCase()));
  let h = hues.length ? hues[hues.length - 1] : 0;
  for (let i = 0; i < 720; i++) {
    h = norm360(h + GOLDEN);
    if (inRedFamily(h) || hues.some((x) => hueGap(h, x) < MIN_HUE_GAP)) continue;
    const hex = oklchToHex(OK_L, OK_C, h);
    // Re-check the hue the stored hex actually decodes to (8-bit rounding / clamping).
    const back = hueOf(hex);
    if (inRedFamily(back) || hues.some((x) => hueGap(back, x) < MIN_HUE_GAP) || used.has(hex)) continue;
    return hex;
  }
  throw new Error('kind-slots: no free hue left (registry saturated)');
}

// New ordered list: existing slots untouched, missing kinds appended in the order given.
export function ensureKinds(registry, kinds) {
  const out = registry.map((s) => ({ ...s }));
  for (const raw of kinds) {
    const kind = normKind(raw);
    if (!kind || kind === 'core' || out.some((s) => s.kind === kind)) continue;
    out.push({ kind, hex: generateHex(out) });
  }
  return out;
}

export const serializeRegistry = (registry) => JSON.stringify({ v: 1, slots: registry.map(({ kind, hex }) => ({ kind, hex })) }, null, 2) + '\n';
