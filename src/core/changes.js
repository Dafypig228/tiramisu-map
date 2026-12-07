/**
 * core/changes.js — what changed on this device and has not reached the server yet.
 *
 * The stores (core/db.js, world/nuet.js) call markDirty() after every write;
 * core/sync.js reads the list, sends it, and clears what went through. Nothing
 * here knows about Supabase, so the stores stay free of network code and the
 * list survives a reload (it lives in localStorage).
 *
 * Every entry carries the time of the change on this device. Sync compares that
 * time with the server's copy: the later write wins, per record (ARCHITECTURE.md
 * D4 asks for per property in the end; a record is the first step).
 *
 * While sync is writing data it just pulled down, it mutes this list, so a
 * pulled board does not bounce straight back up as a change.
 */

const DIRTY_KEY = 'tira_sync_dirty';   // { "kind:key": t }
const STAMP_KEY = 'tira_sync_stamp';   // { "kind:key": t }  last known write time, either side

let muted = 0;
const listeners = new Set();

function read(k) { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } }
function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }

/**
 * Note a local write. Ignored while muted (sync applying pulled data).
 * @param {'kv'|'nuet'} kind
 * @param {string} key
 */
export function markDirty(kind, key) {
  if (muted) return;
  const id = kind + ':' + key;
  const d = read(DIRTY_KEY), s = read(STAMP_KEY);
  // Strictly increasing per record: two writes in the same millisecond must
  // still look different, or "was it rewritten while I was sending?" cannot tell.
  const t = Math.max(Date.now(), (s[id] || 0) + 1, (d[id] || 0) + 1);
  d[id] = t; write(DIRTY_KEY, d);
  s[id] = t; write(STAMP_KEY, s);
  listeners.forEach((fn) => { try { fn(kind, key); } catch {} });
}

/** @returns {{kind:string,key:string,t:number}[]} everything not yet sent */
export function pendingChanges() {
  return Object.entries(read(DIRTY_KEY)).map(([id, t]) => {
    const i = id.indexOf(':');
    return { kind: id.slice(0, i), key: id.slice(i + 1), t };
  });
}

/**
 * Forget a change once the server has it — unless it was written again since.
 * @param {string} kind @param {string} key @param {number} t the time that was sent
 */
export function clearChange(kind, key, t) {
  const d = read(DIRTY_KEY), id = kind + ':' + key;
  if (d[id] && d[id] <= t) { delete d[id]; write(DIRTY_KEY, d); }
}

/** @returns {number} last known write time for this record, 0 if none */
export function stampOf(kind, key) { return read(STAMP_KEY)[kind + ':' + key] || 0; }

/**
 * Note every record in `list` as changed now (sign-in on a new account: this
 * device's work has to reach it). One write of each list, not one per record.
 * @param {{kind:'kv'|'nuet', key:string}[]} list
 */
export function markAllDirty(list) {
  const d = read(DIRTY_KEY), s = read(STAMP_KEY);
  for (const { kind, key } of list) {
    const id = kind + ':' + key;
    const t = Math.max(Date.now(), (s[id] || 0) + 1, (d[id] || 0) + 1);
    d[id] = t; s[id] = t;
  }
  write(DIRTY_KEY, d); write(STAMP_KEY, s);
  listeners.forEach((fn) => { try { fn('all', ''); } catch {} });
}

/** Record the time of a write that came from the server. */
export function setStamp(kind, key, t) {
  const s = read(STAMP_KEY); s[kind + ':' + key] = t; write(STAMP_KEY, s);
}

/**
 * Run fn with markDirty switched off (for writing pulled data). Wrap one store
 * write, not a whole pull: a write he makes while this is awaiting would
 * otherwise go unnoticed.
 */
export async function withoutMarking(fn) {
  muted++;
  try { return await fn(); } finally { muted--; }
}

/** @param {(kind:string, key:string) => void} fn called after each local write */
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
