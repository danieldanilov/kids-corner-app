// Files kept on the iPad (brief, DF 2026-12-01 (3)): only what the player actually plays from a repackaged or
// converted file, which is the fMP4 the MSE buffer gets (init, media and MP3 side-buffer segments, as the remuxer
// and the transcoder emit them), recorded as it plays and played again on a seek or a rewatch, so nothing is fetched
// or converted twice. Never the source file, never anything she didn't play. Each file goes 24 h after it was last
// played; a size budget keeps the shared origin far from storage pressure (iOS evicts a whole origin at once).
// Storage: IndexedDB '<name>' (one per copy: live and preview each have their own).
//   files: {key, items[], title, cand, info, d, createdAt, lastUsedAt}
//   segs : {id (auto), file, run, seq, kind:'init'|'media'|'audio'|'end', s, e, disc, size}  (meta only, small)
//   data : seg id -> Blob (the bytes)
// Anything failing (no IndexedDB, quota, a cleared store) means "not kept": the player streams as it always has.

export const KEPT_TTL_MS = 24 * 3600e3;
const GB = 1024 ** 3;

// Which files to delete: last played 24 h ago or more, then the least recently played while over budget. The file
// playing (active) is never deleted.
export function planSweep(files, { now = Date.now(), ttlMs = KEPT_TTL_MS, budget = Infinity, active = new Set() } = {}) {
  const out = [];
  let total = 0;
  for (const f of files) {
    if (!active.has(f.key) && f.lastUsedAt <= now - ttlMs) out.push(f.key);
    else total += f.bytes;
  }
  if (total > budget) {
    for (const f of files.filter(f => !out.includes(f.key) && !active.has(f.key)).sort((a, b) => a.lastUsedAt - b.lastUsedAt)) {
      if (total <= budget) break;
      out.push(f.key); total -= f.bytes;
    }
  }
  return out;
}

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('abort')); });

export function createKept({ idb = globalThis.indexedDB, name = 'kc-kept', budgetBytes = null, now = () => Date.now(), ttlMs = KEPT_TTL_MS } = {}) {
  const files = new Map(); // key -> { row, runs: Map(runId -> {segs: [], done}), bytes }
  const active = new Set();
  let db = null, budget = budgetBytes ?? 2 * GB, enabled = false, useBlob = typeof Blob !== 'undefined', persisted = null;

  const ready = (async () => {
    if (!idb) return;
    try {
      db = await new Promise((resolve, reject) => {
        const r = idb.open(name, 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('files', { keyPath: 'key' });
          d.createObjectStore('segs', { keyPath: 'id', autoIncrement: true }).createIndex('file', 'file');
          d.createObjectStore('data');
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.onblocked = () => reject(new Error('blocked'));
      });
      const tx = db.transaction(['files', 'segs'], 'readonly');
      const [rows, segs] = await Promise.all([req(tx.objectStore('files').getAll()), req(tx.objectStore('segs').getAll())]);
      for (const row of rows) files.set(row.key, { row, runs: new Map(), bytes: 0 });
      for (const sg of segs.sort((a, b) => a.id - b.id)) {
        const f = files.get(sg.file);
        if (!f) continue;
        const run = runOf(f, sg.run);
        if (sg.kind === 'end') run.done = true;
        else { run.segs.push(sg); f.bytes += sg.size || 0; }
      }
      // The origin is shared (live, preview, his other Pages sites), and iOS evicts a whole origin at once under storage
      // pressure unless it is persisted: then the PIN, secrets and her progress would go too. So the budget is small
      // unless the iPad has promised to keep this origin's storage: persisted, 10 GB or a fifth of the quota; not, 2 GB
      // or a twentieth (review app-v17 S2). Neither answer may hold anything up: a second each, then the small budget.
      if (budgetBytes == null) {
        const within = (p, ms = 1000) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => setTimeout(() => r(null), ms))]);
        persisted = (await within(globalThis.navigator?.storage?.persisted?.())) === true;
        const q = (await within(globalThis.navigator?.storage?.estimate?.()))?.quota;
        budget = persisted ? 10 * GB : 2 * GB;
        if (q > 0) budget = Math.min(budget, q * (persisted ? 0.2 : 0.05));
      }
      enabled = true;
    } catch { db = null; enabled = false; }
  })();

  function runOf(f, runId) {
    let r = f.runs.get(runId);
    if (!r) { r = { segs: [], done: false }; f.runs.set(runId, r); }
    return r;
  }
  const totalBytes = () => { let n = 0; for (const f of files.values()) n += f.bytes; return n; };

  async function remove(keys) {
    if (!db || !keys.length) return;
    for (const k of keys) {
      const f = files.get(k);
      files.delete(k);
      try {
        const tx = db.transaction(['files', 'segs', 'data'], 'readwrite');
        tx.objectStore('files').delete(k);
        const ids = await req(tx.objectStore('segs').index('file').getAllKeys(k));
        for (const id of ids) { tx.objectStore('segs').delete(id); tx.objectStore('data').delete(id); }
        await done(tx);
      } catch { if (f && !files.has(k)) { /* gone from memory either way; a later sweep at start tidies storage */ } }
    }
  }

  // Media segments of a run in order, each covering [s, next s) (the last one [s, e]).
  const mediaOf = run => run.segs.filter(x => x.kind === 'media');
  function covering(run, t) {
    const m = mediaOf(run);
    for (let i = 0; i < m.length; i++) {
      const end = i + 1 < m.length ? m[i + 1].s : m[i].e;
      if (m[i].s <= t + 0.25 && t < end) return { seg: m[i], end: m[m.length - 1].e };
    }
    return null;
  }

  // The kept run covering t: { runId, idx } where idx is that media segment's place in the run's segments.
  // exclude: a run to ignore (the one being recorded); beyond: the run must reach at least this far.
  function find(fileKey, t, { exclude = null, beyond = null } = {}) {
    const f = enabled && files.get(fileKey);
    if (!f) return null;
    const skip = exclude instanceof Set ? exclude : new Set(exclude ? [exclude] : []);
    for (const [runId, run] of f.runs) {
      if (skip.has(runId) || !run.segs.some(x => x.kind === 'init')) continue;
      const c = covering(run, t);
      if (!c) continue;
      if (beyond != null && c.end < beyond && !run.done) continue;
      return { runId, idx: run.segs.indexOf(c.seg) };
    }
    return null;
  }

  // From the start to the end of the file with no hole: runs chained end to start, the last one reaching the end.
  function complete(fileKey) {
    const f = enabled && files.get(fileKey);
    if (!f) return false;
    const starts = [...f.runs.values()].map(r => mediaOf(r)[0]?.s).filter(s => s != null);
    if (!starts.length) return false;
    let t = Math.min(...starts);
    if (t > 0.5) return false;
    // Each next run must carry on from where the last one ends (a run that starts at the keyframe before covers it).
    const seen = new Set();
    let hit = find(fileKey, t);
    while (hit) {
      seen.add(hit.runId);
      const run = f.runs.get(hit.runId);
      if (run.done) return true;
      const m = mediaOf(run);
      t = m[m.length - 1].e;
      hit = find(fileKey, t, { exclude: seen });
    }
    return false;
  }

  return {
    ready,
    get enabled() { return enabled; },
    get budget() { return budget; },

    // One recorder per play of a file. add() resolves true when the segment is kept, false when keeping stopped
    // (stoppedBy: 'budget' | 'quota' | 'store' | 'off').
    // Calls are taken in order (one write at a time), so a run's segments keep their order; the bytes are copied at
    // the call, since the caller's buffer goes on to the MSE buffer.
    recorder(fileKey, meta = {}) {
      let chain = ready;
      const r = {
        stoppedBy: null,
        add(runId, seg) {
          const copy = seg.data ? new Uint8Array(seg.data) : new Uint8Array(0);
          return (chain = chain.then(() => addNow(runId, seg, copy, copy.byteLength)));
        },
        end(runId) { return (chain = chain.then(() => endNow(runId))); },
      };
      async function addNow(runId, seg, copy, size) {
          if (!enabled) r.stoppedBy ||= 'off';
          if (r.stoppedBy) return false;
          let f = files.get(fileKey);
          if (totalBytes() + size > budget) {
            await remove(planSweep(rows(), { now: now(), ttlMs, budget: budget - size, active: new Set([...active, fileKey]) }));
            if (totalBytes() + size > budget) { r.stoppedBy = 'budget'; return false; }
          }
          if (!f) {
            const t = now();
            f = { row: { key: fileKey, items: meta.item ? [meta.item] : [], title: meta.title || '', cand: meta.cand || null, info: meta.info || null, d: meta.d || null, createdAt: t, lastUsedAt: t }, runs: new Map(), bytes: 0 };
            files.set(fileKey, f);
          } else if (meta.item && !f.row.items.includes(meta.item)) f.row.items.push(meta.item);
          const run = runOf(f, runId);
          const sg = { file: fileKey, run: runId, seq: run.segs.length, kind: seg.kind, s: seg.startSec ?? null, e: seg.endSec ?? null, disc: !!seg.discontinuity, size };
          let quotaRetried = false;
          for (let attempt = 0; attempt < 3; attempt++) {
            let tx = null;
            try {
              tx = db.transaction(['files', 'segs', 'data'], 'readwrite');
              if (run.segs.length === 0 || attempt) tx.objectStore('files').put(f.row);
              const id = await req(tx.objectStore('segs').add(sg));
              tx.objectStore('data').put(useBlob ? new Blob([copy]) : copy.buffer, id);
              await done(tx);
              sg.id = id;
              run.segs.push(sg); f.bytes += size;
              return true;
            } catch (e) {
              try { tx?.abort(); } catch { /* already over */ } // never a segment row without its bytes
              const quota = e?.name === 'QuotaExceededError';
              // WebKit refuses Blobs in IndexedDB in a private session: the plain bytes from then on.
              if (useBlob && !quota) { useBlob = false; continue; }
              if (quota && !quotaRetried) {
                quotaRetried = true;
                const others = rows().filter(x => x.key !== fileKey && !active.has(x.key)).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
                if (others.length) { await remove([others[0].key]); continue; }
              }
              r.stoppedBy = quota ? 'quota' : 'store';
              return false;
            }
          }
          r.stoppedBy = 'store';
          return false;
      }
      // The run reached the end of the file.
      async function endNow(runId) {
        const f = files.get(fileKey);
        if (r.stoppedBy || !f || !f.runs.get(runId)?.segs.length) return;
        try {
          const tx = db.transaction('segs', 'readwrite');
          tx.objectStore('segs').add({ file: fileKey, run: runId, seq: -1, kind: 'end', s: null, e: null, size: 0 });
          await done(tx);
          f.runs.get(runId).done = true;
        } catch { /* not marked: it just isn't "complete" */ }
      }
      return r;
    },

    find,
    complete,
    segs: (fileKey, runId) => files.get(fileKey)?.runs.get(runId)?.segs || [],
    runDone: (fileKey, runId) => !!files.get(fileKey)?.runs.get(runId)?.done,
    async read(sg) {
      if (!db || sg?.id == null) return null;
      try {
        const v = await req(db.transaction('data', 'readonly').objectStore('data').get(sg.id));
        if (!v) return null;
        return new Uint8Array(v instanceof Blob ? await v.arrayBuffer() : v);
      } catch { return null; }
    },
    // The complete kept copy for an item (its key, cand, info and decision), when it was played within 24 h.
    fileFor(itemKey) {
      if (!enabled) return null;
      for (const f of files.values()) {
        if (!f.row.items.includes(itemKey) || f.row.lastUsedAt <= now() - ttlMs) continue;
        if (complete(f.row.key)) return { key: f.row.key, cand: f.row.cand, info: f.row.info, d: f.row.d };
      }
      return null;
    },
    // Played now: the 24 h count starts again.
    touch(fileKey, itemKey) {
      const f = files.get(fileKey);
      if (!f || !db) return;
      f.row.lastUsedAt = now();
      if (itemKey && !f.row.items.includes(itemKey)) f.row.items.push(itemKey);
      try { db.transaction('files', 'readwrite').objectStore('files').put(f.row); } catch { /* memory has it */ }
    },
    setActive(fileKey, on) { if (on) active.add(fileKey); else active.delete(fileKey); },
    // A kept copy found broken (its bytes gone): dropped at once, so the next play records it afresh.
    forget(fileKey) { return remove([fileKey]); },
    async sweep(at = null) {
      await ready;
      const deleted = planSweep(rows(), { now: at ?? now(), ttlMs, budget, active });
      await remove(deleted);
      return { deleted };
    },
    async summary() {
      await ready;
      await remove(planSweep(rows(), { now: now(), ttlMs, budget, active })); // what has gone never shows as kept
      const list = rows().map(x => ({ key: x.key, title: x.title, bytes: x.bytes, lastUsedAt: x.lastUsedAt, expiresAt: x.lastUsedAt + ttlMs, complete: complete(x.key) }))
        .sort((a, b) => a.expiresAt - b.expiresAt);
      return { files: list.length, bytes: list.reduce((n, x) => n + x.bytes, 0), list, enabled, ...(enabled ? { as: useBlob ? 'blob' : 'bytes', budget, persisted } : {}) };
    },
    async clear() {
      await ready;
      files.clear();
      if (!db) return;
      try { const tx = db.transaction(['files', 'segs', 'data'], 'readwrite'); for (const s of ['files', 'segs', 'data']) tx.objectStore(s).clear(); await done(tx); } catch { /* memory is clear */ }
    },
    // Checks only: rows left in storage, and wiping the bytes as iOS clearing storage would.
    async _rows() {
      if (!db) return 0;
      const tx = db.transaction(['files', 'segs', 'data'], 'readonly');
      const n = await Promise.all(['files', 'segs', 'data'].map(s => req(tx.objectStore(s).count())));
      return n.reduce((a, b) => a + b, 0);
    },
    async _dropData() { if (db) { const tx = db.transaction('data', 'readwrite'); tx.objectStore('data').clear(); await done(tx); } },
  };

  function rows() { return [...files.values()].map(f => ({ key: f.row.key, title: f.row.title, bytes: f.bytes, lastUsedAt: f.row.lastUsedAt })); }
}
