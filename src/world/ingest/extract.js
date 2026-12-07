/**
 * world/ingest/extract.js — pdf.js in, page model out.
 *
 * The only file in the ingest that knows pdf.js. It takes an opened pdf.js
 * document (the vendored build in the browser, the legacy build in Node) and
 * returns the page model that pdf.js (the parser, next to this file) reads:
 *
 *   { n, w, h, items, lines, shapes }, y counted from the top of the page.
 *
 * Bold comes from the font's real name (`Arial-BoldMT`), which pdf.js only
 * gives when the document was opened with `fontExtraProperties: true`.
 * Drawings come from the operator list: ruling lines (a thin filled rectangle,
 * or a stroked horizontal/vertical segment) and everything else as a box.
 * Clip paths (`endPath`) are not drawings and are skipped.
 *
 * Yields to the page between pages, so a 40-page paper does not freeze it.
 */

// pdf.js operator numbers (OPS) and path-data codes (DrawOPS) as of pdfjs-dist 6.
// They are read from the library's own OPS when it is handed in; these are the fallback.
const FALLBACK_OPS = { save: 10, restore: 11, transform: 12, stroke: 20, closeStroke: 21, fill: 22, eoFill: 23, fillStroke: 24, eoFillStroke: 25, closeFillStroke: 26, closeEOFillStroke: 27, endPath: 28, constructPath: 91, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, shadingFill: 62, setStrokeGray: 56, setFillGray: 57, setStrokeRGBColor: 58, setFillRGBColor: 59, paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 83, paintSolidColorImageMask: 90 };
const PATH = { move: 0, line: 1, curve: 2, quad: 3, close: 4 };

const BOLD = /bold|black|heavy|demi|semibold/i;

const mul = (o, t) => [
  o[0] * t[0] + o[2] * t[1], o[1] * t[0] + o[3] * t[1],
  o[0] * t[2] + o[2] * t[3], o[1] * t[2] + o[3] * t[3],
  o[0] * t[4] + o[2] * t[5] + o[4], o[1] * t[4] + o[3] * t[5] + o[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Walk a constructPath data array: returns segments of straight lines, or null if it has curves. */
function straightSegments(data) {
  const segs = [];
  let i = 0, cur = null, start = null;
  while (i < data.length) {
    const op = data[i++];
    if (op === PATH.move) { cur = [data[i], data[i + 1]]; start = cur; i += 2; }
    else if (op === PATH.line) { const p = [data[i], data[i + 1]]; i += 2; if (cur) segs.push([cur, p]); cur = p; }
    else if (op === PATH.close) { if (cur && start) segs.push([cur, start]); cur = start; }
    else return null;
  }
  return segs;
}

/**
 * @param {Object} page   a pdf.js page
 * @param {Object} lib    the pdf.js module (for OPS)
 * @param {Map<string,string>} fontNames  fontName -> real name, filled as fonts are seen
 * @returns {Promise<Object>} the page model
 */
export async function extractPage(page, lib, fontNames) {
  const OPS = (lib && lib.OPS) || FALLBACK_OPS;
  const view = page.view; // [x0, y0, x1, y1]
  const w = view[2] - view[0], h = view[3] - view[1];
  const ol = await page.getOperatorList();
  const tc = await page.getTextContent();

  const items = [];
  for (const it of tc.items) {
    if (typeof it.str !== 'string' || it.str.trim() === '') continue;
    let name = fontNames.get(it.fontName);
    if (name === undefined) {
      try { const f = page.commonObjs.get(it.fontName); name = (f && f.name) || ''; fontNames.set('comp:' + it.fontName, !!(f && f.composite)); } catch { name = ''; }
      fontNames.set(it.fontName, name);
    }
    const [a, b, c, d, e, f] = it.transform;
    const fs = Math.hypot(a, b) || Math.abs(d) || it.height || 10;
    const rot = Math.abs(b) > Math.abs(a);
    let x0, x1, y0, y1;
    if (!rot) {
      x0 = e - view[0]; x1 = x0 + it.width;
      const base = h - (f - view[1]);
      y1 = base; y0 = base - fs * 0.85;
    } else {
      const len = it.width;
      const px = e - view[0], py = f - view[1];
      if (b > 0) { x0 = px - fs * 0.85; x1 = px + fs * 0.2; y0 = h - (py + len); y1 = h - py; }
      else { x0 = px - fs * 0.2; x1 = px + fs * 0.85; y0 = h - py; y1 = h - (py - len); }
    }
    items.push({ s: it.str, x0, y0, x1, y1, fs, bold: BOLD.test(name), rot, font: it.fontName, fname: name, comp: !!fontNames.get('comp:' + it.fontName) });
  }

  const lines = [], shapes = [];
  const toTop = (box) => ({ x0: box[0] - view[0], x1: box[2] - view[0], y0: h - (box[3] - view[1]), y1: h - (box[1] - view[1]) });
  let ctm = [1, 0, 0, 1, 0, 0];
  // White ink is invisible on the page: a white frame or a white background is not a drawing (some papers box every question in white lines).
  let fillWhite = false, strokeWhite = false;
  const isWhite = (a) => { const v = Array.isArray(a) ? a[0] : a; return typeof v === 'string' ? /^#f{6}$/i.test(v) : Number(v) >= 0.98; };
  const stack = [];
  const paintOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const strokeOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  // Some producers draw a rule as: clip to a thin rectangle, then paint a shading. The clip is the rule.
  let clipBox = null;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], args = ol.argsArray[i];
    if (fn === OPS.save) stack.push([ctm, fillWhite, strokeWhite]);
    else if (fn === OPS.restore) { if (stack.length) [ctm, fillWhite, strokeWhite] = stack.pop(); clipBox = null; }
    else if (fn === OPS.setFillRGBColor || fn === OPS.setFillGray) fillWhite = isWhite(args);
    else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeGray) strokeWhite = isWhite(args);
    else if (fn === OPS.shadingFill) {
      if (clipBox) {
        const b = toTop(clipBox);
        if (Math.min(b.x1 - b.x0, b.y1 - b.y0) <= 1.8 && Math.max(b.x1 - b.x0, b.y1 - b.y0) >= 3) lines.push(b);
      }
    }
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push([ctm, fillWhite, strokeWhite]); if (args && args[0]) ctm = mul(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) { if (stack.length) [ctm, fillWhite, strokeWhite] = stack.pop(); }
    else if (fn === OPS.constructPath) {
      const paint = args[0];
      if (!paintOps.has(paint)) {                    // endPath: a clip, not a drawing (but remember it for a shading)
        const m0 = args[2];
        if (m0 && m0[2] - m0[0] < w * 0.9) {
          const p0 = apply(ctm, m0[0], m0[1]), p1 = apply(ctm, m0[2], m0[3]);
          clipBox = [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])];
        }
        continue;
      }
      const isStroke = strokeOps.has(paint), isFill = paint !== OPS.stroke && paint !== OPS.closeStroke;
      if ((!isStroke || strokeWhite) && (!isFill || fillWhite)) continue;   // painted only in white
      const data = args[1] && args[1][0], mm = args[2];
      if (!data || !mm) continue;
      const straight = ctm[1] === 0 && ctm[2] === 0;
      if (strokeOps.has(paint) && straight) {
        const segs = straightSegments(data);
        if (segs && segs.length && segs.every(([p, q]) => p[0] === q[0] || p[1] === q[1])) {
          for (const [p, q] of segs) {
            const [x0, y0] = apply(ctm, p[0], p[1]), [x1, y1] = apply(ctm, q[0], q[1]);
            lines.push(toTop([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]));
          }
          continue;
        }
      }
      const pts = [apply(ctm, mm[0], mm[1]), apply(ctm, mm[2], mm[1]), apply(ctm, mm[2], mm[3]), apply(ctm, mm[0], mm[3])];
      shapes.push(toTop([Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]));
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject || fn === OPS.paintSolidColorImageMask) {
      const pts = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)];
      const b = toTop([Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]);
      if (b.x1 - b.x0 >= 3 && b.y1 - b.y0 >= 3) shapes.push({ ...b, img: true });
    }
  }
  return { n: page.pageNumber, w, h, items, lines, shapes, rotate: page.rotate || 0 };
}

/**
 * Every page of a document.
 * @param {Object} doc    an opened pdf.js document (open it with fontExtraProperties: true)
 * @param {Object} lib    the pdf.js module
 * @param {{onPage?: (n:number, total:number) => void, yieldEvery?: boolean}} [opts]
 * @returns {Promise<Object[]>}
 */
export async function extractPages(doc, lib, opts = {}) {
  const fontNames = new Map();
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    pages.push(await extractPage(page, lib, fontNames));
    page.cleanup && page.cleanup();
    if (opts.onPage) opts.onPage(n, doc.numPages);
    if (opts.yieldEvery !== false) await new Promise((r) => setTimeout(r, 0));
  }
  return pages;
}
