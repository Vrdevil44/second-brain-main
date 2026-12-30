import * as THREE from 'three';
import type { BrainState, Fact } from '../data/types';
import { isTyping } from '../ui/keys';
import { separate } from '../ui/layout';
import { HUE, PLACE, calm, factPosition, lobeWeights, lift, shape, vec, volumePoints, type V3 } from './math';

export interface Orb { dispose(): void; setState(state: BrainState): void; /** Pause the slow idle turn (for example while a panel is open). */ hold(on: boolean): void; /** Turn the orb so a fact faces the viewer. */ focus(factId: number): void; /** Softer star-heart (all clear). */ setQuiet(on: boolean): void; /** Dim every fact that is not in the set (null shows all). */ setFilter(ids: Set<number> | null): void }
export interface OrbOptions { onPick?: (fact: Fact) => void }

const ZMIN = 4 / 2.2; // closest camera distance
const ZMAX = 4 * 1.5; // farthest
const soft = { transparent: true, depthWrite: false, depthTest: false } as const;

const POINT_VS = `attribute vec4 col;attribute float size;uniform float s;varying vec4 c;
void main(){c=col;vec4 m=modelViewMatrix*vec4(position,1.);
float d=smoothstep(-.9,.9,m.z-(viewMatrix*vec4(0.,0.,0.,1.)).z);
c.a*=mix(.22,1.15,d);gl_PointSize=size*s*mix(.55,1.3,d)*(4./-m.z);gl_Position=projectionMatrix*m;}`;
const POINT_FS = `varying vec4 c;void main(){float d=length(gl_PointCoord-.5)*2.;if(d>1.)discard;
gl_FragColor=vec4(c.rgb,c.a*(smoothstep(.45,.25,d)+(1.-d)*.35));}`;

const BODY_VS = `attribute vec3 tint;attribute float h;varying vec3 n;varying vec3 v;varying vec3 k;varying float e;
void main(){k=tint;e=h;vec4 m=modelViewMatrix*vec4(position,1.);n=normalize(normalMatrix*normal);v=-m.xyz;gl_Position=projectionMatrix*m;}`;
const BODY_FS = `varying vec3 n;varying vec3 v;varying vec3 k;varying float e;
void main(){vec3 N=normalize(n);float f=pow(1.-abs(dot(N,normalize(v))),3.);
float l=max(dot(N,normalize(vec3(-.35,.45,.8))),0.);
vec3 c=mix(vec3(.002,.003,.012),vec3(.07,.1,.23)+k*.2,smoothstep(0.,1.,e))*(.45+.9*l*l);
c+=vec3(.04,.06,.15)*smoothstep(.3,.6,e)*(1.-smoothstep(.6,.95,e));
c=mix(c,vec3(.2,.26,.55),f);gl_FragColor=vec4(c,.9);}`;
const ATMO_VS = 'varying vec3 n;varying vec3 v;void main(){vec4 m=modelViewMatrix*vec4(position,1.);n=normalize(normalMatrix*normal);v=-m.xyz;gl_Position=projectionMatrix*m;}';
const ATMO_FS = `varying vec3 n;varying vec3 v;void main(){float d=abs(dot(normalize(n),normalize(v)));
gl_FragColor=vec4(.4,.45,1.,pow(d,3.)*.7*(1.-smoothstep(.45,.62,d)));}`;

interface Dot { v: V3; c: [number, number, number, number]; s: number }

function cloud(list: Dot[], mat: THREE.ShaderMaterial): THREE.Points {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((d) => d.v), 3));
  g.setAttribute('col', new THREE.Float32BufferAttribute(list.flatMap((d) => d.c), 4));
  g.setAttribute('size', new THREE.Float32BufferAttribute(list.map((d) => d.s), 1));
  return new THREE.Points(g, mat);
}

/** Orb-only view: shaded body, six fixed lobes, fact dots. No panels, no network. */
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
  camera.position.z = 4;
  const orb = new THREE.Group();
  scene.add(orb);

  const dirs: V3[] = state.regions.map((r) => { const p = PLACE[r.id] ?? [0, 0]; return vec(p[0], p[1]); });
  const rgbOf = state.regions.map((r) => calm(HUE[r.id] ?? r.color));

  // body: lobes baked into the geometry, tinted per region
  const sg = new THREE.SphereGeometry(1, 96, 96);
  const pos = sg.attributes.position as THREE.BufferAttribute;
  const tint: number[] = [];
  const height: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = shape(dirs, x, -y, z);
    pos.setXYZ(i, x * k, y * k, z * k);
  }
  for (let i = 0; i < pos.count; i++) {
    const l = Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i)) || 1;
    const x = pos.getX(i) / l, y = -pos.getY(i) / l, z = pos.getZ(i) / l;
    const w = lobeWeights(dirs, x, y, z);
    const c: V3 = [0, 0, 0];
    w.forEach((wk, ri) => rgbOf[ri]!.forEach((n, j) => { c[j]! += n * wk; }));
    tint.push(...c);
    height.push(lift(dirs, x, y, z) * (0.82 + 0.18 * Math.sin(13 * x + 7 * y) * Math.sin(11 * y - 9 * z + 2)));
  }
  sg.computeVertexNormals();
  sg.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
  sg.setAttribute('h', new THREE.Float32BufferAttribute(height, 1));
  const body = new THREE.Mesh(sg, new THREE.ShaderMaterial({ vertexShader: BODY_VS, fragmentShader: BODY_FS, ...soft }));
  body.renderOrder = -2;
  orb.add(body);

  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(1.16, 64, 64),
    new THREE.ShaderMaterial({ vertexShader: ATMO_VS, fragmentShader: ATMO_FS, side: THREE.BackSide, blending: THREE.AdditiveBlending, ...soft }),
  );
  atmo.renderOrder = -3;
  scene.add(atmo);

  const ptMat = new THREE.ShaderMaterial({ uniforms: { s: { value: dpr } }, vertexShader: POINT_VS, fragmentShader: POINT_FS, blending: THREE.AdditiveBlending, ...soft });
  const centre = (i: number): V3 => { const d = dirs[i]!; return [d[0] * 0.84, -d[1] * 0.84, d[2] * 0.84]; };
  orb.add(cloud(state.regions.map((_, i) => ({ v: centre(i), c: [...rgbOf[i]!, 0.06] as Dot['c'], s: 200 })), ptMat));
  orb.add(cloud(state.regions.map((_, i) => ({ v: centre(i), c: [...rgbOf[i]!, 1] as Dot['c'], s: 15 })), ptMat));

  // fact dots. Fresh: plain. Stale: dim dot + amber ring + age (a button). Missing: "?" badge (a button).
  const STYLE = `.lb-mark{position:absolute;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;pointer-events:auto;background:none;border:0;padding:0;color:#ffb85a;font:600 11px system-ui,sans-serif;cursor:pointer;will-change:transform}
.lb-mark i{position:absolute;inset:0;box-sizing:border-box;border-radius:50%;border:1.5px solid rgba(255,184,90,.75);box-shadow:0 0 8px rgba(255,184,90,.35)}
.lb-mark b{position:absolute;left:23px;top:21px;font-weight:600;white-space:nowrap;text-shadow:0 0 4px #000}
.lb-mark[data-state=missing]{width:18px;height:18px;margin:-9px 0 0 -9px;color:#bcd2ff}
.lb-mark[data-state=missing] i{border:1px solid #8fb0ff;background:rgba(14,22,48,.92);box-shadow:none;font:600 12px/16px system-ui,sans-serif;font-style:normal;text-align:center}
.lb-mark:hover i{background-color:rgba(255,184,90,.14)}.lb-calm .lb-mark,.lb-calm .lb-mark i{transition:none;animation:none}
.lb-mark:focus-visible{outline:none}.lb-mark:focus-visible i{outline:2px solid #7fb0ff;outline-offset:2px}`;
  const style = document.createElement('style'); style.textContent = STYLE; root.appendChild(style);
  const layer = document.createElement('div');
  layer.style.cssText = 'position:absolute;inset:0;z-index:1;pointer-events:none;overflow:hidden';
  root.appendChild(layer);
  const positions = new Map<number, V3>();
  let filter: Set<number> | null = null, shown = state;
  let hold = false, hover = 0; // hold: panel open. hover: pointer on a marker. Both pause the idle turn.
  const factGroup = new THREE.Group(); orb.add(factGroup);
  let markers: { el: HTMLButtonElement; p: THREE.Vector3 }[] = [];

  const buildFacts = (st: BrainState) => {
    shown = st;
    factGroup.children.slice().forEach((o) => { (o as THREE.Points).geometry.dispose(); factGroup.remove(o); });
    layer.replaceChildren(); markers = []; hover = 0; positions.clear();
    const dots: Dot[] = [];
    for (const f of st.facts) {
      const ri = Math.max(0, st.regions.findIndex((r) => r.name === f.region));
      const place = PLACE[st.regions[ri]?.id ?? ''] ?? [0, 0];
      const c: V3 = f.state === 'alarm' ? [1, 0.31, 0.31] : rgbOf[ri]!;
      const pos = factPosition(f.id, place);
      positions.set(f.id, pos);
      const out = filter !== null && !filter.has(f.id); // filtered out: a faint dot, no marker
      dots.push({ v: pos, c: [...c, out ? 0.1 : f.state === 'stale' ? 0.4 : f.state === 'missing' ? 0.7 : 1] as Dot['c'], s: out ? 12 : f.state === 'alarm' ? 26 : 20 });
      if (out || (f.state !== 'stale' && f.state !== 'missing')) continue;
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'lb-mark'; el.dataset.state = f.state; el.dataset.fact = String(f.id); el.title = f.key;
      el.setAttribute('aria-label', f.state === 'stale' ? `${f.key}: stale, ${f.daysSinceVerified} days old. Open question` : `${f.key}: information missing. Open question`);
      const i = document.createElement('i'); const b = document.createElement('b');
      if (f.state === 'stale') b.textContent = `${f.daysSinceVerified}d`; else i.textContent = '?';
      el.append(i); if (f.state === 'stale') el.append(b);
      el.addEventListener('click', () => opts.onPick?.(f));
      el.addEventListener('pointerenter', () => { hover++; });
      el.addEventListener('pointerleave', () => { hover = Math.max(0, hover - 1); });
      layer.appendChild(el);
      markers.push({ el, p: new THREE.Vector3(...pos) });
    }
    factGroup.add(cloud(dots, ptMat));
  };
  buildFacts(state);

  // depth: faint points fill the volume, so the back and the middle are not empty
  orb.add(cloud(volumePoints(dirs, 320).map((p) => ({ v: p.v, c: [...rgbOf[p.region]!, 0.5] as Dot['c'], s: 3 + (p.region % 3) * 1.5 })), ptMat));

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

  // star-heart and two slow ripples, drawn over everything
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
    r.addColorStop(0.28, 'rgba(255,170,90,.7)'); r.addColorStop(0, 'rgba(255,215,155,1)'); r.addColorStop(1, 'rgba(255,130,60,0)');
    x.fillStyle = r; x.fillRect(0, 0, 128, 128);
    x.fillStyle = '#ffe2b8'; x.beginPath();
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 - Math.PI / 2, d = i % 2 ? 6 : (i % 4 ? 14 : 24); x.lineTo(64 + Math.cos(a) * d, 64 + Math.sin(a) * d); }
    x.fill();
  }));
  const ringTex = tex((x) => { x.strokeStyle = '#ffc896'; x.lineWidth = 2; x.beginPath(); x.arc(64, 64, 61, 0, 7); x.stroke(); });
  const ripples = [sprite(ringTex), sprite(ringTex)];

  // view state
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  let quiet = false, goal: [number, number] | null = null, fit = 1, yaw = 0, pitch = 0, vy = 0, vp = 0, zoomGoal = 4, zview = 4, t = 0, last: number | null = null, raf = 0;
  let drag: { x: number; y: number } | null = null;
  const clampPitch = (p: number) => Math.max(-1.2, Math.min(1.2, p));

  const resize = () => {
    const w = root.clientWidth || 1, h = root.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // keep the orb inside narrow screens
    fit = Math.min(1, (w / h) * 1.15);
    orb.scale.setScalar(fit); atmo.scale.setScalar(fit);
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(root);
  resize();

  const draw = () => {
    zview += (zoomGoal - zview) * (still.matches ? 1 : 0.12);
    camera.position.z = zview;
    orb.rotation.set(-pitch, yaw, 0);
    // heart beats slowly; ripples fade as they grow. Reduced motion: still heart, no ripples.
    const pulse = still.matches ? 0 : 0.5 - 0.5 * Math.cos((t / 1.2) * Math.PI * 2);
    heart.scale.setScalar(0.38 * (1 + (quiet ? 0.05 : 0.15) * pulse) * fit);
    ripples.forEach((r, i) => {
      const q = (t / 2.4 + i * 0.5) % 1;
      r.visible = !still.matches; r.scale.setScalar((0.2 + q * 0.55) * fit); r.material.opacity = (1 - q) * (quiet ? 0.12 : 0.3);
    });
    renderer.render(scene, camera);
    // place the stale and missing markers on top of their dots (front side only)
    orb.updateMatrixWorld();
    const W = root.clientWidth, H = root.clientHeight, v = new THREE.Vector3();
    const shown: { m: (typeof markers)[number]; x: number; y: number }[] = [];
    for (const m of markers) {
      v.copy(m.p).applyMatrix4(orb.matrixWorld);
      const front = v.z > 0; v.project(camera);
      m.el.style.visibility = front ? 'visible' : 'hidden';
      if (front) shown.push({ m, x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H });
    }
    // keep rings and badges readable when dots sit close: nudge them apart a little (screen space only)
    const apart = separate(shown.map((o) => ({ x: o.x, y: o.y })));
    shown.forEach((o, i) => { o.m.el.style.transform = `translate(${apart[i]!.x}px,${apart[i]!.y}px)`; });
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

  const down = (e: PointerEvent) => { drag = { x: e.offsetX, y: e.offsetY }; vy = vp = 0; goal = null; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    vy = (e.offsetX - drag.x) * 0.006; vp = -(e.offsetY - drag.y) * 0.006;
    yaw += vy; pitch = clampPitch(pitch + vp); drag = { x: e.offsetX, y: e.offsetY };
    if (still.matches) draw();
  };
  const up = () => { drag = null; cv.style.cursor = 'grab'; };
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
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', wheel, { passive: false });
  window.addEventListener('keydown', key);
  still.addEventListener('change', run); document.addEventListener('visibilitychange', run);
  run();

  return {
    setState(next: BrainState) { buildFacts(next); draw(); },
    hold(on: boolean) { hold = on; },
    setFilter(ids: Set<number> | null) { filter = ids; buildFacts(shown); draw(); },
    setQuiet(on: boolean) { quiet = on; if (still.matches) draw(); },
    focus(factId: number) {
      const p = positions.get(factId); if (!p) return;
      const r = Math.hypot(p[0], p[2]);
      goal = [-Math.atan2(p[0], p[2]), clampPitch(-Math.atan2(p[1], r))];
      if (still.matches) { [yaw, pitch] = goal; goal = null; vy = vp = 0; draw(); }
    },
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect(); layer.remove(); style.remove();
      window.removeEventListener('keydown', key);
      still.removeEventListener('change', run); document.removeEventListener('visibilitychange', run);
      scene.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
      [heart, ...ripples].forEach((sp) => sp.material.dispose()); ringTex.dispose();
      ptMat.dispose(); renderer.dispose(); cv.remove();
    },
  };
}
