/**
 * world/nuet.js — the NUET bank he built out of photos, kept on this device.
 *
 * Its own IndexedDB database (`tiramisu_nuet`, store `q`), separate from
 * `core/db.js`: that one is the board's key/value store, this one is material.
 * A record is `{ id, n, section, answer, img, added }` — `img` a JPEG data URL,
 * `n` the number he sees on the card, `answer` the letter he marked.
 *
 * Why it is not in `core/db.js`: ARCHITECTURE.md D5 puts bodies and binaries in
 * the world, not in the board's store, and these photos are question bodies.
 * When D5's real store lands (catalog in memory, bodies on demand, binaries in
 * OPFS), this is the file that changes and nothing above it has to.
 *
 * Nothing here touches the DOM or `window`, so it imports and runs in Node
 * (tools/check.mjs) exactly as the browser runs it. `indexedDB` is only ever
 * touched inside a call, never while the module is read. The two parts that do
 * need a browser stayed behind in `app.js` for now: the photo → JPEG shrink
 * (canvas) and the whole #nuetModal flow, which go to `features/ingest` and the
 * UI at section 6 step 11.
 *
 * Moved out of app.js at section 6 step 7, unchanged. Since then: a write or a
 * delete tells core/changes.js (markDirty) so core/sync.js can send it; this
 * file does not know about the network, and has nuetGet for sync to read one.
 */
import { markDirty } from '../core/changes.js';

/** The sections he can file a photo under. `index.html` #nuetSection must match. */
export const NUET_SECTIONS = ['Math', 'Critical thinking', 'Problem solving'];

const DB_NAME = 'tiramisu_nuet';
const DB_VERSION = 1;
const STORE = 'q';

/** @returns {Promise<IDBDatabase>} rejects when the database will not open. */
function nuetDb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}

/**
 * Every record on this device, in store order.
 * @returns {Promise<Object[]>} `[]` when the read fails — a broken bank must
 *   never stop the board from opening.
 */
export async function nuetAll() {
  const db = await nuetDb();
  return new Promise((ok) => {
    const r = db.transaction(STORE).objectStore(STORE).getAll();
    r.onsuccess = () => ok(r.result || []);
    r.onerror = () => ok([]);
  });
}

/**
 * One record by id.
 * @param {string} id
 * @returns {Promise<Object|null>} null when it is not there, or the read failed.
 */
export async function nuetGet(id) {
  try {
    const db = await nuetDb();
    return await new Promise((ok) => {
      const r = db.transaction(STORE).objectStore(STORE).get(id);
      r.onsuccess = () => ok(r.result || null);
      r.onerror = () => ok(null);
    });
  } catch { return null; }
}

/**
 * Write one record. This one *does* reject: the caller has a photo in hand and
 * has to tell him it was not saved (the store being full is the usual reason).
 * @param {Object} rec
 * @returns {Promise<void>}
 */
export async function nuetPut(rec) {
  const db = await nuetDb();
  return new Promise((ok, no) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).put(rec);
    t.oncomplete = () => { markDirty('nuet', rec.id); ok(); };
    t.onerror = () => no(t.error);
  });
}

/**
 * Delete one record. Resolves either way: a delete that did not happen because
 * the row was already gone is not a failure he needs to hear about.
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function nuetDel(id) {
  const db = await nuetDb();
  return new Promise((ok) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).delete(id);
    t.oncomplete = () => { markDirty('nuet', id); ok(); };
    t.onerror = () => ok();
  });
}

/**
 * A record as the question the board shows: no text, the photo as the figure,
 * five empty choices and the letter he marked as the answer. `photo: true` is
 * what the rest of the app reads to know it is one of these (rule 6 in
 * CLAUDE.md: an image-only source shows its crop until the text is verified).
 * @param {Object} r
 * @returns {Object}
 */
export function nuetToQ(r) {
  return {
    id: r.id,
    topic: 'NUET · ' + r.section,
    difficulty: '',
    num: '#' + r.n,
    prompt: '',
    photo: true,
    diagramHtml: `<img class="nuet-photo" src="${r.img}" alt="NUET question ${r.n}">`,
    type: 'mcq',
    choices: { A: '', B: '', C: '', D: '', E: '' },
    answer: r.answer || '',
    formulas: [],
  };
}

/**
 * Add this device's NUET questions to the bank that is already loaded, in
 * number order, skipping any id that is in there already. The array is handed
 * in rather than read from a global, so this is the same call in Node.
 * @param {Object[]} questions  The live catalog array; appended in place.
 * @returns {Promise<void>}
 */
export async function loadNuetQuestions(questions) {
  try {
    (await nuetAll())
      .sort((a, b) => a.n - b.n)
      .forEach((r) => { if (!questions.some((q) => q.id === r.id)) questions.push(nuetToQ(r)); });
  } catch (e) {
    console.warn('NUET bank', e);
  }
}
