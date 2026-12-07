/**
 * world/ingest/decode.js — text that pdf.js cannot read, and page furniture.
 *
 * Some PDFs embed a subset TrueType font as a CID font (Identity-H) and no
 * ToUnicode map. pdf.js then returns glyph ids instead of characters. In the
 * papers seen so far the ids are the standard glyph order: space is glyph 3 and
 * the ASCII range follows one after the other, so `glyph id + 29` is the
 * character ("7KLV\u0003ZHHN" is "This week"). This file finds such fonts by what
 * their text looks like, finds the offset that makes it read as English, and
 * decodes ONLY those fonts. A font that already reads fine is never touched.
 *
 * Pure: it reads the page model (items carry `font`, `fname`, `comp`) and returns
 * new pages; nothing is changed in place.
 *
 * How a font is judged (per font, over all its text):
 *   - evidence of garbage: control characters among the text (the space glyph),
 *     or long runs of letters with no spaces and almost no common English words
 *   - a decode is kept when the best offset makes at least 30% of the words
 *     common English words and beats the raw text by 20 points
 *   - below 45% it is kept but marked borderline
 *   - a font with too little text to judge (the bold A-E letters, the question
 *     numbers) takes the document's offset when its raw text is clearly not
 *     readable and the decoded text is
 *   - a font that is garbage and cannot be decoded refuses the file when it holds
 *     more than 3% of its text
 */

/** The most common English words: enough to tell a decode from noise, not a dictionary. */
const COMMON = new Set(('the of and to in is that it for as with was on be by at this are or from an have not but they which one all their can has ' +
  'more if what when who will would there been we he she you his her so no do than then them these its our also may such only other into some any ' +
  'about out up how time two first new use like over your said could each many most both between after before because while where those must ' +
  'should does did were had people number number following which than per each').split(/\s+/));

/** Glyph ids above the ASCII run that were seen decoded to a sign (standard Mac glyph order, corrected by what the papers show). */
const HIGH = {
  131: '°', 132: '¢', 133: '£', 134: '§', 135: '•', 136: '¶', 137: 'ß', 138: '®', 139: '©', 140: '™',
  177: '–', 178: '—', 179: '“', 180: '”', 181: '‘', 182: '’', 183: '÷',
  956: '“',   // pdf.js hands back U+03BC for the opening double quote in these fonts
};

/** Offsets to try: the standard one first, then its neighbours, then the rest. Ties go to the earlier one. */
const OFFSETS = [29, 31, 3, 28, 30, 32, ...Array.from({ length: 96 }, (_, i) => i + 1).filter((o) => ![29, 31, 3, 28, 30, 32].includes(o))];

/** Words that are common English, as a share of the words of 2+ letters (0 when there are fewer than 8 words). */
export function wordHits(text) {
  const t = (String(text).toLowerCase().match(/[a-z']+/g) || []).filter((w) => w.length >= 2);
  if (t.length < 8) return 0;
  return t.filter((w) => COMMON.has(w)).length / t.length;
}

/**
 * @param {string} s
 * @param {number} offset
 * @returns {{ text: string, unmapped: number[] }} glyph ids 3..(126-offset) shifted; known signs mapped; the rest kept and reported
 */
export function shiftText(s, offset) {
  let out = '';
  const unmapped = [];
  const top = Math.min(126 - offset, 97);
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (offset === 29 && c === 32) out += '\u0002';   // see below: an apostrophe, a real "=", or a space pdf.js put in
    else if (c >= 3 && c <= top) out += String.fromCharCode(c + offset);
    else if (offset === 29 && HIGH[c]) out += HIGH[c];
    else if (c < 3) out += ' ';
    else { out += ch; if (c > 126) unmapped.push(c); }
  }
  // pdf.js hands back a plain space (U+0020) for the glyphs it cannot name: in these fonts the straight
  // apostrophe, both parentheses and the equals sign. The real space is glyph 3 (U+0003). So a U+0020 is guessed
  // from its neighbours: between two letters an apostrophe; after a space and before text a "(";
  // between two spaces an "="; before a space or at the end a ")" if a "(" is open, a plural apostrophe
  // after a letter, and otherwise the plain space pdf.js adds where a run ends.
  const L = /[A-Za-z]/;
  const marks = [];
  for (let k = 0; k < out.length; k++) if (out[k] === '\u0002') marks.push(k);
  const chars = out.split('');
  const kind = new Map();
  let pending = null;
  for (const k of marks) {
    const a = out[k - 1], b = out[k + 1];
    const aSp = a === undefined || a === ' ' || a === '\u0002', bSp = b === undefined || b === ' ' || b === '\u0002';
    if (!aSp && /[A-Za-z0-9]/.test(a) && b !== undefined && L.test(b)) {
      // "it's" -- unless it is the "(" of "word(s)": a second mark follows within a few letters
      const rest = out.slice(k + 1, k + 6), n = rest.indexOf('\u0002');
      if (n > -1 && !L.test(rest[n + 1] || ' ')) { kind.set(k, 'open'); pending = k; } else kind.set(k, 'apos');
    } else if (aSp && a === ' ' && b === ' ') kind.set(k, 'eq');
    else if (aSp && !bSp) { kind.set(k, 'open?'); pending = k; }
    else if (!aSp) {
      if (pending !== null) { kind.set(pending, 'open'); kind.set(k, 'close'); pending = null; }
      else kind.set(k, a !== undefined && L.test(a) && bSp ? 'apos' : 'space');
    } else kind.set(k, 'space');
  }
  for (const k of marks) {
    const v = kind.get(k);
    chars[k] = v === 'apos' ? "'" : v === 'eq' ? '=' : v === 'open' ? '(' : v === 'close' ? ')' : ' ';
  }
  out = chars.join('');
  return { text: out, unmapped };
}

function stats(sample) {
  const len = sample.length || 1;
  let ctrl = 0, alnumSpace = 0, letters = 0;
  for (const ch of sample) {
    const c = ch.codePointAt(0);
    if (c < 0x20 && c !== 10 && c !== 9) ctrl++;
    if (/[A-Za-z0-9 .,;:'"()\-\/%+=]/.test(ch)) alnumSpace++;
    if (/[A-Za-z]/.test(ch)) letters++;
  }
  const toks = sample.match(/[A-Za-z]+/g) || [];
  const avgTok = toks.length ? toks.reduce((a, t) => a + t.length, 0) / toks.length : 0;
  return { len, ctrl: ctrl / len, readable: ctrl === 0 && alnumSpace / len >= 0.8, letters, hits: wordHits(sample), avgTok };
}

/** Does this font's text look like glyph ids? */
function looksGarbage(st) {
  return st.ctrl > 0.02 || (st.letters >= 60 && st.avgTok > 14 && st.hits < 0.08);
}

/** Would the decode check call this stored text glyph-id garbage? (used on papers already in the bank) */
export function textLooksGarbage(text) {
  return looksGarbage(stats(String(text || '')));
}

/**
 * Decode the fonts that need it.
 * @param {Object[]} pages  page model with items { s, font, fname, comp }
 * @returns {{
 *   pages: Object[], decoded: {font:string, offset:number, score:number, borderline:boolean, chars:number}[],
 *   garbage: {font:string, chars:number, share:number}[], refused: string|null, unmapped: number[], borderline: boolean,
 * }}
 */
export function decodeFonts(pages) {
  const fonts = new Map();
  let total = 0;
  for (const p of pages) for (const it of p.items) {
    if (!it.font) continue;
    let f = fonts.get(it.font);
    if (!f) fonts.set(it.font, f = { id: it.font, name: it.fname || it.font, comp: !!it.comp, text: [], chars: 0 });
    f.text.push(it.s); f.chars += it.s.length; total += it.s.length;
  }
  const decoded = [], garbage = [];
  const small = [];
  for (const f of fonts.values()) {
    const sample = f.text.join('\n');
    const st = stats(sample);
    f.st = st;
    if (!looksGarbage(st)) { f.state = 'ok'; continue; }
    let best = { off: 0, hits: -1 };
    for (const off of OFFSETS) {
      const h = wordHits(f.text.map((x) => shiftText(x, off).text).join(' '));
      if (h > best.hits) best = { off, hits: h };
    }
    if (best.hits >= 0.3 && best.hits >= st.hits + 0.2) {
      f.state = 'decoded'; f.offset = best.off; f.score = best.hits;
      decoded.push({ font: f.name, offset: best.off, score: Math.round(best.hits * 100) / 100, borderline: best.hits < 0.45, chars: f.chars });
    } else small.push(f);
  }
  // fonts with too little text to judge take the document's offset when that clearly helps
  const counts = new Map();
  for (const f of fonts.values()) if (f.state === 'decoded') counts.set(f.offset, (counts.get(f.offset) || 0) + f.chars);
  const docOffset = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  for (const f of small) {
    if (docOffset && !f.st.readable) {
      const d = shiftText(f.text.join('\u0001'), docOffset[0]);
      if (stats(d.text).readable) { f.state = 'decoded'; f.offset = docOffset[0]; f.score = null; decoded.push({ font: f.name, offset: docOffset[0], score: null, borderline: false, chars: f.chars }); continue; }
    }
    f.state = 'garbage'; garbage.push({ font: f.name, chars: f.chars });
  }
  for (const g of garbage) g.share = total ? g.chars / total : 0;
  const bad = garbage.reduce((a, g) => a + g.chars, 0);
  const refused = total && bad / total > 0.03
    ? 'the question pages use a font without a letter map and couldn’t be decoded' : null;

  const unmapped = new Set();
  const out = pages.map((p) => ({
    ...p,
    items: p.items.map((it) => {
      const f = it.font && fonts.get(it.font);
      if (!f || f.state !== 'decoded') return it;
      const d = shiftText(it.s, f.offset);
      d.unmapped.forEach((c) => unmapped.add(c));
      return { ...it, s: d.text };
    }),
  }));
  return { pages: out, decoded, garbage, refused, unmapped: [...unmapped], borderline: decoded.some((d) => d.borderline) };
}

/**
 * Running headers and footers: text that sits at the same place in the top or
 * bottom band on at least 40% of the pages ("TSAOxford2012 Page 15 / 32": the
 * digits are ignored when comparing). Only text with letters is dropped, so a
 * question number at a fixed place is never taken for furniture.
 * @param {Object[]} pages
 * @returns {{ pages: Object[], dropped: number }}
 */
export function dropRunning(pages) {
  if (pages.length < 5) return { pages, dropped: 0 };
  const keyOf = (it, p) => `${it.s.trim().replace(/\d+/g, '#')}|${Math.round(it.x0 / 6)}|${Math.round(it.y1 / 4)}|${it.y1 < p.h / 2 ? 't' : 'b'}`;
  const inBand = (it, p) => it.y1 < p.h * 0.12 || it.y1 > p.h * 0.88;
  const seen = new Map();
  for (const p of pages) {
    const here = new Set();
    for (const it of p.items) if (inBand(it, p) && /[A-Za-z]{3}/.test(it.s)) here.add(keyOf(it, p));
    for (const k of here) seen.set(k, (seen.get(k) || 0) + 1);
  }
  const need = Math.max(3, Math.ceil(pages.length * 0.4));
  let dropped = 0;
  const out = pages.map((p) => ({
    ...p,
    items: p.items.filter((it) => {
      if (inBand(it, p) && /[A-Za-z]{3}/.test(it.s) && (seen.get(keyOf(it, p)) || 0) >= need) { dropped++; return false; }
      return true;
    }),
  }));
  return { pages: out, dropped };
}
