/**
 * you/log.js — the append-only record of what Adil did.
 *
 * ARCHITECTURE.md D2. The log is for analytics and history. Current state
 * (boards, objects, FSRS state) is stored as normal records and is never
 * rebuilt from the log: whole-system event sourcing is a known failure, because
 * old events break when schemas change.
 *
 * The rule that makes the Me page honest: every number shown anywhere is
 * computed from entries a human can open. If a number cannot be traced back to
 * entries here, it does not get shown.
 *
 * Contract only. Nothing writes through this yet.
 */

/** Bumped when the shape of an entry changes. Every entry carries it. */
export const LOG_SCHEMA_VERSION = 1;

/**
 * What can happen. Start with these; a new verb is a deliberate addition, not a
 * free string, so the Me page can always say what it is counting.
 */
export const VERBS = Object.freeze([
  'set.start', 'set.end',
  'q.open', 'q.pick', 'q.change', 'q.flag',
  'q.fill',      // panic fill: see isPanicFill
  'q.crossout',
  'tab.away', 'tab.back',
  'stroke.start', 'stroke.end',
  'review.grade',
  'log.add',
  'drill.answer',
]);

/** A graded answer, when the entry has one. */
export const RESULTS = Object.freeze(['correct', 'wrong', 'skipped', 'timeout']);

/**
 * @typedef {Object} LogEntry
 * @property {string} id        Unique, never reused.
 * @property {number} t         Milliseconds since the epoch.
 * @property {string} verb      One of VERBS.
 * @property {string} object    The itemId or objectId this happened to.
 * @property {string} [set]     The set or exam this happened inside.
 * @property {number} [attempt] First try = 1, redo #1 = 2, and so on.
 * @property {string} [result]  One of RESULTS.
 * @property {Object} [data]    Verb-specific. Keep it small and flat.
 * @property {number} v         LOG_SCHEMA_VERSION at the time of writing.
 */

/**
 * D2's rule for panic fills: a pick that is both fast and in the last minutes of
 * a section, or made with a "fill the rest" button, is `q.fill`. It counts for
 * the mock score and nothing else — never for accuracy, speed or memory.
 *
 * The thresholds live here, not in the exam code, so there is one answer to
 * "what counted as panic?" when the Me page is asked to show its working.
 */
export const PANIC_FILL = Object.freeze({
  /** A pick quicker than this cannot be a real attempt. */
  maxMs: 2500,
  /** ...and only inside the last stretch of the section. */
  withinLastMs: 2 * 60 * 1000,
});

/**
 * @param {{ msOnQuestion: number, msLeftInSection: number, viaFillButton?: boolean }} x
 * @returns {boolean}
 */
export function isPanicFill(x) {
  if (x.viaFillButton) return true;
  return x.msOnQuestion <= PANIC_FILL.maxMs && x.msLeftInSection <= PANIC_FILL.withinLastMs;
}

/** Entries that must never feed a model of how well he knows something. */
export const EXCLUDED_FROM_MODELS = Object.freeze(['q.fill']);

/**
 * @param {LogEntry} e
 * @returns {boolean} true when this entry may feed FSRS, skill or speed models.
 */
export function countsTowardModels(e) {
  return !EXCLUDED_FROM_MODELS.includes(e.verb);
}

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isStr = (x) => typeof x === 'string' && x.length > 0;

/**
 * @param {*} e
 * @returns {string[]} problems
 */
export function validateEntry(e) {
  if (!isObj(e)) return ['entry: not an object'];
  const p = [];
  const at = isStr(e.id) ? e.id : '(no id)';
  if (!isStr(e.id)) p.push('entry: no id');
  if (!Number.isFinite(e.t)) p.push(`${at}: t must be a number of milliseconds`);
  if (!VERBS.includes(e.verb)) p.push(`${at}: verb "${e.verb}" is not one of ${VERBS.join(', ')}`);
  if (!isStr(e.object)) p.push(`${at}: no object`);
  if (!Number.isInteger(e.v) || e.v < 1) p.push(`${at}: v must be an integer from 1`);
  if (e.result !== undefined && !RESULTS.includes(e.result)) {
    p.push(`${at}: result "${e.result}" is not one of ${RESULTS.join(', ')}`);
  }
  if (e.attempt !== undefined && !(Number.isInteger(e.attempt) && e.attempt >= 1)) {
    p.push(`${at}: attempt must be an integer from 1`);
  }
  if (e.set !== undefined && !isStr(e.set)) p.push(`${at}: set must be an id`);
  if (e.data !== undefined && !isObj(e.data)) p.push(`${at}: data must be an object`);
  return p;
}

/**
 * @param {LogEntry[]} entries
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function validate(entries) {
  const problems = [];
  if (!Array.isArray(entries)) return { ok: false, problems: ['log: not an array'] };

  const seen = new Set();
  let last = -Infinity;
  for (const e of entries) {
    problems.push(...validateEntry(e));
    if (isObj(e) && isStr(e.id)) {
      if (seen.has(e.id)) problems.push(`${e.id}: duplicate id`);
      seen.add(e.id);
    }
    // Append-only means the file is in the order things happened.
    if (isObj(e) && Number.isFinite(e.t)) {
      if (e.t < last) problems.push(`${e.id}: out of order (t went backwards)`);
      last = e.t;
    }
  }
  return { ok: problems.length === 0, problems };
}
