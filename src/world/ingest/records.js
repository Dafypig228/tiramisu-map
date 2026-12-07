/**
 * world/ingest/records.js — what the parser found, as World records (D1).
 *
 * Pure. `buildPaper(parsed, file)` turns the parser's questions into:
 *   - one `source`   (sha256, name, pages: the PDF itself is not kept in a record)
 *   - a `question`   per question: text, options (or option_images), answer, type,
 *                    skill/ctype, tables, flags, text_from 'layer', verified false
 *   - a `passage`    per Critical Thinking argument, linked from its question
 *   - a `figure`     per drawing and per picture option; the image is filled in
 *                    later from `cropJobs` (the browser renders it, see crops.js)
 *   - links          `figure_of` (figure -> question) and `in_context` (question -> passage)
 *
 * Ids come from the file's sha256 and the question number, so the same file
 * dropped again makes the same ids (the store skips what it already has) and
 * nothing is ever a second copy.
 *
 * Why `passage` and not `context`: schema.js says `context` is a stimulus shared
 * by several questions; a TSA argument belongs to one question and is read as
 * text, which is what the passage page (S2) will open as a book. The question
 * keeps `props.passage = "p:..."` and the same link as an `in_context` record.
 */
import { validate } from '../schema.js';
import { paperLabel, paperShortOf } from './picker.js';

export { paperLabel };

/** Bump when parsing changes what a paper's records mean: a paper read by an older reader is re-read when its file is dropped again (store.js rereadReason). */
export const PARSER_VERSION = 2;

/** The short form for the chip: "TSA Oxford 2017 Section 1" -> "TSA 2017". */
export function paperShort(label) {
  return paperShortOf({ name: label });
}

const frac = (box, size) => {
  const c = (v) => Math.max(0, Math.min(1, v));
  const pad = 3;
  const r = (v) => Math.round(v * 10000) / 10000;
  return [r(c((box.x0 - pad) / size.w)), r(c((box.y0 - pad) / size.h)), r(c((box.x1 + pad) / size.w)), r(c((box.y1 + pad) / size.h))];
};

/**
 * @param {Object} parsed  parsePaper() result
 * @param {{sha256:string, name:string, pages:number}} file
 * @param {{now?: number}} [opts]
 * @returns {{
 *   records: Object[], links: Object[], cropJobs: {id:string, page:number, box:number[]}[],
 *   summary: Object, problems: string[], sourceId: string,
 * }}
 */
export function buildPaper(parsed, file, opts = {}) {
  const sha12 = file.sha256.slice(0, 12);
  const sourceId = 'src:' + file.sha256;
  const label = paperLabel(file.name), short = paperShortOf({ name: file.name, pdf_year: parsed.titleYear });
  const upload = 'up:' + sha12;
  const prov = { by: 'ingest', upload };
  const sizes = new Map((parsed.pageSizes || []).map((p) => [p.n, p]));
  const records = [], links = [], cropJobs = [];
  const qids = [];

  for (const q of parsed.questions) {
    const id = `q:${sha12}-${q.n}`;
    const size = sizes.get(q.place.page) || { w: 595, h: 842 };
    const place = { page: q.place.page, box: frac(q.place.box, size) };
    const figIds = [];
    q.figures.forEach((f, k) => {
      const fid = `f:${sha12}-${q.n}-${k + 1}`;
      const box = frac(f.box, sizes.get(f.page) || size);
      records.push({ id: fid, kind: 'figure', v: 1, origin: { source: sourceId, place: { page: f.page, box } }, props: { role: 'figure', question: id, image: null }, provenance: prov });
      links.push({ from: fid, rel: 'figure_of', to: id, provenance: prov });
      cropJobs.push({ id: fid, page: f.page, box });
      figIds.push(fid);
    });
    const optionImages = {};
    for (const [L, oi] of Object.entries(q.optionImages)) {
      const fid = `f:${sha12}-${q.n}-${L}`;
      const box = frac(oi.box, sizes.get(oi.page) || size);
      optionImages[L] = { page: oi.page, box, figure: fid };
      records.push({ id: fid, kind: 'figure', v: 1, origin: { source: sourceId, place: { page: oi.page, box } }, props: { role: 'option', letter: L, question: id, image: null }, provenance: prov });
      links.push({ from: fid, rel: 'figure_of', to: id, provenance: prov });
      cropJobs.push({ id: fid, page: oi.page, box });
    }
    let passage = null;
    if (q.stimulus) {
      passage = `p:${sha12}-${q.n}`;
      records.push({ id: passage, kind: 'passage', v: 1, origin: { source: sourceId, place }, props: { text: q.stimulus, lang: 'en', text_from: 'layer', for: id }, provenance: prov });
      links.push({ from: id, rel: 'in_context', to: passage, provenance: prov });
    }
    const props = {
      text: q.text, options: q.options, answer: q.answer, type: 'single',
      context: null, passage, tables: q.tables, lang: 'en', flags: q.flags,
      text_from: 'layer', verified: false,
      n: q.n, skill: q.skill, ctype: q.ctype, figures: figIds,
    };
    if (Object.keys(optionImages).length) props.option_images = optionImages;
    records.push({ id, kind: 'question', v: 1, origin: { source: sourceId, place }, props, provenance: prov });
    qids.push(id);
  }

  const source = {
    id: sourceId, kind: 'source', v: 1, origin: { source: sourceId },
    props: { format: 'pdf', sha256: file.sha256, name: file.name, label, short, pdf_year: parsed.titleYear ?? null, parser: PARSER_VERSION, decoded: (parsed.decoded || []).map((d) => ({ font: d.font, offset: d.offset, score: d.score })), pages: file.pages, questions: qids, exam: 'nuet', added: opts.now ?? Date.now() },
    provenance: prov,
  };
  records.unshift(source);

  const qs = parsed.questions;
  const flagged = qs.filter((q) => q.flags.length);
  const summary = {
    label, short, questions: qs.length, expected: parsed.expected,
    answers: qs.filter((q) => q.answer).length,
    ct: qs.filter((q) => q.skill === 'CT').length, ps: qs.filter((q) => q.skill === 'PS').length,
    flagged: flagged.length,
    flagList: [...parsed.flags.map((t) => ({ n: null, text: t })), ...flagged.flatMap((q) => q.flags.map((t) => ({ n: q.n, text: t })))],
    figures: records.filter((r) => r.kind === 'figure').length,
    tables: qs.reduce((a, q) => a + q.tables.length, 0),
    pictureOptions: qs.filter((q) => Object.keys(q.optionImages).length).length,
  };
  const check = validate(records, links);
  return { records, links, cropJobs, summary, problems: check.problems, sourceId };
}

/** The one plain line the modal shows after a drop. */
export function summaryLine(s) {
  const parts = [`${s.label}: ${s.questions} questions`, `${s.answers} answers`, `${s.ct} CT / ${s.ps} PS`];
  if (s.flagged) parts.push(`${s.flagged} flagged`);
  return parts.join(', ');
}
