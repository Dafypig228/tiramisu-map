/**
 * desk/grid.js — the coordinate grid he can drop on the board.
 *
 * A grid is one board object (`type: 'grid'`) with a unit size; everything
 * else about it — where the axes are, how many lines fit, which labels are
 * drawn at which spacing — is worked out from its box each time, so resizing
 * it needs no extra state.
 *
 * `snapToGrid` is why this is its own file rather than part of the renderer:
 * smart snap asks it for every stroke that ends on a grid, so the geometry
 * has to be callable without the painting.
 *
 * Moved out of app.js at section 6 step 8.
 */
import { objects } from './board.js';
import { getBounds } from './canvas.js';

/** The axes, the unit and how many lines fit, worked out from the box. */
export function gridGeom(o) { const b = getBounds(o), u = o.u || 30; return { b, u, ox: b.x + b.w / 2, oy: b.y + b.h / 2, nx: Math.floor(b.w / 2 / u), ny: Math.floor(b.h / 2 / u) }; }

/** Paint the grid: the paper, the lines, the axes, the numbers. */
export function drawGrid(o, c) {
  const { b, u, ox, oy, nx, ny } = gridGeom(o);
  c.save();
  c.fillStyle = 'rgba(255,255,255,0.92)'; c.fillRect(b.x, b.y, b.w, b.h);
  c.strokeStyle = '#e3e6ea'; c.lineWidth = 1;
  c.beginPath();
  for (let i = -nx; i <= nx; i++) { const x = ox + i * u; c.moveTo(x, b.y); c.lineTo(x, b.y + b.h); }
  for (let j = -ny; j <= ny; j++) { const y = oy + j * u; c.moveTo(b.x, y); c.lineTo(b.x + b.w, y); }
  c.stroke();
  c.strokeStyle = '#d1d5db'; c.strokeRect(b.x, b.y, b.w, b.h);
  c.strokeStyle = '#374151'; c.fillStyle = '#374151'; c.lineWidth = 1.6;
  c.beginPath(); c.moveTo(b.x + 2, oy); c.lineTo(b.x + b.w - 2, oy); c.moveTo(ox, b.y + b.h - 2); c.lineTo(ox, b.y + 2); c.stroke();
  const ah = 7;
  c.beginPath(); c.moveTo(b.x + b.w - 2, oy); c.lineTo(b.x + b.w - 2 - ah, oy - ah * 0.6); c.lineTo(b.x + b.w - 2 - ah, oy + ah * 0.6); c.closePath(); c.fill();
  c.beginPath(); c.moveTo(ox, b.y + 2); c.lineTo(ox - ah * 0.6, b.y + 2 + ah); c.lineTo(ox + ah * 0.6, b.y + 2 + ah); c.closePath(); c.fill();
  const fs = Math.max(8, Math.min(13, u * 0.4)), step = u < 13 ? 5 : u < 22 ? 2 : 1;
  c.font = `600 ${fs}px Inter, sans-serif`; c.fillStyle = '#6b7280';
  c.textAlign = 'center'; c.textBaseline = 'top';
  for (let i = -nx + 1; i < nx; i++) if (i && i % step === 0) { c.fillText(String(i).replace('-', '−'), ox + i * u, oy + 3); c.fillRect(ox + i * u - 0.6, oy - 3, 1.2, 6); }
  c.textAlign = 'right'; c.textBaseline = 'middle';
  for (let j = -ny + 1; j < ny; j++) if (j && j % step === 0) { c.fillText(String(j).replace('-', '−'), ox - 5, oy - j * u); c.fillRect(ox - 3, oy - j * u - 0.6, 6, 1.2); }
  c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = '#374151'; c.font = `italic 700 ${fs + 2}px Inter, sans-serif`;
  c.fillText('x', b.x + b.w - fs - 4, oy - 7); c.fillText('y', ox + 7, b.y + fs + 6);
  c.restore();
}

/** The grid under this point, if he is inside one. */
export function gridAt(pt) {
  for (let i = objects.length - 1; i >= 0; i--) {
    const o = objects[i]; if (o.type !== 'grid') continue;
    const b = getBounds(o); if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) return o;
  }
  return null;
}

/**
 * The grid point nearest this one, with its (gx, gy) coordinates, or null
 * when the point is not on a grid at all.
 */
export function snapToGrid(pt) {
  const g = gridAt(pt); if (!g) return null;
  const { u, ox, oy } = gridGeom(g), gx = Math.round((pt.x - ox) / u), gy = Math.round((oy - pt.y) / u);
  return { x: ox + gx * u, y: oy - gy * u, gx, gy };
}

/** Paint a dropped point and its coordinates. */
export function drawGridPoint(o, c) {
  c.save(); c.fillStyle = o.color || '#111';
  c.beginPath(); c.arc(o.x, o.y, 4.2, 0, Math.PI * 2); c.fill();
  const label = `(${String(o.gx).replace('-', '−')}, ${String(o.gy).replace('-', '−')})`;
  c.font = '700 12px Inter, sans-serif'; c.textBaseline = 'bottom';
  c.lineWidth = 3.5; c.strokeStyle = 'rgba(255,255,255,0.95)'; c.lineJoin = 'round';
  c.strokeText(label, o.x + 6, o.y - 5); c.fillText(label, o.x + 6, o.y - 5);
  c.restore();
}
