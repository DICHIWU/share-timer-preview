/* 小組分享計時 v13 — 3D 排位子 page (Three.js, fully offline: ./vendor only, never a CDN)

   Data
   - People live in localStorage 'shareTimer.v1' (shared with the timer, app.js):
     { id, name, done, side, seat, gender? }. v13: the name list is edited HERE (右側「☰ 名單」
     panel: add / rename / delete / 性別). `done` and any unknown field are passed through.
     side / seat are the timer's projection of the SELECTED day (people still in the waiting
     area get a temporary seat at the end of the side with the fewest people).
   - v13 four-day seating memory: 'shareTimer.days.v1'
       { version: 1, current: 1–4, days: { 1: { chairs, layout, savedAt } | null, … 4 } }
     chairs = { 前, 右, 後, 左 } (0–12), layout = { [id]: [side, chairIndex] }.
     A day without a record shows a copy of the nearest earlier saved day (nothing earlier →
     everyone in the waiting area). Any seat / chair change saves the selected day at once.
     Old data (v12 'shareTimer.seating.v1' + the sides in shareTimer.v1) becomes 第1天.
   - 'shareTimer.seating.v1' (v12) is still written as a mirror of the selected day.

   Directions (same as the timer's seat chart, seen from the camera):
     前 = far edge, left → right · 右 = right edge, far → near (右1 top) ·
     後 = near edge, left → right (後1 leftmost) · 左 = left edge, far → near (左1 top).
   World: +x = screen right, −z = far (screen top). The 講台 stands outside the 前 row. */

import * as THREE from './vendor/three.module.min.js';

const STORAGE_KEY = 'shareTimer.v1';
const SEATING_KEY = 'shareTimer.seating.v1';
const DAYS_KEY = 'shareTimer.days.v1';
const DAY_COUNT = 4;
const SIDES = ['前', '右', '後', '左'];
const DEFAULT_CHAIRS = 3;
const MAX_CHAIRS = 12;
const MAX_NAME_LEN = 30;

// ---------- Geometry constants (world units ≈ meters) ----------
const SP = 1.1;          // chair spacing along a side
const CD = 0.62;         // table edge → chair center
const AISLE = 0.8;       // chair center → walking aisle (outer ring)
const FRONT = 0.36;      // chair center → where a person stands (toward the table)
const SEAT_BACK = 0.04;  // hips sit slightly behind the chair center
const WSP_X = 1.3;       // waiting-area slot spacing (v14: 1.05 → v15: wider, easier to tap)
const WSP_Z = 1.1;       // (v14: 0.9)
const WAIT_OUT = 0.75;    // v15: rug edge → first waiting column (people stand just off the rug)
const WAIT_ZIG = 0.4;     // v15: sideways step of every other person in a waiting column
const WAIT_SIDES = ['L', 'R']; // v15: waiting people stand outside the rug, half left, half right
const TABLE_Y = 0.64;    // table top (low: the little people are short)
const CHAIR_Y = 0.34;    // chair seat top
// Cute figure: round body, big round head, short arms and legs
const HIP_STAND = 0.31;
const HIP_SIT = 0.40;
const HEAD_Y = 0.92;     // head center above the hips
const LABEL_Y = 0.04;    // name tag at hip level: the round tummy, arms and face stay visible
// 講台 (outside the 前 row, beyond the aisle)
const POD_GAP = 0.4;     // aisle → platform front edge
const POD_D = 1.3;       // platform depth
const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const WALK_SPEED = reduceMotion ? 5 : 3.2;     // units / s at 1× (v14: faster than v13's 2.1)
const DAY_WALK = 1.7;                          // day switch: everyone walks a bit faster
const POSE_TIME = reduceMotion ? 0.16 : 0.28;  // stand up / sit down (v14: was 0.42)
const SPEED_KEY = 'shareTimer.seatingSpeed.v1'; // v14: 1 / 2 / 4 = speed multiplier, 0 = 瞬移
const INSTANT = 0;                             // 瞬移: no animation, everyone appears at once
const SPEEDS = [1, 2, 4, INSTANT];

const COLORS = { m: 0x3b82f6, f: 0xef4444, none: 0xf1f5f9 };
const LABEL_BORDER = { m: '#2563eb', f: '#dc2626', none: '#94a3b8' };
const HOVER_COLOR = 0x22d3ee;  // v14: mouse hover (cyan; selected stays yellow)

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const ui = {
  page: $('seatingPage'),
  stage: $('seatingStage'),
  hint: $('seatingHint'),
  days: $('seatingDays'),
  chairs: $('seatingChairs'),
  standAll: $('seatingStandAll'),
  speed: $('seatingSpeed'),
  resetView: $('seatingResetView'),
  goOut: $('seatingGoOut'),
  toast: $('seatingToast'),
  error: $('seatingError'),
  panelBtn: $('seatingPanelBtn'),
  panelBtnLabel: $('seatingPanelBtnLabel'),
  panel: $('seatingPanel'),
  panelClose: $('seatingPanelClose'),
  backdrop: $('seatingBackdrop'),
  count: $('seatingCount'),
  addForm: $('seatingAddForm'),
  addInput: $('seatingAddInput'),
  list: $('seatingList'),
  empty: $('seatingEmpty'),
  dayTitle: $('seatingDayTitle'),
  dayStatus: $('seatingDayStatus'),
  clearDay: $('seatingClearDay'),
  confirm: $('seatingConfirm'),
  confirmTitle: $('seatingConfirmTitle'),
  confirmMsg: $('seatingConfirmMsg'),
  confirmYes: $('seatingConfirmYes'),
  confirmNo: $('seatingConfirmNo'),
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
const cleanName = (name) => String(name).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LEN);

let idSeq = 0;
function uid() {
  return Date.now().toString(36) + '-s' + (idSeq++).toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

// People from shareTimer.v1 (valid entries, first occurrence of each id).
function readPeopleList() {
  const data = readJSON(STORAGE_KEY);
  const seen = new Set();
  return (data && Array.isArray(data.people) ? data.people : [])
    .filter((p) => {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string') return false;
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
}

// ---------- Four-day seating store ----------
function cleanChairs(c) {
  const out = {};
  SIDES.forEach((s) => {
    const n = Number(c && c[s]);
    out[s] = Number.isInteger(n) && n >= 0 ? Math.min(n, MAX_CHAIRS) : DEFAULT_CHAIRS;
  });
  return out;
}
function cleanLayout(l) {
  const out = {};
  if (l && typeof l === 'object') {
    Object.keys(l).forEach((id) => {
      const v = l[id];
      if (Array.isArray(v) && isSide(v[0]) && Number.isInteger(v[1]) && v[1] >= 0) out[id] = [v[0], v[1]];
    });
  }
  return out;
}
function cleanRec(r) {
  if (!r || typeof r !== 'object' || !r.chairs || typeof r.chairs !== 'object') return null;
  return { chairs: cleanChairs(r.chairs), layout: cleanLayout(r.layout), savedAt: Number(r.savedAt) || 0 };
}

let D = null; // { current, days: { 1..4: rec | null } }

function readDays() {
  const d = readJSON(DAYS_KEY);
  if (!d || typeof d !== 'object' || !d.days || typeof d.days !== 'object') return null;
  const days = {};
  for (let i = 1; i <= DAY_COUNT; i++) days[i] = cleanRec(d.days[i]);
  const cur = Number(d.current);
  return { current: Number.isInteger(cur) && cur >= 1 && cur <= DAY_COUNT ? cur : 1, days };
}
function writeDays() {
  if (D) writeJSON(DAYS_KEY, { version: 1, current: D.current, days: D.days });
}

// v12 / v11 data → { chairs, occ, waiting }: the sides in shareTimer.v1 + the v12 chair
// layout (shareTimer.seating.v1). Sides with more people than chairs grow to fit.
function modelFromV1(list) {
  const cfg = readJSON(SEATING_KEY) || {};
  const savedChairs = cfg.chairs && typeof cfg.chairs === 'object' ? cfg.chairs : {};
  const savedLayout = cfg.layout && typeof cfg.layout === 'object' ? cfg.layout : {};
  const bySide = { 前: [], 右: [], 後: [], 左: [] };
  const waiting = [];
  list.forEach((p, i) => {
    if (isSide(p.side)) bySide[p.side].push({ id: p.id, seat: Number.isFinite(p.seat) ? p.seat : Infinity, i });
    else waiting.push(p.id);
  });
  const chairs = {};
  const occ = {};
  SIDES.forEach((side) => {
    const members = bySide[side].sort((a, b) => a.seat - b.seat || a.i - b.i).map((x) => x.id);
    const saved = Number(savedChairs[side]);
    const n = Math.min(MAX_CHAIRS, Math.max(members.length,
      Number.isInteger(saved) && saved >= 0 ? Math.min(saved, MAX_CHAIRS) : DEFAULT_CHAIRS));
    chairs[side] = n;
    occ[side] = new Array(n).fill(null);
    // Re-use each person's saved chair if it still matches this side's order;
    // otherwise pack them onto chairs 1..k in their saved order.
    const idx = members.map((id) => {
      const s = savedLayout[id];
      return Array.isArray(s) && s[0] === side && Number.isInteger(s[1]) ? s[1] : -1;
    });
    const ok = idx.every((v, k) => v >= 0 && v < n && (k === 0 || v > idx[k - 1]));
    members.forEach((id, k) => {
      const at = ok ? idx[k] : k;
      if (at < n) occ[side][at] = id; else waiting.push(id);
    });
  });
  return { chairs, occ, waiting };
}

function recOf(chairs, occ) {
  const layout = {};
  SIDES.forEach((side) => occ[side].forEach((id, i) => { if (id) layout[id] = [side, i]; }));
  return { chairs: { ...chairs }, layout, savedAt: Date.now() };
}

// First v13 run: today's seats (v12 data) become 第1天. Needs shareTimer.v1 to exist
// (a fresh install writes it when 排位子 opens), so it is also called from open().
function ensureDays() {
  if (D) return;
  D = readDays();
  if (D) return;
  if (readJSON(STORAGE_KEY) === null) return;
  const m = modelFromV1(readPeopleList());
  D = { current: 1, days: { 1: recOf(m.chairs, m.occ), 2: null, 3: null, 4: null } };
  writeDays();
}

// Nearest saved day at or before n.
function sourceDay(n) {
  for (let k = n; k >= 1; k--) if (D.days[k]) return k;
  return 0;
}

// ---------- Model ----------
const M = {
  people: new Map(),                   // id → { id, name, gender } (list order)
  chairs: { 前: DEFAULT_CHAIRS, 右: DEFAULT_CHAIRS, 後: DEFAULT_CHAIRS, 左: DEFAULT_CHAIRS },
  occ: { 前: [], 右: [], 後: [], 左: [] }, // chair index → person id | null
  waiting: [],                         // ids in the waiting area (arrival order)
  slotOf: new Map(),                   // id → waiting slot { side: 'L' | 'R', i } (kept while waiting)
  selected: null,
  changed: false,                      // seats moved by the last action (→ save the day)
};

function modelFromRec(rec) {
  const chairs = { ...rec.chairs };
  const occ = {};
  SIDES.forEach((s) => { occ[s] = new Array(chairs[s]).fill(null); });
  const waiting = [];
  M.people.forEach((p, id) => {
    const v = rec.layout[id];
    if (v && v[1] < chairs[v[0]] && !occ[v[0]][v[1]]) occ[v[0]][v[1]] = id;
    else waiting.push(id); // added after that day was saved (or lost their chair)
  });
  return { chairs, occ, waiting };
}

// No saved day at or before this one: everyone starts in the waiting area.
function modelEmpty() {
  const per = Math.min(MAX_CHAIRS, Math.max(DEFAULT_CHAIRS, Math.ceil(M.people.size / 4)));
  const chairs = {};
  const occ = {};
  SIDES.forEach((s) => { chairs[s] = per; occ[s] = new Array(per).fill(null); });
  return { chairs, occ, waiting: Array.from(M.people.keys()) };
}

function modelForDay(n) {
  const k = sourceDay(n);
  return k ? modelFromRec(D.days[k]) : modelEmpty();
}

function setModel(next, keepSlots) {
  const oldSlots = M.slotOf;
  M.chairs = next.chairs;
  M.occ = next.occ;
  M.waiting = next.waiting.slice();
  M.slotOf = new Map();
  M.selected = null;
  M.changed = false;
  if (keepSlots) M.waiting.forEach((id) => { if (keepSlots.has(id) && oldSlots.has(id)) M.slotOf.set(id, oldSlots.get(id)); });
  M.waiting.forEach((id) => { if (!M.slotOf.has(id)) M.slotOf.set(id, freeSlot()); });
}

function loadModel() {
  ensureDays();
  if (!D) D = { current: 1, days: { 1: null, 2: null, 3: null, 4: null } };
  M.people = new Map();
  readPeopleList().forEach((p) => {
    M.people.set(p.id, { id: p.id, name: cleanName(p.name) || '成員', gender: isGender(p.gender) ? p.gender : null });
  });
  M.slotOf = new Map();
  setModel(modelForDay(D.current));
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

// v15: people without a chair stand on the floor just outside the rug — half on the left,
// half on the right (whoever arrives goes to the side with fewer people waiting).
function freeSlot() {
  const n = { L: 0, R: 0 };
  M.slotOf.forEach((v) => { n[v.side]++; });
  const side = n.R < n.L ? 'R' : 'L';
  const used = new Set();
  M.slotOf.forEach((v) => { if (v.side === side) used.add(v.i); });
  let i = 0;
  while (used.has(i)) i++;
  return { side, i };
}
function addWaiting(id) {
  if (!M.waiting.includes(id)) M.waiting.push(id);
  if (!M.slotOf.has(id)) M.slotOf.set(id, freeSlot());
}
// After someone is deleted: renumber each side 0, 1, 2… in the same order (no holes).
function compactSlots() {
  WAIT_SIDES.forEach((side) => {
    const ids = [...M.slotOf.keys()].filter((id) => M.slotOf.get(id).side === side)
      .sort((a, b) => M.slotOf.get(a).i - M.slotOf.get(b).i);
    ids.forEach((id, i) => M.slotOf.set(id, { side, i }));
  });
}
function removeWaiting(id) {
  M.waiting = M.waiting.filter((x) => x !== id);
  M.slotOf.delete(id);
}
const freeChairCount = () => SIDES.reduce((a, s) => a + M.occ[s].filter((x) => !x).length, 0);

const notify = () => window.dispatchEvent(new CustomEvent('sharetimer:people-changed'));

// Write the list (names, gender) + the selected day's seats into shareTimer.v1 so the timer
// always shows the selected day. The timer has no "no seat" state: anyone still waiting gets
// a temporary seat at the end of the side with the fewest people (回計時 is blocked until
// everyone really has a seat, so normally nobody is waiting here).
function writePeople() {
  const data = readJSON(STORAGE_KEY);
  const base = data && typeof data === 'object' && !Array.isArray(data) ? data : { version: 1 };
  const stored = Array.isArray(base.people) ? base.people.filter((p) => p && typeof p === 'object') : [];
  const byId = new Map(stored.map((p) => [p.id, p]));
  const counts = { 前: 0, 右: 0, 後: 0, 左: 0 };
  const rows = [];
  const placed = new Set();
  SIDES.forEach((side) => M.occ[side].forEach((id) => {
    if (id && M.people.has(id)) { rows.push([id, side, ++counts[side]]); placed.add(id); }
  }));
  const rest = M.waiting.filter((id) => M.people.has(id) && !placed.has(id));
  M.people.forEach((p, id) => { if (!placed.has(id) && !rest.includes(id)) rest.push(id); });
  rest.forEach((id) => {
    let best = SIDES[0];
    SIDES.forEach((s) => { if (counts[s] < counts[best]) best = s; });
    rows.push([id, best, ++counts[best]]);
  });
  rows.sort((a, b) => SIDES.indexOf(a[1]) - SIDES.indexOf(b[1]) || a[2] - b[2]);
  base.people = rows.map(([id, side, seat]) => {
    const person = M.people.get(id);
    const o = { ...(byId.get(id) || { done: false }), id, name: person.name, side, seat };
    if (typeof o.done !== 'boolean') o.done = false;
    if (isGender(person.gender)) o.gender = person.gender; else delete o.gender;
    return o;
  });
  if (base.version === undefined) base.version = 1;
  writeJSON(STORAGE_KEY, base);
  // v12 mirror (chairs + who sits where) of the selected day
  const rec = recOf(M.chairs, M.occ);
  writeJSON(SEATING_KEY, { version: 1, chairs: rec.chairs, layout: rec.layout });
  notify();
}

// Save the selected day's chairs + seats (called on every change).
function saveDay() {
  if (!D) return;
  D.days[D.current] = recOf(M.chairs, M.occ);
  writeDays();
}

function persistSeats() {
  M.changed = false;
  saveDay();
  writePeople();
}

// ---------- Layout ----------
const L = {
  TX: 2, TZ: 2, RX: 3, RZ: 3,       // table half extents, aisle ring half extents
  mat: { x0: 0, x1: 0, z0: 0, z1: 0 }, // v15: floor area the waiting people may use (for the camera)
  rows: 1,                          // waiting people per column (along z, the rug's length)
  cols: 1,                          // columns on each side (outward from the rug)
};

function computeLayout() {
  const nx = Math.max(M.chairs['前'], M.chairs['後'], 2);
  const nz = Math.max(M.chairs['右'], M.chairs['左'], 2);
  L.TX = (nx * SP) / 2 + 0.05;
  L.TZ = (nz * SP) / 2 + 0.05;
  L.RX = L.TX + CD + AISLE;
  L.RZ = L.TZ + CD + AISLE;
  // Waiting columns run along the rug's left and right edges. Room for half of everyone on
  // each side (sized for the whole list, so nobody moves when others sit down or stand up).
  const half = Math.ceil(Math.max(M.people.size, 1) / 2);
  L.rows = Math.max(3, Math.floor((2 * L.RZ + 0.3) / WSP_Z));
  // Portrait screens have height to spare but little width: one long column per side.
  const w = ui.stage.clientWidth;
  const h = ui.stage.clientHeight;
  if (w && h && h > w) L.rows = Math.max(L.rows, half);
  let maxI = 0;
  M.slotOf.forEach((v) => { maxI = Math.max(maxI, v.i); });
  L.cols = Math.max(1, Math.ceil(half / L.rows), Math.floor(maxI / L.rows) + 1);
  const outer = L.RX + 0.15 + WAIT_OUT + (L.cols - 1) * WSP_X + WAIT_ZIG + 0.5;
  const halfZ = Math.max(L.RZ + 0.15, ((L.rows - 1) * WSP_Z) / 2 + 0.5);
  L.mat = { x0: -outer, x1: outer, z0: -halfZ, z1: halfZ };
}

// 講台 platform: centered on the 前 side, beyond the aisle.
function podiumZ() { return -(L.RZ + POD_GAP + POD_D / 2); }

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

// Waiting slot { side, i } → floor position: the column nearest the rug fills first (far → near),
// then the next column further out.
function slotPos(slot) {
  const c = Math.floor(slot.i / L.rows);
  const r = slot.i % L.rows;
  // Zigzag down the column (seen on screen): 1st a step right, 2nd a step left, 3rd right, …
  // so neighbours' heads and name tags don't pile up (the 1st lines up with the 3rd, 5th…).
  const zig = r % 2 ? -WAIT_ZIG : WAIT_ZIG;
  const x = L.RX + 0.15 + WAIT_OUT + c * WSP_X;
  return [(slot.side === 'L' ? -x : x) + zig, (r - (L.rows - 1) / 2) * WSP_Z];
}
// Waiting people face the table.
const slotHeading = (slot) => (slot.side === 'L' ? Math.PI / 2 : -Math.PI / 2);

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
let podium;
let labelWidth = 0.95;
let hoverMark = null;
const view = { yaw: 0, elev: null }; // v14: camera orbit (elev null = default for the screen shape)
const ELEV_MIN = 25 * (Math.PI / 180);
const ELEV_MAX = 88 * (Math.PI / 180);
const DRAG_START = 10;               // px before a press becomes a drag (taps stay taps)
let lastPointer = null; // last mouse position over the canvas (null = not hovering)
let hover = null;       // { kind: 'person', id } | { kind: 'chair', side, idx }

const geo = {};
const mats = {};

// Several geometries merged into one (position + normal only): one draw call.
function mergeGeos(list) {
  const pos = [];
  const nor = [];
  const idx = [];
  let off = 0;
  list.forEach((g) => {
    const p = g.attributes.position;
    pos.push(...p.array);
    nor.push(...g.attributes.normal.array);
    if (g.index) g.index.array.forEach((i) => idx.push(i + off));
    else for (let i = 0; i < p.count; i++) idx.push(i + off);
    off += p.count;
    g.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setIndex(idx);
  return out;
}
function mergedBoxes(specs) {
  return mergeGeos(specs.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)));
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

const FONT = '-apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';

function flatText(text, size, color) {
  const tex = textTexture((g, w, h) => {
    g.fillStyle = color;
    g.font = '700 ' + Math.round(h * 0.78) + 'px ' + FONT;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + h * 0.04);
  }, 256, 128);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size * 2, size),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;   // lies flat, reads upright from the camera
  return m;
}

// 講台: a low platform + a lectern whose front (facing the room / camera) reads 「講台」.
// Not in hitTargets: it never takes a tap from the 前 row.
function makePodium() {
  const g = new THREE.Group();
  const dark = new THREE.MeshLambertMaterial({ color: 0x6b3f1d });
  const wood = new THREE.MeshLambertMaterial({ color: 0xa8662f });
  const platform = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.14, POD_D), dark);
  platform.position.y = 0.07;
  g.add(platform);
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.92, 0.6), wood);
  body.position.set(0, 0.14 + 0.46, -0.05);
  g.add(body);
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.07, 0.76), dark);
  top.position.set(0, 0.14 + 0.92 + 0.03, -0.05);
  top.rotation.x = 0.12;
  g.add(top);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.16, 0.6), new THREE.MeshBasicMaterial({
    map: textTexture((c, w, h) => {
      c.fillStyle = '#991b1b';
      c.beginPath();
      if (c.roundRect) c.roundRect(4, 4, w - 8, h - 8, 26); else c.rect(4, 4, w - 8, h - 8);
      c.fill();
      c.lineWidth = 8;
      c.strokeStyle = '#fde68a';
      c.stroke();
      c.fillStyle = '#fff7ed';
      c.font = '800 ' + Math.round(h * 0.62) + 'px ' + FONT;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('講台', w / 2, h / 2 + h * 0.04);
    }, 256, 132),
  }));
  sign.position.set(0, 0.14 + 0.47, -0.05 + 0.301);
  g.add(sign);
  g.add(makeSpeaker());
  g.add(makeBoard());
  return g;
}

// v15: a black electronic whiteboard on a stand behind the 講台, showing 「心成能量學」.
// Decoration only (never tappable).
const BOARD_W = 3.4;
const BOARD_TOP = 2.55;
const BOARD_Z = -POD_D / 2 - 0.2; // just behind the platform (podium-local)
function makeBoard() {
  const g = new THREE.Group();
  g.position.z = BOARD_Z;
  const metal = new THREE.MeshLambertMaterial({ color: 0x4b5563 });
  const h = 1.75;
  const y0 = BOARD_TOP - h;          // bottom edge of the screen
  const frame = new THREE.Mesh(new THREE.BoxGeometry(BOARD_W, h, 0.1), new THREE.MeshLambertMaterial({ color: 0x1f2937 }));
  frame.position.y = y0 + h / 2;
  g.add(frame);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_W - 0.16, h - 0.16), new THREE.MeshBasicMaterial({
    map: textTexture((c, w, hh) => {
      c.fillStyle = '#05070c';
      c.fillRect(0, 0, w, hh);
      c.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      c.lineWidth = 6;
      c.strokeRect(10, 10, w - 20, hh - 20);
      c.fillStyle = '#fde68a';
      c.font = '800 ' + Math.round(hh * 0.3) + 'px ' + FONT;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('心成能量學', w / 2, hh / 2 + hh * 0.02);
    }, 1024, 512),
  }));
  screen.position.set(0, y0 + h / 2, 0.051);
  g.add(screen);
  // Stand: two posts + feet
  [-1, 1].forEach((sx) => {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, y0 + 0.1, 0.08), metal);
    post.position.set(sx * (BOARD_W / 2 - 0.35), (y0 + 0.1) / 2, -0.08);
    g.add(post);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.05, 0.6), metal);
    foot.position.set(sx * (BOARD_W / 2 - 0.35), 0.025, -0.08);
    g.add(foot);
  });
  return g;
}

// v14: 大明哥 stands on the 講台 beside the lectern, facing the room, with gray hair and a
// long microphone (about an arm long). Decoration only: not in the list, never tappable.
function makeSpeaker() {
  const suit = new THREE.MeshLambertMaterial({ color: 0x475569 });
  const skin = new THREE.MeshLambertMaterial({ color: 0xfcd9b6 });
  const hairMat = new THREE.MeshLambertMaterial({ color: 0x9ca3af });
  const micMat = new THREE.MeshLambertMaterial({ color: 0xe5e7eb });     // silver handle (shows on the dark suit)
  const micHeadMat = new THREE.MeshLambertMaterial({ color: 0x111827 }); // black grille

  const root = new THREE.Group();
  root.position.set(1.0, 0.14, 0.05); // on the platform, right of the lectern
  root.scale.setScalar(1.15);         // a little bigger than everyone: he's the host
  const hips = new THREE.Group();
  hips.position.y = HIP_STAND;
  root.add(hips);
  const add = (geom, m, parent, x, y, z) => {
    const o = new THREE.Mesh(geom, m);
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  };
  add(geo.body, suit, hips, 0, 0, 0);
  const head = new THREE.Group();
  head.position.y = HEAD_Y;
  hips.add(head);
  add(geo.head, skin, head, 0, 0, 0);
  // Gray hair: a cap over the top and back of the head, the face stays clear
  const hair = add(new THREE.SphereGeometry(0.33, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.42), hairMat, head, 0, 0.01, -0.02);
  hair.rotation.x = -0.35;
  const shadow = new THREE.Mesh(geo.shadow, mats.shadow);
  shadow.position.y = 0.008;
  root.add(shadow);

  const limb = (x, y, g) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    hips.add(pivot);
    add(g, suit, pivot, 0, 0, 0);
    return pivot;
  };
  limb(-0.12, 0.02, geo.leg);
  limb(0.12, 0.02, geo.leg);
  // v15 pose: his left hand (+x: he faces the room) holds the mic in front of his chest,
  // straight up to his mouth; his right arm is folded across his chest under it.
  const armTo = (shoulder, hand) => {
    const d = hand.distanceTo(shoulder);
    const pivot = new THREE.Group();
    pivot.position.copy(shoulder);
    pivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), hand.clone().sub(shoulder).normalize());
    hips.add(pivot);
    add(new THREE.CapsuleGeometry(0.075, Math.max(0.01, d - 0.15), 4, 10).translate(0, -d / 2, 0), suit, pivot, 0, 0, 0);
  };
  // Two-part arms (upper arm, round elbow, forearm, hand) so the bends look natural.
  const joint = (v, m) => add(new THREE.SphereGeometry(0.08, 12, 10), m, hips, v.x, v.y, v.z);
  const bentArm = (shoulder, elbow, hand) => {
    armTo(shoulder, elbow);
    joint(elbow, suit);
    armTo(elbow, hand);
    joint(hand, skin);
  };
  const micHand = new THREE.Vector3(0.09, 0.44, 0.38);
  bentArm(new THREE.Vector3(0.3, 0.5, 0), new THREE.Vector3(0.33, 0.22, 0.16), micHand);            // left: holds the mic
  bentArm(new THREE.Vector3(-0.3, 0.5, 0), new THREE.Vector3(-0.32, 0.24, 0.2), new THREE.Vector3(0.22, 0.29, 0.34)); // right: folded across
  const len = 0.44; // about an arm long, straight up to the mouth
  const mic = new THREE.Group();
  mic.position.set(micHand.x - 0.02, micHand.y - 0.06, micHand.z + 0.04);
  add(new THREE.CylinderGeometry(0.03, 0.04, len, 12).translate(0, len / 2, 0), micMat, mic, 0, 0, 0);
  add(new THREE.SphereGeometry(0.09, 16, 12), micHeadMat, mic, 0, len, 0);
  hips.add(mic);

  // Name tag (same style as everyone's, gold; drawn on top like the others)
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 112;
  const c = canvas.getContext('2d');
  c.beginPath();
  if (c.roundRect) c.roundRect(5, 5, 310, 102, 26); else c.rect(5, 5, 310, 102);
  c.fillStyle = '#fef3c7';
  c.fill();
  c.lineWidth = 8;
  c.strokeStyle = '#d97706';
  c.stroke();
  c.fillStyle = '#7c2d12';
  c.font = '800 64px ' + FONT;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('大明哥', 160, 60);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
  label.scale.set(0.85, 0.85 * 112 / 320, 1);
  label.position.set(0, -0.3, 0.1); // at his feet: the mic and his face stay visible
  label.renderOrder = 10;
  hips.add(label);
  return root;
}

function initGL() {
  if (renderer || glFailed) return !!renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
  } catch (e) {
    glFailed = true;
    ui.error.textContent = '這台裝置無法顯示 3D 畫面（WebGL 無法使用）。名單仍可在右上角「☰ 名單」編輯；請按「回計時」。';
    ui.error.hidden = false;
    return false;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.className = 'seating-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D 座位：中間是桌子，四邊是前、右、後、左的椅子，前面外側是講台；點人再點位子就能換位子');
  ui.stage.prepend(canvas);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0f172a);
  camera = new THREE.PerspectiveCamera(28, 1, 0.1, 300); // narrow: the near edge isn't blown up
  raycaster = new THREE.Raycaster();

  scene.add(new THREE.HemisphereLight(0xffffff, 0x3b4a61, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 9, 6);
  scene.add(sun);

  // Shared geometries / materials (16 people × 6 small meshes (v14: no eyes / cheeks) stays cheap on an iPad)
  geo.body = new THREE.CapsuleGeometry(0.29, 0.16, 6, 16);  // round tummy, 0.74 tall
  geo.body.translate(0, 0.32, 0);                            // hips at −0.05 … 0.69
  geo.head = new THREE.SphereGeometry(0.31, 22, 16);         // big round head
  geo.arm = new THREE.CapsuleGeometry(0.07, 0.13, 4, 8);     // short arm, pivot at the shoulder
  geo.arm.translate(0, -0.135, 0);
  geo.leg = new THREE.CapsuleGeometry(0.09, 0.12, 4, 10);    // short leg, pivot at the hip
  geo.leg.translate(0, -0.15, 0);
  geo.hit = new THREE.CylinderGeometry(0.4, 0.4, 1.75, 8);
  geo.hit.translate(0, 0.875, 0);
  geo.shadow = new THREE.CircleGeometry(0.34, 20);
  geo.shadow.rotateX(-Math.PI / 2);
  geo.ring = new THREE.RingGeometry(0.4, 0.54, 40);
  geo.ring.rotateX(-Math.PI / 2);
  // Chair (low, for the short little people), facing +z (backrest at −z)
  const sy = CHAIR_Y - 0.03;
  geo.chair = mergedBoxes([
    [0.5, 0.06, 0.48, 0, sy, 0],                   // seat
    [0.5, 0.44, 0.05, 0, sy + 0.25, -0.215],       // backrest
    [0.05, sy, 0.05, -0.21, sy / 2, -0.2],         // legs
    [0.05, sy, 0.05, 0.21, sy / 2, -0.2],
    [0.05, sy, 0.05, -0.21, sy / 2, 0.2],
    [0.05, sy, 0.05, 0.21, sy / 2, 0.2],
  ]);
  geo.chairHit = new THREE.BoxGeometry(0.9, 1.1, 0.9);
  geo.chairHit.translate(0, 0.55, 0);

  mats.body = {
    m: new THREE.MeshLambertMaterial({ color: COLORS.m }),
    f: new THREE.MeshLambertMaterial({ color: COLORS.f }),
    none: new THREE.MeshLambertMaterial({ color: COLORS.none }),
  };
  mats.chair = new THREE.MeshLambertMaterial({ color: 0x9a6b3f });
  mats.hit = new THREE.MeshBasicMaterial({ visible: false });
  mats.shadow = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });
  mats.ring = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide });
  // v14 hover: a glowing chair + a floor ring + a bobbing arrow above the target
  mats.chairHover = new THREE.MeshBasicMaterial({ color: HOVER_COLOR });
  mats.hoverRing = new THREE.MeshBasicMaterial({ color: HOVER_COLOR, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false });
  geo.hoverRing = new THREE.RingGeometry(0.46, 0.62, 40);
  geo.hoverRing.rotateX(-Math.PI / 2);
  geo.arrow = new THREE.ConeGeometry(0.16, 0.3, 16);
  geo.arrow.rotateX(Math.PI); // point down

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
  table.top.position.y = TABLE_Y - 0.035;
  table.add(table.top);
  table.legs = [0, 1, 2, 3].map(() => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.09, TABLE_Y - 0.07, 0.09), wood);
    leg.position.y = (TABLE_Y - 0.07) / 2;
    table.add(leg);
    return leg;
  });
  table.labels = SIDES.map((side) => {
    const t = flatText(side, 0.34, 'rgba(92, 52, 20, 0.85)');
    t.position.y = TABLE_Y + 0.005;
    table.add(t);
    return t;
  });
  scene.add(table);

  podium = makePodium();
  scene.add(podium);

  // v15: no separate waiting mat — people without a chair stand on the floor beside the rug.

  hoverMark = new THREE.Group();
  const hr = new THREE.Mesh(geo.hoverRing, mats.hoverRing);
  hr.position.y = 0.02;
  hr.renderOrder = 2;
  hoverMark.add(hr);
  hoverMark.arrow = new THREE.Mesh(geo.arrow, mats.chairHover);
  hoverMark.add(hoverMark.arrow);
  hoverMark.visible = false;
  scene.add(hoverMark);

  // Taps (pointer events cover mouse, touch and pen)
  // Taps pick; press-and-drag (mouse, finger or pen) turns the view around the room.
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    down = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, id: e.pointerId, drag: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id) return;
    if (!down.drag && Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_START) {
      down.drag = true;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not capturable: fine */ }
      canvas.classList.add('is-dragging');
      lastPointer = null;
      updateHover();
    }
    if (!down.drag) return;
    orbit(e.clientX - down.lx, e.clientY - down.ly);
    down.lx = e.clientX;
    down.ly = e.clientY;
  });
  const endDrag = () => { down = null; canvas.classList.remove('is-dragging'); };
  canvas.addEventListener('pointerup', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const tap = !down.drag;
    endDrag();
    if (tap) onTap(e.clientX, e.clientY);
  });
  canvas.addEventListener('pointercancel', endDrag);
  // v14: mouse / pen hover shows what a click would pick (touch has no hover)
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || (down && down.drag)) return;
    lastPointer = { x: e.clientX, y: e.clientY };
    updateHover();
  });
  canvas.addEventListener('pointerleave', () => { lastPointer = null; updateHover(); });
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
  const mesh = (g, parent, x, y, z, m) => {
    const o = new THREE.Mesh(g, m || body);
    o.position.set(x, y, z);
    parent.add(o);
    if (!m) meshes.push(o);
    return o;
  };
  mesh(geo.body, hips, 0, 0, 0);
  const head = new THREE.Group();
  head.position.y = HEAD_Y;
  hips.add(head);
  mesh(geo.head, head, 0, 0, 0);
  const limb = (x, y, g) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    hips.add(pivot);
    mesh(g, pivot, 0, 0, 0);
    return pivot;
  };
  const armL = limb(-0.3, 0.5, geo.arm);
  const armR = limb(0.3, 0.5, geo.arm);
  const legL = limb(-0.12, 0.02, geo.leg);
  const legR = limb(0.12, 0.02, geo.leg);

  // Name tag on the tummy: a camera-facing label drawn over everything (always readable)
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 128;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
  label.position.set(0, LABEL_Y, 0);
  label.renderOrder = 10;
  label.userData = { kind: 'person', id: person.id };
  hips.add(label);
  labelTargets.push(label);

  const hit = new THREE.Mesh(geo.hit, mats.hit);
  hit.userData = { kind: 'person', id: person.id };
  root.add(hit);
  hitTargets.push(hit);

  scene.add(root);
  return {
    id: person.id, root, hips, head, ring, meshes, armL, armR, legL, legR, label, canvas, tex, hit,
    pos: [0, 0], heading: 0, sit: 0, walk: 0, phase: 0,
    queue: [], cur: null, labelKey: '', fromChair: null,
  };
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

function drawLabel(f, person, seat, selected, hovered) {
  const key = person.name + '|' + seat + '|' + (person.gender || '') + '|' + selected + '|' + hovered;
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
  g.fillStyle = selected ? '#fde047' : hovered ? '#a5f3fc' : 'rgba(255, 255, 255, 0.95)';
  g.fill();
  g.lineWidth = hovered ? 10 : 8;
  g.strokeStyle = hovered ? '#0891b2' : LABEL_BORDER[person.gender || 'none'];
  g.stroke();

  const font = (px) => '700 ' + px + 'px ' + FONT;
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
  if (!f) return;
  const m = mats.body[gender || 'none'];
  f.meshes.forEach((mesh) => { mesh.material = m; });
}

function applyPose(f) {
  const s = f.sit;
  const w = f.walk;
  const sn = Math.sin(f.phase);
  const swing = sn * 0.75 * w;
  f.root.position.set(f.pos[0], 0, f.pos[1]);
  f.root.rotation.y = f.heading;
  f.hips.position.y = HIP_STAND + (HIP_SIT - HIP_STAND) * s + Math.abs(sn) * 0.05 * w;
  f.hips.rotation.z = sn * 0.07 * w;                    // little waddle
  f.head.rotation.z = -sn * 0.05 * w;
  f.legL.rotation.x = -1.45 * s + swing;
  f.legR.rotation.x = -1.45 * s - swing;
  f.armL.rotation.x = -0.55 * s - swing * 1.1;
  f.armR.rotation.x = -0.55 * s + swing * 1.1;
  f.armL.rotation.z = -0.38;                            // stubby arms stick out a bit
  f.armR.rotation.z = 0.38;
  const lw = labelWidth * (f.hovered ? 1.25 : 1); // v14: a hovered name tag grows
  f.label.scale.set(lw, lw * 0.4, 1);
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
  const slot = M.slotOf.get(id) || { side: 'L', i: 0 };
  return { pos: slotPos(slot), heading: slotHeading(slot), sit: 0 };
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
function planWalk(f, dest, delay, speed) {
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
    end = [{ t: 'turn', to: slotHeading(M.slotOf.get(f.id)) }];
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
  acts.push({ t: 'walk', pts: clean, speed: speed || 1 }, ...end, { t: 'rest' });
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
      const speed = WALK_SPEED * (a.speed || 1);
      f.walk = Math.min(1, f.walk + dt * 5);
      if (dist > 1e-4) {
        const want = Math.atan2(dx, dz);
        const d = angleDiff(f.heading, want);
        f.heading += Math.sign(d) * Math.min(Math.abs(d), dt * 12);
      }
      const can = speed * budget;
      if (can >= dist) {
        f.pos = target.slice();
        f.phase += dist * 7;
        budget -= dist / speed;
        a.i++;
        if (a.i >= a.pts.length) f.cur = null;
      } else {
        f.pos = [f.pos[0] + (dx / dist) * can, f.pos[1] + (dz / dist) * can];
        f.phase += can * 7;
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
// v14: someone still walking / standing up can't be picked until they arrive; everybody else
// can be selected and moved while others walk.
function isMoving(id) {
  const f = figures.get(id);
  return !!(f && (f.cur || f.queue.length));
}
function stillWalking(id) {
  const p = M.people.get(id);
  showToast('「' + (p ? p.name : '') + '」還在走，等他到了再點', 1400, 'info');
}
// Called right after planning moves: taps are blocked from now on, not from the next frame.
function kick() {
  figures.forEach((f) => { if (f.cur || f.queue.length) animating = true; });
  // 瞬移: finish right away instead of on the next frame (buttons never flicker to disabled)
  if (animating && speedMul === INSTANT) skipAnimations();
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
  if (f) f.fromChair = loc.kind === 'chair' ? chairGeom(loc.side, loc.idx) : null;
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
  if (k) persistSeats();
  kick();
  refresh();
}

function onPerson(id) {
  const sel = M.selected;
  if (sel !== id && isMoving(id)) { stillWalking(id); return; } // the selected one may still be standing up
  if (sel === id) { deselect(); return; }
  const loc = locate(id);
  if (sel && loc.kind === 'chair') { moveToChair(sel, loc.side, loc.idx); return; }
  if (sel) deselect();
  select(id);
}

function onChair(side, idx) {
  const occ = M.occ[side][idx];
  if (occ) { onPerson(occ); return; } // a walker heading here is blocked in onPerson
  if (M.selected) moveToChair(M.selected, side, idx);
  else showToast('先點一個人，再點空位子', 1600, 'info');
}

// v15: 「去外面」 floats over the head of the selected person while they stand at their chair.
function placeGoOut() {
  const sel = M.selected;
  const f = sel && renderer && pageOpen ? figureOf(sel) : null;
  const show = !!(f && locate(sel).kind === 'chair' && !isMoving(sel));
  if (ui.goOut.hidden !== !show) ui.goOut.hidden = !show;
  if (!show) return;
  scene.updateMatrixWorld();
  const p = f.head.getWorldPosition(new THREE.Vector3());
  p.y += 0.5;
  p.project(camera);
  const c = renderer.domElement.getBoundingClientRect();
  const st = ui.stage.getBoundingClientRect();
  const x = c.left - st.left + ((p.x + 1) / 2) * c.width;
  const y = c.top - st.top + ((1 - p.y) / 2) * c.height;
  ui.goOut.style.transform = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px) translate(-50%, -100%)';
}

// 「去外面」: leave the chair and stand outside the rug.
function goOutside() {
  const sel = M.selected;
  if (!sel || locate(sel).kind !== 'chair' || isMoving(sel)) return;
  moveToWaiting(sel);
  persistSeats();
  kick();
  hover = null;
  applyHover();
  refresh();
}

// What a tap / click at (clientX, clientY) lands on.
function pickAt(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  scene.updateMatrixWorld();
  raycaster.setFromCamera(ndc, camera);
  // Name labels are drawn over everything; the nearest label under the finger wins.
  const onLabel = raycaster.intersectObjects(labelTargets, false);
  const hits = onLabel.length ? onLabel : raycaster.intersectObjects(hitTargets, false);
  return hits.length ? hits[0].object.userData : null;
}

// v14: what a click would act on, from the hit (same rules as onPerson / onChair):
// a person, or an empty chair (an occupied chair counts as its person).
function hoverTarget(hit) {
  if (!hit) return null;
  if (hit.kind === 'person') return isMoving(hit.id) && hit.id !== M.selected ? null : { kind: 'person', id: hit.id };
  if (hit.kind === 'chair') {
    const occ = M.occ[hit.side][hit.idx];
    if (occ) return isMoving(occ) && occ !== M.selected ? null : { kind: 'person', id: occ };
    return M.selected ? { kind: 'chair', side: hit.side, idx: hit.idx } : null;
  }
  return null;
}
const hoverKey = (h) => (h ? h.kind + '|' + (h.id || '') + '|' + (h.side || '') + '|' + (h.idx ?? '') : '');

function updateHover() {
  if (!renderer) return;
  const next = (lastPointer && pageOpen) ? hoverTarget(pickAt(lastPointer.x, lastPointer.y)) : null;
  renderer.domElement.style.cursor = next ? 'pointer' : '';
  if (hoverKey(next) === hoverKey(hover)) return;
  hover = next;
  applyHover();
  refreshLabels();
}

// The chair a hovered person would be swapped from: only when someone else is selected.
function hoverChair() {
  if (!hover) return null;
  if (hover.kind === 'chair') return hover.idx < M.chairs[hover.side] ? hover : null;
  if (hover.kind === 'person' && M.selected && M.selected !== hover.id) {
    const loc = locate(hover.id);
    if (loc.kind === 'chair') return { side: loc.side, idx: loc.idx };
  }
  return null;
}

function applyHover() {
  if (!hoverMark) return;
  const hc = hoverChair();
  let k = 0;
  SIDES.forEach((side) => {
    for (let i = 0; i < M.chairs[side]; i++, k++) {
      const c = chairMeshes[k];
      if (c) c.material = hc && hc.side === side && hc.idx === i ? mats.chairHover : mats.chair;
    }
  });
  let at = null;
  if (hc) at = chairGeom(hc.side, hc.idx).pos;
  else if (hover && hover.kind === 'person') {
    const f = figureOf(hover.id);
    if (f) at = f.pos;
  }
  hoverMark.visible = !!at;
  if (at) hoverMark.position.set(at[0], 0, at[1]);
  // The arrow floats above an empty chair (a person already has a glowing name tag)
  hoverMark.arrow.visible = !!(hc && hover.kind === 'chair');
  dirty = true;
}

function onTap(clientX, clientY) {
  const hit = pickAt(clientX, clientY);
  if (!hit) {
    if (M.selected) deselect(); // tap on empty floor = cancel
  } else if (hit.kind === 'person') onPerson(hit.id);
  else if (hit.kind === 'chair') onChair(hit.side, hit.idx);
  if (M.changed) persistSeats();  // the selected day is saved at once
  kick();
  hover = null;
  applyHover();
  refresh();
  updateHover(); // the mouse is still there: show what the next click would do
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
    if (out) addWaiting(out);
    relayout(out);
    if (out) planWalk(figureOf(out), { wait: true }, 0);
  }
  persistSeats();
  kick();
  refresh();
}

// ---------- Days ----------
// Replace the seating with another day's. Same chairs on every side → the people who change
// seats stand up and walk there (a bit faster than usual); otherwise the room is rebuilt at
// once. While anyone walks, chair / day / 大家起立 buttons are blocked (busy()); v14: taps on
// people who have arrived still work (only walkers are blocked, see isMoving).
function applyModel(next) {
  if (M.selected) {
    const f = figureOf(M.selected);
    M.selected = null;
    if (f && !f.cur && !f.queue.length) placeAtRest(f);
  }
  const before = new Map();
  M.people.forEach((p, id) => before.set(id, locate(id)));
  const from = new Map();
  if (renderer) before.forEach((loc, id) => from.set(id, loc.kind === 'chair' ? chairGeom(loc.side, loc.idx) : null));
  const same = SIDES.every((s) => M.chairs[s] === next.chairs[s]);
  const stillWaiting = new Set(next.waiting.filter((id) => before.get(id) && before.get(id).kind === 'wait'));
  setModel(next, stillWaiting);
  if (!renderer) return;
  if (same) {
    computeLayout();
    let k = 0;
    figures.forEach((f) => {
      const a = before.get(f.id);
      const b = locate(f.id);
      if (!a || (a.kind === 'wait' && b.kind === 'wait') ||
          (a.kind === 'chair' && b.kind === 'chair' && a.side === b.side && a.idx === b.idx)) return;
      f.fromChair = from.get(f.id);
      planWalk(f, b.kind === 'chair' ? { side: b.side, idx: b.idx } : { wait: true },
        k * (reduceMotion ? 0.02 : 0.07), DAY_WALK);
      k++;
    });
  } else {
    figures.forEach((f) => { f.queue.length = 0; f.cur = null; f.fromChair = null; });
  }
  relayout(); // everyone not walking goes straight to their spot
  kick();
}

function switchDay(n) {
  if (!D || n === D.current || n < 1 || n > DAY_COUNT) return;
  if (busy()) { showToast('請等大家走到位子再換天', 1800, 'info'); return; }
  D.current = n;
  writeDays();
  applyModel(modelForDay(n));
  writePeople();  // the timer follows the selected day
  refresh();
}

async function clearDay() {
  if (!D || !D.days[D.current]) return;
  if (busy()) { showToast('請等大家走到位子再清除', 1800, 'info'); return; }
  const n = D.current;
  const k = sourceDay(n - 1);
  const ok = await askConfirm('確定清除第' + n + '天的座位記錄？',
    k ? '清除後，第' + n + '天會改用第' + k + '天的安排。名單不會改變。'
      : '清除後，第' + n + '天所有人會先站到外面，再重新安排位子。名單不會改變。',
    '清除');
  if (!ok || !D.days[n] || D.current !== n) return;
  if (busy()) { showToast('請等大家走到位子再清除', 1800, 'info'); return; }
  D.days[n] = null;
  writeDays();
  applyModel(modelForDay(n));
  writePeople();
  refresh();
  showToast('已清除第' + n + '天的記錄', 1800, 'info');
}

// ---------- Name list (右側「☰ 名單」 panel) ----------
function addPerson(name) {
  const n = cleanName(name) || '成員 ' + (M.people.size + 1);
  const p = { id: uid(), name: n, gender: null };
  M.people.set(p.id, p);
  addWaiting(p.id);            // new members start in the waiting area (on every day)
  if (renderer) {
    const f = makeFigure(p);
    figures.set(p.id, f);
    relayout();                // (walking people keep walking; the new one appears at its slot)
  }
  writePeople();
  refresh();
  return p;
}

function renamePerson(id, value) {
  const p = M.people.get(id);
  const n = cleanName(value);
  if (!p || !n || n === p.name) return;
  p.name = n;
  writePeople();
  refresh();
}

function setGender(id, gender) {
  const p = M.people.get(id);
  if (!p) return;
  p.gender = isGender(gender) ? gender : null;
  setFigureColor(figureOf(id), p.gender);
  writePeople();
  refresh();
}

async function deletePerson(id) {
  const p = M.people.get(id);
  if (!p) return;
  if (busy()) { showToast('請等大家走到位子再刪除', 1800, 'info'); return; }
  const ok = await askConfirm('確定刪除「' + p.name + '」？', '會從名單和四天的座位記錄中移除。', '刪除');
  if (!ok || !M.people.has(id)) return;
  if (busy()) { showToast('請等大家走到位子再刪除', 1800, 'info'); return; }
  const loc = locate(id);
  if (loc.kind === 'chair') M.occ[loc.side][loc.idx] = null;
  removeWaiting(id);
  if (M.selected === id) M.selected = null;
  M.people.delete(id);
  compactSlots();
  const f = figureOf(id);
  if (f) { disposeFigure(f); figures.delete(id); }
  for (let d = 1; d <= DAY_COUNT; d++) if (D.days[d]) delete D.days[d].layout[id];
  writeDays();
  writePeople();
  relayout();
  refresh();
  showToast('已刪除「' + p.name + '」', 1600, 'info');
}

// ---------- Scene layout ----------
function relayout(skipId) {
  if (!renderer) return;
  computeLayout();
  const { TX, TZ, RX, RZ } = L;
  table.top.scale.set(2 * TX, 1, 2 * TZ);
  const lx = TX - 0.2;
  const lz = TZ - 0.2;
  [[-lx, -lz], [lx, -lz], [lx, lz], [-lx, lz]].forEach(([x, z], i) => table.legs[i].position.set(x, (TABLE_Y - 0.07) / 2, z));
  const lab = { 前: [0, -TZ + 0.32], 右: [TX - 0.4, 0], 後: [0, TZ - 0.32], 左: [-TX + 0.4, 0] };
  SIDES.forEach((side, i) => table.labels[i].position.set(lab[side][0], TABLE_Y + 0.005, lab[side][1]));
  rug.scale.set(2 * RX + 0.3, 2 * RZ + 0.3, 1);
  podium.position.set(0, 0, podiumZ());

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
  applyHover();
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
  const zs = [-L.RZ, L.RZ, m.z0, m.z1, podiumZ() - POD_D / 2];   // + the 講台 behind the 前 row
  const x0 = Math.min(...xs) - 0.3;
  const x1 = Math.max(...xs) + 0.3;
  const z0 = Math.min(...zs) - 0.15;
  const z1 = Math.max(...zs) + 0.2;
  const pts = [];
  [x0, x1].forEach((x) => [z0, z1].forEach((z) => [0, 1.9].forEach((y) => pts.push(new THREE.Vector3(x, y, z)))));
  // v15: the whiteboard behind the 講台 sticks up higher than everything else
  [-BOARD_W / 2, BOARD_W / 2].forEach((x) => pts.push(new THREE.Vector3(x, BOARD_TOP, podiumZ() + BOARD_Z)));
  const target = new THREE.Vector3((x0 + x1) / 2, 0.5, (z0 + z1) / 2);
  const elev = view.elev ?? (h > w ? 62 : 54) * (Math.PI / 180);
  // v14: drag to orbit — yaw turns around the room, elev tilts (0 / default = the v13 view)
  const dir = new THREE.Vector3(Math.cos(elev) * Math.sin(view.yaw), Math.sin(elev), Math.cos(elev) * Math.cos(view.yaw));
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

function orbit(dx, dy) {
  const h = Math.max(1, ui.stage.clientHeight);
  const w = Math.max(1, ui.stage.clientWidth);
  const cur = view.elev ?? (h > w ? 62 : 54) * (Math.PI / 180);
  view.yaw -= dx * 0.008;
  view.elev = Math.min(ELEV_MAX, Math.max(ELEV_MIN, cur + dy * 0.006));
  fitCamera();
  renderView();
}

function resetView() {
  view.yaw = 0;
  view.elev = null;
  fitCamera();
  renderView();
}

function renderView() {
  if (ui.resetView) ui.resetView.hidden = view.yaw === 0 && view.elev === null;
}

function resize() {
  if (!renderer) return;
  const rows = L.rows;
  computeLayout();
  if (rows !== L.rows) relayout(); else fitCamera(); // portrait ⇄ landscape changes the columns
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

// v14: animation speed 1× / 2× / 4× / 瞬移 (saved per device)
let speedMul = (() => {
  const v = readJSON(SPEED_KEY); // null (never set) must not read as 0 = 瞬移
  return SPEEDS.includes(v) ? v : 1;
})();
function buildSpeedButtons() {
  if (!ui.speed) return;
  const label = document.createElement('span');
  label.className = 'seating-speed-label';
  label.textContent = '速度';
  ui.speed.append(label);
  SPEEDS.forEach((v) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn seating-speed-btn';
    b.dataset.speed = String(v);
    b.textContent = v === INSTANT ? '⚡ 瞬移' : v + '倍';
    if (v === INSTANT) b.classList.add('seating-instant-btn');
    b.setAttribute('aria-label', v === INSTANT ? '瞬移：不播動畫，人物直接到位' : '人物速度 ' + v + ' 倍');
    ui.speed.append(b);
  });
  ui.speed.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-speed]');
    if (!b) return;
    speedMul = Number(b.dataset.speed);
    writeJSON(SPEED_KEY, speedMul);
    if (speedMul === INSTANT) skipAnimations(); // anyone mid-walk arrives now
    renderSpeed();
  });
  renderSpeed();
}
// Finish every walk / stand-up / sit-down at once: the model already holds the final seats.
function skipAnimations() {
  if (!renderer) return;
  figures.forEach((f) => {
    if (!f.cur && !f.queue.length && !f.walk) return;
    f.queue.length = 0;
    f.cur = null;
    f.fromChair = null;
    placeAtRest(f);
  });
  animating = false;
  refresh();
  updateHover();
}

function renderSpeed() {
  if (!ui.speed) return;
  ui.speed.querySelectorAll('button[data-speed]').forEach((b) => {
    const on = Number(b.dataset.speed) === speedMul;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function buildDayButtons() {
  ui.days.replaceChildren();
  for (let d = 1; d <= DAY_COUNT; d++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn seating-day';
    b.dataset.day = String(d);
    const t = document.createElement('span');
    t.textContent = '第' + d + '天';
    const dot = document.createElement('span');
    dot.className = 'seating-day-dot';
    dot.setAttribute('aria-hidden', 'true');
    b.append(t, dot);
    ui.days.append(b);
  }
  ui.days.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-day]');
    if (b && !b.disabled) switchDay(Number(b.dataset.day));
  });
}

function renderDays() {
  if (!D) return;
  const isBusy = busy();
  ui.days.querySelectorAll('button[data-day]').forEach((b) => {
    const d = Number(b.dataset.day);
    const on = d === D.current;
    const saved = !!D.days[d];
    b.classList.toggle('is-on', on);
    b.classList.toggle('has-record', saved);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', '第' + d + '天' + (saved ? '（已存座位）' : '（還沒存）'));
    b.disabled = isBusy && !on;
  });
  const n = D.current;
  const k = sourceDay(n);
  ui.dayTitle.textContent = '第' + n + '天的座位';
  ui.dayStatus.textContent = D.days[n]
    ? '已存檔。在這一天換位子、加減椅子都會自動存檔。'
    : k ? '這天還沒有存檔，目前沿用第' + k + '天的安排；一換位子就會存成第' + n + '天。'
      : '這天還沒有存檔，請幫大家安排位子；一換位子就會自動存檔。';
  ui.clearDay.textContent = '清除第' + n + '天記錄';
  ui.clearDay.disabled = !D.days[n] || isBusy;
}

// ----- 名單 rows: [前2] [ name ] [✕] / 性別 [男][女][未設] -----
function makeRow(id) {
  const li = document.createElement('li');
  li.className = 'sp-row';
  li.dataset.id = id;
  const seat = document.createElement('span');
  seat.className = 'sp-seat';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-input sp-name';
  input.maxLength = MAX_NAME_LEN;
  input.dataset.id = id;
  input.setAttribute('enterkeyhint', 'done');
  input.setAttribute('autocomplete', 'off');
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'btn sp-del';
  del.dataset.id = id;
  del.dataset.action = 'delete';
  del.textContent = '✕';
  const g = document.createElement('div');
  g.className = 'sp-gender';
  g.setAttribute('role', 'group');
  const gl = document.createElement('span');
  gl.className = 'sp-gender-label';
  gl.textContent = '性別';
  g.append(gl);
  [['m', '男'], ['f', '女'], ['', '未設']].forEach(([v, t]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn sp-g';
    b.dataset.id = id;
    b.dataset.gender = v;
    b.textContent = t;
    g.append(b);
  });
  li.append(seat, input, del, g);
  return li;
}

function updateRow(li, p, label) {
  const seat = li.querySelector('.sp-seat');
  const text = label || '等候';
  if (seat.textContent !== text) seat.textContent = text;
  seat.classList.toggle('is-waiting', !label);
  const input = li.querySelector('.sp-name');
  if (document.activeElement !== input && input.value !== p.name) input.value = p.name;
  input.setAttribute('aria-label', text + ' 姓名');
  li.querySelector('.sp-del').setAttribute('aria-label', '刪除 ' + p.name);
  li.querySelector('.sp-gender').setAttribute('aria-label', p.name + ' 的性別');
  li.querySelectorAll('.sp-g').forEach((b) => {
    const on = (b.dataset.gender || null) === (p.gender || null);
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  li.dataset.gender = p.gender || '';
}

// Rows follow the seats (前 → 右 → 後 → 左, then the waiting area). Rows are reused, and
// nothing is reordered while a row has focus (typing a name never loses the caret).
function renderList() {
  const labels = seatLabels();
  const order = [];
  SIDES.forEach((s) => M.occ[s].forEach((id) => { if (id && M.people.has(id)) order.push(id); }));
  M.waiting.forEach((id) => { if (M.people.has(id) && !order.includes(id)) order.push(id); });
  M.people.forEach((p, id) => { if (!order.includes(id)) order.push(id); });
  const rows = new Map();
  Array.from(ui.list.children).forEach((li) => {
    if (M.people.has(li.dataset.id)) rows.set(li.dataset.id, li); else li.remove();
  });
  const focusIn = ui.list.contains(document.activeElement);
  order.forEach((id, i) => {
    let li = rows.get(id);
    if (!li) li = makeRow(id);
    updateRow(li, M.people.get(id), labels.get(id));
    if (!li.isConnected) ui.list.insertBefore(li, focusIn ? null : ui.list.children[i] || null);
    else if (!focusIn && ui.list.children[i] !== li) ui.list.insertBefore(li, ui.list.children[i] || null);
  });
  ui.count.textContent = '（' + M.people.size + ' 人）';
  ui.empty.hidden = M.people.size > 0;
}

function refreshLabels() {
  const labels = seatLabels();
  figures.forEach((f) => {
    const p = M.people.get(f.id);
    if (!p) return;
    const hovered = !!(hover && hover.kind === 'person' && hover.id === f.id);
    drawLabel(f, p, labels.get(f.id) || '等候', M.selected === f.id, hovered);
    if (f.hovered !== hovered) { f.hovered = hovered; applyPose(f); }
    f.ring.visible = M.selected === f.id;
  });
  dirty = true;
}

function refresh() {
  refreshLabels();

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
  let hint;
  if (!M.people.size) hint = '名單是空的，請按右上角「☰ 名單」新增成員。';
  else if (sel) {
    hint = '已選「' + sel.name + '」：點位子讓他坐（有人的話，那人站到外面）。' +
      (locate(sel.id).kind === 'chair' ? '按他頭上的「去外面」＝站到外面；再點他一次＝坐回去。' : '再點他一次＝取消。');
  } else if (nWait) {
    hint = '外面還有 ' + nWait + ' 人沒有位子：點他，再點位子。' +
      (freeChairCount() < nWait ? '（椅子不夠，請按「＋」加椅子）' : '');
  } else hint = '點一個人讓他站起來，再點要坐的位子。按住拖曳可以轉視角。';
  if (ui.hint.textContent !== hint) ui.hint.textContent = hint;

  renderDays();
  renderList();
  placeGoOut();
  dirty = true;
}

// Messages show in the hint strip at the top (never over the 3D name tags).
let toastTimer = null;
function showToast(msg, ms, kind) {
  ui.toast.textContent = msg;
  ui.toast.dataset.kind = kind || 'warn';
  ui.toast.hidden = false;
  // restart the little shake each time
  ui.toast.classList.remove('is-new');
  void ui.toast.offsetWidth;
  ui.toast.classList.add('is-new');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.hidden = true; }, ms || 2600);
}

// ---------- 名單 panel open / close ----------
let panelOpen = false;
const dockedMQ = window.matchMedia('(min-width: 760px) and (min-height: 561px)');

function setPanel(open, focus) {
  panelOpen = !!open;
  ui.page.dataset.panel = panelOpen ? 'open' : 'closed';
  ui.panel.hidden = !panelOpen;
  ui.backdrop.hidden = !panelOpen;
  ui.panelBtn.setAttribute('aria-expanded', String(panelOpen));
  ui.panelBtnLabel.textContent = panelOpen ? '✕ 收合' : '☰ 名單';
  ui.panelBtn.setAttribute('aria-label', panelOpen ? '收合名單' : '開啟名單（新增、改名、刪除、性別）');
  if (!panelOpen && ui.panel.contains(document.activeElement)) {
    document.activeElement.blur();
    if (focus) ui.panelBtn.focus({ preventScroll: true });
  }
  if (panelOpen) {
    renderList();
    if (focus) ui.addInput.focus({ preventScroll: true });
  }
  if (renderer && pageOpen) requestAnimationFrame(() => resize());
}

// ---------- In-app confirm (not window.confirm): 是 / 否 ----------
let confirmResolve = null;
let confirmReturn = null;
function askConfirm(title, msg, yesText) {
  if (confirmResolve) closeConfirm(false);
  ui.confirmTitle.textContent = title;
  ui.confirmMsg.textContent = msg || '';
  ui.confirmMsg.hidden = !msg;
  ui.confirmYes.textContent = yesText || '是';
  confirmReturn = document.activeElement;
  ui.confirm.hidden = false;
  ui.confirmNo.focus();
  return new Promise((resolve) => { confirmResolve = resolve; });
}
function closeConfirm(ok) {
  if (ui.confirm.hidden) return;
  ui.confirm.hidden = true;
  const r = confirmResolve;
  confirmResolve = null;
  const back = confirmReturn;
  confirmReturn = null;
  if (back && document.contains(back) && back.offsetParent !== null) back.focus({ preventScroll: true });
  if (r) r(!!ok);
}

// ---------- Render loop (draws only while something changes) ----------
let pageOpen = false;
let dirty = true;
let rafId = 0;
let lastT = 0;

function frame(t) {
  if (!pageOpen) { rafId = 0; return; }
  rafId = requestAnimationFrame(frame);
  if (!renderer) return;
  // 瞬移: whatever was just planned finishes at once (the model already holds the result)
  if (speedMul === INSTANT && Array.from(figures.values()).some((f) => f.cur || f.queue.length)) skipAnimations();
  const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016) * (speedMul || 1);
  lastT = t;
  if (hoverMark && hoverMark.visible && hoverMark.arrow.visible) {
    hoverMark.arrow.position.y = 1.3 + Math.sin(t / 180) * 0.08; // bobbing arrow
    dirty = true;
  }
  let any = false;
  figures.forEach((f) => { if (stepFigure(f, dt)) any = true; });
  if ((any || animating) && lastPointer) updateHover(); // walkers become pickable on arrival
  const was = animating;
  animating = any;
  placeGoOut();
  if (any || dirty) {
    renderer.render(scene, camera);
    dirty = any;
  }
  if (was !== any) {
    refresh();       // re-enables buttons / updates labels when everyone has arrived
    renderer.render(scene, camera);
  }
}

// ---------- Page open / close (driven by app.js) ----------
function open() {
  pageOpen = true;
  loadModel();
  ui.toast.hidden = true;
  if (initGL()) {
    figures.forEach(disposeFigure);
    figures.clear();
    M.people.forEach((p) => {
      const f = makeFigure(p);
      figures.set(p.id, f);
    });
    animating = false;
    relayout();
  }
  if (M.people.size) writePeople(); // the timer shows exactly the selected day
  setPanel(panelOpen || !M.people.size, false);
  refresh();
  lastT = 0;
  if (!rafId && renderer) rafId = requestAnimationFrame(frame);
}

function close() {
  pageOpen = false;
  lastPointer = null;
  hover = null;
  applyHover();
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  ui.toast.hidden = true;
  closeConfirm(false);
  if (ui.page.contains(document.activeElement)) document.activeElement.blur();
}

// 回計時: v14 always allowed (only not while a confirm box is open). Walkers arrive at once;
// people still in the waiting area get a temporary seat in the timer (see writePeople).
function requestClose() {
  if (!ui.confirm.hidden) return false;
  if (busy()) skipAnimations();
  if (M.selected) {
    // Standing at their own chair: just sit back down
    const f = figureOf(M.selected);
    M.selected = null;
    if (f) { f.queue.length = 0; f.cur = null; placeAtRest(f); }
  }
  if (M.people.size || readJSON(STORAGE_KEY)) writePeople();
  return true;
}

// ---------- Events ----------
buildChairControls();
buildDayButtons();
buildSpeedButtons();
if (ui.resetView) ui.resetView.addEventListener('click', resetView);
ui.goOut.addEventListener('click', goOutside);
ui.standAll.addEventListener('click', standAll);
ui.panelBtn.addEventListener('click', () => setPanel(!panelOpen, true));
ui.panelClose.addEventListener('click', () => setPanel(false, true));
ui.backdrop.addEventListener('click', () => setPanel(false, false));
ui.clearDay.addEventListener('click', clearDay);
ui.confirmYes.addEventListener('click', () => closeConfirm(true));
ui.confirmNo.addEventListener('click', () => closeConfirm(false));
ui.confirm.addEventListener('click', (e) => { if (e.target === ui.confirm) closeConfirm(false); });
// Docked ⇄ overlay (rotation / resize): the 3D view must refit
dockedMQ.addEventListener('change', () => { if (pageOpen && renderer) requestAnimationFrame(() => resize()); });

// IME (注音/拼音): the Enter that confirms a composition must not add / blur.
const IME_SETTLE_MS = 100;
let composing = false;
let compositionEndedAt = 0;
const isImeBusy = (e) => composing || (e && (e.isComposing || e.keyCode === 229)) ||
  Date.now() - compositionEndedAt < IME_SETTLE_MS;
ui.panel.addEventListener('compositionstart', () => { composing = true; });
ui.panel.addEventListener('compositionend', () => { composing = false; compositionEndedAt = Date.now(); });

ui.addInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && isImeBusy(e)) e.preventDefault();
});
const DUP_ADD_MS = 500;
let lastAdded = { name: null, at: 0 };
ui.addForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (isImeBusy()) return;
  const name = cleanName(ui.addInput.value);
  const t = Date.now();
  ui.addInput.value = '';
  if (name === lastAdded.name && t - lastAdded.at < DUP_ADD_MS) return;
  lastAdded = { name, at: t };
  const p = addPerson(name);
  ui.addInput.focus({ preventScroll: true });
  const row = ui.list.querySelector('li[data-id="' + p.id + '"]');
  if (row) row.scrollIntoView({ block: 'nearest' });
  showToast('已新增「' + p.name + '」，他先站在外面，請幫他安排位子', 2400, 'info');
});

ui.list.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !ui.list.contains(b)) return;
  if (b.dataset.action === 'delete') deletePerson(b.dataset.id);
  else if (b.dataset.gender !== undefined) setGender(b.dataset.id, b.dataset.gender);
});
ui.list.addEventListener('input', (e) => {
  if (e.target.matches('input.sp-name')) renamePerson(e.target.dataset.id, e.target.value);
});
ui.list.addEventListener('change', (e) => {
  const input = e.target;
  if (!input.matches('input.sp-name')) return;
  const p = M.people.get(input.dataset.id);
  if (p) input.value = p.name; // empty input reverts to the last valid name
});
ui.list.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input.sp-name') && !isImeBusy(e)) e.target.blur();
});
// v14: a default name (「成員 3」) is only a placeholder while editing: tapping it empties the box
// and shows the old name semi-transparent, so the real name can be typed straight away.
// Leaving the box empty keeps the old name.
const isDefaultName = (name) => /^成員( \d+)?$/.test(name);
ui.list.addEventListener('focusin', (e) => {
  const input = e.target;
  if (!input.matches('input.sp-name')) return;
  const p = M.people.get(input.dataset.id);
  if (p && isDefaultName(p.name) && input.value === p.name) {
    input.placeholder = p.name;
    input.value = '';
  }
});
ui.list.addEventListener('focusout', (e) => {
  const input = e.target;
  if (input.matches && input.matches('input.sp-name')) {
    const p = M.people.get(input.dataset.id);
    if (p && !cleanName(input.value)) input.value = p.name;
    input.placeholder = '';
  }
});
ui.list.addEventListener('focusout', () => {
  // Reorder rows that were kept still while typing
  setTimeout(() => { if (!ui.list.contains(document.activeElement)) renderList(); }, 0);
});

document.addEventListener('keydown', (e) => {
  if (!pageOpen) return;
  if (!ui.confirm.hidden) {
    if (e.key === 'Escape') { e.preventDefault(); closeConfirm(false); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      (document.activeElement === ui.confirmNo ? ui.confirmYes : ui.confirmNo).focus();
    }
    return;
  }
  if (e.key === 'Escape' && panelOpen && !isImeBusy(e)) {
    e.preventDefault();
    setPanel(false, true);
  }
});
document.addEventListener('focusin', (e) => {
  if (pageOpen && !ui.confirm.hidden && !ui.confirm.contains(e.target)) ui.confirmNo.focus();
});

window.addEventListener('sharetimer:seating-open', open);
window.addEventListener('sharetimer:seating-close', close);

// First v13 run with existing data: today's seats become 第1天 right away.
ensureDays();

// Read-only helpers for automated tests: model snapshot + screen positions.
function screenOf(x, y, z) {
  const v = new THREE.Vector3(x, y, z).project(camera);
  const r = renderer.domElement.getBoundingClientRect();
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}
function rectOfPoints(pts) {
  const s = pts.map((p) => screenOf(p.x, p.y, p.z));
  const xs = s.map((p) => p.x);
  const ys = s.map((p) => p.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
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
    day: D ? D.current : 0,
    saved: D ? [1, 2, 3, 4].filter((d) => D.days[d]) : [],
    panel: panelOpen,
  }),
  personXY: (id) => {   // center of the name label (what people tap)
    const f = figureOf(id);
    if (!f) return null;
    const p = f.label.getWorldPosition(new THREE.Vector3());
    return screenOf(p.x, p.y, p.z);
  },
  headXY: (id) => {
    const f = figureOf(id);
    if (!f) return null;
    const p = f.head.getWorldPosition(new THREE.Vector3());
    return screenOf(p.x, p.y, p.z);
  },
  labelRect: (id) => {   // screen rectangle of a name tag
    const f = figureOf(id);
    if (!f) return null;
    scene.updateMatrixWorld();
    const c = f.label.getWorldPosition(new THREE.Vector3());
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(f.label.scale.x / 2);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(f.label.scale.y / 2);
    return rectOfPoints([c.clone().add(right).add(up), c.clone().sub(right).sub(up), c.clone().add(right).sub(up), c.clone().sub(right).add(up)]);
  },
  podiumRect: () => {
    scene.updateMatrixWorld();
    const b = new THREE.Box3().setFromObject(podium);
    const pts = [];
    [b.min.x, b.max.x].forEach((x) => [b.min.y, b.max.y].forEach((y) => [b.min.z, b.max.z].forEach((z) => pts.push(new THREE.Vector3(x, y, z)))));
    return { ...rectOfPoints(pts), z: [b.min.z, b.max.z], aisleZ: -L.RZ, frontChairZ: -(L.TZ + CD) };
  },
  chairXY: (side, idx) => { const g = chairGeom(side, idx); return screenOf(g.pos[0], 0.4, g.pos[1]); },
  goOutVisible: () => !ui.goOut.hidden,
  hitAt: (x, y) => pickAt(x, y),   // what a tap at (x, y) would hit
  hover: () => hover,
  speed: () => speedMul,
  waitLayout: () => ({ slots: Object.fromEntries(M.slotOf), rows: L.rows, cols: L.cols, rug: L.RX + 0.15 }),
  slotXY: (id) => { const f = figureOf(id); return f ? screenOf(f.pos[0], 0, f.pos[1]) : null; },
};
window.ShareTimerSeating = { requestClose, _test: testApi };
