/**
 * core/db.js — the local key/value store.
 *
 * One IndexedDB object store, with localStorage as the fallback when IndexedDB
 * is unavailable or refuses to open. Every call resolves: a store that is not
 * there must never break the board, so a failed read is `null` and a failed
 * write is a no-op rather than a thrown error.
 *
 * Every successful write tells core/changes.js (markDirty), which is how
 * core/sync.js knows what to send. This file never imports sync.js: the store
 * does not know about the network.
 *
 * Moved out of app.js unchanged (ARCHITECTURE.md section 6 step 6). The bigger
 * store D5 describes — the catalog in memory, bodies on demand, binaries in
 * OPFS via a Worker — is not this file yet.
 */

import { markDirty } from './changes.js';

/** @type {Promise<IDBDatabase|null>|null} */
let dbP = null;

/** @returns {Promise<IDBDatabase|null>} null when IndexedDB cannot be opened. */
function openDB() {
  if (dbP) return dbP;
  dbP = new Promise((res) => {
    try {
      const q = indexedDB.open('sat_wb_full_db', 1);
      q.onupgradeneeded = (e) => e.target.result.createObjectStore('assets');
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbP;
}

/**
 * @param {string} k
 * @param {*} v
 * @returns {Promise<void>}
 */
export async function idbSet(k, v) {
  const db = await openDB();
  if (!db) { try { localStorage.setItem('wbf_' + k, JSON.stringify(v)); markDirty('kv', k); } catch {} return; }
  return new Promise((res) => {
    const tx = db.transaction('assets', 'readwrite');
    tx.objectStore('assets').put(v, k);
    tx.oncomplete = () => { markDirty('kv', k); res(); };
    tx.onerror = () => res();
  });
}

/**
 * Every key in the store (sign-in uploads all of them).
 * @returns {Promise<string[]>} `[]` when the store failed.
 */
export async function idbKeys() {
  const db = await openDB();
  if (!db) {
    try {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const n = localStorage.key(i);
        if (n && n.startsWith('wbf_')) out.push(n.slice(4));
      }
      return out;
    } catch { return []; }
  }
  return new Promise((res) => {
    const r = db.transaction('assets', 'readonly').objectStore('assets').getAllKeys();
    r.onsuccess = () => res((r.result || []).map(String));
    r.onerror = () => res([]);
  });
}

/**
 * @param {string} k
 * @returns {Promise<*>} null when there is nothing stored, or the store failed.
 */
export async function idbGet(k) {
  const db = await openDB();
  if (!db) { try { return JSON.parse(localStorage.getItem('wbf_' + k)); } catch { return null; } }
  return new Promise((res) => {
    const tx = db.transaction('assets', 'readonly');
    const r = tx.objectStore('assets').get(k);
    r.onsuccess = () => res(r.result ?? null);
    r.onerror = () => res(null);
  });
}
