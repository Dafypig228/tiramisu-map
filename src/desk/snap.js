/**
 * desk/snap.js — smart snap: what a freehand stroke was meant to be.
 *
 * Hold still at the end of a stroke and it becomes the shape it was aiming at.
 * ARCHITECTURE.md, "The ink model": the board is the core and the stroke path
 * is never given extra work, so this runs once, at the end of a stroke, and
 * never while it is being drawn.
 *
 * The board state it needs is handed in as `world`, not read from above:
 *
 *   world.objects     what is already on the board, for the magnets
 *   world.zoom        cam.z — every tolerance is in screen pixels, not world units
 *   world.snapToGrid  a point on a coordinate grid, or null
 *   world.getBounds   the box of one board object
 *
 * That makes this the first piece of the Desk that the board API (`BOARD_API`
 * in desk/board.js) could hand its own state to: no globals, no DOM, imports
 * and runs in Node. Moved out of app.js at section 6 step 8, unchanged apart
 * from the three functions that now take `world`.
 *
 * `drawPoly` stayed in app.js: it paints on a canvas, and it moves with the
 * renderer (desk/canvas) rather than with the geometry.
 *
 * @typedef {{ x: number, y: number }} V
 * @typedef {{ objects: Object[], zoom: number,
 *             snapToGrid: (v: V) => (V|null), getBounds: (o: Object) => { x: number, y: number, w: number, h: number } }} SnapWorld
 */

/* ==================== SMART SNAP (hold still at the end of a stroke) ====================
   line → straight line (angle locks to 0/45/90°, ends stick to nearby corners/centres/grid)
   closed loop → circle / ellipse, or the real polygon found from its corners (ShortStraw):
     triangles keep their shape, near-right angles become exact (marked), near-equal sides become equal;
     four corners become rectangle / square / parallelogram / rhombus / trapezoid / any quadrilateral
   open zig-zag of straight pieces → clean polyline (angles, broken lines) */
export const SNAP_ANG = 7 * Math.PI / 180;
export const vsub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y }), vadd = (a, b) => ({ x: a.x + b.x, y: a.y + b.y }), vmul = (a, k) => ({ x: a.x * k, y: a.y * k });
export const vlen = (a) => Math.hypot(a.x, a.y), vdist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const vrot = (a, t) => ({ x: a.x * Math.cos(t) - a.y * Math.sin(t), y: a.x * Math.sin(t) + a.y * Math.cos(t) });
function angAt(prev, v, next) { const a = vsub(prev, v), b = vsub(next, v); return Math.acos(Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y) / ((vlen(a) * vlen(b)) || 1)))); }
function dirDiff(a, b) { let d = Math.abs(Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x)) % Math.PI; return Math.min(d, Math.PI - d); } // 0 = parallel
function axisTurn(v) { // rotation that puts v exactly on the nearest axis, or 0 if it is not close to one
  const t = Math.atan2(v.y, v.x), q = Math.round(t / (Math.PI / 2)) * (Math.PI / 2);
  return Math.abs(t - q) < 5 * Math.PI / 180 ? q - t : 0;
}
function rotAll(vs, t) { if (!t) return vs; const c = centroid(vs); return vs.map(v => vadd(c, vrot(vsub(v, c), t))); }
function centroid(vs) { return vmul(vs.reduce((s, v) => vadd(s, v), { x: 0, y: 0 }), 1 / vs.length); }
function resample(pts, n, closed) {
  const P = closed ? [...pts, pts[0]] : pts; let total = 0;
  for (let i = 1; i < P.length; i++) total += vdist(P[i], P[i - 1]);
  const S = total / (closed ? n : n - 1); if (!S) return null;
  const out = [{ ...P[0] }]; let acc = 0, prev = P[0];
  for (let i = 1; i < P.length && out.length < n; i++) {
    let cur = P[i], d = vdist(prev, cur);
    while (acc + d >= S && out.length < n) { const t = (S - acc) / d, q = { x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t }; out.push(q); prev = q; d = vdist(prev, cur); acc = 0; }
    acc += d; prev = cur;
  }
  while (out.length < n) out.push({ ...P[P.length - 1] });
  return out;
}
function findCorners(R, closed) { // ShortStraw: corners are where the "straw" (chord over a short window) gets short
  const n = R.length, W = 3, at = (i) => R[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
  const straw = R.map((_, i) => vdist(at(i - W), at(i + W)));
  const sorted = [...straw].sort((a, b) => a - b), thr = sorted[Math.floor(n / 2)] * 0.92;
  let cs = [];
  for (let i = closed ? 0 : W; i < (closed ? n : n - W); i++) {
    if (straw[i] >= thr) continue;
    let lo = i, best = i; while (i < (closed ? n : n - W) && straw[i] < thr) { if (straw[i] < straw[best]) best = i; i++; }
    cs.push(best); void lo;
  }
  if (closed && cs.length > 1 && cs[0] + n - cs[cs.length - 1] < W * 2) { const a = cs[0], b = cs.pop(); cs[0] = straw[a] < straw[b] ? a : b; }
  if (!closed) cs = [0, ...cs.filter(i => i > 2 && i < n - 3), n - 1];
  // drop corners that are nearly straight (angle > 150°)
  let changed = true;
  while (changed && cs.length > (closed ? 3 : 2)) {
    changed = false;
    for (let k = 0; k < cs.length; k++) {
      if (!closed && (k === 0 || k === cs.length - 1)) continue;
      const pv = R[cs[(k - 1 + cs.length) % cs.length]], v = R[cs[k]], nx = R[cs[(k + 1) % cs.length]];
      if (angAt(pv, v, nx) > 150 * Math.PI / 180) { cs.splice(k, 1); changed = true; break; }
    }
  }
  return cs;
}
function straightRatio(R, i, k, closed) { // path length between two indices / chord
  const n = R.length; let len = 0, a = i;
  while (a !== k) { const b = closed ? (a + 1) % n : a + 1; len += vdist(R[a], R[b]); a = b; if (!closed && a >= n - 1 && a !== k) break; }
  return len / (vdist(R[i], R[k]) || 1);
}
function snapMagnets(excludeId, world) { // points worth sticking to
  const out = [];
  for (const o of world.objects) {
    if (!o || o.id === excludeId) continue;
    if (o.type === 'line' || o.type === 'arrow') { out.push({ x: o.x, y: o.y }, { x: o.x + o.w, y: o.y + o.h }); }
    else if (o.type === 'poly') polyWorld(o).forEach(v => out.push(v));
    else if (o.type === 'circle') { const b = world.getBounds(o); out.push({ x: b.x + b.w / 2, y: b.y + b.h / 2 }); }
    else if (o.type === 'rightTriangle') { const b = world.getBounds(o); out.push({ x: b.x, y: b.y }, { x: b.x, y: b.y + b.h }, { x: b.x + b.w, y: b.y + b.h }); }
    else if (o.type === 'isoTriangle') { const b = world.getBounds(o); out.push({ x: b.x + b.w / 2, y: b.y }, { x: b.x, y: b.y + b.h }, { x: b.x + b.w, y: b.y + b.h }); }
    else if (o.type === 'gpt') out.push({ x: o.x, y: o.y });
  }
  return out;
}
function nearestMagnet(p, mags, tol) { let best = null, bd = tol; for (const m of mags) { const d = vdist(p, m); if (d < bd) { bd = d; best = m; } } return best; }
function stickVertices(vs, excludeId, world) {
  // on a grid: every corner goes to its grid point; elsewhere: the whole shape slides so its closest corner meets a nearby point
  const g = vs.map(v => world.snapToGrid(v));
  if (g.every(Boolean)) return g.map(q => ({ x: q.x, y: q.y }));
  const mags = snapMagnets(excludeId, world), tol = 18 / world.zoom; let best = null;
  for (const v of vs) { const m = nearestMagnet(v, mags, tol); if (m && (!best || vdist(v, m) < best.d)) best = { d: vdist(v, m), dx: m.x - v.x, dy: m.y - v.y }; }
  return best ? vs.map(v => ({ x: v.x + best.dx, y: v.y + best.dy })) : vs;
}
function regularTriangle(vs) {
  vs = rotAll(vs, (() => { for (let i = 0; i < 3; i++) { const t = axisTurn(vsub(vs[(i + 1) % 3], vs[i])); if (t) return t; } return 0; })());
  const right = [];
  for (let i = 0; i < 3; i++) {
    const A = vs[(i + 2) % 3], B = vs[i], C = vs[(i + 1) % 3];
    if (Math.abs(angAt(A, B, C) - Math.PI / 2) < SNAP_ANG) { // Thales: move B onto the circle with diameter AC
      const M = vmul(vadd(A, C), 0.5), r = vdist(A, C) / 2, d = vsub(B, M), L = vlen(d) || 1;
      vs[i] = vadd(M, vmul(d, r / L)); right.push(i); break;
    }
  }
  const side = (i) => vdist(vs[(i + 1) % 3], vs[(i + 2) % 3]); // side opposite vertex i
  const s = [side(0), side(1), side(2)], close = (a, b) => Math.abs(a - b) / Math.max(a, b) < 0.06;
  if (!right.length && close(s[0], s[1]) && close(s[1], s[2])) { // equilateral on the flattest side
    let base = 0, flat = Infinity;
    for (let i = 0; i < 3; i++) { const e = vsub(vs[(i + 2) % 3], vs[(i + 1) % 3]), f = Math.abs(Math.atan2(e.y, e.x)) % Math.PI; const ff = Math.min(f, Math.PI - f); if (ff < flat) { flat = ff; base = i; } }
    const P = vs[(base + 1) % 3], Q = vs[(base + 2) % 3], M = vmul(vadd(P, Q), 0.5), e = vsub(Q, P), nrm = { x: -e.y, y: e.x };
    const sign = Math.sign((vs[base].x - M.x) * nrm.x + (vs[base].y - M.y) * nrm.y) || 1;
    vs[base] = vadd(M, vmul(nrm, sign * Math.sqrt(3) / 2));
  } else {
    for (let i = 0; i < 3; i++) { // apex i has equal sides around it → put it on the base's perpendicular bisector
      const a = s[(i + 1) % 3], b = s[(i + 2) % 3];
      if (close(a, b) && !(right.length && right[0] !== i && false)) {
        if (right.length && right[0] !== i) continue; // a right triangle can only be isosceles at the right angle
        const P = vs[(i + 1) % 3], Q = vs[(i + 2) % 3], M = vmul(vadd(P, Q), 0.5), e = vsub(Q, P), L = vlen(e) || 1, nrm = { x: -e.y / L, y: e.x / L };
        const h = (vs[i].x - M.x) * nrm.x + (vs[i].y - M.y) * nrm.y;
        vs[i] = vadd(M, vmul(nrm, right.length ? Math.sign(h) * L / 2 : h));
        break;
      }
    }
  }
  return { vs, right };
}
function regularQuad(vs) {
  const e = [0, 1, 2, 3].map(i => vsub(vs[(i + 1) % 4], vs[i])), c = centroid(vs);
  const angs = [0, 1, 2, 3].map(i => angAt(vs[(i + 3) % 4], vs[i], vs[(i + 1) % 4]));
  const near = (a, b, tol) => Math.abs(a - b) / Math.max(a, b) < tol;
  const par02 = dirDiff(e[0], e[2]) < SNAP_ANG * 1.3, par13 = dirDiff(e[1], e[3]) < SNAP_ANG * 1.3;
  if (angs.every(a => Math.abs(a - Math.PI / 2) < SNAP_ANG * 1.6)) { // rectangle / square
    let u = vsub(e[0], vmul(e[2], 1)); u = vmul(u, 0.5); // average of opposite sides (e2 runs backwards)
    let t = Math.atan2(u.y, u.x); t += axisTurn(u);
    let w = (vlen(e[0]) + vlen(e[2])) / 2, h = (vlen(e[1]) + vlen(e[3])) / 2;
    if (near(w, h, 0.08)) w = h = (w + h) / 2;
    const ux = { x: Math.cos(t), y: Math.sin(t) }, uy0 = { x: -ux.y, y: ux.x };
    const turn = Math.sign(e[0].x * e[1].y - e[0].y * e[1].x) || 1, uy = vmul(uy0, turn);
    const v0 = vsub(vsub(c, vmul(ux, w / 2)), vmul(uy, h / 2));
    return { vs: [v0, vadd(v0, vmul(ux, w)), vadd(vadd(v0, vmul(ux, w)), vmul(uy, h)), vadd(v0, vmul(uy, h))], right: [], kind: w === h ? 'square' : 'rectangle' };
  }
  if (par02 && par13) { // parallelogram / rhombus
    let a = vmul(vsub(e[0], e[2]), 0.5), b = vmul(vsub(e[1], e[3]), 0.5);
    if (near(vlen(a), vlen(b), 0.08)) { const L = (vlen(a) + vlen(b)) / 2; a = vmul(a, L / vlen(a)); b = vmul(b, L / vlen(b)); }
    const t = axisTurn(a) || axisTurn(b); a = vrot(a, t); b = vrot(b, t);
    const v0 = vsub(c, vmul(vadd(a, b), 0.5));
    return { vs: [v0, vadd(v0, a), vadd(vadd(v0, a), b), vadd(v0, b)], right: [], kind: 'parallelogram' };
  }
  if (par02 || par13) { // trapezoid: the parallel pair becomes exactly parallel
    const k = par02 ? 0 : 1, A = vs[k], B = vs[k + 1], C = vs[k + 2], D = vs[(k + 3) % 4];
    let d = vsub(vsub(B, A), vsub(D, C)); d = vmul(d, 1 / (vlen(d) || 1)); d = vrot(d, axisTurn(d));
    const m1 = vmul(vadd(A, B), 0.5), m2 = vmul(vadd(C, D), 0.5), L1 = vdist(A, B), L2 = vdist(C, D);
    const n = { x: -d.y, y: d.x }, gap = (m2.x - m1.x) * n.x + (m2.y - m1.y) * n.y;
    let shift = (m2.x - m1.x) * d.x + (m2.y - m1.y) * d.y;
    const A2 = vsub(m1, vmul(d, L1 / 2)), B2 = vadd(m1, vmul(d, L1 / 2));
    const legA = vdist(A, D), legB = vdist(B, C), right = [];
    if (near(legA, legB, 0.08)) shift = 0; // isosceles trapezoid
    let D2 = vadd(vadd(m1, vmul(n, gap)), vmul(d, shift - L2 / 2)), C2 = vadd(vadd(m1, vmul(n, gap)), vmul(d, shift + L2 / 2));
    if (Math.abs(angAt(B2, A2, D2) - Math.PI / 2) < SNAP_ANG) { const off = (A2.x - D2.x) * d.x + (A2.y - D2.y) * d.y; D2 = vadd(D2, vmul(d, off)); C2 = vadd(C2, vmul(d, off)); right.push(0, 3); }
    else if (Math.abs(angAt(A2, B2, C2) - Math.PI / 2) < SNAP_ANG) { const off = (B2.x - C2.x) * d.x + (B2.y - C2.y) * d.y; D2 = vadd(D2, vmul(d, off)); C2 = vadd(C2, vmul(d, off)); right.push(1, 2); }
    const out = [A2, B2, C2, D2], shiftIdx = (i) => (i + k) % 4, res = [];
    for (let i = 0; i < 4; i++) res[shiftIdx(i)] = out[i];
    return { vs: res, right: right.map(shiftIdx), kind: 'trapezoid' };
  }
  const right = []; // any quadrilateral: keep the corners, square up near-right angles one at a time is risky, so only mark them
  return { vs: rotAll(vs, axisTurn(e[0]) || axisTurn(e[1]) || axisTurn(e[2]) || axisTurn(e[3])), right, kind: 'quad' };
}
function makePoly(stroke, vs, closed, right) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of vs) { minX = Math.min(minX, v.x); minY = Math.min(minY, v.y); maxX = Math.max(maxX, v.x); maxY = Math.max(maxY, v.y); }
  const w = Math.max(1e-3, maxX - minX), h = Math.max(1e-3, maxY - minY);
  return { id: stroke.id, own: stroke.own, type: 'poly', onDiagram: stroke.onDiagram, closed, right: right || [],
    x: minX, y: minY, w, h, vs: vs.map(v => [(v.x - minX) / w, (v.y - minY) / h]), color: stroke.color, width: stroke.width };
}
export function polyWorld(o) { return (o.vs || []).map(([u, v]) => ({ x: o.x + u * o.w, y: o.y + v * o.h })); }
export function trySnap(stroke, world) {
  const pts = stroke.points; if (!pts || pts.length < 6) return null;
  const f = pts[0], l = pts[pts.length - 1];
  let len = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) len += vdist(pts[i], pts[i - 1]);
    minX = Math.min(minX, pts[i].x); minY = Math.min(minY, pts[i].y); maxX = Math.max(maxX, pts[i].x); maxY = Math.max(maxY, pts[i].y);
  }
  const direct = vdist(f, l), bw = maxX - minX, bh = maxY - minY, diag = Math.hypot(bw, bh);
  const base = { id: stroke.id, own: stroke.own, onDiagram: stroke.onDiagram, color: stroke.color, width: stroke.width };
  // 1. straight line
  if (direct > 25 && len / direct < 1.12) {
    const mags = snapMagnets(stroke.id, world), tol = 18 / world.zoom;
    let a = nearestMagnet(f, mags, tol) || world.snapToGrid(f) || f, z = nearestMagnet(l, mags, tol) || world.snapToGrid(l) || l;
    const zm = nearestMagnet(l, mags, tol) || world.snapToGrid(l);
    if (!zm) { const v = vsub(z, a), t = Math.atan2(v.y, v.x), q = Math.round(t / (Math.PI / 4)) * (Math.PI / 4); if (Math.abs(t - q) < 4 * Math.PI / 180) z = vadd(a, vrot(v, q - t)); }
    return { ...base, type: 'line', x: a.x, y: a.y, w: z.x - a.x, h: z.y - a.y, dashed: false };
  }
  if (diag * world.zoom < 40) return null;
  const closed = direct < Math.max(bw, bh) * 0.3;
  const R0 = resample(pts, 64, closed); if (!R0) return null;
  const R = R0.map((p, i) => { // light smoothing so hand shake doesn't look like curves or corners
    const n = R0.length, a = R0[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], c = R0[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    return (!closed && (i === 0 || i === n - 1)) ? p : { x: (a.x + 2 * p.x + c.x) / 4, y: (a.y + 2 * p.y + c.y) / 4 };
  });
  const cs = findCorners(R, closed);
  // 2. circle / ellipse (smooth loop, no real corners)
  if (closed && cs.length <= 2 && bw > 24 && bh > 24) {
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, rx = bw / 2, ry = bh / 2;
    let err = 0; for (const p of R) err += Math.abs(Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1);
    if (err / R.length < 0.13) {
      let C = { x: cx, y: cy }; const m = nearestMagnet(C, snapMagnets(stroke.id, world), 18 / world.zoom) || world.snapToGrid(C); if (m) C = { x: m.x, y: m.y };
      let w = bw, h = bh; if (Math.abs(bw - bh) < Math.max(bw, bh) * 0.15) w = h = (bw + bh) / 2;
      return { ...base, type: 'circle', x: C.x - w / 2, y: C.y - h / 2, w, h };
    }
  }
  // 3. polygon from corners — every side must be straight-ish
  let idx = cs;
  if (closed && idx.length < 3) return null;
  for (let k = 0; k < idx.length - (closed ? 0 : 1); k++) if (straightRatio(R, idx[k], idx[(k + 1) % idx.length], closed) > 1.13) return null;
  let vs = idx.map(i => ({ ...R[i] })), right = [];
  if (!closed) {
    if (vs.length < 3 || vs.length > 6 || diag * world.zoom < 80) return null; // small open zig-zags are handwriting (7, L, Z…), leave them
    for (let i = 1; i < vs.length; i++) if (vdist(vs[i], vs[i - 1]) * world.zoom < 30) return null;
    for (let i = 1; i < vs.length; i++) { // each piece locks to 0/45/90° when close, keeping its length
      const v = vsub(vs[i], vs[i - 1]), t = Math.atan2(v.y, v.x), q = Math.round(t / (Math.PI / 4)) * (Math.PI / 4);
      if (Math.abs(t - q) < 5 * Math.PI / 180) { const nv = vadd(vs[i - 1], vrot(v, q - t)), dx = nv.x - vs[i].x, dy = nv.y - vs[i].y; for (let k = i; k < vs.length; k++) vs[k] = { x: vs[k].x + dx, y: vs[k].y + dy }; }
    }
    for (let i = 1; i < vs.length - 1; i++) if (Math.abs(angAt(vs[i - 1], vs[i], vs[i + 1]) - Math.PI / 2) < SNAP_ANG) right.push(i);
    vs = stickVertices(vs.map(v => nearestMagnet(v, snapMagnets(stroke.id, world), 18 / world.zoom) || v), stroke.id, world);
    return makePoly(stroke, vs, false, right);
  }
  if (vs.length === 3) ({ vs, right } = regularTriangle(vs));
  else if (vs.length === 4) ({ vs, right } = regularQuad(vs));
  else if (vs.length > 8) return null;
  return makePoly(stroke, stickVertices(vs, stroke.id, world), true, right);
}
