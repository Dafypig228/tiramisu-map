/**
 * desk/canvas.js — the shape of what is on the board.
 *
 * `getBounds` is the box an object occupies in world coordinates, and
 * `hitTest` is what is under a point. Everything that picks, drags, erases,
 * lassoes, snaps or draws a selection box asks one of these two, so they are
 * the first thing out of the drawing engine and the last thing that should
 * ever grow a dependency.
 *
 * They read the board (`desk/board.js`), the camera (`desk/camera.js`) and
 * the maths layout (`desk/text.js`, for how tall a text object is) directly.
 * All three are the Desk's own; nothing else gets in.
 *
 * Tolerances are in screen pixels divided by the zoom, so a hit stays the same
 * size under his finger at any zoom. Moved out of app.js at section 6 step 8.
 */
import { objects } from './board.js';
import { cam } from './camera.js';
import { polyWorld, vadd, vdist, vmul, vsub } from './snap.js';
import { textBlock } from './text.js';

/**
 * The box an object fills, in world coordinates.
 * @param {Object} o
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function getBounds(o) {
  if (o.type === 'pin') { const r = 15 / cam.z; return { x: o.x - r, y: o.y - r, w: 2 * r, h: 2 * r }; }
  if (o.type === 'stroke') {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of o.points) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    return { x: minX - 5, y: minY - 5, w: Math.max(14, maxX - minX + 10), h: Math.max(14, maxY - minY + 10) };
  }
  if (o.type === 'text') { const tb = textBlock(o.text, o.fontSize || 19); return { x: o.x, y: o.y, w: tb.w, h: tb.h }; }
  if (o.type === 'gpt') return { x: o.x - 6, y: o.y - 6, w: 12, h: 12 };
  if (o.type === 'angleArc') { const r = o.r || 1; return { x: o.x - r, y: o.y - r, w: 2 * r, h: 2 * r }; }
  return { x: Math.min(o.x, o.x + o.w), y: Math.min(o.y, o.y + o.h), w: Math.abs(o.w), h: Math.abs(o.h) };
}

/**
 * What is under this point, topmost first.
 * @param {{ x: number, y: number }} pt
 * @param {((o: Object) => boolean)} [ok]  only consider objects that pass
 * @param {boolean} [edgesOnly]  a closed shape is grabbed by its outline only
 * @returns {Object|null}
 */
export function hitTest(pt, ok, edgesOnly) {
  const tol = 11 / cam.z;
  for (let i = objects.length - 1; i >= 0; i--) {
    const o = objects[i];
    if (ok && !ok(o)) continue;
    if (o.type === 'stroke') { if (o.points.some(p => Math.hypot(p.x - pt.x, p.y - pt.y) < tol)) return o; }
    else if (o.type === 'line' || o.type === 'poly') { // grab the drawn edges (or the inside of a closed shape), not the whole box
      const V = o.type === 'line' ? [{ x: o.x, y: o.y }, { x: o.x + o.w, y: o.y + o.h }] : polyWorld(o), m = V.length;
      let hit = false;
      for (let k = 0; k < m - (o.type === 'poly' && o.closed ? 0 : 1) && !hit; k++) { const A = V[k], B = V[(k + 1) % m], ab = vsub(B, A), L2 = ab.x * ab.x + ab.y * ab.y || 1, t = Math.max(0, Math.min(1, ((pt.x - A.x) * ab.x + (pt.y - A.y) * ab.y) / L2)); hit = vdist(pt, vadd(A, vmul(ab, t))) < tol; }
      if (!hit && !edgesOnly && o.type === 'poly' && o.closed) { let inside = false; for (let a = 0, b = m - 1; a < m; b = a++) { if ((V[a].y > pt.y) !== (V[b].y > pt.y) && pt.x < (V[b].x - V[a].x) * (pt.y - V[a].y) / (V[b].y - V[a].y) + V[a].x) inside = !inside; } hit = inside; }
      if (hit) return o;
    }
    else if (o.type === 'grid') {
      // a grid is only grabbed by its edge, so you can still draw and lasso on top of it
      const b = getBounds(o), t2 = tol * 1.4;
      const inX = pt.x >= b.x - t2 && pt.x <= b.x + b.w + t2, inY = pt.y >= b.y - t2 && pt.y <= b.y + b.h + t2;
      if (inX && inY && (pt.x < b.x + t2 || pt.x > b.x + b.w - t2 || pt.y < b.y + t2 || pt.y > b.y + b.h - t2)) return o;
    } else { const b = getBounds(o); if (pt.x >= b.x - tol && pt.x <= b.x + b.w + tol && pt.y >= b.y - tol && pt.y <= b.y + b.h + tol) return o; }
  }
  return null;
}
