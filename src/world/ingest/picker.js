/**
 * world/ingest/picker.js — what the NUET question picker needs to know about a question.
 *
 * Pure, no DOM. The picker (app.js renderPicker) asks these functions: which paper
 * is this question from, what is its number in that paper, is it CT or PS, does it
 * match the chips and the search box. Ingested papers carry `paper`, `paperShort`,
 * `year`, `qn`, `skill` and `search` (world/ingest/toq.js); old NUET photos carry
 * none of them and are one group, "Photos", numbered by their `num` ("#5").
 *
 * The paper's short name is made here, from the SOURCE record, every time it is
 * shown, so a label stored by an earlier upload is corrected on screen without
 * dropping the file again. The year comes from the file name when the name has
 * one, otherwise from the year printed in the PDF (`pdf_year`, found at upload).
 */

/** "TSA_Oxford_2017_Section_1_with_answers.pdf" -> "TSA Oxford 2017 Section 1". */
export function paperLabel(name) {
  return String(name || 'PDF').replace(/\.pdf$/i, '').replace(/_+/g, ' ').replace(/\s*\bwith answers\b/i, '').replace(/\s+/g, ' ').trim();
}

const YEAR = /(?:^|\D)((?:19|20)\d{2})(?!\d)/;

/**
 * The year of a paper: the file name's first year; if the name has none, the year
 * printed in the PDF; else null.
 * @param {string} name
 * @param {number|string|null} [pdfYear]
 * @returns {number|null}
 */
export function paperYear(name, pdfYear) {
  const m = YEAR.exec(paperLabel(name));
  if (m) return Number(m[1]);
  const y = Number(pdfYear);
  return y >= 1900 && y <= 2099 ? y : null;
}

/**
 * "TSA 2017" for the tiles and chips. The first word of the file name plus the year;
 * with no year anywhere, the name itself, shortened.
 * @param {{name?:string, pdf_year?:number|null}} props  a source record's props
 * @returns {string}
 */
export function paperShortOf(props) {
  const p = props || {};
  const label = paperLabel(p.name);
  const year = paperYear(p.name, p.pdf_year);
  const first = (/^[^\s\d(\-.]+/.exec(label) || [''])[0];
  if (year && first) return `${first} ${year}`;
  if (year) return String(year);
  return label.length > 16 ? label.slice(0, 15).trim() + '…' : label;
}

export const PHOTOS = 'photos';

/** @param {Object} q @returns {string} the id of the paper (source record), or 'photos' */
export function paperKeyOf(q) {
  return (q && q.paper) || PHOTOS;
}

/** @param {Object} q @returns {string} */
export function paperNameOf(q) {
  return (q && q.paperShort) || 'Photos';
}

/** The number he sees on the paper: Q14 -> 14. Photos: "#5" -> 5. */
export function qnOf(q) {
  if (q && Number.isFinite(q.qn)) return q.qn;
  const m = /(\d+)/.exec(String((q && q.num) || ''));
  return m ? Number(m[1]) : 0;
}

/** @returns {'CT'|'PS'|null} from the type of the question (photos: from their section) */
export function typeOf(q) {
  if (!q) return null;
  if (q.skill === 'CT' || q.skill === 'PS') return q.skill;
  const t = String(q.topic || '');
  if (/critical thinking/i.test(t)) return 'CT';
  if (/problem solving/i.test(t)) return 'PS';
  return null;
}

/**
 * What was typed in the search box.
 *   "14" or "q14"        -> { kind: 'n', n: 14 }          Q14 of the paper that is open
 *   "2017 14"            -> { kind: 'yearn', year, n }    that paper's Q14
 *   "2017"               -> { kind: 'year', year }        that paper
 *   a word (2+ letters)  -> { kind: 'word', words }       text, argument or options contain every word
 *   anything else        -> { kind: 'none' }
 * @param {string} s
 */
export function parseSearch(s) {
  const t = String(s || '').trim().toLowerCase();
  if (!t) return { kind: 'none' };
  const tok = t.split(/\s+/);
  const isYear = (x) => /^(19|20)\d{2}$/.test(x);
  const qn = (x) => { const m = /^q?(\d{1,3})$/.exec(x); return m ? Number(m[1]) : null; };
  if (tok.length === 1 && isYear(tok[0])) return { kind: 'year', year: Number(tok[0]) };
  if (tok.length === 1 && qn(tok[0]) != null) return { kind: 'n', n: qn(tok[0]) };
  if (tok.length === 2 && isYear(tok[0]) && qn(tok[1]) != null) return { kind: 'yearn', year: Number(tok[0]), n: qn(tok[1]) };
  const words = tok.filter((w) => (w.match(/\p{L}/gu) || []).length >= 2);
  return words.length ? { kind: 'word', words } : { kind: 'none' };
}

/**
 * @param {Object} q
 * @param {{papers?: Set<string>, type?: 'CT'|'PS'|null, search?: Object, openPaper?: string|null}} f
 *   papers: selected paper ids (empty = all); search: parseSearch(); openPaper: the paper "14" means
 * @returns {boolean}
 */
export function nuetMatch(q, f) {
  const papers = f.papers || new Set();
  if (papers.size && !papers.has(paperKeyOf(q))) return false;
  if (f.type && typeOf(q) !== f.type) return false;
  const s = f.search || { kind: 'none' };
  if (s.kind === 'n') return qnOf(q) === s.n && (!f.openPaper || paperKeyOf(q) === f.openPaper);
  if (s.kind === 'yearn') return q.year === s.year && qnOf(q) === s.n;
  if (s.kind === 'year') return q.year === s.year;
  if (s.kind === 'word') { const hay = String(q.search || '').toLowerCase(); return s.words.every((w) => hay.includes(w)); }
  return true;
}

/**
 * The paper chips: one per paper in the order papers appear, with how many of its
 * questions pass `pred` (the type, status and search filters, not the paper chips).
 * @param {Object[]} questions
 * @param {(q:Object) => boolean} pred
 * @returns {{key:string, label:string, n:number}[]}
 */
export function paperChips(questions, pred) {
  const m = new Map();
  for (const q of questions) {
    const k = paperKeyOf(q);
    if (!m.has(k)) m.set(k, { key: k, label: paperNameOf(q), n: 0, reread: false });
    if (q.reread) m.get(k).reread = true;
    if (pred(q)) m.get(k).n++;
  }
  return [...m.values()];
}

/**
 * Blocks for the grid: one per paper, in paper order, each question once, in the
 * order it has in the list (which is the paper's own order).
 * @param {number[]} idx  indexes into `questions`
 * @param {Object[]} questions
 * @returns {{key:string, label:string, items:number[]}[]}
 */
export function groupByPaper(idx, questions) {
  const m = new Map();
  for (const i of idx) {
    const q = questions[i], k = paperKeyOf(q);
    if (!m.has(k)) m.set(k, { key: k, label: paperNameOf(q), items: [] });
    m.get(k).items.push(i);
  }
  return [...m.values()];
}
