/**
 * world/ingest/pdf.js — a PDF with a text layer, turned into questions.
 *
 * ARCHITECTURE.md section 4, ".pdf with a text layer". Plain code, no AI.
 * Pure: it reads a "page model" (below) and returns plain objects, so it runs
 * in Node (tools/check.mjs on hand-made fixtures, tools/ingest_local.mjs on his
 * real papers) exactly as it runs in the browser. Everything that touches
 * pdf.js itself lives in extract.js; everything that touches a canvas lives in
 * crops.js.
 *
 * Page model (all numbers in PDF points, y counted from the TOP of the page):
 *   page   = { n, w, h, items: Item[], lines: Line[], shapes: Shape[] }
 *   Item   = { s, x0, y0, x1, y1, fs, bold, rot }   one text run; y1 is the baseline
 *   Line   = { x0, y0, x1, y1 }                     a ruling line (thin rect or stroked segment)
 *   Shape  = { x0, y0, x1, y1, img? }               any other drawing, or an image
 *
 * What it does, in the order it does it (every rule is in section 4):
 *   1. Answer key: the page with "Answer key" and number-letter pairs.
 *   2. Question numbers: integers at the left margin, in sequence. A number glued
 *      to the first word is split off. Layout is relative: nothing is a fixed x.
 *   3. Each question is the region from its number to the next number, and runs
 *      onto the next page only if that page has content before the next number.
 *   4. Options: bold single letters A-E, anywhere (a grid is fine). An option's
 *      text is what sits in the letter's cell: its row and below, in its column.
 *   5. Tables are found by ruling lines and leave the text as [[table:k]].
 *      Drawings that are not tables become figures; a cell with a drawing and no
 *      words is a picture option.
 *   6. Critical Thinking: the argument is split from the question and given back
 *      as `stimulus`; the type comes from the question's wording.
 *
 * Nothing is fixed silently: a loss that is known (a merged table header, a
 * footnote kept in the text) goes into `flags`.
 */

import { decodeFonts, dropRunning } from './decode.js';

const OPT_LETTERS = ['A', 'B', 'C', 'D', 'E'];

/* ------------------------------------------------------------------ helpers */

const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const cx = (b) => (b.x0 + b.x1) / 2;
const cy = (b) => (b.y0 + b.y1) / 2;
const inside = (b, r) => cx(b) >= r.x0 && cx(b) < r.x1 && cy(b) >= r.y0 && cy(b) < r.y1;
const union = (list) => list.reduce((u, b) => u ? { x0: Math.min(u.x0, b.x0), y0: Math.min(u.y0, b.y0), x1: Math.max(u.x1, b.x1), y1: Math.max(u.y1, b.y1) } : { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }, null);
const touches = (a, b, tol) => a.x0 - tol <= b.x1 && b.x0 - tol <= a.x1 && a.y0 - tol <= b.y1 && b.y0 - tol <= a.y1;

/** Text of an item with currency and LaTeX-looking characters made safe: `$` is always `\$`. */
const clean = (s) => String(s).replace(/[   ]/g, ' ').replace(/\$/g, '\\$');

/* ------------------------------------------------------------------ furniture */

const FURNITURE = /©|UCLES|\[?\s*Turn over|BLANK PAGE|END OF TEST|^PV\d+$/i;

/** Page number, copyright, "[Turn over", "BLANK PAGE": not part of any question. */
function isFurniture(it, page) {
  if (FURNITURE.test(it.s.trim())) return true;
  const band = it.y1 < page.h * 0.075 || it.y1 > page.h * 0.925;
  return band && /^\d{1,3}$/.test(it.s.trim()) && cx(it) > page.w * 0.3 && cx(it) < page.w * 0.7; // a page number is centred; a question number sits at the left margin, even near the top
}

function usableItems(page) {
  return page.items.filter((it) => it.s.trim() !== '' && !isFurniture(it, page));
}

function usableGraphics(page) {
  const out = { lines: [], shapes: [] };
  const ok = (b) => cy(b) > page.h * 0.06 && cy(b) < page.h * 0.94 && !((b.x1 - b.x0) > page.w * 0.9 && (b.y1 - b.y0) > page.h * 0.9);
  for (const l of page.lines || []) if (ok(l)) out.lines.push(l);
  for (const s of page.shapes || []) {
    if ((s.x1 - s.x0) < 1.2 && (s.y1 - s.y0) < 1.2) continue;
    if (ok(s)) out.shapes.push(s);
  }
  // A thin filled rectangle is a ruling line, whoever drew it.
  const shapes = [];
  for (const s of out.shapes) {
    const w = s.x1 - s.x0, h = s.y1 - s.y0;
    if (!s.img && Math.min(w, h) <= 1.8 && Math.max(w, h) >= 3) out.lines.push({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 });
    else shapes.push(s);
  }
  out.shapes = shapes;
  return out;
}

/** The commonest font size is "body text"; everything else is measured against it. */
export function bodyFontSize(pages) {
  const c = new Map();
  for (const p of pages) for (const it of p.items) {
    if (isFurniture(it, p) || it.rot) continue;
    const k = Math.round(it.fs * 2) / 2;
    c.set(k, (c.get(k) || 0) + it.s.length);
  }
  let best = 11, n = 0;
  for (const [k, v] of c) if (v > n) { best = k; n = v; }
  return best;
}

/** x where body text starts (the commonest left edge of a long line). */
function bodyLeft(page) {
  const c = new Map();
  for (const it of page.items) {
    if (it.rot || it.s.trim().length < 12) continue;
    const k = Math.round(it.x0);
    c.set(k, (c.get(k) || 0) + 1);
  }
  let best = null, n = 0;
  for (const [k, v] of c) if (v > n) { best = k; n = v; }
  return best;
}

/* ------------------------------------------------------------------ lines of text */

/**
 * Group text runs into lines and join them. A run that is smaller than the body
 * and sits above (or below) the baseline, touching the run before it, is a
 * superscript (or subscript): `m$^{3}$`. Rotated runs are read as lines of
 * their own.
 *
 * @param {Object[]} items
 * @param {number} body  body font size
 * @returns {{x0:number,y0:number,x1:number,y1:number,fs:number,text:string}[]} top to bottom
 */
export function buildLines(items, body) {
  const mains = items.filter((i) => !i.rot && i.fs >= body * 0.85).sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0);
  const smalls = items.filter((i) => !i.rot && i.fs < body * 0.85).sort((a, b) => a.x0 - b.x0);
  const rots = items.filter((i) => i.rot);
  const lines = [];
  for (const it of mains) {
    const ln = lines.find((l) => Math.abs(l.y1 - it.y1) <= body * 0.45);
    if (ln) { ln.items.push(it); ln.y1 = (ln.y1 * (ln.items.length - 1) + it.y1) / ln.items.length; } else lines.push({ y1: it.y1, items: [it] });
  }
  for (const sm of smalls) {
    let host = null;
    for (const l of lines) {
      if (Math.abs(l.y1 - sm.y1) > body * 0.9) continue;
      if (l.items.some((m) => Math.abs(m.x1 - sm.x0) <= 3 || (m.x0 - sm.x1 >= -1 && m.x0 - sm.x1 <= 3))) { host = l; break; }
    }
    if (host) {
      const shift = host.y1 - sm.y1;
      host.items.push({ ...sm, tag: shift > body * 0.2 ? 'sup' : shift < -body * 0.15 ? 'sub' : null });
    } else {
      const ln = lines.find((l) => Math.abs(l.y1 - sm.y1) <= body * 0.45);
      if (ln) ln.items.push(sm); else lines.push({ y1: sm.y1, items: [sm] });
    }
  }
  for (const r of rots) lines.push({ y1: r.y1, items: [r] });
  const out = lines.map((l) => {
    const its = l.items.sort((a, b) => a.x0 - b.x0);
    let text = '', prev = null, tagOpen = null;
    const closeTag = () => { if (tagOpen) { text += '}$'; tagOpen = null; } };
    for (const it of its) {
      const s = clean(it.s);
      const gap = prev ? it.x0 - prev.x1 : 0;
      const tag = it.tag || null;
      if (tag) {
        if (tagOpen !== tag) { closeTag(); text += `$${tag === 'sup' ? '^' : '_'}{`; tagOpen = tag; }
        text += s.trim();
        if (/\s$/.test(s)) { closeTag(); text += ' '; }
      } else {
        closeTag();
        if (prev && gap > it.fs * 0.2 && !/\s$/.test(text) && !/^\s/.test(s)) text += ' ';
        text += s;
      }
      prev = it;
    }
    closeTag();
    const box = union(its);
    return { x0: box.x0, y0: box.y0, x1: box.x1, y1: l.y1, fs: median(its.map((i) => i.fs)), text: text.replace(/\s+/g, ' ').trim() };
  });
  return out.filter((l) => l.text !== '').sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0);
}

/** Lines to paragraphs: a gap well over the usual line step starts a new one. */
function paragraphs(lines, body) {
  if (!lines.length) return [];
  const diffs = [];
  for (let i = 1; i < lines.length; i++) {
    const d = lines[i].y1 - lines[i - 1].y1;
    if (d >= body * 0.8 && d <= body * 1.4) diffs.push(d);
  }
  const step = diffs.length ? median(diffs) : body * 1.2;
  const out = [{ lines: [lines[0]] }];
  for (let i = 1; i < lines.length; i++) {
    const d = lines[i].y1 - lines[i - 1].y1;
    const brk = lines[i].seg !== lines[i - 1].seg ? false : d > step * 1.5;
    if (brk || lines[i].table !== undefined || lines[i - 1].table !== undefined) out.push({ lines: [lines[i]] }); else out[out.length - 1].lines.push(lines[i]);
  }
  return out.map((p) => p.lines[0].table !== undefined ? { table: p.lines[0].table, text: `[[table:${p.lines[0].table}]]` } : { text: p.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim() });
}

/* ------------------------------------------------------------------ answer key */

/**
 * @param {Object[]} pages
 * @param {number} body
 * @returns {{ map: Object<number,string>, firstPage: number }} firstPage is an index into `pages` (-1: none)
 */
export function parseAnswerKey(pages, body) {
  const map = {};
  let first = -1;
  for (let pi = 0; pi < pages.length; pi++) {
    const p = pages[pi];
    const lines = buildLines(p.items.filter((i) => i.s.trim() !== ''), body);
    const pairs = [];
    let rows = 0;
    for (const l of lines) {
      const t = l.text.trim();
      if (/^(\s*\d{1,3}\s*[.:)\-–]?\s*[A-E]\s*)+$/.test(t)) {
        rows++;
        for (const m of t.matchAll(/(\d{1,3})\s*[.:)\-–]?\s*([A-E])(?![A-Za-z])/g)) pairs.push([+m[1], m[2]]);
      }
    }
    const titled = lines.slice(0, 8).some((l) => /answer\s*key|correct\s*answers?|answers/i.test(l.text));
    const isKey = pairs.length >= 8 && (titled || (first >= 0 && pi > first));
    if (!isKey) { if (first >= 0 && pi > first && pairs.length < 8) { /* key ended */ } continue; }
    if (first < 0) first = pi;
    for (const [n, a] of pairs) if (!(n in map)) map[n] = a;
  }
  return { map, firstPage: first };
}

/* ------------------------------------------------------------------ question numbers */

/**
 * Find the question numbers: integers left of the body column, in sequence 1, 2, 3...
 * Bold ones, or a number glued to the first word of a line (then the run is split).
 * A number that is not where it should be is skipped; if the next one in the
 * sequence turns up later, the gap is reported in `gaps`.
 *
 * @param {Object[]} pages  question pages only
 * @param {number} body
 * @returns {{ found: Object[], gaps: number[] }}
 */
export function findQuestionNumbers(pages, body) {
  const found = [];
  const gaps = [];
  let expect = 1;
  const globalLeft = median(pages.map(bodyLeft).filter((v) => v != null));
  for (let pi = 0; pi < pages.length; pi++) {
    const p = pages[pi];
    const left = bodyLeft(p) ?? globalLeft;
    const its = usableItems(p).filter((i) => !i.rot && i.x0 < left - 8 && i.x0 < p.w * 0.3).sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0);
    for (const it of its) {
      const m = /^(\d{1,3})(?=\D|$)\s*(.*)$/s.exec(it.s.trim());
      if (!m) continue;
      const v = +m[1], rest = m[2];
      const glued = rest.length > 0;
      if (!(it.bold || glued)) continue;
      if (v !== expect && !(v > expect && v - expect <= 2 && it.bold && !glued)) continue;
      if (v > expect) for (let g = expect; g < v; g++) gaps.push(g);
      found.push({ n: v, pi, item: it, rest, y0: it.y0, glued });
      expect = v + 1;
    }
  }
  return { found, gaps };
}

/* ------------------------------------------------------------------ type from wording */

const CT_RULES = [
  ['main conclusion', /\bmain (conclusion|point)\b|\boverall conclusion\b/],
  ['principle', /\bprinciple\b/],
  ['matching arguments', /\bparallel|similar (in structure|reasoning|flaw|pattern|error)|same (flawed |faulty )?(pattern|reasoning|structure|flaw|error)|most closely (matches|resembles|parallels)|\bexactly the same/],
  ['flaw', /\bflaw|\bfallac|error in (the )?reasoning|reasoning error|weakness in/],
  ['assumption', /\bassumption\b|\bassumes?\b/],
  ['strengthen', /\bstrengthen|\bsupports? the (above |preceding )?(argument|conclusion)|add(s)? (the )?most (support|weight)/],
  ['weaken', /\bweaken|\bundermine|cast(s)? (the )?most doubt/],
  ['drawing a conclusion', /best supported by|supported by the (above )?(passage|argument|statements?)|drawn as a conclusion|conclusion (that )?(can|could|may) (be )?(properly |reliably )?drawn|can be (properly )?concluded|\bfollows? (logically |most closely )?from|\bconclusion\b/],
  ['explanation', /\bexplain|\bresolve|\bparadox|\breconcile/],
];

/**
 * Critical Thinking type from the wording of the question, or null (which means
 * Problem Solving: a number to find). PS subtypes need AI and are not set here.
 * @param {string} text  the question sentence (not the argument)
 * @returns {string|null}
 */
export function ctType(text) {
  const t = String(text || '').toLowerCase();
  for (const [name, re] of CT_RULES) if (re.test(t)) return name;
  return null;
}

/* ------------------------------------------------------------------ tables, figures */

function cluster(boxes, tol) {
  const par = boxes.map((_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (touches(boxes[i], boxes[j], tol)) par[find(i)] = find(j);
  const groups = new Map();
  boxes.forEach((b, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(b); });
  return [...groups.values()];
}

function uniq(vals, tol) {
  const s = [...vals].sort((a, b) => a - b), out = [];
  for (const v of s) { if (out.length && v - out[out.length - 1].last <= tol) { out[out.length - 1].last = v; out[out.length - 1].sum += v; out[out.length - 1].n++; } else out.push({ last: v, sum: v, n: 1 }); }
  return out.map((o) => o.sum / o.n);
}

/**
 * Real tables from ruling lines. A cluster of lines is a table only when it has
 * at least two horizontal and two vertical rules and its cells hold words (a
 * drawn grid of empty squares is a figure, not a table).
 *
 * @param {Object[]} lines  ruling lines in the region
 * @param {Object[]} items  text runs in the region
 * @param {number} body
 * @returns {{ box: Object, cells: string[][], flags: string[] }[]}
 */
export function findTables(lines, items, body) {
  const tables = [];
  for (const g of cluster(lines, 1.5)) {
    const hs = g.filter((l) => (l.x1 - l.x0) >= (l.y1 - l.y0));
    const vs = g.filter((l) => (l.x1 - l.x0) < (l.y1 - l.y0));
    if (hs.length < 2 || vs.length < 2) continue;
    const box = union(g);
    const ys = uniq(hs.map(cy), 1.5), xs = uniq(vs.map(cx), 1.5);
    if (ys.length < 2 || xs.length < 2) continue;
    const rows = ys.length - 1, cols = xs.length - 1;
    const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => []));
    const inTable = items.filter((it) => cx(it) >= box.x0 - 1 && cx(it) <= box.x1 + 1 && cy(it) >= box.y0 - 1 && cy(it) <= box.y1 + 1);
    const flags = [];
    for (const it of inTable) {
      let c = xs.findIndex((x, k) => k < cols && cx(it) >= x - 1.5 && cx(it) < xs[k + 1] + 0.5);
      let r = ys.findIndex((y, k) => k < rows && cy(it) >= y - 1.5 && cy(it) < ys[k + 1] + 0.5);
      if (c < 0 || r < 0) continue;
      grid[r][c].push(it);
      let span = 0;
      for (let k = 0; k < cols; k++) {
        const ov = Math.min(it.x1, xs[k + 1]) - Math.max(it.x0, xs[k]);
        if (ov > 3) span++;
      }
      if (span >= 2 && !it.rot) flags.push('a table header spans several columns: kept in one cell');
    }
    const filled = grid.flat().filter((c) => c.length).length;
    if (rows * cols < 4 || filled < rows * cols * 0.4) continue;
    let cells = grid.map((row) => row.map((c) => buildLines(c, body).map((l) => l.text).join(' ').trim()));
    // drop rows and columns with nothing in them (a spanning rule leaves some)
    cells = cells.filter((row) => row.some((c) => c !== ''));
    const keep = cells[0] ? cells[0].map((_, k) => cells.some((row) => row[k] !== '')) : [];
    cells = cells.map((row) => row.filter((_, k) => keep[k]));
    tables.push({ box, cells, flags: [...new Set(flags)] });
  }
  return tables.sort((a, b) => a.box.y0 - b.box.y0);
}

/**
 * Drawings that are not tables, grouped by vertical gaps so that a figure above
 * the words and picture options below them stay apart. Words that belong to a
 * drawing (axis labels, "Top") are pulled into its box.
 *
 * @param {Object[]} graphics  shapes and leftover lines
 * @param {Object[]} items     text runs in the region (not in a table)
 * @param {number} body
 * @returns {{ box: Object, itemIdx: number[] }[]}
 */
export function findFigures(graphics, items, body) {
  const gs = graphics.filter((g) => g.img || Math.max(g.x1 - g.x0, g.y1 - g.y0) >= 3);
  if (!gs.length) return [];
  const sorted = [...gs].sort((a, b) => a.y0 - b.y0);
  const groups = [];
  for (const g of sorted) {
    const last = groups[groups.length - 1];
    if (last && g.y0 - last.box.y1 <= 9) { last.list.push(g); last.box = union([last.box, g]); } else groups.push({ list: [g], box: union([g]) });
  }
  const out = [];
  for (const grp of groups) {
    let box = { ...grp.box };
    const take = new Set();
    for (let round = 0; round < 3; round++) {
      let grew = false;
      items.forEach((it, i) => {
        if (take.has(i)) return;
        const near = it.x1 >= box.x0 - 2 && it.x0 <= box.x1 + 2 && it.y1 >= box.y0 - 2 && it.y0 <= box.y1 + 2;
        const alone = !items.some((o, j) => j !== i && Math.abs(o.y1 - it.y1) < 3 && Math.max(o.x0 - it.x1, it.x0 - o.x1) < 25);
        const label = ((it.s.trim().length <= 8 && alone) || it.fs < body * 0.95 || it.rot) && it.x1 >= box.x0 - 4 && it.x0 <= box.x1 + 4 && it.y1 >= box.y0 - 14 && it.y0 <= box.y1 + 14;
        if (near || label) { take.add(i); box = union([box, it]); grew = true; }
      });
      if (!grew) break;
    }
    const w = box.x1 - box.x0, h = box.y1 - box.y0;
    const hasImg = grp.list.some((g) => g.img);
    if (!hasImg && (Math.min(w, h) < 3 || Math.max(w, h) < 12)) continue;
    out.push({ box, itemIdx: [...take] });
  }
  return out;
}

/* ------------------------------------------------------------------ one question */

function readingOrder(a, b) { return a.seg - b.seg || a.row - b.row || a.x0 - b.x0; }

/**
 * Build one question from its segments (the parts of pages it occupies).
 */
function buildQuestion(num, segs, pages, body, numItems) {
  const flags = [];
  const entries = [];   // { seg, item }
  const gfx = [];       // { seg, g, line? }
  segs.forEach((sg, si) => {
    const p = pages[sg.pi];
    for (const it of usableItems(p)) {
      if (numItems.has(it)) continue;
      if (cy(it) >= sg.top && cy(it) < sg.bot) entries.push({ seg: si, it });
    }
    const g = usableGraphics(p);
    for (const l of g.lines) if (cy(l) >= sg.top && cy(l) < sg.bot) gfx.push({ seg: si, g: l, line: true });
    for (const s of g.shapes) if (cy(s) >= sg.top && cy(s) < sg.bot) gfx.push({ seg: si, g: s, line: false });
  });
  // the number's own run, split off if it was glued to text
  const first = segs[0];
  const place = { page: pages[first.pi].n };

  /* ---- options: bold A-E ---- */
  const letterCand = entries.filter((e) => e.it.bold && !e.it.rot && /^[A-E]$/.test(e.it.s.trim()));
  const ordered = [...letterCand].sort((a, b) => a.seg - b.seg || a.it.y1 - b.it.y1 || a.it.x0 - b.it.x0);
  // rows: letters on one baseline are one row, left to right
  const rowsOf = [];
  for (const e of ordered) {
    const r = rowsOf.find((r0) => r0.seg === e.seg && Math.abs(r0.y1 - e.it.y1) <= body * 0.6);
    if (r) r.list.push(e); else rowsOf.push({ seg: e.seg, y1: e.it.y1, list: [e] });
  }
  const flat = rowsOf.flatMap((r) => r.list.sort((a, b) => a.it.x0 - b.it.x0));
  let chosen = [];
  for (let s = flat.length - 1; s >= 0; s--) {
    if (flat[s].it.s.trim() !== 'A') continue;
    const seq = [flat[s]];
    for (let k = s + 1; k < flat.length; k++) {
      const want = OPT_LETTERS[seq.length];
      if (want && flat[k].it.s.trim() === want) seq.push(flat[k]);
    }
    if (seq.length >= 2) { chosen = seq; break; }
  }
  const options = {};
  const optionImages = {};
  const optBoxes = {};
  let optTop = null;      // { seg, y } where the options start
  if (chosen.length) {
    const rowKey = (e) => `${e.seg}:${rowsOf.findIndex((r) => r.list.includes(e))}`;
    const rowList = [];
    for (const e of chosen) { const k = rowKey(e); let r = rowList.find((x) => x.k === k); if (!r) { r = { k, seg: e.seg, y0: e.it.y0, list: [] }; rowList.push(r); } r.list.push(e); }
    rowList.sort((a, b) => a.seg - b.seg || a.y0 - b.y0);
    optTop = { seg: rowList[0].seg, y: Math.min(...rowList[0].list.map((e) => e.it.y0)) - 2 };
    const pageW = pages[segs[0].pi].w;
    rowList.forEach((row, ri) => {
      const nextRow = rowList[ri + 1];
      row.list.sort((a, b) => a.it.x0 - b.it.x0);
      row.list.forEach((e, ci) => {
        const sg = segs[e.seg], pg = pages[sg.pi];
        const letterTop = e.it.y0 - 2;
        const bottom = nextRow && nextRow.seg === row.seg ? Math.min(...nextRow.list.map((n) => n.it.y0)) - 2 : (Number.isFinite(sg.bot) ? sg.bot : pg.h * 0.925);
        const nextCol = row.list[ci + 1];
        const cell = { x0: e.it.x0 - 3, x1: nextCol ? nextCol.it.x0 - 3 : pg.w, y0: letterTop, y1: bottom };
        const letter = e.it.s.trim();
        const cellItems = entries.filter((o) => o.seg === e.seg && o.it !== e.it && inside(o.it, cell) && !chosen.includes(o));
        const cellG = gfx.filter((o) => o.seg === e.seg && inside(o.g, cell));
        let gbox = cellG.length ? union(cellG.map((o) => o.g)) : null;
        // words that belong to the drawing: inside it, or short and close to it
        let textIts = cellItems.map((o) => o.it);
        let picTexts = [];
        if (gbox) {
          // ruling lines around words are a table row, not a picture: the words are the option
          const big = (gbox.x1 - gbox.x0) >= 6 && (gbox.y1 - gbox.y0) >= 6 && (cellG.some((o) => !o.line) || !textIts.length);
          if (big) {
            picTexts = textIts.filter((it) => (it.s.trim().length <= 6 || it.rot || it.fs < body * 0.95) && it.x1 >= gbox.x0 - 4 && it.x0 <= gbox.x1 + 4 && it.y1 >= gbox.y0 - 14 && it.y0 <= gbox.y1 + 14);
            textIts = textIts.filter((it) => !picTexts.includes(it));
          } else gbox = null;
        }
        const txt = buildLines(textIts, body).map((l) => l.text).join(' ').trim();
        if (gbox) {
          const crop = union([e.it, gbox, ...picTexts]);
          optionImages[letter] = { page: pg.n, box: crop, seg: e.seg, pageIdx: sg.pi };
          options[letter] = txt;
          if (txt) flags.push(`option ${letter} is a picture with words beside it: words kept as text`);
        } else options[letter] = txt;
        optBoxes[letter] = cell;
      });
    });
  }
  const nOpts = Object.keys(options).length;
  if (nOpts === 0) flags.push('no options found');
  else if (nOpts < 5) flags.push(`found ${nOpts} options, a TSA question has 5`);

  /* ---- stem region ---- */
  const beforeOpts = (seg, y) => !optTop || seg < optTop.seg || (seg === optTop.seg && y < optTop.y);
  const stemItems = entries.filter((e) => beforeOpts(e.seg, cy(e.it)) && !chosen.includes(e));
  const stemG = gfx.filter((o) => beforeOpts(o.seg, cy(o.g)));

  const tables = [];       // { seg, box, cells }
  const figures = [];      // { seg, box }
  const usedItems = new Set();
  const usedG = new Set();
  segs.forEach((sg, si) => {
    const its = stemItems.filter((e) => e.seg === si).map((e) => e.it);
    const gl = stemG.filter((o) => o.seg === si);
    const rules = gl.filter((o) => o.line).map((o) => o.g);
    for (const t of findTables(rules, its, body)) {
      tables.push({ seg: si, box: t.box, cells: t.cells });
      flags.push(...t.flags);
      its.filter((it) => inside(it, { x0: t.box.x0 - 1, x1: t.box.x1 + 1, y0: t.box.y0 - 1, y1: t.box.y1 + 1 })).forEach((it) => usedItems.add(it));
      gl.filter((o) => inside(o.g, { x0: t.box.x0 - 1, x1: t.box.x1 + 1, y0: t.box.y0 - 1, y1: t.box.y1 + 1 })).forEach((o) => usedG.add(o));
    }
    const restG = gl.filter((o) => !usedG.has(o)).map((o) => o.g);
    const restIts = its.filter((it) => !usedItems.has(it));
    for (const f of findFigures(restG, restIts, body)) {
      figures.push({ seg: si, box: f.box });
      f.itemIdx.forEach((i) => usedItems.add(restIts[i]));
    }
  });

  /* ---- text ---- */
  const textLines = [];
  segs.forEach((sg, si) => {
    const its = stemItems.filter((e) => e.seg === si && !usedItems.has(e.it)).map((e) => e.it);
    for (const l of buildLines(its, body)) textLines.push({ ...l, seg: si });
  });
  tables.forEach((t, k) => textLines.push({ ...t.box, y1: t.box.y0, text: '', seg: t.seg, table: k }));
  textLines.sort((a, b) => a.seg - b.seg || a.y1 - b.y1);
  const paras = paragraphs(textLines, body);

  // a footnote under a table stays in the text: say so
  tables.forEach((t, k) => {
    const li = textLines.findIndex((l) => l.table === k);
    const nxt = textLines[li + 1];
    if (nxt && nxt.seg === t.seg && nxt.y0 - t.box.y1 < body * 1.6 && (/^[*†‡]/.test(nxt.text) || nxt.fs < body * 0.92)) flags.push('a table footnote is kept in the question text');
  });

  /* ---- CT: split the argument from the question ---- */
  const textParas = paras.filter((p) => p.table === undefined);
  let stimulus = null, text;
  const lastText = textParas[textParas.length - 1];
  const type = lastText ? ctType(lastText.text) : null;
  if (type && textParas.length >= 2 && lastText) {
    const cut = paras.lastIndexOf(lastText);
    stimulus = paras.slice(0, cut).map((p) => p.text).join('\n\n');
    text = lastText.text;
  } else text = paras.map((p) => p.text).join('\n\n');
  if (!text) { text = stimulus ? '' : ''; }
  if (type && !stimulus) flags.push('Critical Thinking question without an argument above it');

  /* ---- place of the question on its first page ---- */
  const allBoxes = [...entries.filter((e) => e.seg === 0).map((e) => e.it), ...gfx.filter((o) => o.seg === 0).map((o) => o.g)];
  const qbox = union(allBoxes) || { x0: 0, y0: 0, x1: 1, y1: 1 };
  place.box = qbox;
  place.pageIdx = segs[0].pi;

  return {
    n: num, place, text, stimulus, options, optionImages, tables: tables.map((t) => t.cells),
    tableBoxes: tables.map((t) => ({ seg: t.seg, pageIdx: segs[t.seg].pi, page: pages[segs[t.seg].pi].n, box: t.box })),
    figures: figures.map((f) => ({ pageIdx: segs[f.seg].pi, page: pages[segs[f.seg].pi].n, box: f.box })),
    skill: type ? 'CT' : 'PS', ctype: type, flags: [...new Set(flags)],
    pages: segs.map((s) => pages[s.pi].n),
  };
}

/* ------------------------------------------------------------------ the paper */

function hasContent(page, top, bot) {
  const its = usableItems(page).filter((i) => cy(i) >= top && cy(i) < bot);
  if (its.length) return true;
  const g = usableGraphics(page);
  return [...g.lines, ...g.shapes].some((b) => cy(b) >= top && cy(b) < bot);
}

/**
 * @param {Object[]} pages  the page model, every page of the file in order
 * @returns {{
 *   questions: Object[], answers: Object<number,string>, expected: number,
 *   missing: number[], flags: string[], keyPage: number,
 * }}
 */
export function parsePaper(rawPages) {
  const flags = [];
  // 1. fonts that give glyph ids instead of letters are decoded, or the file is refused; running headers and footers go
  const dec = decodeFonts(rawPages);
  if (dec.refused) {
    return { questions: [], answers: {}, expected: 0, missing: [], flags: [], keyPage: -1, titleYear: null, pageSizes: [], refused: dec.refused, decoded: dec.decoded, borderline: false };
  }
  const pages = dropRunning(dec.pages).pages;
  if (dec.unmapped.length) flags.push(`${dec.unmapped.length} sign${dec.unmapped.length > 1 ? 's' : ''} in decoded text could not be mapped (U+${dec.unmapped.map((c) => c.toString(16).toUpperCase().padStart(4, '0')).join(', U+')})`);
  const body = bodyFontSize(pages);
  const key = parseAnswerKey(pages, body);
  const qPages = key.firstPage >= 0 ? pages.slice(0, key.firstPage) : pages;
  if (key.firstPage < 0) flags.push('no answer key found in the file');
  const { found, gaps } = findQuestionNumbers(qPages, body);
  const numItems = new Set(found.map((f) => f.item));
  // a number glued to its first word: the rest of that run is body text
  const restItems = [];
  for (const f of found) {
    if (f.glued) {
      const it = f.item, k = it.s.trim().length || 1, digits = String(f.n).length;
      const frac = digits / k;
      const rest = { ...it, s: f.rest, x0: it.x0 + (it.x1 - it.x0) * frac, bold: false };
      restItems.push([f.item, rest]);
    }
  }
  for (const [orig, rest] of restItems) { const p = qPages.find((pp) => pp.items.includes(orig)); if (p) p.items.push(rest); }

  const questions = [];
  for (let i = 0; i < found.length; i++) {
    const cur = found[i], next = found[i + 1];
    const segs = [];
    const endPi = next ? next.pi : qPages.length - 1;
    for (let pj = cur.pi; pj <= endPi; pj++) {
      const top = pj === cur.pi ? cur.y0 - 2 : -Infinity;
      const bot = next && pj === next.pi ? next.y0 - 2 : Infinity;
      if (pj === cur.pi) { segs.push({ pi: pj, top, bot }); continue; }
      if (hasContent(qPages[pj], top, bot)) segs.push({ pi: pj, top, bot });
      else if (!(next && pj === next.pi)) break;
    }
    const q = buildQuestion(cur.n, segs, qPages, body, numItems);
    if (cur.glued) { /* split number: nothing to flag, it is the rule */ }
    questions.push(q);
  }
  const have = new Set(questions.map((q) => q.n));
  const maxN = questions.length ? Math.max(...questions.map((q) => q.n)) : 0;
  const expected = Math.max(maxN, ...Object.keys(key.map).map(Number), 0);
  const missing = [];
  for (let n = 1; n <= expected; n++) if (!have.has(n)) missing.push(n);
  for (const g of gaps) flags.push(`question ${g} was not found, the next number was`);
  for (const q of questions) {
    if (key.map[q.n]) {
      q.answer = key.map[q.n];
      if (q.options && Object.keys(q.options).length && !(q.answer in q.options)) q.flags.push(`the key says ${q.answer}, which is not one of the options found`);
    } else { q.answer = null; if (key.firstPage >= 0) q.flags.push('no answer for this question in the key'); }
  }
  // the year printed in the PDF (the commonest one on the first pages: "(c) UCLES 2017", the date line)
  const years = new Map();
  for (const p of pages.slice(0, 3)) for (const it of p.items) for (const m of it.s.matchAll(/(?:^|\D)((?:19|20)\d{2})(?!\d)/g)) years.set(+m[1], (years.get(+m[1]) || 0) + 1);
  let titleYear = null, ymax = 0;
  for (const [y, n] of years) if (n > ymax) { titleYear = y; ymax = n; }
  if (dec.borderline) for (const q of questions) q.flags.push('the text was decoded from a font without a letter map and the match is borderline: check it against the page');
  return { questions, answers: key.map, expected, missing, flags, keyPage: key.firstPage, titleYear, decoded: dec.decoded, borderline: dec.borderline, pageSizes: pages.map((p) => ({ n: p.n, w: p.w, h: p.h })) };
}
