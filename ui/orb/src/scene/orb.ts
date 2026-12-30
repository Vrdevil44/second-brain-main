import * as THREE from 'three';
import type { BrainState, Fact } from '../data/types';
import { isTyping } from '../ui/keys';
import { placeTag, separate } from '../ui/layout';
import { BRAIN_AXES, HEAT, blurGrid, cortexAt, domainBlend, meshEdges, regionHeat, surfacePoints } from './cortex';
import { relations, type Rel } from '../ui/relations';
import { HUE, PLACE, calm, factPosition, seeded, vec, volumePoints, type V3 } from './math';

export type OrbMode = 'explore' | 'map' | 'connect' | 'analyze';
export interface Orb { dispose(): void; setState(state: BrainState): void; /** Pause the slow idle turn (for example while a panel is open). */ hold(on: boolean): void; /** Turn the orb so a fact faces the viewer. */ focus(factId: number): void; /** Softer star-heart (all clear). */ setQuiet(on: boolean): void; /** Dim every fact that is not in the set (null shows all). */ setFilter(ids: Set<number> | null): void; /** Explore (cortex), Map (domains spread and named), Connect (relations), Analyze (staleness heat). */ setMode(mode: OrbMode): void; mode(): OrbMode; /** Highlight the arcs of these relation kinds (null: none chosen). */ setRelations(kinds: ReadonlySet<string> | null): void }
export interface OrbOptions { onPick?: (fact: Fact) => void }

const Z0 = 3.2; // default camera distance: the brain fills about three quarters of the height
const ZMIN = Z0 / 2.2; // closest camera distance
const ZMAX = Z0 * 1.5; // farthest
const soft = { transparent: true, depthWrite: false, depthTest: false } as const;

// Points: base colour col, heat colour hc (Analyze), size. uHeat mixes to the heat colour; uSpread pushes points outward (Map).
const POINT_VS = `attribute vec4 col;attribute vec3 hc;attribute float size;uniform float s;uniform float uHeat;uniform float uSpread;varying vec4 c;
void main(){c=vec4(mix(col.rgb,hc,uHeat),col.a);vec3 p=position*(1.+uSpread*.16);vec4 m=modelViewMatrix*vec4(p,1.);
float d=smoothstep(-.9,.9,m.z-(viewMatrix*vec4(0.,0.,0.,1.)).z);
c.a*=mix(.22,1.15,d);gl_PointSize=size*s*mix(.55,1.3,d)*(4./-m.z);gl_Position=projectionMatrix*m;}`;
const POINT_FS = `varying vec4 c;void main(){float d=length(gl_PointCoord-.5)*2.;if(d>1.)discard;
gl_FragColor=vec4(c.rgb,c.a*(smoothstep(.45,.25,d)+(1.-d)*.35));}`;
// Thin mesh edges between nodes.
const LINE_VS = `attribute vec4 col;attribute vec3 hc;uniform float uHeat;uniform float uGain;varying vec4 c;
void main(){c=vec4(mix(col.rgb,hc,uHeat),col.a*uGain);vec4 m=modelViewMatrix*vec4(position,1.);
float d=smoothstep(-.9,.9,m.z-(viewMatrix*vec4(0.,0.,0.,1.)).z);c.a*=mix(.25,1.,d);gl_Position=projectionMatrix*m;}`;
const LINE_FS = 'varying vec4 c;void main(){gl_FragColor=c;}';
// Cortex body: dark glassy folds, a coloured tint per region, glowing seams and a soft rim.
const BODY_VS = `attribute vec3 hue;attribute vec3 dom;attribute vec3 heat;attribute float seam;attribute float crease;
uniform float uDom;uniform float uHeat;varying vec3 n;varying vec3 v;varying vec3 k;varying float sm;varying float cr;
void main(){vec3 b=mix(hue,dom,uDom);k=mix(b,heat,uHeat);sm=seam;cr=crease;
vec4 m=modelViewMatrix*vec4(position,1.);n=normalize(normalMatrix*normal);v=-m.xyz;gl_Position=projectionMatrix*m;}`;
const BODY_FS = `varying vec3 n;varying vec3 v;varying vec3 k;varying float sm;varying float cr;
void main(){vec3 N=normalize(n);vec3 V=normalize(v);float f=pow(1.-abs(dot(N,V)),2.2);
float l=max(dot(N,normalize(vec3(-.4,.5,.75))),0.);
vec3 c=k*(.05+.15*l)*(.5+.9*cr);c*=1.-.4*smoothstep(.1,.7,sm);
c+=k*.45*pow(sm,3.);
vec3 rim=mix(vec3(.36,.4,1.),k,.35);c+=rim*f*1.05;
gl_FragColor=vec4(c,.93);}`;
const ATMO_VS = 'varying vec3 n;varying vec3 v;void main(){vec4 m=modelViewMatrix*vec4(position,1.);n=normalize(normalMatrix*normal);v=-m.xyz;gl_Position=projectionMatrix*m;}';
const ATMO_FS = `varying vec3 n;varying vec3 v;void main(){float d=abs(dot(normalize(n),normalize(v)));
gl_FragColor=vec4(.42,.4,1.,pow(d,3.)*.85*(1.-smoothstep(.4,.62,d)));}`;

interface Dot { v: V3; c: [number, number, number, number]; s: number; h?: V3 }

function cloud(list: Dot[], mat: THREE.ShaderMaterial): THREE.Points {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((d) => d.v), 3));
  g.setAttribute('col', new THREE.Float32BufferAttribute(list.flatMap((d) => d.c), 4));
  g.setAttribute('hc', new THREE.Float32BufferAttribute(list.flatMap((d) => d.h ?? (d.c.slice(0, 3) as V3)), 3));
  g.setAttribute('size', new THREE.Float32BufferAttribute(list.map((d) => d.s), 1));
  return new THREE.Points(g, mat);
}

/** Orb view: a folded cortex with a node mesh over it, a star-heart at the centre, six fixed domains, fact dots. */
export function createOrb(root: HTMLElement, state: BrainState, opts: OrbOptions = {}): Orb {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setClearColor(0x010207, 1);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  const cv = renderer.domElement;
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab';
  cv.setAttribute('role', 'img');
  cv.setAttribute('aria-label', `Knowledge orb with ${state.facts.length} facts in ${state.regions.length} regions. Drag to turn, scroll to zoom.`);
  root.appendChild(cv);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
  camera.position.z = Z0;
  const orb = new THREE.Group();
  scene.add(orb);

  const dirs: V3[] = state.regions.map((r) => { const p = PLACE[r.id] ?? [0, 0]; return vec(p[0], p[1]); });
  const sdirs: V3[] = dirs.map((d) => [d[0], -d[1], d[2]]); // scene space: y is flipped
  const rgbOf = state.regions.map((r) => calm(HUE[r.id] ?? r.color));
  const mixDom = (x: number, y: number, z: number): V3 => {
    const w = domainBlend(sdirs, x, y, z), c: V3 = [0, 0, 0];
    w.forEach((wk, ri) => rgbOf[ri]!.forEach((n, j) => { c[j]! += n * wk; }));
    return c;
  };
  const sat = (c: V3, k = 1.25): V3 => { const m = (c[0] + c[1] + c[2]) / 3; return c.map((n) => Math.max(0, Math.min(1, m + (n - m) * k))) as V3; };

  // shared uniforms: heat (Analyze), dom (Map), conn (Connect) ease towards their goals
  const U = { heat: { value: 0 }, dom: { value: 0 }, spread: { value: 0 }, gain: { value: 1 }, arc: { value: 0 } };
  const ease = { heat: 0, dom: 0, spread: 0, gain: 1, arc: 0 };
  let mode: OrbMode = 'explore';

  // body: a sphere folded by the cortex field; colour, seam and crease are baked per vertex
  const GW0 = 320, GH0 = 220;
  const sg = new THREE.SphereGeometry(1, GW0, GH0);
  const pos = sg.attributes.position as THREE.BufferAttribute;
  const hue: number[] = [], dom: number[] = [], seamA: number[] = [], creaseA: number[] = [];
  const vdir: V3[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const c = cortexAt(x, y, z);
    pos.setXYZ(i, x * c.r, y * c.r, z * c.r);
    const d = mixDom(x, y, z), cell = sat(c.hue, 1.1);
    hue.push(...(cell.map((n, j) => n * 0.62 + d[j]! * 0.38) as V3));
    dom.push(...sat(d, 1.5));
    seamA.push(c.seam); creaseA.push(c.crease);
    vdir.push([x, y, z]);
  }
  // colours and seams melt into each other a little (no hard cell edges, no stair-steps along a seam)
  const hueS = blurGrid(hue, GW0, GH0, 3, 2), domS = blurGrid(dom, GW0, GH0, 3, 2), seamS = blurGrid(seamA, GW0, GH0, 1, 1);
  sg.computeVertexNormals();
  const heatAttr = new THREE.Float32BufferAttribute(new Float32Array(pos.count * 3), 3);
  sg.setAttribute('hue', new THREE.Float32BufferAttribute(hueS, 3));
  sg.setAttribute('dom', new THREE.Float32BufferAttribute(domS, 3));
  sg.setAttribute('heat', heatAttr);
  sg.setAttribute('seam', new THREE.Float32BufferAttribute(seamS, 1));
  sg.setAttribute('crease', new THREE.Float32BufferAttribute(creaseA, 1));
  const bodyMat = new THREE.ShaderMaterial({ vertexShader: BODY_VS, fragmentShader: BODY_FS, uniforms: { uDom: U.dom, uHeat: U.heat }, ...soft });
  const body = new THREE.Mesh(sg, bodyMat);
  body.renderOrder = -2;
  orb.add(body);

  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(1.17, 64, 64),
    new THREE.ShaderMaterial({ vertexShader: ATMO_VS, fragmentShader: ATMO_FS, side: THREE.BackSide, blending: THREE.AdditiveBlending, ...soft }),
  );
  atmo.renderOrder = -3;
  scene.add(atmo);

  const ptMat = new THREE.ShaderMaterial({ uniforms: { s: { value: dpr }, uHeat: U.heat, uSpread: { value: 0 } }, vertexShader: POINT_VS, fragmentShader: POINT_FS, blending: THREE.AdditiveBlending, ...soft });
  const factMat = new THREE.ShaderMaterial({ uniforms: { s: { value: dpr }, uHeat: U.heat, uSpread: U.spread }, vertexShader: POINT_VS, fragmentShader: POINT_FS, blending: THREE.AdditiveBlending, ...soft });
  const meshMat = new THREE.ShaderMaterial({ uniforms: { s: { value: dpr }, uHeat: U.heat, uSpread: { value: 0 } }, vertexShader: POINT_VS, fragmentShader: POINT_FS, blending: THREE.AdditiveBlending, ...soft });
  const lineMat = new THREE.ShaderMaterial({ uniforms: { uHeat: U.heat, uGain: U.gain }, vertexShader: LINE_VS, fragmentShader: LINE_FS, blending: THREE.AdditiveBlending, ...soft });
  const arcMat = new THREE.ShaderMaterial({ uniforms: { uHeat: { value: 0 }, uGain: U.arc }, vertexShader: LINE_VS, fragmentShader: LINE_FS, blending: THREE.AdditiveBlending, ...soft });
  const centre = (i: number): V3 => { const d = dirs[i]!; return [d[0] * 0.84, -d[1] * 0.84, d[2] * 0.84]; };

  // node mesh over the surface: many small coloured nodes, thin edges between near neighbours
  const rndS = seeded(9);
  const surf = surfacePoints(2200).map((p) => { const c = cortexAt(...p); return { p, c, r: c.r + 0.004, d: mixDom(...p) }; }).filter((o) => rndS() < 0.18 + 0.82 * Math.max(0, 1 - o.c.seam * 1.7)); // dense inside a region, sparse at its seam
  const nodeCol = (o: (typeof surf)[number], a: number): [number, number, number, number] => {
    const k = sat(o.c.hue.map((n, j) => n * 0.6 + o.d[j]! * 0.4) as V3, 1.2);
    return [k[0], k[1], k[2], a];
  };
  const spos = surf.map((o) => o.p.map((n) => n * o.r) as V3);
  const edgePairs = meshEdges(spos, 3, 0.15);
  const lg = new THREE.BufferGeometry();
  const lp: number[] = [], lc: number[] = [];
  edgePairs.forEach(([a, b]) => {
    [a, b].forEach((i) => { lp.push(...spos[i]!); lc.push(...nodeCol(surf[i]!, 0.2 + 0.22 * (1 - surf[i]!.c.seam))); });
  });
  lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
  lg.setAttribute('col', new THREE.Float32BufferAttribute(lc, 4));
  const lhc = lc.slice(); // heat colour of a mesh edge: set with the state
  lg.setAttribute('hc', new THREE.Float32BufferAttribute(lhc.filter((_, i) => i % 4 !== 3), 3));
  const meshLines = new THREE.LineSegments(lg, lineMat); meshLines.renderOrder = -1; orb.add(meshLines);
  const meshDots = cloud(surf.map((o, i) => { const c = nodeCol(o, 0.55 + 0.4 * (i % 5 === 0 ? 1 : 0.4)); return { v: spos[i]!, c, s: i % 11 === 0 ? 10 : 4.5 }; }), meshMat);
  meshDots.renderOrder = -1; orb.add(meshDots);
  // domain centres: a soft glow where each domain sits
  orb.add(cloud(state.regions.map((_, i) => ({ v: centre(i), c: [...rgbOf[i]!, 0.1] as Dot['c'], s: 210 })), ptMat));

  // fact dots. Fresh: plain. Stale: dim dot + amber ring + age (a button). Missing: "?" badge (a button).
  const STYLE = `.lb-mark{position:absolute;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;pointer-events:auto;background:none;border:0;padding:0;color:#ffb85a;font:600 11px system-ui,sans-serif;cursor:pointer;will-change:transform}
.lb-mark i{position:absolute;inset:0;box-sizing:border-box;border-radius:50%;border:1.5px solid rgba(255,184,90,.75);box-shadow:0 0 8px rgba(255,184,90,.35)}
.lb-mark b{position:absolute;left:23px;top:21px;font-weight:600;white-space:nowrap;text-shadow:0 0 4px #000;display:none}
.lb-mark:hover b,.lb-mark:focus-visible b,.lb-mark[data-sel=true] b,.lb-mark[data-state=alarm] b{display:block}
.lb-mark[data-state=alarm]{color:#ff8a8a}.lb-mark[data-state=alarm] i{border-color:rgba(255,110,110,.85);box-shadow:0 0 8px rgba(255,90,90,.4)}
.lb-mark[data-state=missing]{width:18px;height:18px;margin:-9px 0 0 -9px;color:#bcd2ff}
.lb-mark[data-state=missing] i{border:1px solid #8fb0ff;background:rgba(14,22,48,.92);box-shadow:none;font:600 12px/16px system-ui,sans-serif;font-style:normal;text-align:center}
.lb-mark:hover i{background-color:rgba(255,184,90,.14)}.lb-calm .lb-mark,.lb-calm .lb-mark i{transition:none;animation:none}
.lb-mark:focus-visible{outline:none}.lb-mark:focus-visible i{outline:2px solid #7fb0ff;outline-offset:2px}
.lb-tag{position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;font:12px system-ui,sans-serif;color:#dfe6ff;background:rgba(6,8,18,.78);border:1px solid rgba(150,160,255,.25);border-radius:8px;padding:3px 8px;will-change:transform}
.lb-dom{position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;font:600 12px system-ui,sans-serif;letter-spacing:.04em;text-shadow:0 0 6px #000,0 0 2px #000;will-change:transform}`;
  const style = document.createElement('style'); style.textContent = STYLE; root.appendChild(style);
  const layer = document.createElement('div');
  layer.style.cssText = 'position:absolute;inset:0;z-index:1;pointer-events:none;overflow:hidden';
  root.appendChild(layer);
  const tag = document.createElement('div'); tag.className = 'lb-tag'; tag.hidden = true;
  const doms = state.regions.map((r, i) => { const e = document.createElement('div'); e.className = 'lb-dom'; e.textContent = r.name; e.hidden = true; e.style.color = `rgb(${rgbOf[i]!.map((n) => Math.round(Math.min(1, n * 1.15) * 255)).join(',')})`; return e; });
  const tagLayer = document.createElement('div'); tagLayer.style.cssText = 'position:absolute;inset:0;z-index:1;pointer-events:none;overflow:hidden';
  tagLayer.append(tag, ...doms); root.appendChild(tagLayer);
  const positions = new Map<number, V3>();
  let filter: Set<number> | null = null, shown = state;
  let hold = false, hover = 0; // hold: panel open. hover: pointer on a marker. Both pause the idle turn.
  let selId: number | null = null, hoverFact: Fact | null = null;
  const factGroup = new THREE.Group(); orb.add(factGroup);
  let arcs: THREE.LineSegments | null = null;
  let relSel: ReadonlySet<string> | null = null, rels: Rel[] = [];
  let markers: { el: HTMLButtonElement; p: THREE.Vector3; id: number }[] = [];
  let pickable: { f: Fact; p: THREE.Vector3 }[] = [];
  const STATE_RGB: Record<string, V3> = { fresh: [...HEAT.fresh], stale: [...HEAT.stale], missing: [...HEAT.missing], alarm: [...HEAT.alarm] };

  const setHeat = (st: BrainState) => {
    const per = st.regions.map((r) => {
      const c = { fresh: 0, stale: 0, missing: 0, alarm: 0 };
      st.facts.filter((f) => f.region === r.name).forEach((f) => { c[f.state === 'alarm' ? 'alarm' : f.state === 'stale' ? 'stale' : f.state === 'missing' ? 'missing' : 'fresh']++; });
      return regionHeat(c);
    });
    const arr = heatAttr.array as Float32Array;
    vdir.forEach((d, i) => {
      const w = domainBlend(sdirs, d[0], d[1], d[2], 14), c: V3 = [0, 0, 0];
      w.forEach((wk, ri) => per[ri]?.forEach((n, j) => { c[j]! += n * wk; }));
      arr[i * 3] = c[0]; arr[i * 3 + 1] = c[1]; arr[i * 3 + 2] = c[2];
    });
    heatAttr.needsUpdate = true;
    const heatOf = (p: V3): V3 => { const w = domainBlend(sdirs, p[0], p[1], p[2], 14), c: V3 = [0, 0, 0]; w.forEach((wk, ri) => per[ri]?.forEach((n, j) => { c[j]! += n * wk; })); return c; };
    const hcL = lg.attributes['hc'] as THREE.BufferAttribute, hcArr = hcL.array as Float32Array;
    for (let i = 0; i < lp.length / 3; i++) { const c = heatOf([lp[i * 3]!, lp[i * 3 + 1]!, lp[i * 3 + 2]!]); hcArr[i * 3] = c[0]; hcArr[i * 3 + 1] = c[1]; hcArr[i * 3 + 2] = c[2]; }
    hcL.needsUpdate = true;
    const hcD = meshDots.geometry.attributes['hc'] as THREE.BufferAttribute, hdArr = hcD.array as Float32Array;
    spos.forEach((p, i) => { const c = heatOf(p); hdArr[i * 3] = c[0]; hdArr[i * 3 + 1] = c[1]; hdArr[i * 3 + 2] = c[2]; });
    hcD.needsUpdate = true;
  };

  const buildFacts = (st: BrainState) => {
    shown = st;
    factGroup.children.slice().forEach((o) => { (o as THREE.Points).geometry.dispose(); factGroup.remove(o); });
    layer.replaceChildren(); markers = []; pickable = []; hover = 0; positions.clear();
    const dots: Dot[] = [];
    const byNode = new Map<string, V3>();
    for (const f of st.facts) {
      const ri = Math.max(0, st.regions.findIndex((r) => r.name === f.region));
      const place = PLACE[st.regions[ri]?.id ?? ''] ?? [0, 0];
      const c: V3 = f.state === 'alarm' ? [1, 0.31, 0.31] : sat(rgbOf[ri]!, 1.3);
      const pos = factPosition(f.id, place);
      positions.set(f.id, pos);
      if (!byNode.has(f.nodeId)) byNode.set(f.nodeId, pos);
      const out = filter !== null && !filter.has(f.id); // filtered out: a faint dot, no marker
      dots.push({ v: pos, c: [...c, out ? 0.1 : f.state === 'stale' ? 0.5 : f.state === 'missing' ? 0.75 : 1] as Dot['c'], s: out ? 12 : f.state === 'alarm' ? 28 : 22, h: STATE_RGB[f.state] ?? STATE_RGB['fresh']! });
      if (!out) pickable.push({ f, p: new THREE.Vector3(...pos) });
      if (out || (f.state !== 'stale' && f.state !== 'missing' && f.state !== 'alarm')) continue;
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'lb-mark'; el.dataset['state'] = f.state; el.dataset['fact'] = String(f.id); el.title = f.key;
      el.setAttribute('aria-label', f.state === 'alarm' ? `${f.key}: flagged, ${f.daysSinceVerified} days old. Open question` : f.state === 'stale' ? `${f.key}: stale, ${f.daysSinceVerified} days old. Open question` : `${f.key}: information missing. Open question`);
      const i = document.createElement('i'); const b = document.createElement('b');
      if (f.state === 'missing') i.textContent = '?'; else b.textContent = `${f.daysSinceVerified}d`; // age shows on hover, focus or selection, and always on a flagged node
      el.append(i); if (f.state !== 'missing') el.append(b);
      el.addEventListener('click', () => opts.onPick?.(f));
      el.addEventListener('pointerenter', () => { hover++; });
      el.addEventListener('pointerleave', () => { hover = Math.max(0, hover - 1); });
      layer.appendChild(el);
      markers.push({ el, p: new THREE.Vector3(...pos), id: f.id });
    }
    factGroup.add(cloud(dots, factMat));
    // relations: arcs lifted off the surface between the facts of related nodes (shown in Connect)
    if (arcs) { arcs.geometry.dispose(); orb.remove(arcs); arcs = null; }
    const ap: number[] = [], ac: number[] = [];
    rels = relations(st.edges, new Set(st.facts.map((f) => f.nodeId)));
    for (const r of rels) {
      const on = !relSel || relSel.has(r.kind), a = relSel ? (on ? 1 : 0.07) : 0.6;
      for (const [na, nb] of r.links) {
        const pa = byNode.get(na), pb = byNode.get(nb); if (!pa || !pb) continue;
        const A = new THREE.Vector3(...pa), B = new THREE.Vector3(...pb);
        const M = A.clone().add(B).multiplyScalar(0.5); M.setLength(Math.min(1.5, 1.04 + A.distanceTo(B) * 0.32));
        const pts = new THREE.QuadraticBezierCurve3(A, M, B).getPoints(20);
        const k = [Math.min(1, r.color[0] + 0.25), Math.min(1, r.color[1] + 0.25), Math.min(1, r.color[2] + 0.25), a];
        for (let i = 0; i < pts.length - 1; i++) { ap.push(pts[i]!.x, pts[i]!.y, pts[i]!.z, pts[i + 1]!.x, pts[i + 1]!.y, pts[i + 1]!.z); ac.push(...k, ...k); }
      }
    }
    if (ap.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(ap, 3));
      g.setAttribute('col', new THREE.Float32BufferAttribute(ac, 4));
      g.setAttribute('hc', new THREE.Float32BufferAttribute(ac.filter((_, i) => i % 4 !== 3), 3));
      arcs = new THREE.LineSegments(g, arcMat); arcs.renderOrder = 2; orb.add(arcs);
    }
    setHeat(st);
  };
  buildFacts(state);

  // depth: faint points fill the volume, so the back and the middle are not empty
  orb.add(cloud(volumePoints(dirs, 380).map((p) => ({ v: p.v, c: [...rgbOf[p.region]!, 0.42] as Dot['c'], s: 3 + (p.region % 3) * 1.5 })), ptMat));

  // core: faint curved lines from the heart to each region (never straight spokes)
  state.regions.forEach((_, i) => {
    const c = centre(i);
    const cv3 = new THREE.Vector3(...c);
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(),
      cv3.clone().multiplyScalar(0.5).add(new THREE.Vector3(-c[1], c[0], i % 2 ? 0.45 : -0.3)),
      cv3,
    );
    const g = new THREE.BufferGeometry().setFromPoints(curve.getPoints(40));
    const m = new THREE.LineBasicMaterial({ color: new THREE.Color(...rgbOf[i]!), opacity: 0.3, blending: THREE.AdditiveBlending, ...soft });
    orb.add(new THREE.Line(g, m));
  });

  // star-heart: a small bright star with two slow ripples that sit in 3D (rings tilted inside the orb), drawn over everything
  const tex = (paint: (x: CanvasRenderingContext2D) => void) => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    paint(c.getContext('2d')!); return new THREE.CanvasTexture(c);
  };
  const sprite = (map: THREE.Texture) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, blending: THREE.AdditiveBlending, ...soft }));
    s.renderOrder = 3; scene.add(s); return s;
  };
  const heart = sprite(tex((x) => {
    const r = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0.3, 'rgba(255,175,95,.85)'); r.addColorStop(0, 'rgba(255,235,190,1)'); r.addColorStop(1, 'rgba(255,130,60,0)');
    x.fillStyle = r; x.fillRect(0, 0, 128, 128);
    x.fillStyle = '#ffe2b8'; x.beginPath();
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 - Math.PI / 2, d = i % 2 ? 7 : (i % 4 ? 17 : 30); x.lineTo(64 + Math.cos(a) * d, 64 + Math.sin(a) * d); }
    x.fill();
  }));
  const ripples = [0, 1, 2].map((i) => {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.985, 1, 96), new THREE.MeshBasicMaterial({ color: 0xffc896, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, ...soft }));
    m.rotation.set(1.15 + i * 0.55, i * 0.9, i * 0.4); m.renderOrder = 3; orb.add(m); return m;
  });
  const dispose3 = [heart, ...ripples];

  // faint orbits with a few small bodies, and a little dust behind everything
  const orbitG = new THREE.Group(); scene.add(orbitG);
  const orbits = [[1.5, 1.2, 0.5, 0.35], [1.62, 1.3, -0.9, 0.15]].map(([a, b, rx, rz], i) => {
    const g = new THREE.Group(); g.rotation.set(rx!, 0, rz!);
    const pts = new THREE.EllipseCurve(0, 0, a!, b!).getPoints(160).map((p) => new THREE.Vector3(p.x, p.y, 0));
    g.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x8f9dff, opacity: 0.07, ...soft })));
    const sat3 = cloud([{ v: [a!, 0, 0], c: [...(i ? [0.75, 0.6, 1] : [0.4, 0.95, 0.9]), 1] as Dot['c'], s: 15 }], ptMat); g.add(sat3);
    orbitG.add(g); return { g, a: a!, b: b!, ph: i * 2.1, sat: sat3 };
  });
  const rndD = seeded(77);
  scene.add(cloud(Array.from({ length: 420 }, () => { const z = 2 * rndD() - 1, q = rndD() * 6.283, h = Math.sqrt(1 - z * z), r = 6 + rndD() * 8; return { v: [Math.cos(q) * h * r, Math.sin(q) * h * r, z * r - 4] as V3, c: [0.6, 0.65, 1, 0.1 + rndD() * 0.35] as Dot['c'], s: 2 + rndD() * 3 }; }), ptMat));

  // view state
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  let quiet = false, goal: [number, number] | null = null, fit = 1, yaw = 0, pitch = 0.62, vy = 0, vp = 0, zoomGoal = Z0, zview = Z0, t = 0, last: number | null = null, raf = 0;
  let drag: { x: number; y: number; sx: number; sy: number } | null = null, mouse: { x: number; y: number } | null = null;
  const clampPitch = (p: number) => Math.max(-1.2, Math.min(1.2, p));
  // a chosen relation lights its arcs in any mode
  const goals = (m: OrbMode) => ({ heat: m === 'analyze' ? 1 : 0, dom: m === 'map' ? 1 : 0, spread: m === 'map' ? 1 : 0, gain: m === 'connect' ? 2.6 : relSel ? 1.5 : m === 'map' ? 0.55 : m === 'analyze' ? 0.8 : 1, arc: m === 'connect' || relSel ? 1 : 0 });

  const resize = () => {
    const w = root.clientWidth || 1, h = root.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // keep the orb inside narrow screens
    fit = Math.min(1, (w / h) * 1.15);
    orb.scale.set(fit * BRAIN_AXES[0], fit * BRAIN_AXES[1], fit * BRAIN_AXES[2]); atmo.scale.set(fit * BRAIN_AXES[0], fit * BRAIN_AXES[1], fit * BRAIN_AXES[2]); orbitG.scale.setScalar(fit);
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(root);
  resize();

  const draw = () => {
    zview += (zoomGoal - zview) * (still.matches ? 1 : 0.12);
    camera.position.z = zview;
    orb.rotation.set(-pitch, yaw, 0);
    // modes ease in; reduced motion snaps
    const g = goals(mode), k = still.matches ? 1 : 0.1;
    (Object.keys(g) as Array<keyof typeof g>).forEach((n) => { ease[n] += (g[n] - ease[n]) * k; if (Math.abs(g[n] - ease[n]) < 0.002) ease[n] = g[n]; });
    U.heat.value = ease.heat; U.dom.value = ease.dom; U.spread.value = ease.spread; U.gain.value = ease.gain; U.arc.value = ease.arc;
    // heart beats slowly; ripples fade as they grow. Reduced motion: still heart, no ripples.
    const pulse = still.matches ? 0 : 0.5 - 0.5 * Math.cos((t / 1.2) * Math.PI * 2);
    heart.scale.setScalar(0.56 * (1 + (quiet ? 0.05 : 0.18) * pulse) * fit);
    ripples.forEach((r, i) => {
      const q = (t / 3.2 + i / 3) % 1;
      r.visible = !still.matches; r.scale.setScalar(0.12 + q * 0.5); (r.material as THREE.MeshBasicMaterial).opacity = (1 - q) * (quiet ? 0.12 : 0.5);
    });
    // orbits: bodies drift slowly (still when motion is reduced)
    orbits.forEach((o) => {
      const a = still.matches ? o.ph : o.ph + t * (0.06 + o.ph * 0.01);
      const p = o.sat.geometry.attributes['position'] as THREE.BufferAttribute; p.setXYZ(0, Math.cos(a) * o.a, Math.sin(a) * o.b, 0); p.needsUpdate = true;
    });
    renderer.render(scene, camera);
    // place the stale and missing markers on top of their dots (front side only)
    orb.updateMatrixWorld();
    const W = root.clientWidth, H = root.clientHeight, v = new THREE.Vector3();
    const sp = 1 + 0.16 * ease.spread;
    const shown: { m: (typeof markers)[number]; x: number; y: number }[] = [];
    for (const m of markers) {
      m.el.dataset['sel'] = String(m.id === selId);
      v.copy(m.p).multiplyScalar(sp).applyMatrix4(orb.matrixWorld);
      const front = v.z > 0; v.project(camera);
      m.el.style.visibility = front ? 'visible' : 'hidden';
      if (front) shown.push({ m, x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H });
    }
    // keep rings and badges readable when dots sit close: nudge them apart a little (screen space only)
    const apart = separate(shown.map((o) => ({ x: o.x, y: o.y })));
    shown.forEach((o, i) => { o.m.el.style.transform = `translate(${apart[i]!.x}px,${apart[i]!.y}px)`; });
    // hover and selected labels (nodes are named only when pointed at or opened), domain names in Map
    const project = (p: THREE.Vector3): { x: number; y: number; front: boolean } => { v.copy(p).multiplyScalar(sp).applyMatrix4(orb.matrixWorld); const front = v.z > 0; v.project(camera); return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, front }; };
    hoverFact = null;
    if (mouse && !drag) { let best = 18; for (const q of pickable) { const s = project(q.p); if (!s.front) continue; const d = Math.hypot(s.x - mouse.x, s.y - mouse.y); if (d < best) { best = d; hoverFact = q.f; } } }
    const labelFor = hoverFact ?? (selId !== null ? pickable.find((q) => q.f.id === selId)?.f ?? null : null);
    if (labelFor) {
      const q = pickable.find((o) => o.f.id === labelFor.id)!; const s = project(q.p);
      tag.hidden = !s.front; tag.textContent = labelFor.key;
      const c0 = project(new THREE.Vector3(0, 0, 0)), at = placeTag({ x: s.x, y: s.y }, { x: c0.x, y: c0.y }, tag.offsetWidth || 140); // never over the star-heart
      tag.style.transform = `translate(${Math.round(at.x)}px,${Math.round(at.y)}px)`;
    } else tag.hidden = true;
    cv.style.cursor = drag ? 'grabbing' : hoverFact ? 'pointer' : 'grab';
    doms.forEach((e, i) => {
      const on = ease.dom > 0.4; e.hidden = !on; if (!on) return;
      const c = sdirs[i]!; const s = project(new THREE.Vector3(c[0] * 1.12, c[1] * 1.12, c[2] * 1.12));
      e.style.visibility = s.front ? 'visible' : 'hidden'; e.style.opacity = String(Math.min(1, (ease.dom - 0.4) * 2.5));
      e.style.transform = `translate(${Math.round(s.x)}px,${Math.round(s.y)}px) translate(-50%,-50%)`;
    });
  };
  const loop = (now: number) => {
    if (last !== null) {
      const dt = Math.min(0.1, (now - last) / 1000);
      t += dt;
      if (goal) {
        const d = Math.atan2(Math.sin(goal[0] - yaw), Math.cos(goal[0] - yaw)), k = Math.min(1, dt * 4);
        yaw += d * k; pitch += (goal[1] - pitch) * k;
        if (Math.abs(d) < 0.01 && Math.abs(goal[1] - pitch) < 0.01) goal = null;
      } else if (!drag) {
        yaw += vy; pitch = clampPitch(pitch + vp);
        const damp = Math.pow(0.92, dt * 60); vy *= damp; vp *= damp;
        if (!still.matches && !hold && !hover) yaw += dt * 0.018 * Math.cos(t * 0.15);
      }
    }
    last = now; draw(); raf = requestAnimationFrame(loop);
  };
  const run = () => { cancelAnimationFrame(raf); last = null; if (document.hidden) return; if (still.matches) { vy = vp = 0; draw(); } else raf = requestAnimationFrame(loop); };

  const down = (e: PointerEvent) => { drag = { x: e.offsetX, y: e.offsetY, sx: e.offsetX, sy: e.offsetY }; vy = vp = 0; goal = null; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; };
  const move = (e: PointerEvent) => {
    mouse = { x: e.offsetX, y: e.offsetY };
    if (!drag) { if (still.matches) draw(); return; }
    vy = (e.offsetX - drag.x) * 0.006; vp = -(e.offsetY - drag.y) * 0.006;
    yaw += vy; pitch = clampPitch(pitch + vp); drag = { ...drag, x: e.offsetX, y: e.offsetY };
    if (still.matches) draw();
  };
  const up = (e: PointerEvent) => {
    const d = drag; drag = null; cv.style.cursor = 'grab';
    // a click (barely moved) on a node opens it
    if (d && e.type === 'pointerup' && Math.hypot(e.offsetX - d.sx, e.offsetY - d.sy) < 5) { draw(); if (hoverFact) opts.onPick?.(hoverFact); }
  };
  const leave = () => { mouse = null; if (still.matches) draw(); };
  const wheel = (e: WheelEvent) => { e.preventDefault(); zoomGoal = Math.max(ZMIN, Math.min(ZMAX, zoomGoal + e.deltaY * 0.002)); if (still.matches) draw(); };
  const key = (e: KeyboardEvent) => {
    if (isTyping(e.target)) return;
    const turn: Record<string, [number, number]> = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, 0.15], ArrowDown: [0, -0.15] };
    const tt = turn[e.key];
    if (tt) { yaw += tt[0]; pitch = clampPitch(pitch + tt[1]); }
    else if (e.key === '+' || e.key === '=') zoomGoal = Math.max(ZMIN, zoomGoal - 0.4);
    else if (e.key === '-') zoomGoal = Math.min(ZMAX, zoomGoal + 0.4);
    else return;
    e.preventDefault(); if (still.matches) draw();
  };
  cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move);
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); cv.addEventListener('pointerleave', leave);
  cv.addEventListener('wheel', wheel, { passive: false });
  window.addEventListener('keydown', key);
  still.addEventListener('change', run); document.addEventListener('visibilitychange', run);
  run();

  return {
    setState(next: BrainState) { buildFacts(next); draw(); },
    hold(on: boolean) { hold = on; if (!on) selId = null; },
    setFilter(ids: Set<number> | null) { filter = ids; buildFacts(shown); draw(); },
    setQuiet(on: boolean) { quiet = on; if (still.matches) draw(); },
    setMode(m: OrbMode) { mode = m; root.dataset['orbMode'] = m; if (still.matches) draw(); },
    mode: () => mode,
    setRelations(kinds: ReadonlySet<string> | null) { relSel = kinds && kinds.size ? new Set(kinds) : null; buildFacts(shown); draw(); },
    focus(factId: number) {
      const p = positions.get(factId); if (!p) return;
      selId = factId;
      const r = Math.hypot(p[0], p[2]);
      goal = [-Math.atan2(p[0], p[2]) - 0.5, clampPitch(-Math.atan2(p[1], r) - 0.12)]; // turn it to the left of the star-heart, not on top of it
      if (still.matches) { [yaw, pitch] = goal; goal = null; vy = vp = 0; draw(); }
    },
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect(); layer.remove(); tagLayer.remove(); style.remove();
      window.removeEventListener('keydown', key);
      still.removeEventListener('change', run); document.removeEventListener('visibilitychange', run);
      scene.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
      dispose3.forEach((sp) => sp.material.dispose());
      [ptMat, factMat, meshMat, lineMat, arcMat, bodyMat].forEach((m) => m.dispose()); renderer.dispose(); cv.remove();
    },
  };
}
