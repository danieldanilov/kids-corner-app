// Turning values into markup. Anything the app didn't write itself (catalog, addon, Cinemeta, YouTube data) goes
// through one of these before it reaches innerHTML.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// An address inside style="…url('…')…": http(s) only, with every character that could end the url(), its
// quotes or the attribute percent-encoded.
const CSS_BAD = { "'": '%27', '"': '%22', '(': '%28', ')': '%29', '\\': '%5C', '<': '%3C', '>': '%3E', '&': '%26' };
export const cssUrl = (u) => {
  const s = String(u ?? '').trim();
  return /^https?:\/\//i.test(s) ? s.replace(/['"()\\<>&]|\s/g, c => CSS_BAD[c] || '%20') : '';
};

// Images that drop themselves when they fail to load (data-drop), and YouTube stills that try a smaller size
// first (data-lo): a miss is either an error or YouTube's 404 placeholder, a 120x90 grey still the browser
// still loads, so the width decides. Listening once on the document, in the capture phase, replaces the inline
// onerror and onload handlers the Content-Security-Policy refuses.
export function installImageFallbacks(root = document) {
  const lower = (img) => { const lo = img.dataset.lo; if (!lo) return false; img.dataset.lo = ''; img.src = lo; return true; };
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (lower(img)) return;
    if (img.hasAttribute('data-drop')) img.remove();
  }, true);
  root.addEventListener('load', (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.naturalWidth <= 120 && img.dataset.lo) lower(img);
  }, true);
}
