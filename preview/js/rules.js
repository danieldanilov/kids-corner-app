// Pure rules: progress, Keep watching, My shows, limits that land at episode ends, bedtime.

export const MIN_START_S = 10;
export const KEEP_MAX = 4;

export function isFinished(p) {
  if (p.finished) return true;
  if (!p.duration || p.duration <= 0) return false;
  return p.duration - p.position <= Math.max(15, p.duration * 0.05);
}

// One entry per title: the latest record decides. Unfinished and really started only. Newest first.
// Songs and lessons (Music, Learn): the same rules everywhere. Kept here as plain values so rules.js needs no data import.
export const COLLECTION_TYPE_NAMES = ['Music', 'Drawing', 'Piano'];
export const isCollectionItem = (id) => /^kc\.(music|draw|piano)\./.test(String(id));

// A video a grown-up hid is left out before the latest is chosen, so an earlier unfinished episode can still show.
export function keepWatching(progress, { hidden = new Set(), hiddenVideos = new Set(), max = KEEP_MAX } = {}) {
  const latest = new Map();
  for (const p of progress) {
    if (hiddenVideos.has(p.key)) continue;
    const cur = latest.get(p.titleId);
    if (!cur || p.updatedAt > cur.updatedAt) latest.set(p.titleId, p);
  }
  return [...latest.values()]
    .filter(p => !COLLECTION_TYPE_NAMES.includes(p.titleType) && !hidden.has(p.titleId) && !isFinished(p) && p.position >= MIN_START_S)   // songs and lessons are replayed whole
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max);
}

// Pinned by a parent first (in pin order), then her hearts in the order she added them.
export function myShows(favs, pinned = [], hidden = new Set()) {
  const out = [];
  const song = isCollectionItem;   // songs and lessons never sit in My shows (they live on their own pages)
  hidden = new Set([...hidden, ...pinned.filter(song), ...favs.map(f => f.id).filter(song)]);
  for (const id of pinned) if (!hidden.has(id) && !out.includes(id)) out.push(id);
  for (const f of [...favs].sort((a, b) => a.addedAt - b.addedAt)) if (!hidden.has(f.id) && !out.includes(f.id)) out.push(f.id);
  return out;
}

export function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const freshUsage = (date) => ({ date, seconds: 0, episodesEnded: 0, extraMinutes: 0, extraShows: 0 });

export function rollUsage(u, date = todayKey()) {
  return !u || u.date !== date ? freshUsage(date) : u;
}

export function addWatchTime(u, seconds, date) {
  const base = date ? rollUsage(u, date) : u;
  return { ...base, seconds: base.seconds + Math.max(0, seconds) };
}

export function recordEpisodeEnd(u) {
  return { ...u, episodesEnded: u.episodesEnded + 1 };
}

// The limits the app uses: no daily time limit and no "ask her" mode (neither has a design); a grown-up's "Shows a
// day" set number is kept, at boot and after a restore (DF 2026-12-01 (3); review app-v14 M1).
export function limitsInUse(l = {}) {
  const fixed = l.showsMode === 'fixed';
  return { ...l, dailyMinutes: 0, showsMode: fixed ? 'fixed' : 'off', showsPerDay: fixed ? Math.max(1, Math.min(10, +l.showsPerDay || 2)) : 0 };
}

// Shows allowed today: 0 means no limit. Mode 'ask' uses her pick for the day; no mode set means fixed.
export function showsAllowed(u, settings) {
  const l = settings.limits || {};
  const mode = l.showsMode ?? (l.showsPerDay > 0 ? 'fixed' : 'off');
  if (mode === 'fixed') return l.showsPerDay > 0 ? l.showsPerDay : 0;
  if (mode === 'ask') return u.chosenShows > 0 ? u.chosenShows : 0;
  return 0;
}

export const needsHowMany = (u, settings) => (settings.limits || {}).showsMode === 'ask' && !(u.chosenShows > 0);

export function limitState(u, settings) {
  const l = settings.limits || {};
  const allowed = showsAllowed(u, settings);
  const timeUp = l.dailyMinutes > 0 && u.seconds >= (l.dailyMinutes + (u.extraMinutes || 0)) * 60;
  const showsUp = allowed > 0 && u.episodesEnded >= allowed + (u.extraShows || 0);
  return { timeUp, showsUp, done: timeUp || showsUp };
}

// While something plays: a series episode always finishes; a movie follows the parent's choice.
export function onPlaybackTick(u, settings, item) {
  const s = limitState(u, settings);
  if (s.timeUp && item.type === 'movie' && settings.limits.movieAtLimit === 'pause') return 'pause';
  return 'continue';
}

// At an episode's end (pass usage that already counts this ending).
export function onEpisodeEnd(u, settings) {
  return limitState(u, settings).done ? 'rest' : 'goodbye';
}

export function canStart(u, settings) {
  return !limitState(u, settings).done;
}

export function isLastOne(u, settings) {
  const allowed = showsAllowed(u, settings);
  return allowed > 0 && u.episodesEnded === allowed + (u.extraShows || 0) - 1;
}

const mins = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || ''); return m ? +m[1] * 60 + +m[2] : null; };

// "Bedtime now" (Daniel 2026-12-03) holds until the morning, never as a standing override: until the window's end
// when a window is set, else the morning time (06:00 when unset). A switch with no end (from before this) counts as off.
export function bedtimeNowUntil(settings, now = new Date()) {
  const b = settings?.bedtime || {};
  const s = mins(b.start), w = mins(b.end);
  const e = s != null && w != null && s !== w ? w : mins(b.morning) ?? 360;
  const end = new Date(now); end.setHours(Math.floor(e / 60), e % 60, 0, 0);
  if (end <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}
export const bedtimeNowOn = (settings, now = new Date()) => {
  const b = settings?.bedtime || {};
  return !!(b.manual && b.manualUntil && now.getTime() < b.manualUntil);
};

export function bedtimeWanted(settings, now = new Date()) {
  const b = settings.bedtime || {};
  if (bedtimeNowOn(settings, now)) return true;
  const s = mins(b.start), e = mins(b.end);
  if (s == null || e == null || s === e) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return s < e ? t >= s && t < e : t >= s || t < e;
}

// The look changes only when nothing is playing.
export function applyBedtime(current, wanted, { playing }) {
  return playing ? current : wanted;
}

// Setup problems (no config, a rejected token or origin), an app bug, or a network blip: shown as a grown-up hint.
export const SETUP_RE = /^(not-configured|unauthorized|misconfigured|forbidden|no-player|app_token|torbox_auth|no_secrets|origin|bad_item|unexpected_host)$|^(cache_check|list|torrentio|setup|upstream)_|^http_5\d\d$|^(bad_response|network)$|_auth$|^yt_153|network|fetch|load failed|timed? ?out|offline|abort/i;
// none_cached (streams, but not one ready on TorBox) is also exactly what a wrong TorBox key looks like, so it's a
// grown-up hint until another TorBox title has played this session (keyProven).
export const isSetupReason = (r, { keyProven = false } = {}) => SETUP_RE.test(String(r)) || (String(r) === 'none_cached' && !keyProven);

// The Not working log (Daniel 2026-12-01): nothing is hidden from her automatically. Every failure, setup ones
// included, is kept by video with its latest reasons, first and last time and a count, until a grown-up clears it.
// The newest NOT_WORKING_MAX entries are kept.
export const NOT_WORKING_MAX = 200;
export function logFailure(log, { titleId, videoId, type, label }, reasons = [], now = Date.now()) {
  const cur = log?.[videoId];
  const entry = { titleId, videoId, type, label: label || cur?.label || '', reasons: [...reasons].map(String).slice(0, 8),
    first: cur?.first ?? now, last: now, count: (cur?.count || 0) + 1 };
  const out = { ...(log || {}), [videoId]: entry };
  const keys = Object.keys(out);
  if (keys.length > NOT_WORKING_MAX) keys.sort((a, b) => out[a].last - out[b].last).slice(0, keys.length - NOT_WORKING_MAX).forEach(k => delete out[k]);
  return out;
}
export const notWorkingList = (log) => Object.values(log || {}).map(e => ({ ...e, words: failureWords(e.reasons) })).sort((a, b) => b.last - a.last);
export function clearNotWorking(log, videoId) {
  if (videoId == null) return {};
  const out = { ...(log || {}) }; delete out[videoId]; return out;
}
// Failures stored by the old hiding rule (titleId -> { videos: { videoId: at }, labels }) come in once.
export function importOldFailures(log, failed) {
  let out = { ...(log || {}) };
  for (const [titleId, f] of Object.entries(failed || {})) {
    for (const [videoId, at] of Object.entries(f?.videos || {})) {
      if (out[videoId]) continue;
      out = logFailure(out, { titleId, videoId, type: f.type, label: f.labels?.[videoId] || '' }, ['from_before'], at);
    }
  }
  return out;
}

// What a failure means, in plain words for the card she sees and the grown-ups screen. The first reason that has
// words decides; an unknown code shows as it is. The codes always show beside the words.
const FAILURE_WORDS = [
  [/^from_before$/, 'Recorded before reasons were kept'],
  [/^(no_secrets|not-configured)$/, 'The Torrentio link or the app token is not set (Grown-ups, Connection)'],
  [/^(torbox_auth|torrentio_auth)$/, 'TorBox rejected the TorBox key in the Torrentio link'],
  [/^(app_token|origin|unauthorized|forbidden)$/, 'The resolver rejected the app token'],
  [/^none_cached$/, "Torrentio found files, but they're not ready on TorBox"],
  [/^(list_failed|torrentio_unreachable|list_http_\d+|setup_torrentio)$/, "Torrentio didn't answer"],
  [/^list_empty$/, 'Torrentio returned no streams for this title'],
  [/^(no_candidates|no_playable_candidate)$/, 'There were no streams that could be tried'],
  [/^yt_153/, 'YouTube refused the player (the page sent no referrer)'],
  [/^yt_(2|100|101|150)$/, 'YouTube says this video is gone, private, or not allowed in other apps'],
  [/^yt_/, 'YouTube had a player error'],
  [/^midplay:/, 'The video started, then stopped partway and could not go on'],
  [/^(remux|append):/, "The file couldn't be repackaged for the iPad"],
  [/^(unsupported_codec|audio_codec|needs_decoder|no_canplay)$/, "The iPad can't play this file's format"],
  [/^(avi_no_index|no_video|broken)$/, 'The file is damaged or has no picture'],
  [/^no-stream:empty$/, 'The add-on gave no address for this story or video'],
  [/^no-stream/, "The story or video address couldn't be loaded, even after retrying"],
  [/^audio_error$/, "The audio file couldn't be played"],
  [/^(upstream_.*|http_5\d\d|bad_response|cache_check_.*)$/, 'A server on the way had a problem'],
  [/^http_4\d\d$/, 'The server refused the file'],
  [/network|fetch|load failed|timed? ?out|offline|abort/i, 'A network problem'],
  [/^(no-player|no_yt_container|no_audio_element|bad_item|unexpected_host)$/, 'An app problem'],
];
// A story or YouTube address that won't load is tried again before anything gives up (Daniel 2026-12-01: don't give
// up too fast): right away, then after these waits.
export const STREAM_RETRY_WAITS_MS = [0, 1500, 4000];
// load() resolves to the stream or null; resolves to the stream, or throws the reason code: 'no-stream:empty' when
// every try came back empty, 'no-stream' when a try failed outright. stop() true ends the tries early (she left).
// onMiss(code) hears every try that came back empty or failed, so a stream that plays on a later try still leaves its
// reason in the play log (review app-v14 M4). A stop throws 'stopped', which the caller drops silently.
export async function retryStream(load, { waits = STREAM_RETRY_WAITS_MS, sleep = (ms) => new Promise(r => setTimeout(r, ms)), stop = () => false, onMiss = () => {} } = {}) {
  let failed = false;
  for (const w of waits) {
    if (w) await sleep(w);
    if (stop()) throw new Error('stopped');
    try {
      const s = await load();
      if (stop()) throw new Error('stopped');
      if (s) return s;
      onMiss('no-stream:empty');
    } catch (e) {
      if (e?.message === 'stopped') throw e;
      failed = true; onMiss('no-stream:' + String(e?.message || e).slice(0, 60));
    }
  }
  throw new Error(failed ? 'no-stream' : 'no-stream:empty');
}

// A code repeated by each missed try shows once, with how many times ("no-stream:Load failed ×3"), first-seen order
// kept, so the reason still leads (review app-v15 S1).
export function collapseCodes(codes = []) {
  const n = new Map();
  for (const c of codes.map(String)) n.set(c, (n.get(c) || 0) + 1);
  return [...n].map(([c, k]) => (k > 1 ? `${c} ×${k}` : c));
}

// The Playback report's Fallbacks: each file fallback's reason, then an address that came only after missed tries, so
// a flaky story or video shows even when it recovers (review app-v15 S2; Daniel 2026-12-01, record the reason).
export function fallbackNotes(p = {}) {
  const out = (p.fallbacks || []).map(f => String(f?.reason || f));
  const r = p.streamRetries || [];
  if (r.length) out.push(`address came on try ${r.length + 1} (${collapseCodes(r).join(', ')})`);
  return out;
}

// Files kept on the iPad (player/kept.js), for the grown-ups screen: how many, how big, when the next one goes.
// '' when the player keeps nothing (the stand-in, the fake player).
const sizeWords = b => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
export function keptWords(s, now = Date.now()) {
  if (!s) return '';
  if (s.enabled === false) return 'Videos are not kept on this iPad: its storage refused them, so each one streams every time.';
  if (!s.files) return 'Nothing kept on this iPad right now. Videos that are repackaged or converted to play are kept until 24 h after she last played them, so a rewatch or a jump back plays at once.';
  const next = Math.min(...s.list.map(f => f.expiresAt));
  const d = new Date(next), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = new Date(now).toDateString() === d.toDateString() ? `at ${hm}` : `tomorrow at ${hm}`;
  return `Kept on this iPad: ${s.files} ${s.files === 1 ? 'video' : 'videos'}, ${sizeWords(s.bytes)}. Each goes 24 h after she last played it; the next goes ${day}.`;
}
// The Playback report's path, with how much came from the kept copy.
export function pathWords(p = {}) {
  const base = p.path || p.kind || '';
  if (p.keptShortcut) return `${base} (kept copy)`;
  if (p.keptPlayedSec > 0) return `${base} (${Math.round(p.keptPlayedSec)} s from kept)`;
  if (p.keptError) return `${base} (not kept: ${p.keptError})`;
  return base;
}

export function failureWords(reasons = []) {
  for (const r of reasons) { const hit = FAILURE_WORDS.find(([re]) => re.test(String(r))); if (hit) return hit[1]; }
  return reasons.length ? String(reasons[0]) : 'No reason was recorded';
}

// "No shows after" (Daniel 2026-12-01): from the cutoff until the morning time (06:00 when unset), nothing new starts.
// A grown-up's "Wake the app" lifts it until overrideUntil (a timestamp).
export function tooLate(settings, now = new Date(), overrideUntil = 0) {
  const b = settings?.bedtime || {};
  const s = mins(b.cutoff), e = mins(b.morning) ?? 360;
  if (s == null || s === e) return false;
  if (overrideUntil && now.getTime() < overrideUntil) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return s < e ? t >= s && t < e : t >= s || t < e;
}
// When the late window holding `now` ends: what "Wake the app" lifts it until.
export function lateWindowEnd(settings, now = new Date()) {
  const e = mins(settings?.bedtime?.morning) ?? 360;
  const end = new Date(now); end.setHours(Math.floor(e / 60), e % 60, 0, 0);
  if (end <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}

// YouTube host for the embed: youtube-nocookie unless the grown-up switched on his own sign-in (Premium).
export const youtubeHostFor = (settings) => (settings && settings.youtubeSignIn ? 'youtube' : 'nocookie');

// First run: home is never empty. Until she hearts a show (or a parent pins one), My shows holds the first
// 8 titles of Kids Corner's curated Shows row, in catalog order.
export const STARTER_COUNT = 8;
export function starterShows(showsRow, { favs = [], pinned = [], hidden = new Set() } = {}) {
  // Only real shows' hearts and pins replace the starter set: a leftover song or lesson never empties My shows.
  if (favs.some(f => !isCollectionItem(f.id)) || pinned.some(id => !isCollectionItem(id))) return [];
  return (showsRow || []).filter(t => t?.id && !hidden.has(t.id) && !isCollectionItem(t.id)).slice(0, STARTER_COUNT);   // never a song or lesson
}

// New titles: the first run records every catalog title as the baseline (0); a title first seen later keeps
// that time and shows in New for 30 days, in catalog order.
export const NEW_DAYS = 30;
export function updateSeen(seen, ids, now = Date.now()) {
  const base = !seen;
  const out = { ...(seen || {}) };
  for (const id of ids) if (!(id in out)) out[id] = base ? 0 : now;
  return out;
}
export function newTitles(orderedIds, seen, now = Date.now()) {
  const out = [];
  for (const id of orderedIds) {
    const at = seen?.[id];
    if (at > 0 && now - at < NEW_DAYS * 86400000 && !out.includes(id)) out.push(id);
  }
  return out;
}

// YouTube sign-in status for the grown-ups screen. The app can't read YouTube's cookies; what it can see is
// whether YouTube plays on youtube.com (the sign-in switch on) since the last sign-in attempt had ads. No such
// play yet: unknown. Ad-free plays: likely signed in (Premium); any ad: likely not.
export const YT_SIGNIN_PROOF = 3;
export function ytSigninStatus({ plays = [], attempt = null, signInOn = false }) {
  if (!signInOn) return { state: 'off', plays: 0, withAds: 0 };
  const since = attempt?.at || 0;
  const seen = plays.filter(p => p.kind === 'youtube' && p.youtubeHost === 'youtube' && p.at > since && typeof p.ads === 'number');
  const withAds = seen.filter(p => p.ads > 0).length;
  if (withAds) return { state: 'unlikely', plays: seen.length, withAds };
  // "Probably yes" only after a few ad-free plays (review app-v6 S2): one or two prove little.
  return { state: seen.length >= YT_SIGNIN_PROOF ? 'likely' : 'unknown', plays: seen.length, withAds: 0 };
}

// Every screen (Daniel 2026-11-27). The UI is drawn for a composition and zoomed by `scale` to the window:
// - her iPad's own compositions, 1194 x 774 landscape and 834 x 1054 portrait (the height the home rows need), fill
//   the window at exactly 1 (within 2% when the window is at least as wide, so a status bar never resamples it, and
//   a window a few points narrower is zoomed down rather than squeezing the chips);
// - a phone held upright (narrower than 600) gets the phone composition, PHONE_WIDTH wide, with its own home grid;
// - anything else (a phone on its side, a laptop, a big screen) gets the iPad composition scaled to fit, up to 2x,
//   drawn at the window's own shape, so rows run wider and show more posters.
export const PHONE_WIDTH = 667;
export function stageFor(w, h) {
  const portrait = h > w;
  if (portrait && w < 600) return { scale: w / PHONE_WIDTH, phone: true, portrait };
  const [fw, need] = portrait ? [834, 1054] : [1194, 774];
  let scale = Math.min(w / fw, h / need, 2);
  if (scale > 0.98 && scale < 1.02 && w >= fw) scale = 1;
  return { scale, phone: false, portrait };
}
// Posters a home row holds, the sign not counted, for the drawn width: landscape rows run from the gutter to 168 px
// short of the right edge (124 px posters, 16 px gaps); portrait rows span the gutters (136 px posters, 20 px gaps).
export function homeSlots(width, portrait) {
  return portrait ? Math.max(2, Math.floor((width - 48 + 20) / 156) - 1) : Math.max(3, Math.floor((width - 200 + 16) / 140) - 1);
}

// How a play ended, for the grown-ups screen (the play log keeps the key).
const END_WORDS = {
  ended: 'finished', failed: "didn't play", next: 'went on to the next', switched: 'picked another video',
  back: 'left with back', 'back-loading': 'left while loading', limit: 'stopped at the time limit', unknown: 'not recorded',
};
export const endReasonWords = (k) => END_WORDS[k] || 'other';

// A file converted on the device (the player's 'decoder' and 'convert' stages): how long the decoder took to arrive
// and how long converting took before the picture started. stageAt holds the first moment of each stage.
export function transcodeTimes(stageAt, readyAt) {
  if (!stageAt || (stageAt.decoder == null && stageAt.convert == null)) return null;
  // The player reports convert first and the decoder only once 1% of it has arrived (QA #30), so the wait starts at
  // whichever came first; the decoder's share runs to its done, and the hold is the rest.
  const start = Math.min(stageAt.decoder ?? Infinity, stageAt.convert ?? Infinity);
  if (stageAt.decoder == null) return { decoderMs: 0, holdMs: Math.round(readyAt - start) };
  const done = Math.min(stageAt.decoderDone ?? readyAt, readyAt);
  return { decoderMs: Math.round(done - start), holdMs: Math.round(readyAt - done) };
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return !s.length ? null : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export function transcodeSummary(plays) {
  const t = plays.map(p => p.transcode).filter(Boolean);
  if (!t.length) return 'Converted on this iPad: none yet.';
  const dec = t.map(x => x.decoderMs).filter(x => x > 0), hold = t.map(x => x.holdMs).filter(x => x != null);
  const s = (ms) => ms == null ? 'none' : (ms / 1000).toFixed(1) + ' s';
  return `Converted on this iPad: ${t.length}. Median wait for the decoder (first use only): ${s(median(dec))}. Median wait to start: ${s(median(hold))}.`;
}

// One line on the grown-ups screen: which build runs, how old the catalog is, and the oldest episode list search uses.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const daysOld = (ms) => { const d = Math.floor(ms / 864e5); return d <= 0 ? 'today' : d === 1 ? '1 day old' : `${d} days old`; };
export function dataAgeLine({ build, catalogVersion, episodeIndex, now }) {
  const b = build ? `Build ${build}.` : 'Build unknown.';
  catalogVersion = catalogVersion || episodeIndex?.version;   // same publish; loads first (QA #31)
  const m = String(catalogVersion || '').match(/(\d{4})(\d{2})(\d{2})$/);
  const c = !catalogVersion ? 'Catalog not loaded yet.'
    : m ? `Catalog ${catalogVersion}, published ${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}.` : `Catalog ${catalogVersion}.`;
  const ats = Object.values(episodeIndex?.series || {}).map(x => x.at).filter(Number.isFinite);
  const e = ats.length ? `Oldest episode list for search: ${daysOld(now - Math.min(...ats))}.` : 'No episode names yet.';
  return `${b} ${c} ${e}`;
}
