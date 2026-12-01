// Shared helpers for every loading toy (toys.js, toys-learn.js): tap wiring, fixed-pitch tones through the app's
// effects gain, retriggered CSS classes, the SVG stage, and the match cut into the video. mountToy (toys.js) sets the
// context before each toy is built.
const ctx = { sound: null, reveal: null };
export const setToyContext = ({ sound, reveal }) => { ctx.sound = sound; ctx.reveal = reveal; };

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// One voice per element (review S2): a new tap on the same element within 250 ms makes no new tone,
// and a later tap fades out that element's previous tone first. The movement can still restart.
export const TONE_GAP_MS = 250;
export const toneAllowed = (lastAt, now) => lastAt == null || now - lastAt >= TONE_GAP_MS;
let TAPPED = null;          // the element whose tap handler is running

// tone(freq | [freqs], {dur, type, gap}): fixed pitches through the app's effects gain (silent at bedtime).
export function tone(freqs, { dur = 0.22, type = 'sine', gap = 0.11 } = {}) {
  const el = TAPPED, now = performance.now();
  if (el) {
    if (!toneAllowed(el._toneAt, now)) return;
    el._toneAt = now;
    (el._voices || []).forEach(v => v?.fade());
    el._voices = [];
  }
  [].concat(freqs).forEach((f, i) => {
    const t = setTimeout(() => { const v = ctx.sound?.tone(f, type, dur); if (el && v) el._voices.push(v); }, i * gap * 1000);
    if (el) el._voices.push({ fade: () => clearTimeout(t) });
  });
}

// The match cut (playui.js reveal): the video, already playing underneath, opens out of el.
export const revealFrom = (el, done, shape) => (ctx.reveal ? ctx.reveal(el, done, shape) : done());
export const stage = (inner) => `<svg class="stage" viewBox="0 0 1000 1000">${inner}</svg>`;
export function onTap(root, sel, fn) {
  $$(sel, root).forEach(el => el.addEventListener('pointerdown', (e) => { e.preventDefault(); TAPPED = el; try { fn(el, e); } finally { TAPPED = null; } }));
}
export function retrigger(el, cls, ms) { el.classList.remove(cls); void el.getBoundingClientRect(); el.classList.add(cls); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove(cls), ms); }
