/**
 * desk/strokes.js — painting the things that are not freehand ink.
 *
 * A pen stroke is a list of points and the renderer draws it inline. These
 * are the rest: the polygon smart snap made, the right-angle and tick marks,
 * the arrows, and the stamped triangles from the shapes menu. Each takes the
 * object and a canvas context, draws, and touches nothing else — so the same
 * functions paint the board, the export and the replay.
 *
 * Moved out of app.js at section 6 step 8.
 */
import { getBounds } from './canvas.js';
import { polyWorld, vadd, vdist, vmul, vsub } from './snap.js';

/** The polygon smart snap made, with its right-angle marks. */
export function drawPoly(o, c) {
  const V = polyWorld(o); if (V.length < 2) return;
  c.strokeStyle = o.color; c.lineWidth = o.width || 2.5; c.lineJoin = 'round'; c.lineCap = 'round';
  c.beginPath(); c.moveTo(V[0].x, V[0].y); for (let i = 1; i < V.length; i++) c.lineTo(V[i].x, V[i].y); if (o.closed) c.closePath(); c.stroke();
  for (const i of (o.right || [])) { // right-angle mark
    const n = V.length, B = V[i], A = V[(i - 1 + n) % n], C = V[(i + 1) % n];
    if (!o.closed && (i === 0 || i === n - 1)) continue;
    const s = Math.min(14, vdist(A, B) * 0.22, vdist(B, C) * 0.22), ua = vmul(vsub(A, B), 1 / (vdist(A, B) || 1)), uc = vmul(vsub(C, B), 1 / (vdist(C, B) || 1));
    const p1 = vadd(B, vmul(ua, s)), p3 = vadd(B, vmul(uc, s)), p2 = vadd(p1, vmul(uc, s));
    c.save(); c.lineWidth = Math.max(1.4, (o.width || 2.5) * 0.6); c.beginPath(); c.moveTo(p1.x, p1.y); c.lineTo(p2.x, p2.y); c.lineTo(p3.x, p3.y); c.stroke(); c.restore();
  }
}

/** A stamped figure from the shapes menu: the two special triangles, axes. */
export function drawStamp(o, c) {
  const b = getBounds(o);
  c.strokeStyle = o.color || '#111'; c.fillStyle = o.color || '#111'; c.lineWidth = 2.2; c.lineJoin = 'round'; c.font = 'bold 13px Inter, sans-serif';
  if (o.kind === '306090') {
    c.beginPath(); c.moveTo(b.x + 16, b.y + 8); c.lineTo(b.x + 16, b.y + b.h - 18); c.lineTo(b.x + b.w - 12, b.y + b.h - 18); c.closePath(); c.stroke();
    c.strokeRect(b.x + 16, b.y + b.h - 30, 12, 12);
    c.fillText('x√3', b.x - 10, b.y + b.h / 2); c.fillText('x', b.x + b.w / 2 - 4, b.y + b.h - 4); c.fillText('2x', b.x + b.w / 2 + 12, b.y + b.h / 2 - 12);
  } else if (o.kind === '454590') {
    c.beginPath(); c.moveTo(b.x + 18, b.y + 10); c.lineTo(b.x + 18, b.y + b.h - 18); c.lineTo(b.x + b.w - 18, b.y + b.h - 18); c.closePath(); c.stroke();
    c.strokeRect(b.x + 18, b.y + b.h - 30, 12, 12);
    c.fillText('x', b.x + 4, b.y + b.h / 2); c.fillText('x', b.x + b.w / 2 - 4, b.y + b.h - 4); c.fillText('x√2', b.x + b.w / 2 + 8, b.y + b.h / 2 - 10);
  } else if (o.kind === 'axes') {
    const mx = b.x + b.w / 2, my = b.y + b.h / 2;
    c.beginPath(); c.moveTo(b.x, my); c.lineTo(b.x + b.w, my); c.moveTo(mx, b.y); c.lineTo(mx, b.y + b.h); c.stroke();
    c.fillText('x', b.x + b.w - 10, my - 8); c.fillText('y', mx + 7, b.y + 12);
  }
}

/** Arrows and the geometry marks: right angle, equal ticks, angle arcs. */
export function drawMark(o, c) {
  c.save(); c.strokeStyle = o.color || '#111'; c.fillStyle = o.color || '#111'; c.lineWidth = o.width || 2.2; c.lineCap = 'round'; c.lineJoin = 'round';
  const len = Math.hypot(o.w, o.h) || 1, ux = o.w / len, uy = o.h / len;
  if (o.type === 'arrow') {
    const hl = Math.min(16, len * 0.4) + (o.width || 2) * 1.5, ex = o.x + o.w, ey = o.y + o.h;
    c.beginPath(); c.moveTo(o.x, o.y); c.lineTo(ex - ux * hl * 0.6, ey - uy * hl * 0.6); c.stroke();
    c.beginPath(); c.moveTo(ex, ey); c.lineTo(ex - ux * hl - uy * hl * 0.5, ey - uy * hl + ux * hl * 0.5); c.lineTo(ex - ux * hl + uy * hl * 0.5, ey - uy * hl - ux * hl * 0.5); c.closePath(); c.fill();
  } else if (o.type === 'rightMark') {
    // a small square in the corner; you drag from the corner into the angle
    const s = Math.max(6, len / Math.SQRT2), a = { x: (ux - uy) / Math.SQRT2 * s, y: (uy + ux) / Math.SQRT2 * s }, b = { x: (ux + uy) / Math.SQRT2 * s, y: (uy - ux) / Math.SQRT2 * s };
    c.beginPath(); c.moveTo(o.x + a.x, o.y + a.y); c.lineTo(o.x + a.x + b.x, o.y + a.y + b.y); c.lineTo(o.x + b.x, o.y + b.y); c.stroke();
  } else if (o.type === 'tick') {
    // equal-length marks across a side; you drag along the side
    const mx = o.x + o.w / 2, my = o.y + o.h / 2, tl = 8, n = o.n || 1, gap = 5;
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) * gap, cx = mx + ux * off, cy = my + uy * off;
      c.beginPath(); c.moveTo(cx - uy * tl, cy + ux * tl); c.lineTo(cx + uy * tl, cy - ux * tl); c.stroke();
    }
  } else if (o.type === 'angleArc') {
    c.beginPath(); c.arc(o.x, o.y, o.r, o.a0, o.a1, o.ccw); c.stroke();
  }
  c.restore();
}
