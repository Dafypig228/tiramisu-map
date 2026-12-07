/**
 * world/migrations.js — old ids and old shapes, mapped forward.
 *
 * ARCHITECTURE.md D4: there are several truths patched together at boot today,
 * and the old ids map through `same_as` links or migrations. This is the
 * migrations half.
 *
 * Two jobs:
 *   - card ids. Only the v2 cards are shown; a question or a pinned board may
 *     still name a card that was replaced, and it has to keep working.
 *   - the old question shape. The banks in data/ predate D1, so projecting one
 *     into a World record is how we find out what an old bank is missing. That
 *     projection is read-only: it never rewrites a bank.
 *
 * No DOM. Node imports this directly.
 */

/**
 * Old or new card id -> the list of new card ids it means.
 *
 * @param {string} id
 * @param {{ cardById: Object, cardMapOld: Object }} maps
 * @returns {string[]}
 */
export function resolveCardIds(id, { cardById, cardMapOld }) {
  if (cardById[id]) return [id];
  return (cardMapOld[id] || []).filter((n) => cardById[n]);
}

/**
 * The old question `type` strings, against D1's.
 * The banks only ever use these two.
 */
const TYPE_MAP = { mcq: 'single', gridin: 'gridin' };

/**
 * Project an old bank question into a D1 record, so it can be run past
 * world/schema's validate(). This does not fix anything and does not touch the
 * bank: what comes back is a new object, and what it is missing is the point.
 *
 * `origin` is deliberately left as whatever the bank knows, which is usually
 * nothing. These questions were typed by hand, not ingested, so they have no
 * source and no place in one. That is the single biggest thing the audit finds
 * and it is a fact about the banks, not a bug in this function.
 *
 * @param {Object} q a question from data/q_*.js
 * @returns {Object} a D1 record, valid or not
 */
export function questionToRecord(q) {
  const props = {
    text: q.prompt || '',
    answer: q.answer,
    type: TYPE_MAP[q.type] || q.type,
    lang: 'en',
    flags: [],
    // typed by hand into the repo, never read off a page and never checked on
    // a check screen
    text_from: 'user',
    verified: false,
  };
  if (q.choices) props.options = q.choices;
  if (q.diagramHtml) props.figure_html = q.diagramHtml;
  if (q.topic) props.topic = q.topic;
  if (q.difficulty) props.difficulty = q.difficulty;
  if (q.formulas) props.cards = q.formulas;

  return {
    id: q.id,
    kind: 'question',
    v: 1,
    origin: q.origin || { source: '', place: {} },
    props,
    provenance: { by: 'user' },
  };
}

/**
 * The links an old question already implies: which cards it is about. Written
 * as real link records so the audit can show what the World would gain.
 *
 * @param {Object} q
 * @returns {Array<{from: string, rel: string, to: string, provenance: Object}>}
 */
export function questionLinks(q) {
  return (q.formulas || []).map((cardId) => ({
    from: q.id,
    rel: 'tests_skill',
    to: cardId,
    provenance: { by: 'user' },
  }));
}
