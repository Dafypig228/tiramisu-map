/**
 * world/schema.js — what a thing in the World is.
 *
 * ARCHITECTURE.md D1. Fixed kinds, typed links, one origin per object, and dates
 * that know what kind of date they are. Nothing here touches the DOM: it is data
 * and checks, so `tools/check.mjs` can run it in Node.
 *
 * Contract only. No code has moved into `world/` yet.
 */

/** Every kind of thing the World can hold. D1: fixed kinds, not one generic node. */
export const KINDS = Object.freeze([
  'source', 'page', 'passage', 'question', 'context', 'figure', 'table',
  'person', 'event', 'place', 'term', 'topic', 'skill', 'card', 'note',
  'attempt', 'ink', 'mask',
]);

/** Link relations. A link is a record too: { from, rel, to, provenance }. */
export const RELS = Object.freeze([
  'from_source', 'figure_of', 'in_context', 'tests_type', 'tests_skill',
  'about', 'explains', 'same_as', 'on',
]);

/**
 * A date always says what kind of date it is. The RU/KZ tests proved this:
 * Abylai's portraits give 1711-1781 (life) and 1771-1781 (reign), and
 * Bukhgolts' 1715-1716 is an expedition. Treated as plain numbers, that split
 * one person into two.
 */
export const DATE_KINDS = Object.freeze(['life', 'reign', 'event', 'active', 'unknown']);

export const QUESTION_TYPES = Object.freeze(['single', 'multi', 'matching', 'gridin', 'written']);

/** Where `props.text` came from. Drives the display rule below. */
export const TEXT_FROM = Object.freeze(['layer', 'vision', 'user']);

export const LANGS = Object.freeze(['en', 'ru', 'kk']);

/** Who made this object or link. */
export const PROVENANCE_BY = Object.freeze(['ingest', 'rule', 'ai', 'user']);

/**
 * @typedef {Object} Place  Where an object sits in its source, in the source's own
 *   coordinates. One of these shapes, depending on the source format.
 * @property {number} [page]      PDF: 1-based page number.
 * @property {number[]} [box]     PDF: [x0, y0, x1, y1] as fractions of the page.
 * @property {number} [paraFrom]  .docx: first paragraph index.
 * @property {number} [paraTo]    .docx: last paragraph index, inclusive.
 * @property {number} [slide]     .pptx: 1-based slide number.
 * @property {string} [shapeId]   .pptx: the shape's id.
 */

/**
 * @typedef {Object} Record
 * @property {string} id          Permanent, never reused. CI fails on duplicates.
 * @property {string} kind        One of KINDS.
 * @property {number} v           Bumped on edit; history keys on id.
 * @property {{ source: string, place: Place }} origin  ONE origin, many places.
 * @property {Object} props       Kind-specific. See validateQuestionProps.
 * @property {{ by: string, upload?: string, reason?: string }} provenance
 */

/**
 * @typedef {Object} QuestionProps
 * @property {string} text                     Stem: text + LaTeX, never an image of text.
 * @property {Object<string,string>} [options] Any count. A: "...", B: "..."
 * @property {Object<string,Place>} [option_images]  Picture options: one crop per letter.
 * @property {string|string[]} answer          "C" | ["A","D"] | "1-B,2-C,3-A" | "0.5"
 * @property {string} type                     One of QUESTION_TYPES.
 * @property {Object} [matching]               Only for type "matching".
 * @property {string|null} [context]           Shared stimulus id, or null.
 * @property {string[][][]} [tables]           Real tables; placed in text as [[table:0]].
 * @property {string} lang                     One of LANGS.
 * @property {string[]} [flags]                What the check screen must show a human.
 * @property {string} text_from                One of TEXT_FROM.
 * @property {boolean} verified                True once a human accepted it.
 */

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isStr = (x) => typeof x === 'string' && x.length > 0;

/**
 * D1's display rule. A question transcribed by a vision model is shown as the
 * original crop until a human has verified it and it carries no flags, so a
 * vision typo can never break a math problem. Text from a PDF text layer shows
 * as text, with the crop beside it while it still has flags.
 *
 * @param {QuestionProps} props
 * @returns {'crop'|'text'|'text+crop'}
 */
export function displayAs(props) {
  const flagged = Array.isArray(props.flags) && props.flags.length > 0;
  if (props.text_from === 'vision') return (!props.verified || flagged) ? 'crop' : 'text';
  return flagged ? 'text+crop' : 'text';
}

/**
 * @param {*} d
 * @param {string} where
 * @returns {string[]} problems
 */
export function validateDate(d, where = 'date') {
  const p = [];
  if (!isObj(d)) return [`${where}: not an object`];
  if (!isStr(d.text)) p.push(`${where}: no text`);
  if (!DATE_KINDS.includes(d.kind)) p.push(`${where}: kind "${d.kind}" is not one of ${DATE_KINDS.join(', ')}`);
  for (const k of ['from', 'to']) {
    if (d[k] !== undefined && d[k] !== null && !Number.isFinite(d[k])) p.push(`${where}: ${k} is not a number`);
  }
  if (Number.isFinite(d.from) && Number.isFinite(d.to) && d.from > d.to) p.push(`${where}: from is after to`);
  return p;
}

/**
 * @param {*} place
 * @param {string} where
 * @returns {string[]} problems
 */
export function validatePlace(place, where = 'origin.place') {
  if (!isObj(place)) return [`${where}: not an object`];
  const p = [];
  const hasPdf = place.page !== undefined || place.box !== undefined;
  const hasDocx = place.paraFrom !== undefined || place.paraTo !== undefined;
  const hasPptx = place.slide !== undefined || place.shapeId !== undefined;
  if (!hasPdf && !hasDocx && !hasPptx) p.push(`${where}: says nothing about where it came from`);
  if (hasPdf) {
    if (place.page !== undefined && !(Number.isInteger(place.page) && place.page >= 1)) {
      p.push(`${where}: page must be a 1-based integer`);
    }
    if (place.box !== undefined) {
      if (!Array.isArray(place.box) || place.box.length !== 4 || !place.box.every(Number.isFinite)) {
        p.push(`${where}: box must be [x0, y0, x1, y1]`);
      } else if (!place.box.every((n) => n >= 0 && n <= 1)) {
        p.push(`${where}: box must be fractions of the page, 0..1`);
      }
    }
  }
  if (hasDocx && !(Number.isInteger(place.paraFrom) && Number.isInteger(place.paraTo))) {
    p.push(`${where}: paraFrom and paraTo must both be integers`);
  }
  return p;
}

/**
 * @param {*} props
 * @param {string} where
 * @returns {string[]} problems
 */
export function validateQuestionProps(props, where = 'props') {
  if (!isObj(props)) return [`${where}: not an object`];
  const p = [];
  if (!isStr(props.text) && !isObj(props.option_images)) p.push(`${where}.text: empty`);
  if (!QUESTION_TYPES.includes(props.type)) {
    p.push(`${where}.type: "${props.type}" is not one of ${QUESTION_TYPES.join(', ')}`);
  }
  if (!LANGS.includes(props.lang)) p.push(`${where}.lang: "${props.lang}" is not one of ${LANGS.join(', ')}`);
  if (!TEXT_FROM.includes(props.text_from)) {
    p.push(`${where}.text_from: "${props.text_from}" is not one of ${TEXT_FROM.join(', ')}`);
  }
  if (typeof props.verified !== 'boolean') p.push(`${where}.verified: must be true or false`);
  if (props.flags !== undefined && !Array.isArray(props.flags)) p.push(`${where}.flags: must be an array`);

  const hasOptions = isObj(props.options) || isObj(props.option_images);
  if ((props.type === 'single' || props.type === 'multi') && !hasOptions) {
    p.push(`${where}: a ${props.type} question with no options`);
  }
  if (props.answer === undefined || props.answer === null || props.answer === '') {
    p.push(`${where}.answer: missing`);
  }
  if (props.type === 'multi' && !Array.isArray(props.answer)) {
    p.push(`${where}.answer: a multi question needs an array`);
  }
  if (props.type === 'single' && Array.isArray(props.answer)) {
    p.push(`${where}.answer: a single question must not have an array`);
  }
  if (props.type === 'matching' && !isObj(props.matching)) {
    p.push(`${where}.matching: a matching question needs items and targets`);
  }
  // An answer letter that no option offers is the commonest ingest bug.
  if (isObj(props.options) && typeof props.answer === 'string' && /^[A-Za-z]$/.test(props.answer)) {
    if (!(props.answer in props.options)) p.push(`${where}.answer: "${props.answer}" is not one of the options`);
  }
  return p;
}

/**
 * @param {*} rec
 * @returns {string[]} problems
 */
export function validateRecord(rec) {
  if (!isObj(rec)) return ['record: not an object'];
  const p = [];
  const at = isStr(rec.id) ? rec.id : '(no id)';
  if (!isStr(rec.id)) p.push('record: no id');
  if (!KINDS.includes(rec.kind)) p.push(`${at}: kind "${rec.kind}" is not one of ${KINDS.join(', ')}`);
  if (!Number.isInteger(rec.v) || rec.v < 1) p.push(`${at}: v must be an integer from 1`);

  if (!isObj(rec.origin)) {
    p.push(`${at}: no origin`);
  } else {
    if (!isStr(rec.origin.source)) p.push(`${at}: origin.source is empty`);
    if (rec.origin.place !== undefined) {
      p.push(...validatePlace(rec.origin.place, `${at}: origin.place`));
    }
  }

  if (!isObj(rec.provenance)) {
    p.push(`${at}: no provenance`);
  } else if (!PROVENANCE_BY.includes(rec.provenance.by)) {
    p.push(`${at}: provenance.by "${rec.provenance.by}" is not one of ${PROVENANCE_BY.join(', ')}`);
  } else if (rec.provenance.by === 'ai' && !isStr(rec.provenance.reason)) {
    // D3: an AI decision always records why.
    p.push(`${at}: an AI-made record must give provenance.reason`);
  }

  if (rec.kind === 'question') p.push(...validateQuestionProps(rec.props, `${at}: props`));
  else if (!isObj(rec.props)) p.push(`${at}: props is not an object`);

  if (isObj(rec.props) && Array.isArray(rec.props.dates)) {
    rec.props.dates.forEach((d, i) => p.push(...validateDate(d, `${at}: props.dates[${i}]`)));
  }
  return p;
}

/**
 * @param {*} link
 * @returns {string[]} problems
 */
export function validateLink(link) {
  if (!isObj(link)) return ['link: not an object'];
  const p = [];
  const at = `${link.from} -${link.rel}-> ${link.to}`;
  if (!isStr(link.from)) p.push('link: no from');
  if (!isStr(link.to)) p.push('link: no to');
  if (!RELS.includes(link.rel)) p.push(`${at}: rel "${link.rel}" is not one of ${RELS.join(', ')}`);
  if (link.from === link.to) p.push(`${at}: links to itself`);
  if (!isObj(link.provenance)) p.push(`${at}: no provenance`);
  else if (!PROVENANCE_BY.includes(link.provenance.by)) {
    p.push(`${at}: provenance.by "${link.provenance.by}" is not one of ${PROVENANCE_BY.join(', ')}`);
  }
  return p;
}

/**
 * The whole World, or a slice of it.
 *
 * @param {Record[]} records
 * @param {Object[]} [links]
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function validate(records, links = []) {
  const problems = [];
  if (!Array.isArray(records)) return { ok: false, problems: ['records: not an array'] };

  const seen = new Set();
  for (const rec of records) {
    problems.push(...validateRecord(rec));
    if (isObj(rec) && isStr(rec.id)) {
      if (seen.has(rec.id)) problems.push(`${rec.id}: duplicate id`);
      seen.add(rec.id);
    }
  }
  for (const link of links) {
    problems.push(...validateLink(link));
    if (isObj(link)) {
      // Dangling links are only an error when both ends should be in this slice.
      if (isStr(link.from) && !seen.has(link.from)) problems.push(`link from ${link.from}: no such record here`);
      if (isStr(link.to) && !seen.has(link.to)) problems.push(`link to ${link.to}: no such record here`);
    }
  }
  return { ok: problems.length === 0, problems };
}
