/**
 * desk/text.js — maths inside hand-typed text.
 *
 * He types `x^2`, `sqrt(3)`, `(a+b)/(c)`, `pi`, `<=` into a text box on the
 * board and it comes out looking like maths. This is the whole of that: a
 * tokeniser, a tiny parser, a layout pass that returns boxes with their own
 * `draw`, and a cache so that measuring the same line twice is free.
 *
 * It is pure layout. It knows nothing about the board, the camera, the
 * selection or the text tool's editor — it takes a string and a font size and
 * gives back something with a width, a height and a way to paint itself, which
 * is why both the renderer and `getBounds` can call it.
 *
 * MATH_TRIGGER is the cheap test that decides whether a line is worth parsing
 * at all; a line without any of those characters goes straight to plain text.
 *
 * Moved out of app.js at section 6 step 8, unchanged. The text *tool* — the
 * editor box, the symbol bar, committing what he typed — stays in app.js and
 * goes with the UI at step 11.
 */

/* ==================== MATH IN TEXT: x^2, sqrt(3), (a+b)/(c), pi, <= ==================== */
export var MATH_TRIGGER = /[\^_\/]|sqrt|\bpi\b|\btheta\b|<=|>=|!=|\+-|\binf\b|\bdeg\b|->/;
var MATH_WORDS = { pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', deg: '°', inf: '∞', Delta: 'Δ', delta: 'δ', degrees: '°' };
var MATH_OPS = [['<=', '≤'], ['>=', '≥'], ['!=', '≠'], ['+-', '±'], ['->', '→'], ['*', '·']];
// The canvas used only to measure text. Made on first use, not when the
// module is read, so this file imports in Node (tools/check.mjs) too.
var mc = null;
var measurer = () => (mc || (mc = document.createElement('canvas').getContext('2d')));
var mFont = (s) => `600 ${s}px Inter, sans-serif`;
function mText(s, size) {
  var m = measurer();
  m.font = mFont(size);
  return { w: m.measureText(s).width, asc: size * 0.76, desc: size * 0.22, draw(c, x, y) { c.font = mFont(size); c.fillText(s, x, y); } };
}
function mRow(items) {
  let w = 0, asc = 0, desc = 0;
  items.forEach(b => { w += b.w; asc = Math.max(asc, b.asc); desc = Math.max(desc, b.desc); });
  return { w, asc, desc, draw(c, x, y) { let cx = x; items.forEach(b => { b.draw(c, cx, y); cx += b.w; }); } };
}
function mSup(base, ex, size, sub) {
  const sh = sub ? -size * 0.24 : size * 0.42;
  return { w: base.w + ex.w + size * 0.05, asc: Math.max(base.asc, ex.asc + sh), desc: Math.max(base.desc, ex.desc - sh),
    draw(c, x, y) { base.draw(c, x, y); ex.draw(c, x + base.w + size * 0.03, y - sh); } };
}
function mFrac(num, den, size) {
  const ax = size * 0.28, g = size * 0.14, lw = Math.max(1, size * 0.065), w = Math.max(num.w, den.w) + size * 0.26;
  return { w, asc: ax + g + num.desc + num.asc, desc: Math.max(0, den.asc + den.desc + g - ax),
    draw(c, x, y) {
      const y0 = y - ax;
      c.fillRect(x + size * 0.07, y0 - lw / 2, w - size * 0.14, lw);
      num.draw(c, x + (w - num.w) / 2, y0 - g - num.desc);
      den.draw(c, x + (w - den.w) / 2, y0 + g + den.asc);
    } };
}
function mSqrt(inner, size) {
  const pad = size * 0.52, top = inner.asc + size * 0.14, lw = Math.max(1, size * 0.065), desc = Math.max(inner.desc, size * 0.12);
  const w = pad + inner.w + size * 0.1;
  return { w, asc: top + lw, desc,
    draw(c, x, y) {
      c.save(); c.strokeStyle = c.fillStyle; c.lineWidth = lw; c.lineJoin = 'round'; c.lineCap = 'round';
      c.beginPath(); c.moveTo(x + size * 0.04, y - size * 0.26); c.lineTo(x + size * 0.14, y - size * 0.32);
      c.lineTo(x + size * 0.27, y + desc * 0.8); c.lineTo(x + pad - size * 0.05, y - top); c.lineTo(x + w, y - top); c.stroke(); c.restore();
      inner.draw(c, x + pad, y);
    } };
}
function mParen(inner, size) {
  const ps = Math.max(size, (inner.asc + inner.desc) * 0.95), yc = (inner.asc - inner.desc) / 2;
  const o = mText('(', ps), cl = mText(')', ps), dy = -yc + 0.27 * ps;
  return { w: o.w + inner.w + cl.w, asc: Math.max(inner.asc, yc + 0.5 * ps), desc: Math.max(inner.desc, 0.5 * ps - yc),
    draw(c, x, y) { o.draw(c, x, y + dy); inner.draw(c, x + o.w, y); cl.draw(c, x + o.w + inner.w, y + dy); } };
}
function mTokens(s) {
  const t = []; let i = 0;
  const word = (wd) => {
    while (wd) {
      if (wd.startsWith('sqrt')) { t.push({ k: 'sqrt' }); wd = wd.slice(4); continue; }
      const gk = Object.keys(MATH_WORDS).sort((a, b) => b.length - a.length).find(k => wd === k);
      if (gk) { t.push({ k: 'var', v: MATH_WORDS[gk] }); return; }
      t.push({ k: wd.length === 1 ? 'var' : 'word', v: wd }); return;
    }
  };
  while (i < s.length) {
    const r = s.slice(i); let m;
    if ((m = r.match(/^\d+(\.\d+)?/))) { t.push({ k: 'num', v: m[0] }); i += m[0].length; continue; }
    if ((m = r.match(/^[A-Za-z]+/))) { word(m[0]); i += m[0].length; continue; }
    const op = MATH_OPS.find(([a]) => r.startsWith(a));
    if (op) { t.push({ k: 'sym', v: op[1] }); i += op[0].length; continue; }
    const ch = s[i]; t.push({ k: '()^_/'.includes(ch) ? ch : 'sym', v: ch }); i++;
  }
  return t;
}
function mAst(s) {
  const tk = mTokens(s); let i = 0;
  const fracs = (a) => {
    for (let j = 1; j < a.length - 1; j++) if (a[j].op && a[j - 1].ok && a[j + 1].ok) { a.splice(j - 1, 3, { t: 'frac', n: a[j - 1], d: a[j + 1], ok: true }); j--; }
    return a;
  };
  function prim() {
    const t = tk[i++];
    if (t.k === '(') { const c = seq(); if (tk[i] && tk[i].k === ')') i++; return { t: 'grp', c, ok: true }; }
    if (t.k === 'sqrt') { const a = (i < tk.length && tk[i].k !== ')') ? prim() : { t: 'txt', v: ' ' }; return { t: 'sqrt', a, ok: true }; }
    if (t.k === 'num' || t.k === 'var') return { t: 'txt', v: t.v, ok: true };
    if (t.k === 'word') return { t: 'txt', v: t.v, ok: t.v.length <= 2 };
    return { t: 'txt', v: t.k === 'sym' ? t.v : t.k, op: t.k === '/', ok: false };
  }
  function post() {
    let a = prim();
    while (i < tk.length && (tk[i].k === '^' || tk[i].k === '_')) {
      const k = tk[i++].k; if (i >= tk.length || tk[i].k === ')') break;
      let e;
      if (tk[i].k === 'sym' && tk[i].v === '-' && tk[i + 1] && (tk[i + 1].k === 'num' || tk[i + 1].k === 'var')) { e = { t: 'txt', v: '−' + tk[i + 1].v }; i += 2; }
      else e = prim();
      a = { t: k === '^' ? 'sup' : 'sub', b: a, e, ok: true };
    }
    return a;
  }
  function seq() { const out = []; while (i < tk.length && tk[i].k !== ')') out.push(post()); return fracs(out); }
  const all = [];
  while (i < tk.length) { all.push(...seq()); if (i < tk.length) { all.push({ t: 'txt', v: ')' }); i++; } }
  return all;
}
function mLay(n, s) {
  if (n.t === 'txt') return mText(n.v, s);
  if (n.t === 'grp') return mParen(mRow(n.c.map(x => mLay(x, s))), s);
  if (n.t === 'sqrt') return mSqrt(mInner(n.a, s), s);
  if (n.t === 'sup' || n.t === 'sub') return mSup(mLay(n.b, s), mInner(n.e, Math.max(7, s * 0.7)), s, n.t === 'sub');
  if (n.t === 'frac') return mFrac(mInner(n.n, s * 0.9), mInner(n.d, s * 0.9), s);
  return mText('', s);
}
function mInner(n, s) { return n.t === 'grp' ? mRow(n.c.map(x => mLay(x, s))) : mLay(n, s); }
var textBlockCache = new Map();
export function textBlock(text, fs) {
  const key = fs + '|' + text;
  let tb = textBlockCache.get(key);
  if (tb) return tb;
  let top = 0, w = fs * 0.6;
  const lines = String(text || '').split('\n').map(ln => {
    const box = MATH_TRIGGER.test(ln) ? mRow(mAst(ln).map(n => mLay(n, fs))) : mText(ln, fs);
    const asc = Math.max(fs * 0.95, box.asc + fs * 0.05), h = Math.max(fs * 1.32, asc + box.desc + fs * 0.25);
    const L = { box, base: top + asc }; top += h; w = Math.max(w, box.w); return L;
  });
  tb = { w: w + 8, h: top + 6, lines };
  if (textBlockCache.size > 400) textBlockCache.clear();
  textBlockCache.set(key, tb);
  return tb;
}
// his console hook for checking a layout by hand
if (typeof window !== 'undefined') window.__dbgTB = (t, f) => textBlock(t, f);
export function drawTextBlock(c, text, fs, x, y) {
  c.textBaseline = 'alphabetic';
  textBlock(text, fs).lines.forEach(L => L.box.draw(c, x + 3, y + 3 + L.base));
}
