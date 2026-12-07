/**
 * world/ingest/toq.js — an ingested question, as the question the S1 card shows.
 *
 * The card (desk/solve-math.js) shows a SAT-shaped question: `prompt` and the
 * `choices` as HTML, `diagramHtml` for the figure, `type: 'mcq'`. A transcribed
 * paper question maps onto that without the card knowing the difference, the
 * way world/nuet.js nuetToQ does for photos. What is different here is that the
 * question is TEXT (text_from 'layer'): nothing is a photo, so the card renders
 * it like a SAT question, and picks, cross-outs, sets, Blind Review and the
 * reveal work on it unchanged.
 *
 * The Critical Thinking argument (the `passage` record) is shown above the
 * question stem in a plain block. S2, the passage page, will replace that.
 *
 * Pure: strings in, strings out. Nothing here touches the DOM.
 */

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * One line of stored text as HTML. `\$` is a dollar sign in its own text node
 * (KaTeX's auto-render pairs `$` signs inside one text node, so a bare `$2.00
 * ... $1.00` would turn into maths), `$^{3}$` is a superscript, `$_{2}$` a subscript.
 */
export function inlineHtml(text) {
  let s = esc(text).replace(/\\\$/g, '\u0001');
  s = s.replace(/\$\^\{([^}]*)\}\$/g, '<sup>$1</sup>').replace(/\$_\{([^}]*)\}\$/g, '<sub>$1</sub>');
  return s.replace(/\u0001/g, '<span>$</span>');
}

/** @param {string[][]} cells @returns {string} */
export function tableHtml(cells) {
  const td = 'border:1px solid #B9A08A;padding:2px 8px;text-align:center;vertical-align:middle';
  return `<table class="wq-tbl" style="border-collapse:collapse;margin:8px 0;font-size:.88em">${(cells || []).map((row) => `<tr>${row.map((c) => `<td style="${td}">${inlineHtml(c)}</td>`).join('')}</tr>`).join('')}</table>`;
}

/**
 * Stored text (paragraphs split by a blank line, `[[table:k]]` placeholders) as HTML.
 * @param {string} text
 * @param {string[][][]} [tables]
 */
export function textHtml(text, tables = []) {
  return String(text || '').split(/\n\n+/).filter((p) => p.trim() !== '').map((p) => {
    const m = /^\[\[table:(\d+)\]\]$/.exec(p.trim());
    if (m) return tables[+m[1]] ? tableHtml(tables[+m[1]]) : '';
    return `<p>${inlineHtml(p).replace(/\[\[table:(\d+)\]\]/g, (_, k) => (tables[+k] ? tableHtml(tables[+k]) : ''))}</p>`;
  }).join('');
}

const P = '<p style="margin:0 0 .6em">';

import { paperShortOf, paperYear } from './picker.js';
import { PARSER_VERSION } from './records.js';

/**
 * @param {Object} rec   a `question` record
 * @param {Map<string,Object>} recs  every record of the paper by id (source, passage, figures)
 * @returns {Object} the question the card shows
 */
export function worldToQ(rec, recs) {
  const p = rec.props;
  const src = recs.get(rec.origin.source);
  // the label is made from the source's file name (or the PDF's own year) every time, so an old stored label is corrected here
  const short = src ? paperShortOf(src.props) : 'PDF';
  const pass = p.passage ? recs.get(p.passage) : null;
  const img = (id) => { const f = recs.get(id); return f && f.props.image ? f.props.image : null; };
  const stem = textHtml(p.text, p.tables).replace(/<p>/g, P);
  const passage = pass ? `<div class="wq-passage" style="margin:0 0 14px;padding:2px 0 2px 12px;border-left:3px solid #D9C3AA">${textHtml(pass.props.text, p.tables).replace(/<p>/g, P)}</div>` : '';
  const choices = {};
  for (const L of Object.keys(p.options || {})) {
    const oi = p.option_images && p.option_images[L];
    const src2 = oi && img(oi.figure);
    const t = p.options[L] ? inlineHtml(p.options[L]) : '';
    choices[L] = src2
      ? `<img class="wq-opt" src="${src2}" alt="Option ${L}" draggable="false" style="display:block;max-width:100%;max-height:150px;margin:2px 0">${t}`
      : oi ? `${t || '(picture)'}` : t;
  }
  const figs = (p.figures || []).map(img).filter(Boolean);
  return {
    id: rec.id,
    topic: 'NUET · ' + (p.skill === 'CT' ? 'Critical thinking' : 'Problem solving'),
    difficulty: '',
    num: `${short} · Q${p.n}`,
    paper: rec.origin.source,
    paperShort: short,
    year: src ? paperYear(src.props.name, src.props.pdf_year) : null,
    qn: p.n,
    search: [p.text, pass ? pass.props.text : '', ...Object.values(p.options || {}), ...(p.tables || []).flat(2)].join(' ').toLowerCase(),
    prompt: passage + stem,
    type: 'mcq',
    choices,
    answer: p.answer || '',
    formulas: [],
    diagramHtml: figs.map((s) => `<img src="${s}" alt="Figure" style="display:block;max-width:100%;margin:6px 0">`).join(''),
    exam: 'nuet',
    world: true,
    skill: p.skill,
    ctype: p.ctype || null,
    source: rec.origin.source,
    flags: p.flags || [],
    reread: !!src && (src.props.parser || 0) < PARSER_VERSION,
    picOptions: !!(p.option_images && Object.keys(p.option_images).length),
  };
}
