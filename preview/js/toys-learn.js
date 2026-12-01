// Learning toys (loading moments v2, Daniel 2026-12-01): small puzzles she can't fail. Same contract as toys.js:
// name(root, item) => ({ set(p), handoff(done) }). The shared progress strip shows loading, so set() ignores it.
// A wrong drop glides home without a sound; a finished task gets the same small done motif every time, then the toy
// starts again. The hand-off finishes the task silently and opens the video out of the toy. Pure logic is exported
// for tests/unit/toys-learn.test.js.
import { $, $$, tone, onTap, retrigger, stage, revealFrom } from './toy-kit.js';

// ---- Shared rules -------------------------------------------------------------------------------------------
export const SNAP_RADIUS = 110;        // stage units (92 px on her iPad): forgiving, short of the next hole
export const DONE_HOLD_MS = 1500;      // the done motif shows this long, then the toy starts again
export const PIECE_SIZE = { sorter: 160, puzzle: 210, count: 160 };
const DONE_NOTES = [392, 523, 659];    // the done motif, G4 C5 E5 rising (research/sound.md), the same in every toy
// A snap is the piece's own note, then the note two steps up C major pentatonic (always in key, always the same).
const PENTA = [196, 220, 262, 294, 330, 392, 440, 523, 587, 659];
export const snapNotes = (n) => [n, PENTA[Math.min(PENTA.indexOf(n) + 2, PENTA.length - 1)]];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// A screen point in the 1000-unit stage. rect is the stage's getBoundingClientRect(), in the same space as the
// pointer's clientX/Y, so an offset or CSS-zoomed toy layer maps correctly.
export const toStage = (cx, cy, r) => ({ x: (cx - r.left) / r.width * 1000, y: (cy - r.top) / r.height * 1000 });

// Where a dropped piece goes: into its own hole when it lands within the snap radius, otherwise back to its start.
export const dropOutcome = (pos, home, start, radius = SNAP_RADIUS) =>
  dist(pos, home) <= radius ? { snap: true, to: home } : { snap: false, to: start };

// A board of pieces [{id, home, start}]: drop() answers where a piece goes and whether the board is complete.
export function createBoard(pieces, radius = SNAP_RADIUS) {
  const placed = new Set(), byId = new Map(pieces.map(p => [p.id, p]));
  const board = {
    canDrag: (id) => byId.has(id) && !placed.has(id) && placed.size < pieces.length,
    placed: (id) => placed.has(id),
    drop(id, pos) {
      if (!board.canDrag(id)) return null;
      const p = byId.get(id), r = dropOutcome(pos, p.home, p.start, radius);
      if (r.snap) placed.add(id);
      return { ...r, done: placed.size === pieces.length };
    },
    get done() { return placed.size === pieces.length; },
    reset() { placed.clear(); },
  };
  return board;
}

// ---- Counting -----------------------------------------------------------------------------------------------
// Ten rising notes of C major pentatonic, G3 to E5 (at or under the spec's 660 Hz cap). Position N (her Nth tap)
// always plays COUNT_NOTES[N-1], whichever object she taps.
export const COUNT_NOTES = PENTA;

export function createCounter(n = 10) {
  const num = new Map();   // object index -> the number it got
  return {
    tap(i) {
      if (num.size >= n) return null;                 // held during the done moment, until reset
      if (num.has(i)) { const k = num.get(i); return { number: k, freq: COUNT_NOTES[k - 1], fresh: false, done: false }; }
      const k = num.size + 1; num.set(i, k);
      return { number: k, freq: COUNT_NOTES[k - 1], fresh: true, done: k === n };
    },
    numberOf: (i) => num.get(i) ?? null,
    get count() { return num.size; },
    get done() { return num.size >= n; },
    reset() { num.clear(); },
  };
}

// ---- The road -----------------------------------------------------------------------------------------------
export const ROAD_BAND = 110;          // a finger this close to the path (92 px) counts as on it
export const ROAD_MAX_JUMP = 0.2;      // the road only grows from where it is, never jumps ahead
export const ROAD_MILESTONES = [0.25, 0.5, 0.75];
const MILESTONE_NOTES = [330, 392, 440];
export const ROAD_CURVE = [{ x: 170, y: 630 }, { x: 440, y: 800 },{ x: 560, y: 480 }, { x: 820, y: 480 }];   // arrives level at the door

const cubic = ([a, b, c, d], t) => {
  const u = 1 - t;
  return { x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
           y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y };
};
// n+1 points along the curve, each with s = its share of the path's length (0 at the car, 1 at the house).
export function samplePath(curve, n = 200) {
  const pts = Array.from({ length: n + 1 }, (_, i) => cubic(curve, i / n));
  let len = 0; const acc = [0];
  for (let i = 1; i < pts.length; i++) { len += dist(pts[i], pts[i - 1]); acc.push(len); }
  return pts.map((p, i) => ({ ...p, s: acc[i] / len }));
}
export function pointAt(samples, s) {
  let i = samples.findIndex(p => p.s >= s); if (i <= 0) i = i === 0 ? 1 : samples.length - 1;
  const a = samples[i - 1], b = samples[i], k = b.s > a.s ? clamp((s - a.s) / (b.s - a.s), 0, 1) : 0;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, angle: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI };
}
// The furthest she has driven: the nearest path point within reach (up to maxJump past where the road ends), if
// her finger is inside the band. Never less than before.
export function advanceRoad(progress, pt, samples, { band = ROAD_BAND, maxJump = ROAD_MAX_JUMP } = {}) {
  let best = null, bd = Infinity;
  for (const p of samples) {
    if (p.s > progress + maxJump) break;
    const d = dist(p, pt); if (d < bd) { bd = d; best = p; }
  }
  if (!best || bd > band || best.s <= progress) return progress;
  return best.s >= 0.98 ? 1 : best.s;
}
export function createRoad(samples) {
  let p = 0;
  return {
    move(pt) {
      const before = p; p = advanceRoad(p, pt, samples);
      return { progress: p, milestones: ROAD_MILESTONES.filter(m => before < m && p >= m), done: p >= 1 && before < 1 };
    },
    get progress() { return p; },
    get done() { return p >= 1; },
    reset() { p = 0; },
  };
}

// ---- Layouts (stage units; tests check sizes and the bottom strip) --------------------------------------------
// Sorter: four holes in a wooden board, the shapes below in a different order.
export const SORTER_PIECES = [
  { id: 'circle',   shape: 'circle',   color: '#E8736A', lip: '#C9564F', note: 262, home: { x: 215, y: 290 }, start: { x: 600, y: 700 } },
  { id: 'square',   shape: 'square',   color: '#7CC4F0', lip: '#4F9CCB', note: 330, home: { x: 405, y: 290 }, start: { x: 200, y: 700 } },
  { id: 'triangle', shape: 'triangle', color: '#FFD064', lip: '#DDA634', note: 392, home: { x: 595, y: 290 }, start: { x: 800, y: 700 } },
  { id: 'star',     shape: 'star',     color: '#8CC257', lip: '#62973A', note: 440, home: { x: 785, y: 290 }, start: { x: 400, y: 700 } },
];
// Puzzle: a 2x2 picture in a frame centred at (500, 380), pieces scattered around it at fixed places and tilts.
const PZ = PIECE_SIZE.puzzle, PZ_X = 500 - PZ, PZ_Y = 380 - PZ;
export const PUZZLE_PIECES = [
  { id: 'tl', col: 0, row: 0, note: 262, tilt: -7, start: { x: 830, y: 760 } },
  { id: 'tr', col: 1, row: 0, note: 294, tilt: 6,  start: { x: 165, y: 300 } },
  { id: 'bl', col: 0, row: 1, note: 330, tilt: -5, start: { x: 835, y: 300 } },
  { id: 'br', col: 1, row: 1, note: 392, tilt: 8,  start: { x: 170, y: 760 } },
].map(p => ({ ...p, home: { x: PZ_X + PZ * p.col + PZ / 2, y: PZ_Y + PZ * p.row + PZ / 2 } }));
// Counting: ten apples on two shelves, five to a row.
export const COUNT_SPOTS = [330, 590].flatMap(y => [120, 310, 500, 690, 880].map(x => ({ x, y })));

// ---- Shared drawing and motion ------------------------------------------------------------------------------
const reducedMotion = () => typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced';
const STAR = (ro, ri) => Array.from({ length: 10 }, (_, k) => { const a = -Math.PI / 2 + k * Math.PI / 5, r = k % 2 ? ri : ro; return `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`; }).join(' ');
const face = (dy = 0, s = 1) => `<g transform="translate(0 ${dy}) scale(${s})"><circle cx="-22" cy="-6" r="8" fill="#2B2541"/><circle cx="22" cy="-6" r="8" fill="#2B2541"/><path d="M-12 14q12 10 24 0" stroke="#2B2541" stroke-width="6" fill="none" stroke-linecap="round"/></g>`;
// The done motif: six soft stars on an ellipse round the task that fade up and away (no flashing, no escalation).
const doneMotif = (cx, cy, rx, ry = rx) => `<g class="lt-done" transform="translate(${cx} ${cy})">${
  Array.from({ length: 6 }, (_, k) => { const a = -Math.PI / 2 + k * Math.PI / 3; return `<g transform="translate(${(rx * Math.cos(a)).toFixed(1)} ${(ry * Math.sin(a)).toFixed(1)})"><path class="lt-ds" d="M${STAR(34, 15)}z" fill="#FFE38A" stroke="#FFE38A" stroke-width="7" stroke-linejoin="round"/></g>`; }).join('')}</g>`;
function celebrate(root) {
  retrigger($('.lt-done', root), 'on', DONE_HOLD_MS);
  tone(DONE_NOTES, { gap: 0.11, dur: 0.3 });
}
const place = (el, pt, rot = 0) => { el.style.transform = `translate(${pt.x}px, ${pt.y}px) rotate(${rot}deg)`; };
function timers() {
  const ids = new Set();
  return { after(ms, fn) { const t = setTimeout(() => { ids.delete(t); fn(); }, ms); ids.add(t); }, clear() { ids.forEach(clearTimeout); ids.clear(); } };
}

// Drag the pieces of a board with pointer events: a piece lifts on pointerdown (with its own note), follows the
// finger, snaps home with a two-note tone or glides back silently. Listeners sit on root, which is emptied and
// dropped with the toy, so nothing global is left behind.
function dragBoard(root, sv, pieces, board, { tilt = () => 0, onDone }) {
  const els = new Map($$('.lt-piece', sv).map(el => [el.dataset.id, el]));
  const byId = new Map(pieces.map(p => [p.id, p]));
  let drag = null;
  const putStart = (p, glide) => {
    const el = els.get(p.id); el._pos = p.start;
    el.classList.toggle('lt-glide', glide); el.classList.remove('lt-placed', 'lt-lift', 'lt-snap');
    place(el, p.start, tilt(p));
  };
  pieces.forEach(p => putStart(p, false));
  onTap(sv, '.lt-piece', (el, e) => {
    const p = byId.get(el.dataset.id);
    if (drag || root.classList.contains('lt-go') || !board.canDrag(p.id)) return;
    const at = toStage(e.clientX, e.clientY, sv.getBoundingClientRect());
    const cur = el._pos;
    drag = { el, p, id: e.pointerId, dx: cur.x - at.x, dy: cur.y - at.y, pos: cur };
    if (el !== sv.lastElementChild) sv.appendChild(el);   // the piece in her hand is drawn on top
    try { el.setPointerCapture(e.pointerId); } catch { /* the root listeners still follow */ }
    el.classList.remove('lt-glide', 'lt-snap', 'lt-back');
    el.classList.add('lt-lift');
    tone(p.note, { dur: 0.1 });
  });
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const at = toStage(e.clientX, e.clientY, sv.getBoundingClientRect());
    drag.pos = { x: clamp(at.x + drag.dx, 0, 1000), y: clamp(at.y + drag.dy, 0, 1000) };
    drag.el._pos = drag.pos;
    place(drag.el, drag.pos, tilt(drag.p));
  };
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { el, p, pos } = drag; drag = null;
    el.classList.remove('lt-lift');
    const r = e.type === 'pointercancel' ? null : board.drop(p.id, pos);
    el.classList.add('lt-glide');
    if (r?.snap) {
      el._pos = p.home; place(el, p.home, 0);
      el.classList.add('lt-placed'); retrigger(el, 'lt-snap', 450);
      tone(snapNotes(p.note), { gap: 0.09, dur: 0.16 });
      if (r.done) onDone();
    } else {
      el._pos = p.start; place(el, p.start, tilt(p));
      retrigger(el, 'lt-back', 450);
    }
  };
  root.addEventListener('pointermove', move);
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  return {
    reset() { board.reset(); pieces.forEach(p => putStart(p, true)); },
    finish() {   // the hand-off: every piece into its place, silently
      if (drag) { try { drag.el.releasePointerCapture(drag.id); } catch { /* gone */ } drag = null; }
      pieces.forEach(p => { const el = els.get(p.id); el.classList.remove('lt-lift'); el.classList.add('lt-glide', 'lt-placed'); el._pos = p.home; place(el, p.home, 0); });
    },
  };
}

// The close every learning toy uses: stop taking taps, finish the task silently, then open the video out of el.
function closeInto(root, finish, el, shape, done) {
  root.classList.add('lt-go');
  finish();
  setTimeout(() => revealFrom(el(), done, shape), 350);
}

// ---- The toys -----------------------------------------------------------------------------------------------
const GEO = {
  circle: (s) => `<circle r="${78 * s}"`,
  square: (s) => `<rect x="${-72 * s}" y="${-72 * s}" width="${144 * s}" height="${144 * s}" rx="${20 * s}"`,
  triangle: (s) => `<path d="M0 ${-74 * s}L${80 * s} ${62 * s}H${-80 * s}z"`,
  star: (s) => `<path d="M${STAR(86 * s, 42 * s)}z"`,
};
const ROUND = { circle: 0, square: 0, triangle: 18, star: 12 };   // a stroke in the fill colour rounds the corners
const shape = (k, fill, s = 1, extra = '') => `${GEO[k](s)} fill="${fill}" stroke="${fill}" stroke-width="${ROUND[k] * s}" stroke-linejoin="round"${extra}/>`;

export const LEARN_TOYS = {
  sorter(root) {
    root.classList.add('lt-learn', 'lt-sorter');
    root.innerHTML = `<div class="lt-bg"></div>` + stage(`
      <g class="lt-deco"><rect x="110" y="164" width="780" height="266" rx="44" fill="#A8724A"/>
        <rect class="lt-board" x="110" y="150" width="780" height="260" rx="44" fill="#C99466"/>
        ${SORTER_PIECES.map(p => `<g transform="translate(${p.home.x} ${p.home.y})">${shape(p.shape, p.color, 1.2, ' opacity=".55"')}${shape(p.shape, '#5E3E2A', 1.08)}</g>`).join('')}
        <rect x="80" y="792" width="840" height="24" rx="12" fill="#000000" opacity=".08"/></g>
      ${doneMotif(500, 280, 450, 200)}
      ${SORTER_PIECES.map(p => `<g class="lt-piece" data-id="${p.id}"><g class="lt-body">
        <ellipse class="lt-shadow" cx="0" cy="96" rx="70" ry="14" fill="#000000" opacity=".16"/>
        <g transform="translate(0 8)">${shape(p.shape, p.lip)}</g>${shape(p.shape, p.color)}${face(p.shape === 'triangle' ? 16 : 0, p.shape === 'triangle' ? 0.8 : 1)}
        <circle class="hot" r="80"/></g></g>`).join('')}`);
    const sv = $('.stage', root), t = timers(), board = createBoard(SORTER_PIECES);
    const ctl = dragBoard(root, sv, SORTER_PIECES, board, {
      onDone: () => { t.after(250, () => celebrate(root)); t.after(250 + DONE_HOLD_MS, () => ctl.reset()); },
    });
    return {
      set() {},
      handoff(done) { t.clear(); closeInto(root, ctl.finish, () => $('.lt-board', sv), 'rect', done); },
      destroy: t.clear,
    };
  },

  puzzle(root, item = {}) {
    root.classList.add('lt-learn', 'lt-puzzle');
    const W = PZ * 2;
    // The fallback picture, one thing per quarter so each piece is easy to tell apart.
    const scene = `<rect width="${W}" height="${W}" fill="#9CD3F0"/>
      <g fill="#FFFFFF" opacity=".9"><circle cx="80" cy="95" r="34"/><circle cx="120" cy="80" r="42"/><circle cx="160" cy="98" r="30"/></g>
      <circle cx="320" cy="100" r="54" fill="#FFD064"/><g stroke="#FFD064" stroke-width="12" stroke-linecap="round">${[0, 1, 2, 3, 4, 5, 6, 7].map(k => { const a = k * Math.PI / 4; return `<line x1="${(320 + 72 * Math.cos(a)).toFixed(1)}" y1="${(100 + 72 * Math.sin(a)).toFixed(1)}" x2="${(320 + 92 * Math.cos(a)).toFixed(1)}" y2="${(100 + 92 * Math.sin(a)).toFixed(1)}"/>`; }).join('')}</g>
      <path d="M0 270Q110 220 230 262T${W} 250V${W}H0z" fill="#8CC257"/><path d="M0 330Q140 290 260 320T${W} 310V${W}H0z" fill="#6BB565"/>
      <rect x="86" y="250" width="24" height="90" rx="8" fill="#7E5439"/><circle cx="98" cy="232" r="56" fill="#5FA35A"/><circle cx="70" cy="252" r="34" fill="#4F9150"/>
      <rect x="250" y="262" width="120" height="96" fill="#FFF7EA"/><path d="M236 266l74-58 74 58z" fill="#E8736A"/><rect x="292" y="298" width="36" height="60" rx="6" fill="#7E5439"/><rect x="260" y="282" width="26" height="24" rx="4" fill="#7CC4F0"/>`;
    const poster = typeof item?.poster === 'string' && item.poster.trim() && !/^\s*javascript:/i.test(item.poster) ? item.poster.trim() : '';
    const pic = () => `<g class="lt-scene">${scene}</g>${poster ? `<image class="lt-img" width="${W}" height="${W}" preserveAspectRatio="xMidYMid slice"/>` : ''}`;
    root.innerHTML = `<div class="lt-bg"></div>` + stage(`
      <defs><clipPath id="lt-pc" clipPathUnits="userSpaceOnUse"><rect x="${-PZ / 2}" y="${-PZ / 2}" width="${PZ}" height="${PZ}"/></clipPath></defs>
      <g class="lt-deco"><rect class="lt-frame" x="${PZ_X - 14}" y="${PZ_Y - 14}" width="${W + 28}" height="${W + 28}" rx="22" fill="#FFF7EA" opacity=".92"/>
        <g transform="translate(${PZ_X} ${PZ_Y})"><g class="lt-ghost" opacity=".2">${pic()}</g>
        <g fill="none" stroke="#B9A88F" stroke-width="5" stroke-dasharray="14 12"><rect width="${W}" height="${W}"/><path d="M${PZ} 0V${W}M0 ${PZ}H${W}"/></g></g></g>
      ${doneMotif(500, 380, 300, 310)}
      ${PUZZLE_PIECES.map(p => `<g class="lt-piece" data-id="${p.id}"><g class="lt-body">
        <rect class="lt-shadow" x="${-PZ / 2 + 6}" y="${-PZ / 2 + 14}" width="${PZ}" height="${PZ}" rx="6" fill="#000000" opacity=".18"/>
        <g clip-path="url(#lt-pc)"><g transform="translate(${-PZ / 2 - PZ * p.col} ${-PZ / 2 - PZ * p.row})">${pic()}</g></g>
        <rect class="lt-edge" x="${-PZ / 2}" y="${-PZ / 2}" width="${PZ}" height="${PZ}" rx="4" fill="none" stroke="#FFFFFF" stroke-width="6"/>
        <rect class="hot" x="${-PZ / 2}" y="${-PZ / 2}" width="${PZ}" height="${PZ}"/></g></g>`).join('')}`);
    const sv = $('.stage', root), t = timers(), board = createBoard(PUZZLE_PIECES);
    if (poster) {
      // The poster is cross-origin: it is only ever drawn, never read back. If it fails, the drawn scene stays.
      $$('.lt-img', sv).forEach(img => img.setAttribute('href', poster));
      const probe = new Image();
      probe.onerror = () => $$('.lt-img', sv).forEach(img => img.remove());
      probe.src = poster;
    }
    const ctl = dragBoard(root, sv, PUZZLE_PIECES, board, {
      tilt: (p) => p.tilt,
      onDone: () => {
        root.classList.add('lt-whole');
        t.after(250, () => celebrate(root));
        t.after(250 + DONE_HOLD_MS, () => { root.classList.remove('lt-whole'); ctl.reset(); });
      },
    });
    return {
      set() {},
      handoff(done) { t.clear(); closeInto(root, () => { ctl.finish(); root.classList.add('lt-whole'); }, () => $('.lt-frame', sv), 'rect', done); },
      destroy: t.clear,
    };
  },

  count(root) {
    root.classList.add('lt-learn', 'lt-count');
    root.innerHTML = `<div class="lt-bg"></div>` + stage(`
      <g class="lt-deco">${[330, 590].map(y => `<rect x="30" y="${y + 80}" width="940" height="26" rx="13" fill="#A8724A"/>`).join('')}</g>
      ${doneMotif(500, 470, 470, 300)}
      ${COUNT_SPOTS.map((s, i) => `<g class="lt-apple" data-i="${i}" transform="translate(${s.x} ${s.y})"><g class="lt-body">
        <path d="M2 -58q6-26 22-34" stroke="#7E5439" stroke-width="10" fill="none" stroke-linecap="round"/>
        <path d="M8 -66q28-26 52-6-26 22-52 6z" fill="#6BB565"/>
        <path class="lt-fruit" d="M0 -48c-20-16-74-14-74 30 0 44 32 90 74 76 42 14 74-32 74-76 0-44-54-46-74-30z" fill="#E8736A"/>
        <ellipse cx="-38" cy="-16" rx="11" ry="19" fill="#FFFFFF" opacity=".35"/>
        <g class="lt-badge"><circle cy="12" r="50" fill="#FFF7EA"/><text class="lt-num" y="40" text-anchor="middle" font-size="80" fill="#2B2541"></text></g>
        <rect class="hot" x="-80" y="-80" width="160" height="160"/></g></g>`).join('')}`);
    const sv = $('.stage', root), t = timers(), counter = createCounter(10);
    const apples = $$('.lt-apple', sv);
    const mark = (el, k) => { $('.lt-num', el).textContent = String(k); el.classList.add('lt-counted'); };
    onTap(sv, '.lt-apple', (el) => {
      if (root.classList.contains('lt-go')) return;
      const r = counter.tap(+el.dataset.i);
      retrigger($('.lt-body', el), 'lt-hop', 460);
      if (!r) return;
      if (r.fresh) mark(el, r.number);
      tone(r.freq, { dur: 0.2 });
      if (r.done) {
        t.after(450, () => celebrate(root));
        t.after(450 + DONE_HOLD_MS, () => { counter.reset(); apples.forEach(a => a.classList.remove('lt-counted')); });
      }
    });
    return {
      set() {},
      handoff(done) {
        t.clear();
        closeInto(root, () => apples.forEach((a, i) => { const r = counter.tap(i); if (r?.fresh) mark(a, r.number); }),
          () => $('.lt-fruit', apples.find(a => counter.numberOf(+a.dataset.i) === 10) || apples[9]), 'circle', done);
      },
      destroy: t.clear,
    };
  },

  road(root) {
    root.classList.add('lt-learn', 'lt-road');
    const [a, b, c, d] = ROAD_CURVE, D = `M${a.x} ${a.y}C${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`;
    root.innerHTML = `<div class="lt-bg"></div>` + stage(`
      <g class="lt-deco"><ellipse cx="190" cy="250" rx="110" ry="62" fill="#7CC4F0"/><ellipse cx="160" cy="236" rx="40" ry="12" fill="#FFFFFF" opacity=".4"/>
        <g fill="#7E5439"><rect x="314" y="360" width="12" height="44"/><rect x="555" y="726" width="10" height="38"/><rect x="685" y="185" width="10" height="36"/></g>
        <g fill="#5FA35A"><circle cx="320" cy="330" r="46"/><circle cx="560" cy="700" r="40"/><circle cx="690" cy="160" r="38"/></g>
        <path d="${D}" fill="none" stroke="#D9CBB3" stroke-width="100" stroke-linecap="round"/>
        <path class="lt-fill" d="${D}" pathLength="1000" fill="none" stroke="#6A6380" stroke-width="100" stroke-linecap="round" stroke-dasharray="0 2000"/>
        <path d="${D}" fill="none" stroke="#FFF7EA" stroke-width="16" stroke-linecap="round" stroke-dasharray="0 38"/>
        <g class="lt-house" transform="translate(${d.x} ${d.y - 40})">
          <rect class="lt-wall" x="-90" y="-150" width="180" height="140" fill="#FFF7EA"/><path d="M-112 -144L0 -236 112 -144z" fill="#E8736A"/>
          <rect x="-24" y="-86" width="48" height="76" rx="8" fill="#7E5439"/><rect x="36" y="-124" width="38" height="34" rx="6" fill="#7CC4F0"/><rect x="-74" y="-124" width="38" height="34" rx="6" fill="#7CC4F0"/></g></g>
      ${doneMotif(d.x, d.y - 150, 145, 160)}
      <path class="hot lt-band" d="${D}" fill="none" stroke="transparent" stroke-width="${ROAD_BAND * 2}" stroke-linecap="round"/>
      <g class="lt-car"><g class="lt-body">
        <rect x="-80" y="-74" width="160" height="62" rx="22" fill="#E8736A"/><path d="M-46 -72l18-40h52l22 40z" fill="#E8736A"/>
        <path d="M-34 -76l12-28h20v28zM8 -76v-28h14l13 28z" fill="#E8F7FF"/>
        <circle cx="-46" cy="-10" r="22" fill="#2B2541"/><circle cx="46" cy="-10" r="22" fill="#2B2541"/><circle cx="-46" cy="-10" r="8" fill="#C9B9A6"/><circle cx="46" cy="-10" r="8" fill="#C9B9A6"/>
        <circle cx="72" cy="-52" r="9" fill="#FFF3C4"/>
        <rect class="hot" x="-90" y="-120" width="180" height="140"/></g></g>`);
    const sv = $('.stage', root), t = timers(), samples = samplePath(ROAD_CURVE, 240), road = createRoad(samples);
    const fill = $('.lt-fill', sv), car = $('.lt-car', sv);
    const show = (p) => {
      fill.setAttribute('stroke-dasharray', `${(p * 1000).toFixed(1)} 2000`);
      fill.setAttribute('visibility', p > 0 ? 'visible' : 'hidden');   // no round-cap dot under the car at the start
      const at = pointAt(samples, p); place(car, at, at.angle);
    };
    show(0);
    let finger = null;
    const step = (e) => {
      if (e.pointerId !== finger) return;
      const out = road.move(toStage(e.clientX, e.clientY, sv.getBoundingClientRect()));
      show(out.progress);
      out.milestones.forEach(m => tone(MILESTONE_NOTES[ROAD_MILESTONES.indexOf(m)], { dur: 0.16 }));
      if (out.done) {
        finger = null;
        t.after(200, () => celebrate(root));
        t.after(200 + DONE_HOLD_MS, () => {
          root.classList.add('lt-fade');
          t.after(320, () => { road.reset(); show(0); root.classList.remove('lt-fade'); });
        });
      }
    };
    onTap(sv, '.lt-band, .lt-car', (el, e) => {
      if (finger != null || road.done || root.classList.contains('lt-go')) return;
      finger = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch { /* the root listeners still follow */ }
      retrigger($('.lt-body', car), 'lt-hop', 460);
      tone(262, { dur: 0.12 });
      step(e);
    });
    root.addEventListener('pointermove', step);
    const up = (e) => { if (e.pointerId === finger) finger = null; };
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    return {
      set() {},
      handoff(done) {
        t.clear(); finger = null; root.classList.remove('lt-fade');
        closeInto(root, () => {
          if (reducedMotion()) { show(1); return; }
          const p0 = road.progress, t0 = performance.now();
          const run = (now) => { const k = Math.min(1, (now - t0) / 320); show(p0 + (1 - p0) * (1 - (1 - k) * (1 - k))); if (k < 1) requestAnimationFrame(run); };
          requestAnimationFrame(run);
        }, () => $('.lt-wall', sv), 'rect', done);
      },
      destroy: t.clear,
    };
  },
};
