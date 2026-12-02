// Subtitles drawn by the app, centred at the bottom (Daniel 2026-12-01: they showed bottom right). Safari draws a
// file's own text track wherever the track's cues or the file's text box put it; instead, any track Safari turns on
// (mode 'showing') is switched to 'hidden', which keeps its cues coming without Safari drawing them, and the active
// cues are drawn here as plain text. A track Safari left off stays off.
import { esc } from './html.js';

const SUBS = new Set(['subtitles', 'captions', 'forced']);

// A cue's text as plain lines: tags (<i>, <c.yellow>, <00:01.000>), ASS override blocks ({\an3}) and entities gone.
export function cueLines(text) {
  const plain = String(text ?? '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  return plain.split(/\r?\n|\\N/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export function createSubtitles(video, layer) {
  const owned = new Set();
  let on = false;
  const draw = () => {
    if (!on) return;
    const lines = [];
    for (const t of owned) for (const c of [...(t.activeCues || [])]) lines.push(...cueLines(c.text));
    layer.innerHTML = lines.map(l => `<span>${esc(l)}</span>`).join('<br>');
    layer.hidden = !lines.length;
  };
  const take = () => {
    for (const t of [...(video.textTracks || [])]) {
      if (!SUBS.has(t.kind) || t.mode !== 'showing') continue;
      t.mode = 'hidden';   // also a track we own that Safari turned on again (review app-v13 S1)
      if (owned.has(t)) continue;
      owned.add(t);
      t.addEventListener('cuechange', draw);
    }
    draw();
  };
  return {
    start() {
      on = true;
      video.textTracks?.addEventListener('addtrack', take);
      video.textTracks?.addEventListener('change', take);
      take();
    },
    stop() {
      on = false;
      video.textTracks?.removeEventListener('addtrack', take);
      video.textTracks?.removeEventListener('change', take);
      for (const t of owned) t.removeEventListener('cuechange', draw);
      owned.clear();
      layer.innerHTML = ''; layer.hidden = true;
    },
  };
}
