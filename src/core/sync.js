/**
 * core/sync.js — keeps this device's work and his account in step.
 *
 * What goes where:
 *   boards (core/db.js keys)  -> public.user_kv     one row per key
 *   NUET photos (world/nuet)  -> public.user_nuet   one row per question, the
 *                                JPEG itself in the private bucket 'user-files'
 *   progress, name, settings  -> public.user_profiles (app.js already writes it;
 *                                this file only reads it back and merges)
 *
 * How (ARCHITECTURE.md D4): the stores note every write in core/changes.js;
 * this file sends that list a few seconds later and fetches what other devices
 * sent. The later write wins, per record. The server enforces the same rule on
 * its side (a trigger in 20261202_accounts_sync.sql ignores an older client_t),
 * so a stale device that wakes up cannot overwrite newer work.
 *
 * Every dependency is handed in (createSync), so this file imports nothing and
 * runs unchanged in Node against a fake server (tools/sync_test.mjs).
 *
 * Choices, in plain words:
 *   - A pull that replaces a different local board first keeps the old one under
 *     the local-only key `bak:<key>` (one version, never sent).
 *   - Anonymous sessions PUSH (harmless, and the data is already under the id
 *     that sign-in will keep) but never PULL boards or photos. Only a signed-in
 *     Google account pulls.
 *   - Nothing here throws to the caller. A failure is a console.warn and the
 *     change stays queued; offline just means "retry later".
 *   - A board whose content is identical to what was last sent or received is
 *     not sent again, and its write time is put back. This matters because
 *     app.js saves the board it is leaving even if he only looked at it; without
 *     it, merely opening a question on a second device would stamp it "newer"
 *     and win over the real work.
 */

const BUCKET = 'user-files';
const UID_KEY = 'tira_sync_uid';
const CURSOR_KEY = 'tira_sync_cursor_';   // + uid -> { kv, nuet } server updated_at
const HASH_KEY = 'tira_sync_hash_';        // + uid -> { "kv:key": { h, t } } content last in step with that account
/** Settings that belong to this device and never travel (the one list). */
export const DEVICE_ONLY_SETTINGS = ['sbUrl', 'sbKey', 'myColor', 'myColorPicked'];
const SET_T_KEY = 'tira_sync_settings_t';     // when the synced part of the settings last changed on this device
const SET_FP_KEY = 'tira_sync_settings_fp';   // fingerprint of the synced part at that time
const SET_SRV_KEY = 'tira_sync_settings_srv_';   // + uid -> the settings `_t` the account is known to have
const BAK = 'bak:';   // local-only copy of a board a pull replaced; never queued, never sent
const PAGE = 500;
const BATCH = 20;

/**
 * Progress from two devices, per question. Solved and starred stick once true,
 * the wrong count is the larger of the two, and every other field comes from the
 * side that has the record (this device wins when both do).
 * @param {Object} local   { [qid]: record }
 * @param {Object} remote  { [qid]: record }
 * @returns {Object} a new object; neither argument is changed
 */
export function mergeProgress(local, remote) {
  const a = local && typeof local === 'object' ? local : {};
  const b = remote && typeof remote === 'object' ? remote : {};
  const out = {};
  for (const id of new Set([...Object.keys(b), ...Object.keys(a)])) {
    const x = a[id], y = b[id];
    if (!x || typeof x !== 'object') { if (y && typeof y === 'object') out[id] = { ...y }; continue; }
    if (!y || typeof y !== 'object') { out[id] = { ...x }; continue; }
    const m = { ...y, ...x };
    if (x.solved || y.solved) m.solved = true;
    if (x.starred || y.starred) m.starred = true;
    if (typeof x.wrongCount === 'number' || typeof y.wrongCount === 'number') {
      m.wrongCount = Math.max(x.wrongCount || 0, y.wrongCount || 0);
    }
    out[id] = m;
  }
  return out;
}

/**
 * True when the settings are still what a new device starts with. The site
 * writes the settings key on first boot (it picks a colour), so "has the key"
 * does not mean "he chose something"; this compares the values instead.
 * The server address, key and colour are not his choices and are ignored.
 * @param {Object} settings @param {Object} defaults
 * @returns {boolean}
 */
export function settingsAreDefault(settings, defaults) {
  const skip = new Set(DEVICE_ONLY_SETTINGS);
  const s = settings || {}, d = defaults || {};
  for (const k of new Set([...Object.keys(s), ...Object.keys(d)])) {
    if (skip.has(k)) continue;
    if (JSON.stringify(s[k]) !== JSON.stringify(d[k])) return false;
  }
  return true;
}

/** @param {string} dataUrl @returns {Blob} */
export function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl || '');
  if (!m) throw new Error('not a data URL');
  const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] || 'image/jpeg' });
}

/** @param {Blob} blob @returns {Promise<string>} */
export async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(bin)}`;
}

/** Cheap content fingerprint (FNV-1a plus the length). Not security. */
function fingerprint(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36) + ':' + str.length;
}

/** The part of the settings that syncs: no device-only keys, no `_t`. @returns {Object} a copy */
export function syncedSettings(settings) {
  const out = {};
  for (const k of Object.keys(settings || {})) if (k !== '_t' && !DEVICE_ONLY_SETTINGS.includes(k)) out[k] = settings[k];
  return out;
}

function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v) ?? 'null';
}

/**
 * @param {Object} deps
 * @param {() => Promise<{client:Object, uid:string, anonymous:boolean}|null>} deps.getSession
 *   The current Supabase client and user, or null when there is none (local mode).
 * @param {Object} deps.changes   core/changes.js (as a module namespace or a fake)
 * @param {{get:Function,set:Function,keys:Function}} deps.kv   board store
 * @param {{get:Function,put:Function,del:Function,all:Function}} deps.nuet   NUET bank
 * @param {{getItem:Function,setItem:Function}} deps.store   localStorage-like
 * @param {{read:Function,apply:Function}} [deps.profile]
 *   read() -> { progress, name, hasName, settings, settingsDefault }
 *   apply({ progress, name, settings }) saves, repaints and re-uploads.
 *   upload() (optional) uploads the profile row now; sync calls it when this
 *   device's settings are newer than the account's.
 * @param {(info:{kv:string[], nuet:string[], profile:boolean}) => void} [deps.onApplied]
 * @param {number} [deps.delayMs]  quiet time before a push (default 4000)
 * @param {Function} [deps.setTimeout] @param {Function} [deps.clearTimeout]
 * @param {Function} [deps.warn]
 */
export function createSync(deps) {
  const { getSession, changes, kv, nuet, store, profile = null, onApplied = null } = deps;
  const delayMs = deps.delayMs ?? 4000;
  const setT = deps.setTimeout || ((f, ms) => setTimeout(f, ms));
  const clearT = deps.clearTimeout || ((id) => clearTimeout(id));
  const warn = deps.warn || ((...a) => console.warn('[sync]', ...a));

  let timer = null;
  let fails = 0;
  let chain = Promise.resolve();
  let ready = false;
  let lastPull = 0;
  let blocked = false;   // a switch to another account is not finished: send nothing
  const seq = (fn) => { const p = chain.then(fn, fn); chain = p.then(() => {}, () => {}); return p; };

  const rd = (k, d) => { try { return JSON.parse(store.getItem(k) || '') || d; } catch { return d; } };
  const wr = (k, v) => { try { store.setItem(k, JSON.stringify(v)); } catch {} };
  const hashes = (uid) => rd(HASH_KEY + uid, {});
  function setHash(uid, kind, key, h, t) { const m = hashes(uid); m[kind + ':' + key] = { h, t }; wr(HASH_KEY + uid, m); }

  /* ------------------------------------------------------------ settings */

  const srvT = (uid) => { const v = store.getItem(SET_SRV_KEY + uid); return v == null || v === '' || isNaN(Number(v)) ? null : Number(v); };   // 0 is a real answer
  const fpOf = (settings) => fingerprint(stable(syncedSettings(settings)));

  /**
   * Stamp the synced settings when they differ from the last fingerprint. The
   * first time ever there is nothing to compare: the fingerprint is taken and
   * the stamp stays 0 (no claim to being newer than anything).
   * @returns {number} local "settings changed at", 0 if never
   */
  function trackSettings() {
    if (!profile) return 0;
    const fp = fpOf(profile.read().settings);
    let t = rd(SET_T_KEY, 0);
    const old = store.getItem(SET_FP_KEY);
    if (old == null) { store.setItem(SET_FP_KEY, fp); return t; }
    if (old !== fp) { t = Math.max(Date.now(), t + 1); wr(SET_T_KEY, t); store.setItem(SET_FP_KEY, fp); }
    return t;
  }

  /**
   * What the profile upload should send as `settings`, or null for "leave the
   * account's settings alone". Never returns an object without `_t`.
   * @returns {Promise<{value:Object, done:()=>void}|null>} call done() once the upload went through
   */
  async function settingsToUpload() {
    try {
      if (!profile) return null;
      const a = await getSession();
      if (!a) return null;
      const t = trackSettings();
      const known = srvT(a.uid);
      if (!t || (known == null && !a.anonymous)) return null;   // never stamped, or the account was not read yet
      if (known != null && t <= known) return null;             // the account already has this
      return {
        value: { ...syncedSettings(profile.read().settings), _t: t },
        done: () => wr(SET_SRV_KEY + a.uid, Math.max(t, srvT(a.uid) || 0)),
      };
    } catch (e) { warn('settings', e && e.message || e); return null; }
  }

  /* ---------------------------------------------------------------- push */

  /** Send everything queued. Never throws. @returns {Promise<{sent:number, failed:number}>} */
  function push() { return seq(pushNow); }

  async function pushNow() {
    let sent = 0, failed = 0;
    try {
      const a = await getSession();
      if (!a || blocked) return { sent, failed };
      const { client, uid } = a;
      const pend = changes.pendingChanges();
      const kvs = [], nus = [];

      for (const c of pend) {
        if (c.kind === 'kv') {
          if (c.key.startsWith(BAK)) { changes.clearChange('kv', c.key, c.t); continue; }
          const value = await kv.get(c.key);
          if (value == null) { changes.clearChange('kv', c.key, c.t); continue; }
          const h = fingerprint(JSON.stringify(value));
          const known = hashes(uid)['kv:' + c.key];
          if (known && known.h === h) {
            // Same content as the server already has: not a change. Put the
            // write time back so a newer remote copy is not blocked by it.
            changes.setStamp('kv', c.key, known.t);
            changes.clearChange('kv', c.key, c.t);
            continue;
          }
          kvs.push({ c, h, row: { user_id: uid, key: c.key, value, deleted: false, client_t: c.t } });
        } else if (c.kind === 'nuet') nus.push(c);
      }

      for (let i = 0; i < kvs.length; i += BATCH) {
        const part = kvs.slice(i, i + BATCH);
        let { error } = await client.from('user_kv').upsert(part.map((p) => p.row), { onConflict: 'user_id,key' });
        if (!error) {
          part.forEach((p) => { setHash(uid, 'kv', p.c.key, p.h, p.c.t); changes.clearChange('kv', p.c.key, p.c.t); });
          sent += part.length;
          continue;
        }
        // One bad row must not hold up the rest: try them one at a time.
        for (const p of part) {
          ({ error } = await client.from('user_kv').upsert(p.row, { onConflict: 'user_id,key' }));
          if (error) { failed++; warn('board', p.c.key, error.message || error); }
          else { setHash(uid, 'kv', p.c.key, p.h, p.c.t); changes.clearChange('kv', p.c.key, p.c.t); sent++; }
        }
      }

      for (const c of nus) {
        try { await pushNuet(client, uid, c); sent++; } catch (e) { failed++; warn('photo', c.key, e && e.message || e); }
      }
    } catch (e) {
      failed++; warn('push', e && e.message || e);
    }
    if (failed) { fails++; schedule(Math.min(delayMs * 2 ** fails, 300000)); } else fails = 0;
    return { sent, failed };
  }

  async function pushNuet(client, uid, c) {
    const rec = await nuet.get(c.key);
    const path = `${uid}/nuet/${c.key}.jpg`;
    const storage = client.storage.from(BUCKET);
    if (!rec) {
      let { error } = await client.from('user_nuet').upsert(
        { user_id: uid, id: c.key, data: null, photo_path: null, deleted: true, client_t: c.t }, { onConflict: 'user_id,id' });
      if (error) throw error;
      ({ error } = await storage.remove([path]));
      if (error) warn('photo remove', error.message || error);   // the row is what counts
      changes.clearChange('nuet', c.key, c.t);
      return;
    }
    const { img, ...data } = rec;
    let photoPath = null;
    if (typeof img === 'string' && img.startsWith('data:')) {
      const { error } = await storage.upload(path, dataUrlToBlob(img), { upsert: true, contentType: 'image/jpeg' });
      if (error) throw error;
      photoPath = path;
    }
    const { error } = await client.from('user_nuet').upsert(
      { user_id: uid, id: c.key, data, photo_path: photoPath, deleted: false, client_t: c.t }, { onConflict: 'user_id,id' });
    if (error) throw error;
    changes.clearChange('nuet', c.key, c.t);
  }

  /* ---------------------------------------------------------------- pull */

  /** Fetch and apply what other devices sent. Permanent accounts only. Never throws. */
  function pull() { return seq(pullNow); }

  async function pullNow() {
    const applied = { kv: [], nuet: [], profile: false };
    try {
      const a = await getSession();
      if (!a || a.anonymous) return applied;
      await pullCore(a, applied, null);
    } catch (e) {
      warn('pull', e && e.message || e);
    }
    notifyApplied(applied);
    return applied;
  }

  function notifyApplied(applied) {
    if (applied.kv.length || applied.nuet.length || applied.profile) {
      try { onApplied && onApplied(applied); } catch (e) { warn('onApplied', e && e.message || e); }
    }
  }

  /**
   * One pull. Throws on a failure. `sw` is set while joining an account:
   * { kv:Set, nuet:Set } collects every key the server has, the cursor is ignored
   * (full pull) and the server's copy wins over a local one whatever the stamps
   * say, since those stamps come from another account.
   */
  async function pullCore(a, applied, sw) {
    lastPull = Date.now();
    const cur = sw ? {} : rd(CURSOR_KEY + a.uid, {});
    const save = (table, v) => { cur[table] = v; wr(CURSOR_KEY + a.uid, cur); };

    await pullTable(a.client, 'user_kv', cur.kv, save, async (row) => {
      if (typeof row.key !== 'string' || row.key.startsWith(BAK)) return;
      if (sw) sw.kv.add(row.key);
      if (row.deleted) return;
      if (!sw && (row.client_t || 0) <= changes.stampOf('kv', row.key)) return;
      const have = await kv.get(row.key);
      const same = have != null && JSON.stringify(have) === JSON.stringify(row.value);
      if (!same) {
        // Safety net: one previous version, kept here only.
        if (have != null) await changes.withoutMarking(() => kv.set(BAK + row.key, have));
        await changes.withoutMarking(() => kv.set(row.key, row.value));
      }
      changes.setStamp('kv', row.key, row.client_t);
      if (sw) changes.clearChange('kv', row.key, Infinity);
      // The hash of what is now stored here, read back, so the next identical
      // re-save of this board is recognised as "no change".
      const back = await kv.get(row.key);
      if (back != null) setHash(a.uid, 'kv', row.key, fingerprint(JSON.stringify(back)), row.client_t);
      if (!same) applied.kv.push(row.key);
    });

    await pullTable(a.client, 'user_nuet', cur.nuet, save, async (row) => {
      if (sw) sw.nuet.add(row.id);
      else if ((row.client_t || 0) <= changes.stampOf('nuet', row.id)) return;
      if (row.deleted) {
        if (sw) return;   // the server's copy is a deletion; this device's record is left alone
        await changes.withoutMarking(() => nuet.del(row.id));
      } else {
        const have = await nuet.get(row.id);
        let img = have && have.img;
        if (!img && row.photo_path) {
          const { data, error } = await a.client.storage.from(BUCKET).download(row.photo_path);
          if (error || !data) throw error || new Error('no photo');
          img = await blobToDataUrl(data);
        }
        await changes.withoutMarking(() => nuet.put({ ...(row.data || {}), id: row.id, img }));
        if (sw) changes.clearChange('nuet', row.id, Infinity);
      }
      changes.setStamp('nuet', row.id, row.client_t);
      applied.nuet.push(row.id);
    });

    applied.profile = await pullProfile(a, sw);
  }

  // Oldest first, resuming at the saved server time. `gte`, not `gt`: one batch
  // shares one updated_at, so a page can end in the middle of a tie. Applying a
  // row twice is a no-op (its client_t is no longer newer than the stamp).
  // A row that will not apply stops the pass with the cursor just before it, so
  // it is tried again next time instead of being skipped for good.
  async function pullTable(client, table, from, save, apply) {
    let after = from || null;
    for (;;) {
      let q = client.from(table).select('*').order('updated_at', { ascending: true }).limit(PAGE);
      if (after) q = q.gte('updated_at', after);
      const { data, error } = await q;
      if (error) throw error;
      if (!data || !data.length) return;
      let moved = false;
      for (const row of data) {
        await apply(row);
        if (row.updated_at && row.updated_at !== after) { after = row.updated_at; moved = true; save(table, after); }
      }
      if (data.length < PAGE || !moved) return;
    }
  }

  async function pullProfile(a, sw) {
    if (!profile) return false;
    const { data, error } = await a.client.from('user_profiles')
      .select('display_name, settings, progress').eq('client_id', a.uid).maybeSingle();
    if (error) { if (sw) throw error; return false; }   // a failed read must not look like "the account has nothing"
    const mine = profile.read();
    const out = { progress: null, name: null, settings: null };

    // Settings behave like one record: the later change wins. An account with
    // no `_t` (old code) counts as time 0; joining an account, it still wins.
    const serverSet = data && data.settings && typeof data.settings === 'object' ? data.settings : null;
    const sSynced = serverSet ? syncedSettings(serverSet) : {};
    const hasSet = Object.keys(sSynced).length > 0;
    const sT = serverSet ? Number(serverSet._t) || 0 : 0;
    const localT = trackSettings();
    wr(SET_SRV_KEY + a.uid, sT);
    if (hasSet && (sw || sT > localT)) {
      const merged = { ...syncedSettings(mine.settings), ...sSynced };
      if (fpOf(merged) !== fpOf(mine.settings)) out.settings = sSynced;
      // Record the result before apply(), so saving it is not taken for his edit.
      store.setItem(SET_FP_KEY, fpOf(merged)); wr(SET_T_KEY, sT);
    } else if (sw && !hasSet && !mine.settingsDefault && !localT) {
      wr(SET_T_KEY, Date.now());   // the account has none: this device's become its first
    }
    const newer = rd(SET_T_KEY, 0) > sT;   // this device's settings are newer than the account's

    if (data) {
      const progress = mergeProgress(mine.progress, data.progress);
      if (JSON.stringify(progress) !== JSON.stringify(mine.progress || {})) out.progress = progress;
      if (!mine.hasName && data.display_name && data.display_name !== 'Friend') out.name = data.display_name;
    }
    const changed = !!(out.progress || out.name || out.settings);
    if (changed) profile.apply(out);   // apply() re-uploads
    else if (newer && profile.upload) { try { profile.upload(); } catch (e) { warn('upload', e && e.message || e); } }
    return changed;
  }

  /* ------------------------------------------------------------ session */

  /**
   * Call after the Supabase session is known (boot, sign-in, sign-out).
   * A different user id than last time means this device joins another account:
   * fetch everything it has first (its copy wins), then queue and send only what
   * it lacks. If the fetch fails, nothing is sent and the switch is retried.
   */
  function onSession() {
    return seq(async () => {
      let a = null;
      try { a = await getSession(); } catch (e) { warn('session', e && e.message || e); }
      if (!a) return;
      if (store.getItem(UID_KEY) !== a.uid) {
        // Joining an account (sign-in, or sign-out to a fresh anonymous user).
        // The account's data comes first and wins; only what it does not have
        // is sent. A failed pull sends nothing and is retried next time.
        blocked = true; ready = false;
        const sw = { kv: new Set(), nuet: new Set() };
        const applied = { kv: [], nuet: [], profile: false };
        try {
          await pullCore(a, applied, sw);
        } catch (e) { warn('switch pull', e && e.message || e); return; }
        try {
          // Entries queued under the previous account mean nothing here.
          for (const c of changes.pendingChanges()) changes.clearChange(c.kind, c.key, Infinity);
          const list = [];
          for (const k of await kv.keys()) if (!k.startsWith(BAK) && !sw.kv.has(k)) list.push({ kind: 'kv', key: k });
          for (const r of await nuet.all()) if (r && r.id && !sw.nuet.has(r.id)) list.push({ kind: 'nuet', key: r.id });
          changes.markAllDirty(list);
          store.setItem(UID_KEY, a.uid);
        } catch (e) { warn('queue missing', e && e.message || e); return; }
        blocked = false;
        notifyApplied(applied);
        ready = true;
        await pushNow();
        return;
      }
      ready = true;
      await pushNow();
      await pullNow();
    });
  }

  /* ---------------------------------------------------------- lifecycle */

  /** Push after a quiet spell. Calling again restarts the wait. */
  function schedule(ms = delayMs) {
    if (timer != null) clearT(timer);
    timer = setT(() => { timer = null; if (ready) push(); }, ms);
  }

  /** Push now (leaving the page). Best effort: the browser may cut it off. */
  function flushNow() {
    if (timer != null) { clearT(timer); timer = null; }
    if (ready) push();
  }

  /**
   * Wire the page events. `win` and `doc` are window and document.
   * @returns {() => void} detach
   */
  function attach(win, doc) {
    const off = changes.onChange(() => schedule());
    const onHide = () => { if (doc.visibilityState === 'hidden') flushNow(); else if (ready && Date.now() - lastPull > 60000) push().then(pull); };
    const onOnline = () => schedule(1000);
    doc.addEventListener('visibilitychange', onHide);
    win.addEventListener('pagehide', flushNow);
    win.addEventListener('online', onOnline);
    return () => {
      off(); doc.removeEventListener('visibilitychange', onHide);
      win.removeEventListener('pagehide', flushNow); win.removeEventListener('online', onOnline);
    };
  }

  return { push, pull, onSession, settingsToUpload, schedule, flushNow, attach };
}
