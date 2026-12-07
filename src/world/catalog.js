/**
 * world/catalog.js — what exists, and how to find it.
 *
 * ARCHITECTURE.md D5: the catalog is the part that is always in memory — ids,
 * kinds and tags — while bodies are loaded when something is opened. Today the
 * whole bank is small enough to be both, so this holds the questions
 * themselves; when the banks grow past that, only this file changes.
 *
 * The banks are not read from `window` in here. They are handed in, so this
 * module can be imported and exercised in Node (tools/check.mjs, the bank
 * audit) exactly as the browser runs it. Nothing in world/ touches the DOM.
 *
 * Moved out of app.js at section 6 step 7. The old bank shape is kept exactly
 * as it is: nothing is converted, and the audit says what that costs.
 */
import { resolveCardIds as resolveIds } from './migrations.js';

/** Cards are shown in this order; anything unknown sorts last. */
export const TOPIC_ORDER = ['linear', 'advanced', 'ratios', 'data', 'geometry', 'trig', 'circles', 'desmos', 'strategy'];

/**
 * @typedef {Object} Catalog
 * @property {Object[]} questions   In bank order, the array that was handed in.
 * @property {Map<string,Object>} byId
 * @property {Object[]} cards       The v2 cards, sorted for display.
 * @property {Object} cardById
 * @property {(id: string) => string[]} resolveCardIds  Old or new id -> new ids.
 * @property {(id: string) => Object|null} cardById_    One card, old id or new.
 * @property {string[]} duplicateIds
 */

/**
 * Build the catalog from the banks as they are loaded today.
 *
 * This normalises `q.formulas` on each question in place, which is what app.js
 * has always done at boot: an old card id becomes the new ids it maps to, and
 * CARD_LINK_FIX gets the last word. Keeping that in place is deliberate —
 * step 7 moves the code, it does not change the data.
 *
 * @param {Object} banks
 * @param {Object[]} [banks.questions]
 * @param {Object[]} [banks.cards]             window.SAT_FORMULAS
 * @param {Object} [banks.cardMapOld]          window.CARD_MAP_OLD
 * @param {Object} [banks.formulaOverrides]    window.FORMULA_OVERRIDES
 * @param {Function} [banks.cardLinkFix]       window.CARD_LINK_FIX
 * @returns {Catalog}
 */
export function buildCatalog({
  questions = [],
  cards = [],
  cardMapOld = {},
  formulaOverrides = null,
  cardLinkFix = null,
} = {}) {
  const newCards = cards.filter((f) => f && f.v === 2);
  const sorted = (newCards.length ? newCards : cards)
    .map((f, i) => ({ f, i }))
    .sort((a, b) => {
      const ta = TOPIC_ORDER.indexOf(a.f.topic);
      const tb = TOPIC_ORDER.indexOf(b.f.topic);
      if (ta !== tb) return (ta < 0 ? 99 : ta) - (tb < 0 ? 99 : tb);
      const ba = a.f.badge === 'bonus' ? 1 : 0;
      const bb = b.f.badge === 'bonus' ? 1 : 0;
      return ba - bb || a.i - b.i;
    })
    .map((x) => x.f);

  const cardById = {};
  sorted.forEach((f) => { cardById[f.id] = f; });

  const resolveCardIds = (id) => resolveIds(id, { cardById, cardMapOld });
  const card = (id) => cardById[id] || cardById[resolveCardIds(id)[0]] || null;

  if (formulaOverrides) {
    questions.forEach((q) => { if (formulaOverrides[q.id]) q.formulas = formulaOverrides[q.id]; });
  }
  questions.forEach((q) => {
    let ids = [];
    (q.formulas || []).forEach((id) => resolveCardIds(id).forEach((n) => { if (!ids.includes(n)) ids.push(n); }));
    if (cardLinkFix) ids = cardLinkFix(q, ids).filter((n) => cardById[n]);
    q.formulas = ids;
  });

  // An id that appears twice means two different things answer to the same
  // name, which D1 forbids. CI fails on it; here we just record it.
  const byId = new Map();
  const duplicateIds = [];
  for (const q of questions) {
    if (!q || !q.id) continue;
    if (byId.has(q.id)) duplicateIds.push(q.id);
    else byId.set(q.id, q);
  }

  return { questions, byId, cards: sorted, cardById, resolveCardIds, card, duplicateIds };
}
