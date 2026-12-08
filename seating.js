/* 小組分享計時 v12 — 3D 排位子 page (Three.js, fully offline: ./vendor only, never a CDN)

   Data
   - People live in localStorage 'shareTimer.v1' (shared with the timer, app.js):
     { id, name, done, side, seat, gender? }. This page writes side / seat (order among the
     people actually sitting on that side) and gender ('m' | 'f'; missing = not set).
     Every other field (and any unknown one) is passed through untouched.
   - Chairs per side (+ which chair each person sits on, so gaps survive a round trip) live
     in 'shareTimer.seating.v1'. Empty chairs never reach the timer page.

   Directions (same as the timer's seat chart, seen from the camera):
     前 = far edge, left → right · 右 = right edge, far → near (右1 top) ·
     後 = near edge, left → right (後1 leftmost) · 左 = left edge, far → near (左1 top).
   World: +x = screen right, −z = far (screen top). */

import * as THREE from './vendor/three.module.min.js';

const STORAGE_KEY = 'shareTimer.v1';
const SEATING_KEY = 'shareTimer.seating.v1';
const SIDES = ['前', '右', '後', '左'];
const DEFAULT_CHAIRS = 3;
const MAX_CHAIRS = 12;

// ---------- Geometry constants (world units ≈ meters) ----------
const SP = 1.1;          // chair spacing along a side
const CD = 0.62;         // table edge → chair center
const AISLE = 0.8;       // chair center → walking aisle (outer ring)
const FRONT = 0.36;      // chair center → where a person stands (toward the table)
const SEAT_BACK = 0.06;  // hips sit slightly behind the chair center
const WSP_X = 1.05;      // waiting-area slot spacing (labels must not overlap)
const WSP_Z = 0.9;
const HIP_STAND = 0.86;
const HIP_SIT = 0.5;
const HEAD_Y = 0.8;      // head center above the hips
const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const WALK_SPEED = reduceMotion ? 4.2 : 2.1;   // units / s
const POSE_TIME = reduceMotion ? 0.2 : 0.42;   // stand up / sit down

const COLORS = { m: 0x3b82f6, f: 0xef4444, none: 0xe5e7eb };
const LABEL_BORDER = { m: '#2563eb', f: '#dc2626', none: '#94a3b8' };

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const ui = {
  page: $('seatingPage'),
  stage: $('seatingStage'),
  hint: $('seatingHint'),
  gender: $('seatingGender'),
  chairs: $('seatingChairs'),
  standAll: $('seatingStandAll'),
  toast: $('seatingToast'),
  error: $('seatingError'),
};

// ---------- Storage ----------
function readJSON(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function writeJSON(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) { return false; }
}
const isGender = (g) => g === 'm' || g === 'f';
const isSide = (s) => SIDES.includes(s);

// ---------- Model ----------
const M = {
  people: new Map(),                   // id → { id, name, gender }
  chairs: { 前: DEFAULT_CHAIRS, 右: DEFAULT_CHAIRS, 後: DEFAULT_CHAIRS, 左: DEFAULT_CHAIRS },
  occ: { 前: [], 右: [], 後: [], 左: [] }, // chair index → person id | null
  waiting: [],                         // ids in the waiting area (arrival order)
  slotOf: new Map(),                   // id → waiting slot index (kept while waiting)
  selected: null,
  changed: false,                      // seats moved since the last write-back
};

function loadModel() {
  const data = readJSON(STORAGE_KEY);
  const list = (data && Array.isArray(data.people) ? data.people : [])
    .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id && typeof p.name === 'string');
  const cfg = readJSON(SEATING_KEY) || {};
  const savedChairs = cfg.chairs && typeof cfg.chairs === 'object' ? cfg.chairs : {};
  const savedLayout = cfg.layout && typeof cfg.layout === 'object' ? cfg.layout : {};

  M.people = new Map();
  M.waiting = [];
  M.slotOf = new Map();
  M.selected = null;
  M.changed = false;

  const bySide = { 前: [], 右: [], 後: [], 左: [] };
  const seen = new Set();
  list.forEach((p, i) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    M.people.set(p.id, { id: p.id, name: p.name.trim() || '成員', gender: isGender(p.gender) ? p.gender : null });
    if (isSide(p.side)) bySide[p.side].push({ id: p.id, seat: Number.isFinite(p.seat) ? p.seat : Infinity, i });
    else M.waiting.push(p.id); // (the timer always saves a side; defensive only)
  });

  SIDES.forEach((side) => {
    const members = bySide[side].sort((a, b) => a.seat - b.seat || a.i - b.i).map((x) => x.id);
    const saved = Number(savedChairs[side]);
    // Old data with more people on a side than chairs: grow that side to fit.
    const n = Math.max(members.length, Number.isInteger(saved) && saved >= 0 ? Math.min(saved, MAX_CHAIRS) : DEFAULT_CHAIRS);
    M.chairs[side] = n;
    M.occ[side] = new Array(n).fill(null);
    // Re-use the saved chair of each person if it still matches this side's order;
    // otherwise pack them onto chairs 1..k in their saved order.
    const idx = members.map((id) => {
      const s = savedLayout[id];
      return Array.isArray(s) && s[0] === side && Number.isInteger(s[1]) ? s[1] : -1;
    });
    const ok = idx.every((v, k) => v >= 0 && v < n && (k === 0 || v > idx[k - 1]));
    members.forEach((id, k) => { M.occ[side][ok ? idx[k] : k] = id; });
  });
  M.waiting.forEach((id) => M.slotOf.set(id, freeSlot()));
  saveCfg();
}

function saveCfg() {
  const layout = {};
  SIDES.forEach((side) => M.occ[side].forEach((id, i) => { if (id) layout[id] = [side, i]; }));
  writeJSON(SEATING_KEY, { version: 1, chairs: { ...M.chairs }, layout });
}

function locate(id) {
  for (const side of SIDES) {
    const i = M.occ[side].indexOf(id);
    if (i >= 0) return { kind: 'chair', side, idx: i };
  }
  return { kind: 'wait' };
}

// Seat labels (前1, 前2, …) count only the people sitting on that side, in direction order.
function seatLabels() {
  const out = new Map();
  SIDES.forEach((side) => {
    let k = 0;
    M.occ[side].forEach((id) => { if (id) out.set(id, side + (++k)); });
  });
  return out;
}

function freeSlot() {
  const used = new Set(M.slotOf.values());
  let s = 0;
  while (used.has(s)) s++;
  return s;
}
function addWaiting(id) {
  if (!M.waiting.includes(id)) M.waiting.push(id);
  if (!M.slotOf.has(id)) M.slotOf.set(id, freeSlot());
}
function removeWaiting(id) {
  M.waiting = M.waiting.filter((x) => x !== id);
  M.slotOf.delete(id);
}

const notify = () => window.dispatchEvent(new CustomEvent('sharetimer:people-changed'));

// Write side / seat (+ gender) back into shareTimer.v1. Only when nobody is waiting:
// the timer's data model has no "no seat" state.
function commit() {
  if (M.waiting.length) return false;
  const data = readJSON(STORAGE_KEY);
  const base = data && typeof data === 'object' ? data : { version: 1 };
  const stored = Array.isArray(base.people) ? base.people.filter((p) => p && typeof p === 'object') : [];
  const byId = new Map(stored.map((p) => [p.id, p]));
  const out = [];
  const used = new Set();
  SIDES.forEach((side) => {
    let k = 0;
    M.occ[side].forEach((id) => {
      if (!id) return;
      const person = M.people.get(id);
      const o = { ...(byId.get(id) || { id, name: person.name, done: false }), side, seat: ++k };
      if (isGender(person.gender)) o.gender = person.gender; else delete o.gender;
      out.push(o);
      used.add(id);
    });
  });
  stored.forEach((p) => { if (!used.has(p.id)) out.push(p); }); // (not on this page: keep as is)
  base.people = out;
  if (base.version === undefined) base.version = 1;
  writeJSON(STORAGE_KEY, base);
  saveCfg();
  M.changed = false;
  notify();
  return true;
}

// Gender is saved right away (even while someone is still waiting).
function saveGender(id, gender) {
  const data = readJSON(STORAGE_KEY);
  if (!data || !Array.isArray(data.people)) return;
  const p = data.people.find((x) => x && x.id === id);
  if (!p) return;
  if (isGender(gender)) p.gender = gender; else delete p.gender;
  writeJSON(STORAGE_KEY, data);
  notify();
}

// ---------- Layout ----------
const L = {
  TX: 2, TZ: 2, RX: 3, RZ: 3,       // table half extents, aisle ring half extents
  mode: 'bottom',                   // waiting area: 'bottom' (near edge) | 'right'
  mat: { x0: 0, x1: 0, z0: 0, z1: 0 },
  perRow: 4,
};

function computeLayout() {
  const nx = Math.max(M.chairs['前'], M.chairs['後'], 2);
  const nz = Math.max(M.chairs['右'], M.chairs['左'], 2);
  L.TX = (nx * SP) / 2 + 0.05;
  L.TZ = (nz * SP) / 2 + 0.05;
  L.RX = L.TX + CD + AISLE;
  L.RZ = L.TZ + CD + AISLE;
  const n = Math.max(M.people.size, 1);
  const aspect = stageAspect();
  L.mode = aspect > 1.3 ? 'right' : 'bottom';
  if (L.mode === 'bottom') {
    L.perRow = Math.max(4, Math.floor((2 * L.RX) / WSP_X));
    const rows = Math.ceil(n / L.perRow);
    const halfW = Math.max(L.RX, (L.perRow * WSP_X) / 2);
    L.mat = { x0: -halfW, x1: halfW, z0: L.RZ + 0.3, z1: L.RZ + 0.75 + (rows - 1) * WSP_Z + 0.5 };
  } else {
    L.perRow = Math.max(4, Math.floor((2 * L.RZ) / WSP_Z));   // per column here
    const cols = Math.ceil(n / L.perRow);
    const halfH = Math.max(L.RZ, (L.perRow * WSP_Z) / 2);
    L.mat = { x0: L.RX + 0.3, x1: L.RX + 0.85 + (cols - 1) * WSP_X + 0.5, z0: -halfH, z1: halfH };
  }
}

// Chair k (0-based) on a side: position, inward (toward the table), lateral direction.
function chairGeom(side, k) {
  const n = M.chairs[side];
  const off = (k - (n - 1) / 2) * SP;
  const ox = L.TX + CD;
  const oz = L.TZ + CD;
  switch (side) {
    case '前': return { pos: [off, -oz], inward: [0, 1], lat: [1, 0] };
    case '後': return { pos: [off, oz], inward: [0, -1], lat: [1, 0] };
    case '右': return { pos: [ox, off], inward: [-1, 0], lat: [0, 1] };
    default:   return { pos: [-ox, off], inward: [1, 0], lat: [0, 1] }; // 左
  }
}

function slotPos(slot) {
  if (L.mode === 'bottom') {
    const r = Math.floor(slot / L.perRow);
    const c = slot % L.perRow;
    return [(c - (L.perRow - 1) / 2) * WSP_X, L.RZ + 0.75 + r * WSP_Z];
  }
  const c = Math.floor(slot / L.perRow);
  const r = slot % L.perRow;
  return [L.RX + 0.85 + c * WSP_X, (r - (L.perRow - 1) / 2) * WSP_Z];
}

const add2 = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul2 = (a, s) => [a[0] * s, a[1] * s];
const headingOf = (v) => Math.atan2(v[0], v[1]);

// Nearest point on the aisle ring (rectangle boundary |x| = RX or |z| = RZ).
function toRing(p) {
  let [x, z] = p;
  const { RX, RZ } = L;
  if (Math.abs(x) <= RX && Math.abs(z) <= RZ) {
    if (RX - Math.abs(x) < RZ - Math.abs(z)) x = (x < 0 ? -1 : 1) * RX;
    else z = (z < 0 ? -1 : 1) * RZ;
  } else {
    x = Math.max(-RX, Math.min(RX, x));
    z = Math.max(-RZ, Math.min(RZ, z));
  }
  return [x, z];
}

// Perimeter parameter, clockwise seen from above, starting at the far-left corner.
function ringParam([x, z]) {
  const { RX, RZ } = L;
  const e = 1e-6;
  if (Math.abs(z + RZ) < e) return x + RX;                       // far edge
  if (Math.abs(x - RX) < e) return 2 * RX + (z + RZ);            // right edge
  if (Math.abs(z - RZ) < e) return 2 * RX + 2 * RZ + (RX - x);   // near edge
  return 4 * RX + 2 * RZ + (RZ - z);                             // left edge
}

// Corners passed when walking the ring from a to b the short way.
function ringPath(a, b) {
  const { RX, RZ } = L;
  const P = 4 * RX + 4 * RZ;
  const corners = [[0, [-RX, -RZ]], [2 * RX, [RX, -RZ]], [2 * RX + 2 * RZ, [RX, RZ]], [4 * RX + 2 * RZ, [-RX, RZ]]];
  const sa = ringParam(a);
  const sb = ringParam(b);
  const fwd = ((sb - sa) % P + P) % P;
  const dir = fwd <= P - fwd ? 1 : -1;
  const len = dir > 0 ? fwd : P - fwd;
  return corners
    .map(([s, pt]) => ({ d: ((dir * (s - sa)) % P + P) % P, pt }))
    .filter((c) => c.d > 1e-6 && c.d < len - 1e-6)
    .sort((u, v) => u.d - v.d)
    .map((c) => c.pt);
}

// ---------- Three.js scene ----------
let renderer = null;
let scene;
let camera;
let raycaster;
let glFailed = false;
const hitTargets = [];   // invisible meshes for taps
const labelTargets = []; // name labels (always drawn on top → checked first)
const figures = new Map(); // id → figure
let chairMeshes = [];
let table;
let rug;
let mat;
let matLabel;
let labelWidth = 0.95;

const geo = {};
const mats = {};

function stageAspect() {
  const w = ui.stage.clientWidth || window.innerWidth;
  const h = ui.stage.clientHeight || window.innerHeight;
  return w / Math.max(1, h);
}

// Several boxes merged into one geometry (one draw call per chair).
function mergedBoxes(specs) {
  const pos = [];
  const nor = [];
  const idx = [];
  let off = 0;
  specs.forEach(([w, h, d, x, y, z]) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    pos.push(...g.attributes.position.array);
    nor.push(...g.attributes.normal.array);
    g.index.array.forEach((i) => idx.push(i + off));
    off += g.attributes.position.count;
    g.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setIndex(idx);
  return out;
}

function textTexture(draw, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function flatText(text, size, color) {
  const tex = textTexture((g, w, h) => {
    g.fillStyle = color;
    g.font = '700 ' + Math.round(h * 0.78) + 'px -apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + h * 0.04);
  }, 256, 128);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size * 2, size),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;   // lies flat, reads upright from the camera
  return m;
}

function initGL() {
  if (renderer || glFailed) return !!renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
  } catch (e) {
    glFailed = true;
    ui.error.textContent = '這台裝置無法顯示 3D 畫面（WebGL 無法使用）。請按「回計時」，改用「編輯名單」排座位。';
    ui.error.hidden = false;
    return false;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.className = 'seating-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D 座位：中間是桌子，四邊是前、右、後、左的椅子；點人再點位子就能換位子');
  ui.stage.prepend(canvas);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0f172a);
  camera = new THREE.PerspectiveCamera(28, 1, 0.1, 300); // narrow: the near edge isn't blown up
  raycaster = new THREE.Raycaster();

  scene.add(new THREE.HemisphereLight(0xffffff, 0x3b4a61, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.position.set(3, 9, 6);
  scene.add(sun);

  // Shared geometries / materials (12 people × ~10 meshes stays cheap on an iPad)
  geo.head = new THREE.SphereGeometry(0.2, 20, 14);
  geo.torso = new THREE.CylinderGeometry(0.16, 0.2, 0.56, 16);
  geo.torso.translate(0, 0.28, 0);
  geo.leg = new THREE.CylinderGeometry(0.075, 0.065, 0.43, 10);
  geo.leg.translate(0, -0.215, 0);          // pivot at the top (hip / knee)
  geo.arm = new THREE.CylinderGeometry(0.06, 0.05, 0.48, 10);
  geo.arm.translate(0, -0.24, 0);           // pivot at the shoulder
  geo.hand = new THREE.SphereGeometry(0.065, 10, 8);
  geo.hit = new THREE.CylinderGeometry(0.38, 0.38, 1.95, 8);
  geo.hit.translate(0, 0.975, 0);
  geo.shadow = new THREE.CircleGeometry(0.32, 20);
  geo.shadow.rotateX(-Math.PI / 2);
  geo.ring = new THREE.RingGeometry(0.38, 0.52, 40);
  geo.ring.rotateX(-Math.PI / 2);
  // Chair, facing +z (the person faces +z; the backrest is at −z)
  geo.chair = mergedBoxes([
    [0.5, 0.06, 0.48, 0, 0.44, 0],            // seat
    [0.5, 0.48, 0.05, 0, 0.71, -0.215],       // backrest
    [0.05, 0.42, 0.05, -0.21, 0.21, -0.2],    // legs
    [0.05, 0.42, 0.05, 0.21, 0.21, -0.2],
    [0.05, 0.42, 0.05, -0.21, 0.21, 0.2],
    [0.05, 0.42, 0.05, 0.21, 0.21, 0.2],
  ]);
  geo.chairHit = new THREE.BoxGeometry(0.9, 1.2, 0.9);
  geo.chairHit.translate(0, 0.6, 0);

  mats.body = {
    m: new THREE.MeshLambertMaterial({ color: COLORS.m }),
    f: new THREE.MeshLambertMaterial({ color: COLORS.f }),
    none: new THREE.MeshLambertMaterial({ color: COLORS.none }),
  };
  mats.chair = new THREE.MeshLambertMaterial({ color: 0x9a6b3f });
  mats.hit = new THREE.MeshBasicMaterial({ visible: false });
  mats.shadow = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });
  mats.ring = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide });

  // Floor
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), new THREE.MeshLambertMaterial({ color: 0x162033 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  rug = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshLambertMaterial({ color: 0x24324a }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.y = 0.003;
  scene.add(rug);

  // Table: top + 4 legs (resized when chairs change)
  table = new THREE.Group();
  const wood = new THREE.MeshLambertMaterial({ color: 0xc8955c });
  table.top = new THREE.Mesh(new THREE.BoxGeometry(1, 0.07, 1), wood);
  table.top.position.y = 0.745;
  table.add(table.top);
  table.legs = [0, 1, 2, 3].map(() => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.71, 0.09), wood);
    leg.position.y = 0.355;
    table.add(leg);
    return leg;
  });
  table.labels = SIDES.map((side) => {
    const t = flatText(side, 0.34, 'rgba(92, 52, 20, 0.85)');
    t.position.y = 0.785;
    table.add(t);
    return t;
  });
  scene.add(table);

  // Waiting area (等候區)
  mat = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshLambertMaterial({ color: 0x4b3a1e }));
  mat.rotation.x = -Math.PI / 2;
  mat.position.y = 0.006;
  mat.userData = { kind: 'waiting' };
  scene.add(mat);
  hitTargets.push(mat);
  matLabel = flatText('等候區', 0.42, 'rgba(253, 230, 138, 0.9)');
  matLabel.position.y = 0.012;
  scene.add(matLabel);

  // Taps (pointer events cover mouse, touch and pen)
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    down = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved <= 16) onTap(e.clientX, e.clientY);
  });
  canvas.addEventListener('pointercancel', () => { down = null; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  new ResizeObserver(() => { if (pageOpen) resize(); }).observe(ui.stage);
  return true;
}

// ---------- Figures ----------
function makeFigure(person) {
  const body = mats.body[person.gender || 'none'];
  const root = new THREE.Group();
  const hips = new THREE.Group();
  root.add(hips);

  const shadow = new THREE.Mesh(geo.shadow, mats.shadow);
  shadow.position.y = 0.008;
  root.add(shadow);
  const ring = new THREE.Mesh(geo.ring, mats.ring);
  ring.position.y = 0.014;
  ring.visible = false;
  root.add(ring);

  const meshes = [];
  const mesh = (g, parent, x, y, z) => {
    const m = new THREE.Mesh(g, body);
    m.position.set(x, y, z);
    parent.add(m);
    meshes.push(m);
    return m;
  };
  mesh(geo.torso, hips, 0, 0, 0);
  mesh(geo.head, hips, 0, HEAD_Y, 0);
  const limb = (x, y, isArm) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    hips.add(pivot);
    mesh(isArm ? geo.arm : geo.leg, pivot, 0, 0, 0);
    if (isArm) { mesh(geo.hand, pivot, 0, -0.5, 0); return { pivot }; }
    const knee = new THREE.Group();
    knee.position.y = -0.43;
    pivot.add(knee);
    mesh(geo.leg, knee, 0, 0, 0);
    return { pivot, knee };
  };
  const armL = limb(-0.25, 0.5, true);
  const armR = limb(0.25, 0.5, true);
  const legL = limb(-0.1, -0.01, false);
  const legR = limb(0.1, -0.01, false);

  // Name on the face: a camera-facing label drawn over the head (always readable)
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 128;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
  label.position.set(0, HEAD_Y - 0.02, 0);
  label.renderOrder = 10;
  label.userData = { kind: 'person', id: person.id };
  hips.add(label);
  labelTargets.push(label);

  const hit = new THREE.Mesh(geo.hit, mats.hit);
  hit.userData = { kind: 'person', id: person.id };
  root.add(hit);
  hitTargets.push(hit);

  scene.add(root);
  const f = {
    id: person.id, root, hips, ring, meshes, armL, armR, legL, legR, label, canvas, tex, hit,
    pos: [0, 0], heading: 0, sit: 0, walk: 0, phase: 0,
    queue: [], cur: null, labelKey: '',
  };
  return f;
}

function disposeFigure(f) {
  scene.remove(f.root);
  const i = hitTargets.indexOf(f.hit);
  if (i >= 0) hitTargets.splice(i, 1);
  const j = labelTargets.indexOf(f.label);
  if (j >= 0) labelTargets.splice(j, 1);
  f.tex.dispose();
  f.label.material.dispose();
}

function drawLabel(f, person, seat, selected) {
  const key = person.name + '|' + seat + '|' + (person.gender || '') + '|' + selected;
  if (key === f.labelKey) return;
  f.labelKey = key;
  const g = f.canvas.getContext('2d');
  const W = f.canvas.width;
  const H = f.canvas.height;
  g.clearRect(0, 0, W, H);
  const r = 26;
  const pad = 5;
  g.beginPath();
  if (g.roundRect) g.roundRect(pad, pad, W - 2 * pad, H - 2 * pad, r);
  else g.rect(pad, pad, W - 2 * pad, H - 2 * pad);
  g.fillStyle = selected ? '#fde047' : 'rgba(255, 255, 255, 0.94)';
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = LABEL_BORDER[person.gender || 'none'];
  g.stroke();

  const font = (px) => '700 ' + px + 'px -apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 60;
  let text = person.name;
  const maxW = W - 34;
  g.font = font(size);
  while (size > 28 && g.measureText(text).width > maxW) { size -= 2; g.font = font(size); }
  if (g.measureText(text).width > maxW) {
    while (text.length > 1 && g.measureText(text + '…').width > maxW) text = text.slice(0, -1);
    text += '…';
  }
  g.fillStyle = '#0f172a';
  g.fillText(text, W / 2, H * 0.37);
  g.font = font(40);
  g.fillStyle = seat === '等候' ? '#92400e' : '#334155';
  g.fillText(seat, W / 2, H * 0.77);
  f.tex.needsUpdate = true;
}

function setFigureColor(f, gender) {
  const m = mats.body[gender || 'none'];
  f.meshes.forEach((mesh) => { mesh.material = m; });
}

function applyPose(f) {
  const s = f.sit;
  const w = f.walk;
  const swing = Math.sin(f.phase) * 0.6 * w;
  const lift = (x) => Math.max(0, x) * 0.7 * w;
  f.root.position.set(f.pos[0], 0, f.pos[1]);
  f.root.rotation.y = f.heading;
  f.hips.position.y = HIP_STAND + (HIP_SIT - HIP_STAND) * s + Math.abs(Math.sin(f.phase)) * 0.03 * w;
  f.legL.pivot.rotation.x = -1.5 * s + swing;
  f.legR.pivot.rotation.x = -1.5 * s - swing;
  f.legL.knee.rotation.x = 1.5 * s + lift(-Math.sin(f.phase));
  f.legR.knee.rotation.x = 1.5 * s + lift(Math.sin(f.phase));
  f.armL.pivot.rotation.x = -0.75 * s - swing * 0.9;
  f.armR.pivot.rotation.x = -0.75 * s + swing * 0.9;
  f.armL.pivot.rotation.z = -0.08;
  f.armR.pivot.rotation.z = 0.08;
  f.label.scale.set(labelWidth, labelWidth * 0.4, 1);
  f.hit.scale.y = 1 - 0.2 * s;   // seated: head top ≈ 1.5 (keeps the neighbour tappable)
}

// Where a person is when nothing is moving (from the model).
function restOf(id) {
  const loc = locate(id);
  if (loc.kind === 'chair') {
    const c = chairGeom(loc.side, loc.idx);
    const standing = M.selected === id;
    return {
      pos: standing ? add2(c.pos, mul2(c.inward, FRONT)) : add2(c.pos, mul2(c.inward, -SEAT_BACK)),
      heading: headingOf(c.inward),
      sit: standing ? 0 : 1,
    };
  }
  const slot = M.slotOf.has(id) ? M.slotOf.get(id) : 0;
  return { pos: slotPos(slot), heading: 0, sit: 0 };
}

function placeAtRest(f) {
  const r = restOf(f.id);
  f.pos = r.pos;
  f.heading = r.heading;
  f.sit = r.sit;
  f.walk = 0;
  applyPose(f);
}

// ---------- Movement ----------
// Departure: from a chair, stand up (if sitting), step to the gap beside the chair, out to
// the aisle; from the waiting area, straight to the aisle. Then along the aisle ring.
function departure(f) {
  const acts = [];
  const pts = [];
  if (f.fromChair) {
    const c = f.fromChair;
    const F = add2(c.pos, mul2(c.inward, FRONT));
    if (f.sit > 0.5) acts.push({ t: 'pose', to: 0, dur: POSE_TIME, moveTo: F });
    const gap = add2(c.pos, mul2(c.lat, SP / 2));
    pts.push(gap, toRing(gap));
  } else {
    pts.push(toRing(f.pos));
  }
  return { acts, pts };
}

// Plan a walk to a chair ({side, idx}) or to the waiting area ({wait: true}).
function planWalk(f, dest, delay) {
  const acts = [];
  if (delay) acts.push({ t: 'wait', dur: delay });
  const dep = departure(f);
  acts.push(...dep.acts);
  const pts = dep.pts;
  const r1 = pts[pts.length - 1];
  let r2;
  let tail;
  let end;
  if (dest.wait) {
    const s = slotPos(M.slotOf.get(f.id));
    r2 = toRing(s);
    tail = [s];
    end = [{ t: 'turn', to: 0 }];
  } else {
    const c = chairGeom(dest.side, dest.idx);
    const F = add2(c.pos, mul2(c.inward, FRONT));
    const gap = add2(c.pos, mul2(c.lat, SP / 2));
    r2 = toRing(gap);
    tail = [gap, F];
    end = [
      { t: 'turn', to: headingOf(c.inward) },
      { t: 'pose', to: 1, dur: POSE_TIME, moveTo: add2(c.pos, mul2(c.inward, -SEAT_BACK)) },
    ];
  }
  pts.push(...ringPath(r1, r2), r2, ...tail);
  const clean = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.01);
  acts.push({ t: 'walk', pts: clean }, ...end, { t: 'rest' });
  f.queue.push(...acts);
}

const angleDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

function stepFigure(f, dt) {
  let budget = dt;
  while (budget > 0) {
    if (!f.cur) {
      if (!f.queue.length) break;
      f.cur = f.queue.shift();
      f.cur.t0 = 0;
      if (f.cur.t === 'pose') { f.cur.fromSit = f.sit; f.cur.fromPos = f.pos.slice(); }
      if (f.cur.t === 'turn') { f.cur.from = f.heading; f.cur.dur = Math.max(0.12, Math.abs(angleDiff(f.heading, f.cur.to)) / 7); }
      if (f.cur.t === 'walk') f.cur.i = 0;
    }
    const a = f.cur;
    if (a.t === 'wait') {
      const use = Math.min(budget, a.dur - a.t0);
      a.t0 += use;
      budget -= use;
      if (a.t0 >= a.dur - 1e-9) f.cur = null;
    } else if (a.t === 'pose') {
      const use = Math.min(budget, a.dur - a.t0);
      a.t0 += use;
      budget -= use;
      const k = a.t0 / a.dur;
      const e = k * k * (3 - 2 * k);
      f.sit = a.fromSit + (a.to - a.fromSit) * e;
      if (a.moveTo) f.pos = [a.fromPos[0] + (a.moveTo[0] - a.fromPos[0]) * e, a.fromPos[1] + (a.moveTo[1] - a.fromPos[1]) * e];
      f.walk = Math.max(0, f.walk - dt * 4);
      if (k >= 1 - 1e-9) f.cur = null;
    } else if (a.t === 'turn') {
      const use = Math.min(budget, a.dur - a.t0);
      a.t0 += use;
      budget -= use;
      const k = Math.min(1, a.t0 / a.dur);
      f.heading = a.from + angleDiff(a.from, a.to) * k;
      f.walk = Math.max(0, f.walk - dt * 5);
      if (k >= 1) { f.heading = a.to; f.cur = null; }
    } else if (a.t === 'walk') {
      const target = a.pts[a.i];
      if (!target) { f.cur = null; continue; }
      const dx = target[0] - f.pos[0];
      const dz = target[1] - f.pos[1];
      const dist = Math.hypot(dx, dz);
      f.walk = Math.min(1, f.walk + dt * 5);
      if (dist > 1e-4) {
        const want = Math.atan2(dx, dz);
        const d = angleDiff(f.heading, want);
        f.heading += Math.sign(d) * Math.min(Math.abs(d), dt * 12);
      }
      const can = WALK_SPEED * budget;
      if (can >= dist) {
        f.pos = target.slice();
        f.phase += dist * 5.2;
        budget -= dist / WALK_SPEED;
        a.i++;
        if (a.i >= a.pts.length) f.cur = null;
      } else {
        f.pos = [f.pos[0] + (dx / dist) * can, f.pos[1] + (dz / dist) * can];
        f.phase += can * 5.2;
        budget = 0;
      }
    } else if (a.t === 'rest') {
      f.cur = null;
      f.fromChair = null;
      placeAtRest(f); // exact final spot from the model (also after a resize mid-walk)
      return true;
    }
  }
  if (!f.cur && !f.queue.length && f.walk > 0) f.walk = Math.max(0, f.walk - dt * 5);
  applyPose(f);
  return !!(f.cur || f.queue.length || f.walk > 0);
}

let animating = false;
function busy() { return animating; }
// Called right after planning moves: taps are blocked from now on, not from the next frame.
function kick() {
  figures.forEach((f) => { if (f.cur || f.queue.length) animating = true; });
}

// ---------- Actions ----------
function figureOf(id) { return figures.get(id); }

function select(id) {
  M.selected = id;
  const f = figureOf(id);
  const loc = locate(id);
  if (f && loc.kind === 'chair') {
    const c = chairGeom(loc.side, loc.idx);
    f.queue.push({ t: 'pose', to: 0, dur: POSE_TIME, moveTo: add2(c.pos, mul2(c.inward, FRONT)) }, { t: 'rest' });
  }
}

function deselect() {
  const id = M.selected;
  if (!id) return;
  M.selected = null;
  const f = figureOf(id);
  const loc = locate(id);
  if (f && loc.kind === 'chair') {
    const c = chairGeom(loc.side, loc.idx);
    f.queue.push({ t: 'pose', to: 1, dur: POSE_TIME, moveTo: add2(c.pos, mul2(c.inward, -SEAT_BACK)) }, { t: 'rest' });
  }
}

function markFrom(id) {
  const f = figureOf(id);
  const loc = locate(id);
  f.fromChair = loc.kind === 'chair' ? chairGeom(loc.side, loc.idx) : null;
  return loc;
}

// Mover goes to chair (side, idx); whoever sits there goes to the waiting area.
function moveToChair(id, side, idx) {
  const other = M.occ[side][idx];
  if (other === id) return;
  const from = markFrom(id);
  if (from.kind === 'chair') M.occ[from.side][from.idx] = null;
  else removeWaiting(id);
  let delay = 0;
  if (other) {
    markFrom(other);
    M.occ[side][idx] = null;
    addWaiting(other);
    planWalk(figureOf(other), { wait: true }, 0);
    delay = POSE_TIME + 0.25; // let them get up and step away first
  }
  M.occ[side][idx] = id;
  M.selected = null;
  M.changed = true;
  planWalk(figureOf(id), { side, idx }, delay);
}

function moveToWaiting(id) {
  const from = markFrom(id);
  if (from.kind !== 'chair') return;
  M.occ[from.side][from.idx] = null;
  addWaiting(id);
  M.selected = null;
  M.changed = true;
  planWalk(figureOf(id), { wait: true }, 0);
}

function standAll() {
  if (busy() || glFailed) return;
  M.selected = null;
  let k = 0;
  SIDES.forEach((side) => {
    M.occ[side].forEach((id, i) => {
      if (!id) return;
      markFrom(id);
      M.occ[side][i] = null;
      addWaiting(id);
      planWalk(figureOf(id), { wait: true }, k * (reduceMotion ? 0.03 : 0.12));
      k++;
    });
  });
  if (k) M.changed = true;
  kick();
  refresh();
}

function onPerson(id) {
  const sel = M.selected;
  if (sel === id) { deselect(); return; }
  const loc = locate(id);
  if (sel && loc.kind === 'chair') { moveToChair(sel, loc.side, loc.idx); return; }
  if (sel) deselect();
  select(id);
}

function onChair(side, idx) {
  const occ = M.occ[side][idx];
  if (occ) { onPerson(occ); return; }
  if (M.selected) moveToChair(M.selected, side, idx);
  else showToast('先點一個人，再點空位子', 1600, 'info');
}

function onWaitingArea() {
  const sel = M.selected;
  if (!sel) return;
  if (locate(sel).kind === 'chair') moveToWaiting(sel);
  else M.selected = null;
}

function onTap(clientX, clientY) {
  if (busy()) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  scene.updateMatrixWorld();
  raycaster.setFromCamera(ndc, camera);
  // Name labels are drawn over everything; the nearest label under the finger wins.
  const onLabel = raycaster.intersectObjects(labelTargets, false);
  const hits = onLabel.length ? onLabel : raycaster.intersectObjects(hitTargets, false);
  const hit = hits.length ? hits[0].object.userData : null;
  if (!hit) {
    if (M.selected) deselect(); // tap on empty floor = cancel
  } else if (hit.kind === 'person') onPerson(hit.id);
  else if (hit.kind === 'chair') onChair(hit.side, hit.idx);
  else if (hit.kind === 'waiting') onWaitingArea();
  kick();
  refresh();
}

function changeChairs(side, delta) {
  if (busy() || glFailed) return;
  const n = M.chairs[side];
  if (delta > 0) {
    if (n >= MAX_CHAIRS) return;
    M.chairs[side] = n + 1;
    M.occ[side].push(null);
    relayout();
  } else {
    if (n <= 0) return;
    // The last chair goes; whoever sat there walks to the waiting area first.
    const out = M.occ[side][n - 1];
    if (out) {
      if (M.selected === out) M.selected = null;
      markFrom(out);
    }
    M.chairs[side] = n - 1;
    M.occ[side].pop();
    if (out) {
      addWaiting(out);
      M.changed = true;
    }
    relayout(out);
    if (out) planWalk(figureOf(out), { wait: true }, 0);
  }
  saveCfg();
  kick();
  refresh();
}

function setGender(gender) {
  const id = M.selected;
  if (!id) return;
  const p = M.people.get(id);
  p.gender = isGender(gender) ? gender : null;
  setFigureColor(figureOf(id), p.gender);
  saveGender(id, p.gender);
  refresh();
}

// ---------- Scene layout ----------
function relayout(skipId) {
  if (!renderer) return;
  computeLayout();
  const { TX, TZ, RX, RZ } = L;
  table.top.scale.set(2 * TX, 1, 2 * TZ);
  const lx = TX - 0.2;
  const lz = TZ - 0.2;
  [[-lx, -lz], [lx, -lz], [lx, lz], [-lx, lz]].forEach(([x, z], i) => table.legs[i].position.set(x, 0.355, z));
  const lab = { 前: [0, -TZ + 0.32], 右: [TX - 0.4, 0], 後: [0, TZ - 0.32], 左: [-TX + 0.4, 0] };
  SIDES.forEach((side, i) => table.labels[i].position.set(lab[side][0], 0.785, lab[side][1]));
  rug.scale.set(2 * RX + 0.3, 2 * RZ + 0.3, 1);
  const m = L.mat;
  mat.scale.set(m.x1 - m.x0, m.z1 - m.z0, 1);
  mat.position.set((m.x0 + m.x1) / 2, 0.006, (m.z0 + m.z1) / 2);
  if (L.mode === 'bottom') matLabel.position.set(m.x0 + 0.75, 0.012, m.z0 + 0.2);
  else matLabel.position.set((m.x0 + m.x1) / 2, 0.012, m.z0 + 0.2);

  // Chairs: reuse meshes, add / remove as needed
  const want = [];
  SIDES.forEach((side) => { for (let i = 0; i < M.chairs[side]; i++) want.push([side, i]); });
  while (chairMeshes.length < want.length) {
    const c = new THREE.Mesh(geo.chair, mats.chair);
    const hit = new THREE.Mesh(geo.chairHit, mats.hit);
    c.add(hit);
    c.hit = hit;
    scene.add(c);
    hitTargets.push(hit);
    chairMeshes.push(c);
  }
  while (chairMeshes.length > want.length) {
    const c = chairMeshes.pop();
    scene.remove(c);
    hitTargets.splice(hitTargets.indexOf(c.hit), 1);
  }
  want.forEach(([side, i], k) => {
    const g = chairGeom(side, i);
    const c = chairMeshes[k];
    c.position.set(g.pos[0], 0, g.pos[1]);
    c.rotation.y = headingOf(g.inward);
    c.hit.userData = { kind: 'chair', side, idx: i };
  });

  figures.forEach((f) => { if (f.id !== skipId && !f.cur && !f.queue.length) placeAtRest(f); });
  fitCamera();
}

function fitCamera() {
  if (!renderer) return;
  const w = Math.max(1, ui.stage.clientWidth);
  const h = Math.max(1, ui.stage.clientHeight);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const m = L.mat;
  const xs = [-L.RX, L.RX, m.x0, m.x1];
  const zs = [-L.RZ, L.RZ, m.z0, m.z1];
  const x0 = Math.min(...xs) - 0.3;
  const x1 = Math.max(...xs) + 0.3;
  const z0 = Math.min(...zs) - 0.2;
  const z1 = Math.max(...zs) + 0.2;
  const pts = [];
  [x0, x1].forEach((x) => [z0, z1].forEach((z) => [0, 2.1].forEach((y) => pts.push(new THREE.Vector3(x, y, z)))));
  const target = new THREE.Vector3((x0 + x1) / 2, 0.6, (z0 + z1) / 2);
  const elev = (h > w ? 62 : 54) * (Math.PI / 180);
  const dir = new THREE.Vector3(0, Math.sin(elev), Math.cos(elev));
  const v = new THREE.Vector3();
  const fits = (d) => {
    camera.position.copy(target).addScaledVector(dir, d);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    return pts.every((p) => {
      v.copy(p).project(camera);
      return Math.abs(v.x) <= 0.97 && Math.abs(v.y) <= 0.95 && v.z < 1;
    });
  };
  const search = () => {
    let lo = 2;
    let hi = 120;
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid; else lo = mid;
    }
    fits(hi);
    return hi;
  };
  let hi = search();
  // Perspective makes the far side look small: shift the view so the scene is centered
  // on screen, then fit again (twice is plenty).
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  for (let k = 0; k < 2; k++) {
    let ax = Infinity;
    let bx = -Infinity;
    let ay = Infinity;
    let by = -Infinity;
    pts.forEach((pt) => {
      v.copy(pt).project(camera);
      ax = Math.min(ax, v.x); bx = Math.max(bx, v.x); ay = Math.min(ay, v.y); by = Math.max(by, v.y);
    });
    const halfH = hi * Math.tan((camera.fov * Math.PI) / 360);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    target.addScaledVector(right, ((ax + bx) / 2) * halfH * camera.aspect)
      .addScaledVector(up, ((ay + by) / 2) * halfH);
    hi = search();
  }
  // Name labels: about 120 px wide when there is room, never wider than a chair slot
  const pxPerUnit = h / (2 * hi * Math.tan((camera.fov * Math.PI) / 360));
  labelWidth = Math.max(0.8, Math.min(1.02, 120 / pxPerUnit));
  figures.forEach(applyPose);
  dirty = true;
}

function resize() {
  if (!renderer) return;
  const mode = L.mode;
  computeLayout();
  if (mode !== L.mode) relayout(); else fitCamera();
}

// ---------- UI ----------
function buildChairControls() {
  ui.chairs.replaceChildren();
  SIDES.forEach((side) => {
    const box = document.createElement('div');
    box.className = 'chair-ctl';
    box.dataset.side = side;
    const name = document.createElement('span');
    name.className = 'chair-side';
    name.textContent = side;
    const minus = document.createElement('button');
    minus.type = 'button';
    minus.className = 'btn chair-btn';
    minus.dataset.side = side;
    minus.dataset.delta = '-1';
    minus.textContent = '−';
    minus.setAttribute('aria-label', side + '：減少一張椅子');
    const num = document.createElement('span');
    num.className = 'chair-n';
    num.setAttribute('aria-live', 'polite');
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'btn chair-btn';
    plus.dataset.side = side;
    plus.dataset.delta = '1';
    plus.textContent = '＋';
    plus.setAttribute('aria-label', side + '：增加一張椅子');
    box.append(name, minus, num, plus);
    ui.chairs.append(box);
  });
  ui.chairs.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-delta]');
    if (b && !b.disabled) changeChairs(b.dataset.side, Number(b.dataset.delta));
  });
}

function refresh() {
  const labels = seatLabels();
  figures.forEach((f) => {
    const p = M.people.get(f.id);
    drawLabel(f, p, labels.get(f.id) || '等候', M.selected === f.id);
    f.ring.visible = M.selected === f.id;
  });

  const isBusy = busy();
  ui.chairs.querySelectorAll('.chair-ctl').forEach((box) => {
    const side = box.dataset.side;
    const n = M.chairs[side];
    const used = M.occ[side].filter(Boolean).length;
    const numEl = box.querySelector('.chair-n');
    if (numEl.dataset.n !== String(n)) {
      numEl.dataset.n = String(n);
      const unit = document.createElement('span');
      unit.className = 'chair-unit';
      unit.textContent = ' 張';
      numEl.replaceChildren(String(n), unit);
    }
    numEl.setAttribute('aria-label', side + ' ' + n + ' 張椅子，坐了 ' + used + ' 人');
    box.querySelector('[data-delta="-1"]').disabled = isBusy || glFailed || n <= 0;
    box.querySelector('[data-delta="1"]').disabled = isBusy || glFailed || n >= MAX_CHAIRS;
  });
  const seated = SIDES.reduce((a, s) => a + M.occ[s].filter(Boolean).length, 0);
  ui.standAll.disabled = isBusy || glFailed || seated === 0;

  const sel = M.selected ? M.people.get(M.selected) : null;
  const nWait = M.waiting.length;
  const freeChairs = SIDES.reduce((a, s) => a + M.occ[s].filter((x) => !x).length, 0);
  let hint;
  if (!M.people.size) hint = '名單是空的，請先回計時頁用「編輯名單」新增成員。';
  else if (sel) {
    hint = '已選「' + sel.name + '」：點位子讓他坐（有人的話，那人去等候區）。' +
      (locate(sel.id).kind === 'chair' ? '再點他一次＝坐回去。' : '再點他一次＝取消。');
  } else if (nWait) {
    hint = '等候區還有 ' + nWait + ' 人：點等候區的人，再點位子。' +
      (freeChairs < nWait ? '（椅子不夠，請按「＋」加椅子）' : '');
  } else hint = '點一個人讓他站起來，再點要坐的位子。';
  if (ui.hint.textContent !== hint) ui.hint.textContent = hint;

  ui.gender.hidden = !sel;
  if (sel) {
    ui.gender.setAttribute('aria-label', sel.name + ' 的性別');
    ui.gender.querySelectorAll('button[data-gender]').forEach((b) => {
      const on = (b.dataset.gender || null) === (sel.gender || null);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  dirty = true;
}

let toastTimer = null;
function showToast(msg, ms, kind) {
  ui.toast.textContent = msg;
  ui.toast.dataset.kind = kind || 'warn';
  ui.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.hidden = true; }, ms || 2600);
}

// ---------- Render loop (draws only while something changes) ----------
let pageOpen = false;
let dirty = true;
let rafId = 0;
let lastT = 0;

function frame(t) {
  if (!pageOpen) { rafId = 0; return; }
  rafId = requestAnimationFrame(frame);
  const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016);
  lastT = t;
  let any = false;
  figures.forEach((f) => { if (stepFigure(f, dt)) any = true; });
  const was = animating;
  animating = any;
  if (any || dirty) {
    renderer.render(scene, camera);
    dirty = any;
  }
  if (was && !any) {
    // Everyone has arrived: write the seats back as soon as nobody is waiting
    if (M.changed && !M.waiting.length) commit();
    refresh();
    renderer.render(scene, camera);
  } else if (!was && any) refresh();
}

// ---------- Page open / close (driven by app.js) ----------
function open() {
  pageOpen = true;
  loadModel();
  ui.toast.hidden = true;
  if (!initGL()) { refresh(); return; }
  figures.forEach(disposeFigure);
  figures.clear();
  M.people.forEach((p) => {
    const f = makeFigure(p);
    figures.set(p.id, f);
  });
  animating = false;
  relayout();
  refresh();
  lastT = 0;
  if (!rafId) rafId = requestAnimationFrame(frame);
}

function close() {
  pageOpen = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  ui.toast.hidden = true;
}

// 回計時: allowed only when everybody has a seat (and nobody is still walking).
function requestClose() {
  if (glFailed) return true;
  if (busy()) {
    showToast('請等大家走到位子再回計時', 1800, 'info');
    return false;
  }
  if (M.waiting.length) {
    const n = M.waiting.length;
    const free = SIDES.reduce((a, s) => a + M.occ[s].filter((x) => !x).length, 0);
    showToast('還有 ' + n + ' 人沒有位子' + (free < n ? '\n椅子不夠，請先加椅子' : ''), 3000, 'warn');
    return false;
  }
  if (M.selected) {
    // Standing at their own chair: just sit back down
    const f = figureOf(M.selected);
    M.selected = null;
    if (f) { f.queue.length = 0; f.cur = null; placeAtRest(f); }
  }
  commit();
  return true;
}

buildChairControls();
ui.standAll.addEventListener('click', standAll);
ui.gender.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-gender]');
  if (b) setGender(b.dataset.gender);
});
window.addEventListener('sharetimer:seating-open', open);
window.addEventListener('sharetimer:seating-close', close);
// Read-only helpers for automated tests: model snapshot + screen position of a person / chair.
function screenOf(x, y, z) {
  const v = new THREE.Vector3(x, y, z).project(camera);
  const r = renderer.domElement.getBoundingClientRect();
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}
const testApi = {
  state: () => ({
    chairs: { ...M.chairs },
    occ: Object.fromEntries(SIDES.map((s) => [s, M.occ[s].slice()])),
    waiting: M.waiting.slice(),
    selected: M.selected,
    busy: busy(),
    labels: Object.fromEntries(seatLabels()),
    gl: !!renderer,
  }),
  personXY: (id) => {   // center of the name label (what people tap)
    const f = figureOf(id);
    if (!f) return null;
    const p = f.label.getWorldPosition(new THREE.Vector3());
    return screenOf(p.x, p.y, p.z);
  },
  chairXY: (side, idx) => { const g = chairGeom(side, idx); return screenOf(g.pos[0], 0.5, g.pos[1]); },
  waitingXY: () => screenOf((L.mat.x0 + L.mat.x1) / 2 + (L.mode === 'bottom' ? L.mat.x1 * 0.8 : 0), 0, L.mode === 'bottom' ? (L.mat.z0 + L.mat.z1) / 2 : L.mat.z1 - 0.3),
};
window.ShareTimerSeating = { requestClose, _test: testApi };
