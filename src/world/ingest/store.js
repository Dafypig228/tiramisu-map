/**
 * world/ingest/store.js — where ingested records live, and how they come back.
 *
 * Each record is one key in the board's key/value store (core/db.js), named
 * `world:<id>` (`world:q:ab12cd34ef56-14`, `world:f:ab12cd34ef56-14-2`, ...).
 * That store is already synced: core/sync.js sends every key it is told about
 * (markDirty('kv', key), which idbSet does) to public.user_kv, one row per key,
 * and pulls them on his other devices. So the records sync with the code that is
 * already there: no new table, no new policy, no change to sync.
 *
 * One record per key keeps every row small (a figure crop is one row, a
 * question is one row), so a paper is about a hundred small rows and an
 * edit to one record sends only that record.
 *
 * A paper is committed as one unit by writing the source record LAST: until it
 * exists, the loader sees none of the paper, so a drop that is interrupted
 * leaves nothing half-visible, and dropping the file again completes it.
 * (Records are written in a fixed order and an existing record is not written
 * again, so the retry is cheap.)
 *
 * The functions take the store as an argument ({get, set, keys}: idbGet, idbSet,
 * idbKeys), so the same code runs in Node against a Map in tools/check.mjs.
 */
import { textLooksGarbage } from './decode.js';
import { PARSER_VERSION } from './records.js';
import { worldToQ } from './toq.js';

export const WORLD = 'world:';
export const LINKS = 'world:links:';

const rank = { figure: 0, passage: 1, question: 2, source: 3 };

/**
 * @param {{get:Function,set:Function}} kv
 * @param {string} sha256
 * @returns {Promise<Object|null>} the source record when this file is already in
 */
export async function findSource(kv, sha256) {
  return (await kv.get(WORLD + 'src:' + sha256)) || null;
}

/**
 * Why a paper that is already in should be read again, or null when it is fine.
 * Pure: takes the stored source and the stored records of that source.
 * @param {Object} src  the stored source record
 * @param {Object[]} recs  every stored record whose origin is that source
 * @param {number} [version]
 * @returns {string|null}
 */
export function rereadReason(src, recs, version = PARSER_VERSION) {
  if (!src) return null;
  const qs = recs.filter((r) => r.kind === 'question');
  if ((src.props.parser || 0) < version) return 'older reader';
  if (!qs.length) return 'no questions';
  const text = qs.map((q) => [q.props.text, ...Object.values(q.props.options || {})].join(' ')).join('\n');
  if (textLooksGarbage(text)) return 'unreadable text';
  return null;
}

/**
 * Stored records of a source that a new run no longer produces (not the source).
 * @param {Object[]} oldRecs  stored records of the source
 * @param {Object[]} newRecords  records of the new run
 * @returns {string[]} ids to tombstone
 */
export function staleIds(oldRecs, newRecords) {
  const keep = new Set(newRecords.map((r) => r.id));
  return oldRecs.filter((r) => r.kind !== 'source' && !keep.has(r.id)).map((r) => r.id);
}

/** What a removed record becomes. core/sync.js has no delete path for kv rows (a null value is dropped, a `deleted` row is ignored on pull), so a removed record is overwritten with this ordinary value, which syncs like any other; loadWorld skips it (no id, no kind). */
export const TOMBSTONE = { gone: true };

/** The stored records of one source. */
export async function recordsOfSource(kv, sourceId) {
  const all = await loadWorld(kv);
  return [...all.values()].filter((r) => r.origin && r.origin.source === sourceId);
}

/**
 * Replace a paper that is already stored: same ids are overwritten (so boards
 * keyed by question id stay), records the new run does not produce are
 * tombstoned, the source goes in last.
 * @returns {Promise<{written:number, removed:number}>}
 */
export async function replacePaper(kv, paper, oldRecs) {
  const gone = staleIds(oldRecs, paper.records);
  for (const id of gone) await kv.set(WORLD + id, TOMBSTONE);
  const { written } = await savePaper(kv, paper, null, true);
  return { written, removed: gone.length };
}

/**
 * Write a paper. Skips records that are already stored (same id: same content,
 * ids come from the file's hash), unless `overwrite`. The source goes in last.
 * @param {{get:Function,set:Function}} kv
 * @param {{records:Object[], links:Object[], sourceId:string}} paper
 * @param {(done:number, total:number) => void} [onProgress]
 * @param {boolean} [overwrite]
 * @returns {Promise<{written:number, skipped:number}>}
 */
export async function savePaper(kv, paper, onProgress, overwrite = false) {
  const order = [...paper.records].sort((a, b) => rank[a.kind] - rank[b.kind]);
  let written = 0, skipped = 0, done = 0;
  for (const r of order) {
    const have = await kv.get(WORLD + r.id);
    const complete = !overwrite && have && (r.kind !== 'figure' || (have.props && have.props.image));
    if (complete) skipped++; else { await kv.set(WORLD + r.id, r); written++; }
    if (r.kind === 'source') break;
    if (onProgress) onProgress(++done, order.length);
  }
  await kv.set(LINKS + paper.sourceId.slice(4, 16), paper.links);
  return { written, skipped };
}

/**
 * Every ingested record on this device, by id.
 * @param {{get:Function,keys:Function}} kv
 * @returns {Promise<Map<string,Object>>}
 */
export async function loadWorld(kv) {
  const recs = new Map();
  const keys = (await kv.keys()).filter((k) => k.startsWith(WORLD) && !k.startsWith(LINKS));
  for (const k of keys) {
    const r = await kv.get(k);
    if (r && r.id && r.kind) recs.set(r.id, r);
  }
  return recs;
}

/**
 * The ingested questions as card questions, in paper order, appended to the live
 * bank (same call as world/nuet.js loadNuetQuestions). A paper without its
 * source record is not shown. Ids that are in the bank already are skipped.
 * @param {Object[]} questions  the live catalog array
 * @param {{get:Function,keys:Function}} kv
 * @returns {Promise<number>} how many were added
 */
export async function loadWorldQuestions(questions, kv) {
  let added = 0;
  try {
    const recs = await loadWorld(kv);
    const sources = [...recs.values()].filter((r) => r.kind === 'source').sort((a, b) => (a.props.added || 0) - (b.props.added || 0));
    const have = new Set(questions.map((q) => q.id));
    for (const s of sources) {
      for (const qid of s.props.questions || []) {
        const r = recs.get(qid);
        if (!r || have.has(qid)) continue;
        questions.push(worldToQ(r, recs));
        have.add(qid);
        added++;
      }
    }
  } catch (e) {
    console.warn('world bank', e);
  }
  return added;
}
