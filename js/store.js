// IndexedDB storage on the device: settings, secrets, PIN record, usage, progress, favourites, play log.
const VERSION = 1;
let lastAdded = 0; // strictly increasing, so same-millisecond hearts keep their order

export const DEFAULT_SETTINGS = {
  sounds: { all: true, names: 'quiet', effects: 'quiet', namesLang: 'en-ru' }, // off | quiet | normal; en-ru | en | ru
  motion: 'auto',            // 'auto' follows the iPad, 'reduced', 'normal'
  theme: 'dark',             // 'dark' (default, spec 2.1 v8) or 'light'; bedtime has its own look either way
  limits: { dailyMinutes: 0, showsMode: 'off', showsPerDay: 0, movieAtLimit: 'finish' },
  bedtime: { manual: false, start: '', end: '', oneStory: false, cutoff: '', morning: '06:00' },   // cutoff: "No shows after", '' is off
  hidden: [],                // title ids hidden from her
  hiddenVideos: [],          // single episodes, videos, songs and lessons hidden from her
  hiddenLabels: {},          // their names, kept with the hide: { videoId: label }
  pinned: [],                // title ids pinned to My shows
  newRow: [],                // titles a parent put in New: {id, type, name, poster, posterShape}
  workerUrl: 'https://resolver.kidscorner-app.workers.dev',
  youtubeSignIn: false,      // off: youtube-nocookie; on: youtube.com so his Premium sign-in can apply
};

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

function open(idb, name) {
  return new Promise((res, rej) => {
    const r = idb.open(name, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('favs')) db.createObjectStore('favs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('plays')) db.createObjectStore('plays', { keyPath: 'playId' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function merge(def, val) {
  if (!val || typeof val !== 'object' || Array.isArray(def)) return val ?? def;
  const out = { ...def };
  for (const k of Object.keys(val)) out[k] = def[k] && typeof def[k] === 'object' && !Array.isArray(def[k]) ? merge(def[k], val[k]) : val[k];
  return out;
}

export async function openStore(idb = globalThis.indexedDB, name = 'kids-corner') {
  const db = await open(idb, name);
  const tx = (store, mode = 'readonly') => db.transaction(store, mode).objectStore(store);
  const kvGet = (k) => req(tx('kv').get(k));
  const kvSet = (k, v) => req(tx('kv', 'readwrite').put(v, k));

  return {
    async getSettings() { return merge(structuredClone(DEFAULT_SETTINGS), await kvGet('settings')); },
    saveSettings: (s) => kvSet('settings', s),
    async getSecrets() { return { torrentioConfig: '', appToken: '', ...(await kvGet('secrets')) }; },
    saveSecrets: (s) => kvSet('secrets', { torrentioConfig: s.torrentioConfig || '', appToken: s.appToken || '' }),
    getPin: () => kvGet('pin'),
    savePin: (rec) => kvSet('pin', rec),
    getGateState: async () => (await kvGet('gate')) || { fails: 0, lockedUntil: 0 },
    saveGateState: (s) => kvSet('gate', s),
    getUsage: () => kvGet('usage'),
    saveUsage: (u) => kvSet('usage', u),
    getFailed: async () => (await kvGet('failed')) || {},       // titleId -> {at, reasons}
    saveFailed: (f) => kvSet('failed', f),
    getKV: kvGet, setKV: kvSet,

    putProgress: (p) => req(tx('progress', 'readwrite').put(p)),
    getProgress: (key) => req(tx('progress').get(key)),
    allProgress: () => req(tx('progress').getAll()),

    async toggleFav(t) {
      const cur = await req(tx('favs').get(t.id));
      if (cur) { await req(tx('favs', 'readwrite').delete(t.id)); return false; }
      await req(tx('favs', 'readwrite').put({ id: t.id, type: t.type, name: t.name, poster: t.poster, addedAt: (lastAdded = Math.max(Date.now(), lastAdded + 1)) }));
      return true;
    },
    isFav: async (id) => !!(await req(tx('favs').get(id))),
    allFavs: () => req(tx('favs').getAll()),

    // Upsert: the player reports once when settled, once at the end, and the app adds its own fields. The read and
    // the write share one transaction, so reports written at the same moment never overwrite each other's fields.
    putPlay(p) {
      return new Promise((res, rej) => {
        const t = db.transaction('plays', 'readwrite'), s = t.objectStore('plays');
        const g = s.get(p.playId);
        g.onsuccess = () => { s.put({ ...(g.result || {}), ...p }); };
        t.oncomplete = () => res();
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    },
    async allPlays() { return (await req(tx('plays').getAll())).sort((a, b) => b.at - a.at); },
    clearPlays: () => req(tx('plays', 'readwrite').clear()),

    // A backup file of what a grown-up set up and what she built up. Secrets, the PIN and the play log stay out,
    // and the resolver address is never taken from a file, since that's where the secrets are sent. Failures stay
    // out too: the iPad learns them again, and a restore must not bring back ones a grown-up cleared (QA #33).
    async exportBackup(now = Date.now) {
      const { workerUrl, ...settings } = merge(structuredClone(DEFAULT_SETTINGS), await kvGet('settings'));
      return { kind: BACKUP_KIND, version: BACKUP_VERSION, at: now(), settings, favs: await req(tx('favs').getAll()), progress: await req(tx('progress').getAll()) };
    },
    // Every value is checked against the shape the app expects before anything is written (QA #29).
    async importBackup(b) {
      if (!b || b.kind !== BACKUP_KIND || typeof b.settings !== 'object' || !b.settings || Array.isArray(b.settings)) throw new Error('This file is not a Kids Corner backup.');
      if (b.version > BACKUP_VERSION) throw new Error('This backup is from a newer version of Kids Corner.');
      const cur = merge(structuredClone(DEFAULT_SETTINGS), await kvGet('settings'));
      const { workerUrl, ...settings } = b.settings;
      await kvSet('settings', cleanSettings(settings, cur));
      const favs = (Array.isArray(b.favs) ? b.favs : []).map(cleanFav).filter(Boolean);
      for (const f of favs) await req(tx('favs', 'readwrite').put(f));
      const progress = (Array.isArray(b.progress) ? b.progress : []).map(cleanProgress).filter(Boolean);
      for (const p of progress) {
        const had = await req(tx('progress').get(p.key));
        if (!had || p.updatedAt > (had.updatedAt || 0)) await req(tx('progress', 'readwrite').put(p));
      }
      return { favs: favs.length, progress: progress.length };
    },
  };
}

const BACKUP_KIND = 'kids-corner-backup';
const BACKUP_VERSION = 1;

// What each setting from a backup may hold. A value of any other shape keeps the iPad's own, and keys the app
// doesn't know are dropped.
const ENUMS = {
  'sounds.names': ['off', 'quiet', 'normal'], 'sounds.effects': ['off', 'quiet', 'normal'], 'sounds.namesLang': ['en-ru', 'en', 'ru'],
  motion: ['auto', 'reduced', 'normal'], theme: ['dark', 'light'], 'limits.showsMode': ['off', 'fixed', 'ask'], 'limits.movieAtLimit': ['finish', 'pause'],
};
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const isStr = (v) => typeof v === 'string';
const plainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const pickStrings = (o, keys) => Object.fromEntries(keys.filter(k => isStr(o[k])).map(k => [k, o[k]]));

export function cleanSettings(val, cur, path = '') {
  const out = {};
  for (const k of Object.keys(cur)) {
    const p = path ? `${path}.${k}` : k, c = cur[k], v = val?.[k];
    if (v === undefined) out[k] = c;
    else if (p === 'hidden' || p === 'pinned' || p === 'hiddenVideos') out[k] = Array.isArray(v) && v.every(isStr) ? v : c;
    else if (p === 'hiddenLabels') out[k] = plainObj(v) ? Object.fromEntries(Object.entries(v).filter(([, l]) => isStr(l))) : c;
    else if (p === 'newRow') out[k] = Array.isArray(v) ? v.filter(t => plainObj(t) && isStr(t.id)).map(t => pickStrings(t, ['id', 'type', 'name', 'poster', 'posterShape'])) : c;
    else if (plainObj(c)) out[k] = plainObj(v) ? cleanSettings(v, c, p) : c;
    else if (ENUMS[p]) out[k] = ENUMS[p].includes(v) ? v : c;
    else if (['bedtime.start', 'bedtime.end', 'bedtime.cutoff', 'bedtime.morning'].includes(p)) out[k] = v === '' || (isStr(v) && CLOCK.test(v)) ? v : c;
    else out[k] = typeof v === typeof c && (typeof v !== 'number' || (Number.isFinite(v) && v >= 0)) ? v : c;
  }
  return out;
}

function cleanFav(f) {
  if (!plainObj(f) || !isStr(f.id)) return null;
  return { ...pickStrings(f, ['id', 'type', 'name', 'poster']), addedAt: Number.isFinite(f.addedAt) ? f.addedAt : (lastAdded = Math.max(Date.now(), lastAdded + 1)) };
}

function cleanProgress(p) {
  if (!plainObj(p) || !isStr(p.key) || !isStr(p.titleId) || !Number.isFinite(p.position) || !Number.isFinite(p.duration)) return null;
  const out = pickStrings(p, ['key', 'titleId', 'titleType', 'titleName', 'poster', 'posterShape', 'kind']);
  for (const k of ['position', 'duration', 'season', 'episode']) if (Number.isFinite(p[k])) out[k] = p[k];
  out.updatedAt = Number.isFinite(p.updatedAt) ? p.updatedAt : 0;
  if (typeof p.finished === 'boolean') out.finished = p.finished;
  return out;
}
