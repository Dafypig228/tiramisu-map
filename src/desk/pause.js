/**
 * desk/pause.js — "P2", the pause menu.
 *
 * A full-screen menu over the board: a cocoa slab on the left with the words
 * (NUET, SAT, Settings), a snapshot of the board stacked on the right. Pointing
 * at a word picks it; the pick stays until the pointer moves onto the board side
 * or another word is picked. The picked word shows a preview card made of real
 * data (the question it would open, the bank size, the settings that are on).
 *
 * Cost while closed: two listeners (Escape, the logo click) and nothing else.
 * Everything below `open()` is built on open and thrown away on close; the only
 * per-frame work is a requestAnimationFrame that runs while a word is picked.
 * Nothing here is on the ink path.
 *
 * No DOM or window access at import time, so tools/check.mjs can import it.
 * The page is handed in (see createPause's deps); this file knows nothing about
 * app.js internals.
 *
 * Look: ported from the accepted design (Pause-Balatro.dc.html) in plain DOM.
 * The layout is laid out in a 1280 x H "design" space and scaled uniformly to
 * the window, so the numbers below are the design's numbers. CSS: `.pz-*` in
 * index.html.
 */

import { examOf } from '../world/exam.js';
const LX = 72;                                   // left edge of the words
const TIERS = { 1: { fs: 52, h: 70, gap: 4 }, 2: { fs: 34, h: 50, gap: 2 }, 3: { fs: 22, h: 40, gap: 0 } };
const MAX_TILT = 12;
// The cream and biscuit edges of the slab are hand-wobbled in the design: x at y = 0, 20 … 800.
const CREAM = [625.5, 622.5, 618.7, 615.6, 612.9, 609.1, 604.4, 600.5, 597.7, 594.3, 590.4, 587.3, 585.3, 582.6, 578.7, 575.2, 572.4, 568.8, 564.2, 560.0, 557.2, 554.3, 550.5, 547.2, 545.1, 542.7, 538.8, 534.9, 531.8, 528.5, 524.0, 519.7, 516.8, 514.2, 510.7, 507.2, 504.9, 502.6, 498.8, 494.6, 491.2];
const BISCUIT = [645.2, 642.7, 638.3, 635.5, 633.7, 629.2, 622.6, 618.1, 616.0, 612.6, 607.8, 605.2, 605.1, 603.3, 598.7, 594.8, 592.7, 588.9, 582.4, 577.2, 575.1, 572.8, 568.4, 565.2, 564.9, 563.6, 559.1, 554.3, 551.6, 548.4, 542.3, 536.6, 534.4, 532.9, 529.2, 525.5, 524.5, 523.7, 519.4, 513.9, 510.5];
const EDGE0 = 698;                               // slab's right edge at the top (design 608, moved right by 90)
const edgeX = (y) => EDGE0 - 134 * y / 800;      // the slab's right edge in design space
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

// What the planned screens are meant to look like, from the design. Static; a picture of the plan.
const FILE = (x, y, r, t, c, n) => `<div style="position:absolute;left:${x}px;top:${y}px;width:190px;height:210px;border:2px solid #2A1D16;border-radius:14px;background:#FFF9F0;box-shadow:0 3px 0 #2A1D16;transform:rotate(${r}deg);padding:16px;box-sizing:border-box"><span style="display:inline-block;padding:3px 10px;border:2px solid #2A1D16;border-radius:8px;background:${c};font:600 13px Fredoka,sans-serif">${t}</span><div style="margin-top:14px;font:600 19px Fredoka,sans-serif;line-height:1.2">${n}</div><div style="margin-top:12px;height:6px;width:80%;background:#EEDCC4;border-radius:3px"></div><div style="margin-top:8px;height:6px;width:60%;background:#EEDCC4;border-radius:3px"></div></div>`;
const SHEET = 'position:absolute;border:2px solid #2A1D16;border-radius:14px;';
const PREVIEWS = {
  ent: `<div style="font:600 44px Fredoka,sans-serif">Абылай хан</div><div style="position:relative;margin-top:30px;height:120px"><div style="position:absolute;left:0;right:0;top:70px;height:3px;background:#2A1D16;border-radius:2px"></div><div style="position:absolute;left:0;top:80px;font:500 14px Fredoka,sans-serif;color:#8A6A52">1700</div><div style="position:absolute;right:0;top:80px;font:500 14px Fredoka,sans-serif;color:#8A6A52">1800</div><div class="pz-bar" style="position:absolute;left:11%;width:70%;top:34px;height:22px;border:2px solid #2A1D16;border-radius:8px;background:#F6E6D0;animation-delay:.25s"></div><div style="position:absolute;left:11%;top:6px;font:500 15px Fredoka,sans-serif">life 1711–1781</div><div class="pz-bar" style="position:absolute;left:71%;width:10%;top:58px;height:26px;border:2px solid #2A1D16;border-radius:8px;background:#EBC27A;animation-delay:.55s"></div><div style="position:absolute;left:60%;top:96px;font:600 15px Fredoka,sans-serif">reign 1771–1781</div></div>`,
  drills: `<div style="display:flex;align-items:center;gap:14px;margin-top:30px;font:600 66px Fredoka,sans-serif"><span>√72 =</span><span style="min-width:40px;padding:0 12px;border-bottom:4px solid #2A1D16;color:#3D6BE0;font-weight:700;font-size:70px">6√2</span><span class="pz-caret"></span></div><div style="margin-top:26px;display:flex;gap:8px"><span style="width:34px;height:12px;border:2px solid #2A1D16;border-radius:6px;background:#A8C98E"></span><span style="width:34px;height:12px;border:2px solid #2A1D16;border-radius:6px;background:#EBC27A"></span><span style="width:34px;height:12px;border:2px solid #2A1D16;border-radius:6px;background:#FFF9F0"></span></div>`,
  boards: `<div style="position:relative;height:240px"><div style="${SHEET}left:40px;top:30px;width:220px;height:150px;background:#F7EBDA;transform:rotate(-9deg);box-shadow:0 3px 0 #2A1D16"></div><div style="${SHEET}left:140px;top:16px;width:220px;height:150px;background:#FBF2E4;transform:rotate(-2deg);box-shadow:0 3px 0 #2A1D16"></div><div style="${SHEET}left:240px;top:26px;width:230px;height:160px;background-color:#FFF9F0;background-image:radial-gradient(#DFC5A8 1px,transparent 1.2px);background-size:12px 12px;transform:rotate(5deg);box-shadow:0 4px 0 #2A1D16;overflow:hidden"><svg aria-hidden="true" width="230" height="160" viewBox="0 0 230 160" fill="none" stroke="#3D6BE0" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path class="pz-ink" pathLength="1" d="M30 130 L30 40 L130 130 Z M150 50 Q175 30 200 55 M150 95 L205 92"/></svg></div></div>`,
  library: `<div style="position:relative;height:240px">${FILE(0, 20, -8, 'PDF', '#F2C9B6', 'TSA 2016')}${FILE(150, 6, -1, 'DOCX', '#F6E6D0', 'History, week 2')}${FILE(300, 18, 6, 'PPTX', '#EBC27A', 'Portraits')}</div>`,
  me: `<div style="display:flex;gap:22px;margin-top:16px"><div style="flex:1;border:2px solid #2A1D16;border-radius:18px;background:#F6E6D0;padding:16px 20px;box-shadow:0 3px 0 #2A1D16"><div style="font:500 16px Fredoka,sans-serif;color:#6E5A4C">wrong → right</div><div style="font:600 88px Fredoka,sans-serif;line-height:1">9</div></div><div style="flex:1;border:2px solid #2A1D16;border-radius:18px;background:#FFF9F0;padding:16px 20px;box-shadow:0 3px 0 #2A1D16"><div style="font:500 16px Fredoka,sans-serif;color:#6E5A4C">right → wrong</div><div style="font:600 88px Fredoka,sans-serif;line-height:1">3</div></div></div><div style="margin-top:16px;font:500 15px Fredoka,sans-serif;color:#6E5A4C">every number opens down to its questions</div>`,
};

/** @param {string} tag @param {string} [cls] @param {Object} [props] @param {...(Node|string)} kids */
function h(tag, cls, props, ...kids) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (props) for (const k in props) {
    if (k === 'style') el.style.cssText = props[k];
    else if (k === 'text') el.textContent = props[k];
    else el.setAttribute(k, props[k]);
  }
  for (const c of kids) if (c != null) el.append(c);
  return el;
}
const svgEl = (html) => { const w = document.createElement('div'); w.innerHTML = html; return w.firstElementChild; };
const plain = (html) => { const d = document.createElement('div'); d.innerHTML = html || ''; return d.textContent || ''; };

/**
 * @param {Object} deps
 * @param {() => Object[]} deps.questions        the live catalog array
 * @param {() => number}   deps.index            current question index
 * @param {HTMLCanvasElement} deps.boardCanvas   the ink canvas (fallback for the preview)
 * @param {(g:CanvasRenderingContext2D, width:number)=>void} deps.paintBoard  draws the board's objects into g, scaled to `width` px across
 * @param {(i:number)=>void|Promise} deps.goTo   show question i (existing switchQuestion + filter reset)
 * @param {()=>void} deps.openSettings           existing Settings
 * @param {()=>void} deps.openAddNuet            existing "Add NUET questions" flow
 * @param {()=>Array<{n:string,on:boolean}>} deps.settingsRows  real toggles to show on the Settings card
 * @param {()=>{tabs:string, react:string}} deps.settingsInfo   real tab names + the reactions key
 * @param {(el:Element)=>void} deps.renderMath
 * @param {()=>boolean} deps.claimEsc            true if something else owns this Escape (closes menus itself)
 * @param {(q:Object)=>string} [deps.numLabel]  the question number as to show (without its level inside a set)
 * @param {Element} [deps.logo]                  the top-left brand pill: click opens
 */
export function createPause(deps) {
  const numOf = (q) => (deps.numLabel ? deps.numLabel(q) : q.num);
  const lastIdx = {};                            // kind id -> last question index seen on that side
  let S = null;                                  // the live instance while open
  let installed = false;

  const isNuet = (q) => examOf(q) === 'nuet';   // ingested NUET papers are text, not photos
  const kindOf = (q) => (isNuet(q) ? 'nuet' : 'sat');

  /** Everything the cards show, read fresh each time P2 opens. */
  function readData() {
    const qs = deps.questions();
    const cur = deps.index();
    const curQ = qs[cur];
    if (curQ && curQ.id !== 'empty') lastIdx[kindOf(curQ)] = cur;
    const data = {};
    for (const id of ['nuet', 'sat']) {
      const idxs = [];
      qs.forEach((q, i) => { if (kindOf(q) === id) idxs.push(i); });
      let t = idxs.length ? idxs[0] : -1;
      if (lastIdx[id] != null && idxs.includes(lastIdx[id])) t = lastIdx[id];
      data[id] = { count: idxs.length, idxs, target: t, q: t >= 0 ? qs[t] : null, here: t === cur };
    }
    data.board = curQ && curQ.id !== 'empty' ? { q: curQ, kind: kindOf(curQ), pos: data[kindOf(curQ)].idxs.indexOf(cur) + 1, of: data[kindOf(curQ)].count } : null;
    data.settings = { rows: deps.settingsRows(), info: deps.settingsInfo() };
    return data;
  }

  function words(data) {
    const todo = (id, name, tier, glyph) => ({ id, name, tier, fact: '', glyph, big: glyph, todo: true });
    return [
      { id: 'nuet', name: 'NUET', tier: 1, fact: data.nuet.count ? data.nuet.count + ' questions' : 'none yet', glyph: 'N', big: 'N' },
      { id: 'sat', name: 'SAT', tier: 1, fact: data.sat.count + ' questions', glyph: 'S', big: 'S' },
      { ...todo('ent', '\u0415\u041d\u0422', 1, '\u0415'), big: '1771' },
      todo('drills', 'Drills', 1, '\u221a'),
      { ...todo('boards', 'Boards', 1, '\u25a4'), big: '38' },
      todo('library', 'Library', 2, 'L'),
      todo('me', 'Me', 2, 'Me'),
      { id: 'settings', name: 'Settings', tier: 3, fact: '', glyph: '\u2699', big: '' },
    ];
  }

  // ---------- build ----------
  function build() {
    const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const vw = window.innerWidth, vh = window.innerHeight;
    const scale = Math.min(vw / 1280, vh / 800);
    const W = vw / scale, H = vh / scale;
    const Hb = 1280 * vh / vw;                   // the board preview keeps the window's shape
    const data = readData();
    const list = words(data);
    const st = {
      reduced, scale, W, H, data, list, picked: null, last: 0, prev: 0, touch: false, skipClick: false,
      bh: false, mx: 640, my: 400, ptype: 'mouse', raf: 0, playing: -1, timers: [], faces: [], cards: [], chip: null,
    };

    const root = h('div', 'pz-root' + (reduced ? ' pz-calm' : ''), { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu', tabindex: '-1' });
    root.append(h('div', 'pz-dots'));
    const stage = h('div', 'pz-stage', { style: `width:${W}px;height:${H}px;transform:scale(${scale})` });
    root.append(stage);

    // slab
    const bx = edgeX(H);
    const slab = h('div', 'pz-slab');
    const pts = (arr) => { let s = ''; const n = Math.ceil(H / 20); for (let i = 0; i <= n; i++) { const y = Math.min(i * 20, H); const off = arr[i % arr.length] - (608 - 134 * ((i % arr.length) * 20) / 800); s += `${i ? ' L' : 'M'}${(edgeX(y) + off).toFixed(1)},${y.toFixed(1)}`; } return s; };
    const bis = pts(BISCUIT), crm = pts(CREAM);
    slab.append(svgEl(`<svg width="700" height="${H}" viewBox="0 0 700 ${H}" style="position:absolute;left:0;top:0;overflow:visible" aria-hidden="true"><defs><linearGradient id="pzCocoa" x1="0" y1="0" x2=".3" y2="1"><stop offset="0" stop-color="#5A3824"/><stop offset=".6" stop-color="#4A2E1E"/><stop offset="1" stop-color="#3E2618"/></linearGradient></defs>`
      + `<path d="${bis} L${bx},${H} L0,${H} L0,0 Z" fill="#E9B977"/>`
      + `<path d="${crm} L${bx},${H} L0,${H} L0,0 Z" fill="#FFF4E0"/>`
      + `<path d="M0,0 L${EDGE0},0 L${bx.toFixed(1)},${H} L0,${H} Z" fill="url(#pzCocoa)"/>`
      + `<path d="${crm}" stroke="#2A1D16" stroke-width="3" fill="none"/>`
      + `<path d="M${EDGE0},0 L${bx.toFixed(1)},${H}" stroke="#2A1D16" stroke-width="3" fill="none"/>`
      + `<path d="${bis}" stroke="#2A1D16" stroke-width="3.5" fill="none" stroke-linejoin="round"/></svg>`));
    slab.append(h('div', 'pz-slabdots', { style: `clip-path:polygon(0 0,${EDGE0}px 0,${bx}px 100%,0 100%)` }));
    slab.append(h('div', 'pz-paused', { style: `bottom:26px`, text: 'tiramisu · paused' }));
    stage.append(slab);

    // board preview: the sheets, the frame, a snapshot of the ink
    const asm = h('div', 'pz-asm', { style: `left:${(W - 1280) / 2}px;top:${(H - Hb) / 2}px;width:1280px;height:${Hb}px` });
    const tx = W / 2 - 360;
    const asmT = (bh, dx, dy) => bh
      ? `translate(${tx}px,-58px) perspective(1600px) rotateX(${(-dy * 6).toFixed(2)}deg) rotateY(${(dx * 8).toFixed(2)}deg) rotate(-1.5deg) scale(.515)`
      : `translate(${tx}px,-50px) perspective(1600px) rotateX(0deg) rotateY(0deg) rotate(-3deg) scale(.5)`;
    asm.style.transformOrigin = '640px ' + (Hb / 2) + 'px';
    const land = h('div', 'pz-land', { style: `transform-origin:640px ${Hb + 176}px` });
    const bob = h('div', 'pz-bob');
    const bd = data.board;
    const sheet = (cls, tabCls, tabText) => {
      const s = h('div', 'pz-sheet ' + cls, { style: `height:${Hb + 160}px` });
      if (tabText) s.append(h('div', 'pz-tab ' + tabCls, { text: tabText }));
      s.append(h('div', 'pz-sheetface'));
      return s;
    };
    bob.append(sheet('pz-st1', 'pz-tab-top', bd ? (bd.kind === 'nuet' ? 'NUET' : 'SAT') : ''));
    bob.append(sheet('pz-st2', '', ''));
    bob.append(h('div', 'pz-outer pz-deco', { style: `height:${Hb + 204}px` }));
    const clip = h('div', 'pz-clip', { style: `height:${Hb}px` });
    const snap = document.createElement('canvas');
    snap.className = 'pz-snap';
    // Draw the board's objects with the site's own renderer (not a copy of the
    // visible canvas), so the ink is there whatever the canvas is doing.
    try {
      const dpr = window.devicePixelRatio || 1;
      snap.width = Math.max(1, Math.min(2400, Math.round(vw * dpr * 0.6)));
      snap.height = Math.max(1, Math.round(snap.width * vh / vw));
      const g = snap.getContext('2d');
      if (deps.paintBoard) deps.paintBoard(g, snap.width);
      else if (deps.boardCanvas && deps.boardCanvas.width) g.drawImage(deps.boardCanvas, 0, 0, snap.width, snap.height);
    } catch {
      try { const bc = deps.boardCanvas; if (bc && bc.width) snap.getContext('2d').drawImage(bc, 0, 0, snap.width, snap.height); } catch { /* blank preview */ }
    }
    clip.append(snap, h('div', 'pz-dim'));
    bob.append(clip);
    const deco = h('div', 'pz-deco2 pz-deco');
    deco.append(h('div', 'pz-tape'));
    deco.append(svgEl(`<span class="pz-chipbig" style="top:${Hb - 36}px"><span></span><span></span><span></span></span>`));
    if (bd) {
      deco.append(h('div', 'pz-cap1', { style: `top:${Hb + 18}px`, text: plain(bd.q.topic) }));
      deco.append(h('div', 'pz-cap2', { style: `top:${Hb + 84}px`, text: [plain(numOf(bd.q)), bd.pos > 0 ? `${bd.pos} of ${bd.of}` : ''].filter(Boolean).join(' · ') }));
    }
    const pill = h('div', 'pz-pill', { style: `top:${Hb + 32}px` }, 'back to board', h('span', 'pz-kbd', { text: 'Esc' }));
    deco.append(pill);
    const sheen = h('div', 'pz-sheenB', { style: `height:${Hb + 204}px` }, h('span'));
    deco.append(sheen);
    bob.append(deco);
    const back = h('button', 'pz-back', { type: 'button', 'aria-label': 'Back to the board', style: `height:${Hb + 204}px` });
    bob.append(back);
    land.append(bob);
    asm.append(land);
    stage.append(asm);

    // cards (one per word; shown when picked)
    const cardL = W - 630, cardT = H / 2 - 204, ccx = cardL + 280, ccy = cardT + 190;
    st.ccx = ccx; st.ccy = ccy;

    // words
    const nav = h('nav', 'pz-nav', { 'aria-label': 'Menu' });
    const chip = h('span', 'pz-chip', { 'aria-hidden': 'true' }, h('span'), h('span'), h('span'));
    nav.append(chip);
    st.chip = chip;
    let y = 64, prevTier = 1;
    list.forEach((w, k) => {
      if (w.tier !== prevTier) { y += 22; prevTier = w.tier; }
      const z = TIERS[w.tier], top = y; y += z.h + z.gap;
      const estW = w.name.length * z.fs * 0.62 + (w.fact ? w.fact.length * 8 + 14 : 0) + 40;
      const wLong = Math.round(edgeX(top + z.h / 2) - LX - 34);
      const bw = Math.max(estW, wLong);
      const btn = h('button', 'pz-btn', { type: 'button', style: `left:${LX}px;top:${top}px;height:${z.h}px;transition-delay:0s` });
      const inn = h('span', 'pz-wIn', { style: `animation-delay:${(k * 0.03).toFixed(2)}s` });
      const fl = h('span', 'pz-wFloat');
      const face = h('span', 'pz-face tier' + w.tier, { style: `font-size:${z.fs}px` });
      const nm = h('span', 'pz-name', { text: w.name });
      const fc = h('span', 'pz-fact', { text: w.fact });
      const sh = h('span', 'pz-wsheen');
      face.append(nm, fc, sh);
      fl.append(face); inn.append(fl); btn.append(inn); nav.append(btn);
      const f = { btn, fl, face, nm, fc, sh, top, h: z.h, fs: z.fs, bw, wLong, cx: LX + bw / 2, cy: top + z.h / 2 };
      st.faces.push(f);

      btn.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { st.touch = false; root.classList.remove('pz-touch'); pick(k); } });
      btn.addEventListener('focus', () => { if (!st.touch) pick(k); });
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;
        st.touch = true; root.classList.add('pz-touch'); st.ptype = e.pointerType;
        st.mx = e.clientX / scale; st.my = e.clientY / scale;
        if (st.picked !== k) { st.skipClick = true; pick(k); }
      });
      btn.addEventListener('click', () => { if (st.skipClick) { st.skipClick = false; return; } openWord(k); });

      const card = buildCard(w, data, cardL, cardT, f.cx - ccx, f.cy - ccy);
      stage.append(card.el);
      st.cards.push(card);
    });
    chip.style.top = Math.round(st.faces[0].cy - 18) + 'px';
    stage.append(nav);
    stage.append(h('div', 'pz-hint', { style: `left:${W - 680}px;top:${H - 70}px` }));

    st.root = root; st.stage = stage; st.asm = asm; st.asmT = asmT; st.back = back; st.pill = pill;

    // ---- behaviour ----
    function setHint() {
      stage.querySelector('.pz-hint').textContent = st.touch
        ? 'tap a word to preview, tap it again to open · tap your board to go back'
        : 'point at a word to pick it · it stays picked until you point at another or move onto your board · click to open · Esc to go back';
    }
    function pick(k) {
      if (st.picked === k) return;
      if (st.picked != null) unpickVisual();
      st.prev = st.last; st.last = k; st.picked = k;
      const f = st.faces[k];
      root.classList.add('pz-pick');
      f.btn.classList.add('pz-sel');
      f.face.style.minWidth = f.wLong + 'px';
      if (!reduced) f.fl.style.animation = 'pbWave 3.2s ease-in-out infinite';
      st.faces.forEach((o, j) => { o.btn.style.transform = j === k ? '' : `translateY(${j < k ? -6 : 6}px)`; });
      const c = st.cards[k];
      c.el.style.display = 'block';
      if (!c.rendered) { c.rendered = true; c.afterShow && c.afterShow(); }
      chip.style.top = Math.round(f.cy - 18) + 'px';
      chip.style.setProperty('--rot', (st.last > st.prev ? -16 : 4) + 'deg');
      chip.classList.add('pz-chip-on');
      setHint();
      schedule();
    }
    function unpickVisual() {
      const f = st.faces[st.picked];
      f.btn.classList.remove('pz-sel');
      f.face.style.minWidth = ''; f.face.style.transform = ''; f.fl.style.animation = '';
      f.sh.style.transform = '';
      st.cards[st.picked].el.style.display = 'none';
    }
    function unpick() {
      if (st.picked == null) return;
      unpickVisual();
      st.picked = null;
      root.classList.remove('pz-pick');
      st.faces.forEach((o) => { o.btn.style.transform = ''; });
      chip.style.setProperty('--rot', '-8deg');
      chip.classList.remove('pz-chip-on');
    }
    function schedule() { if (!st.raf) st.raf = requestAnimationFrame(frame); }
    function frame() {
      st.raf = 0;
      const mx = st.mx, my = st.my;
      if (st.picked != null && !reduced) {
        const f = st.faces[st.picked];
        const cxw = LX + f.wLong / 2;
        const dxw = clamp1((mx - cxw) / (f.wLong / 2)), dyw = clamp1((my - f.cy) / (f.h / 2));
        f.face.style.transform = st.playing === st.picked
          ? 'scale(1.3) translateX(30px)'
          : `perspective(500px) translateY(-4px) rotate(-2.5deg) rotateX(${(-dyw * MAX_TILT * 0.8).toFixed(2)}deg) rotateY(${(dxw * MAX_TILT).toFixed(2)}deg)`;
        f.sh.style.transform = `translateX(${(dxw * 35).toFixed(1)}%)`;
        const c = st.cards[st.picked];
        const tdx = clamp1((mx - ccx) / 500), tdy = clamp1((my - ccy) / 400);
        c.inner.style.transform = `perspective(900px) rotate(2.5deg) rotateX(${(-tdy * 7).toFixed(2)}deg) rotateY(${(tdx * 9).toFixed(2)}deg)`;
        c.bg.style.transform = `translate(${(tdx * 16).toFixed(1)}px,${(tdy * 12).toFixed(1)}px)`;
        c.mid.style.transform = `translate(${(-tdx * 4).toFixed(1)}px,${(-tdy * 3).toFixed(1)}px)`;
        c.fg.style.transform = `translate(${(-tdx * 9).toFixed(1)}px,${(-tdy * 6).toFixed(1)}px)`;
        c.shine.style.transform = `translateX(${(tdx * 30).toFixed(1)}%)`;
      }
      if (st.bh && st.picked == null && !reduced) {
        const bdx = clamp1((mx - 920) / 330), bdy = clamp1((my - (H / 2 - 40)) / 250);
        asm.style.transform = asmT(true, bdx, bdy);
        sheen.firstElementChild.style.transform = `translateX(${(bdx * 30).toFixed(1)}%)`;
      }
    }
    st.onMove = (e) => {
      st.mx = e.clientX / scale; st.my = e.clientY / scale; st.ptype = e.pointerType;
      if (st.picked != null && e.pointerType === 'mouse' && st.mx > edgeX(st.my)) unpick();
      if (st.picked != null || st.bh) schedule();
    };
    back.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse' || st.touch) return;
      st.bh = true; root.classList.add('pz-bh'); asm.classList.add('pz-fast'); schedule();
    });
    back.addEventListener('pointerleave', () => {
      st.bh = false; root.classList.remove('pz-bh'); asm.classList.remove('pz-fast'); asm.style.transform = asmT(false, 0, 0);
    });
    back.addEventListener('click', () => close());
    root.addEventListener('pointermove', st.onMove);
    // The "not done yet" page: slides over the menu; Back and Esc both return to the board.
    function showMode(title) {
      st.playing = -1;
      const back = h('button', 'pz-mback', { type: 'button' }, svgEl('<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>'), 'Back to the board');
      back.addEventListener('click', () => close());
      const m = h('div', 'pz-mode', { role: 'region', 'aria-label': title },
        h('div', 'pz-mbar', {}, back),
        h('div', 'pz-mmid', {}, h('div', 'pz-mtitle', { text: title }), h('div', 'pz-msub', { text: 'not done yet' })));
      root.append(m);
      back.focus({ preventScroll: true });
    }
    function openWord(k) {
      if (st.playing >= 0) return;
      st.playing = k; st.raf = 0; frame();
      const f = st.faces[k]; f.face.style.transform = 'scale(1.3) translateX(30px)';
      st.timers.push(setTimeout(() => {
        if (st.list[k].todo) { showMode(st.list[k].name); return; }
        const id = st.list[k].id; close(); act(id);
      }, reduced ? 0 : 220));
    }
    setHint();
    return st;
  }

  function buildCard(w, data, L, T, fx, fy) {
    const el = h('div', 'pz-deal', { style: `display:none;left:${L}px;top:${T}px;--fx:${Math.round(fx)}px;--fy:${Math.round(fy)}px` });
    const inner = h('div', 'pz-cardIn');
    const face = h('div', 'pz-card');
    const bg = h('div', 'pz-bigglyph', { text: w.big });
    const shine = h('div', 'pz-cshine');
    const fg = h('div', 'pz-chead');
    fg.append(h('span', 'pz-cglyph', { text: w.glyph }), h('span', 'pz-cname', { text: w.name }));
    const mid = h('div', 'pz-cmid');
    const card = { el, inner, bg, shine, fg, mid, rendered: false, afterShow: null };
    const kick = h('span', 'pz-ckick');
    fg.append(kick);
    const note = h('div', 'pz-cnote');

    if (w.id === 'nuet' || w.id === 'sat') {
      const d = data[w.id];
      if (!d.q) {
        kick.textContent = 'no questions on this device yet';
        note.textContent = 'add some';
        mid.append(h('div', 'pz-cline', { text: 'Photos of NUET questions you add will be listed here. Picking this word opens the add dialog.' }));
      } else {
        const q = d.q;
        kick.textContent = [plain(q.topic), plain(numOf(q))].filter(Boolean).join(' · ');
        note.textContent = d.count + ' questions';
        if (w.id === 'nuet' && q.photo) {
          const ph = h('div', 'pz-cphoto'); ph.innerHTML = q.diagramHtml || ''; mid.append(ph);
        } else {
          const ln = h('div', 'pz-cline'); ln.innerHTML = q.prompt || ''; mid.append(ln);
          card.afterShow = () => deps.renderMath(ln);
        }
        const keys = q.type === 'mcq' ? Object.keys(q.choices || {}) : [];
        if (keys.length) { const row = h('div', 'pz-cchoices'); keys.forEach((k) => row.append(h('span', 'pz-cch', { text: k }))); mid.append(row); }
      }
    } else if (w.todo) {
      kick.textContent = 'no screen yet';
      note.textContent = 'not done yet';
      mid.innerHTML = PREVIEWS[w.id] || '';
    } else {
      const s = data.settings;
      kick.textContent = s.info.tabs;
      note.textContent = s.info.react + ' = reactions';
      const wrap = h('div', 'pz-cset');
      wrap.append(svgEl('<svg aria-hidden="true" width="150" height="150" viewBox="0 0 24 24" fill="#F6E6D0" stroke="#2A1D16" stroke-width="1.4" stroke-linejoin="round" class="pz-gear"><path d="M10.3 2.5h3.4l.5 2.4 1.6.7 2.1-1.3 2.4 2.4-1.3 2.1.7 1.6 2.4.5v3.4l-2.4.5-.7 1.6 1.3 2.1-2.4 2.4-2.1-1.3-1.6.7-.5 2.4h-3.4l-.5-2.4-1.6-.7-2.1 1.3-2.4-2.4 1.3-2.1-.7-1.6-2.4-.5v-3.4l2.4-.5.7-1.6-1.3-2.1 2.4-2.4 2.1 1.3 1.6-.7z"/><circle cx="12" cy="12" r="3.2" fill="#EBC27A"/></svg>'));
      const rows = h('div', 'pz-crows');
      s.rows.forEach((r) => rows.append(h('div', 'pz-crow', {}, r.n, h('span', 'pz-tog' + (r.on ? ' on' : ''), {}, h('span')))));
      wrap.append(rows); mid.append(wrap);
    }
    face.append(bg, shine, fg, note, mid);
    inner.append(face); el.append(inner);
    return card;
  }

  // ---------- what the words do: the site's existing behaviour ----------
  function act(id) {
    if (id === 'settings') { deps.openSettings(); return; }
    const d = readData()[id];
    if (!d.q) { if (id === 'nuet') deps.openAddNuet(); return; }
    if (d.here) return;                          // already on that side: just back to the board
    deps.goTo(d.target);
  }

  // ---------- open / close ----------
  function onResize() { if (S) { clearTimeout(S.rt); S.rt = setTimeout(() => { if (S) { const keep = S.prevFocus; teardown(); mount(keep, true); } }, 120); } }
  function mount(prevFocus, quiet) {
    S = build();
    S.prevFocus = prevFocus;
    document.body.append(S.root);
    if (!quiet) { S.root.classList.add('pz-enter'); }
    // next frame: add the "on" class so the CSS transitions run from the closed state
    requestAnimationFrame(() => {
      if (!S) return;
      S.root.classList.add('pz-on');
      S.asm.style.transform = S.asmT(false, 0, 0);
    });
    if (quiet) {
      S.root.classList.add('pz-on', 'pz-nodelay'); S.asm.style.transform = S.asmT(false, 0, 0);
      requestAnimationFrame(() => requestAnimationFrame(() => { if (S) S.root.classList.remove('pz-nodelay'); }));
    }
    S.root.focus({ preventScroll: true });
    window.addEventListener('resize', onResize);
  }
  function teardown() {
    if (!S) return;
    window.removeEventListener('resize', onResize);
    if (S.raf) cancelAnimationFrame(S.raf);
    S.timers.forEach(clearTimeout);
    S.root.remove();
    S = null;
  }
  function open() {
    if (S) return;
    const ae = document.activeElement;
    mount(ae && ae !== document.body ? ae : null, false);
  }
  function close() {
    if (!S) return;
    const keep = S.prevFocus;
    teardown();
    if (keep && keep.isConnected) { try { keep.focus({ preventScroll: true }); } catch { /* gone */ } }
  }

  // ---------- the two ways in ----------
  function onKey(e) {
    if (S) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      e.stopPropagation();
      return;
    }
    if (e.key !== 'Escape' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (deps.claimEsc()) return;                 // something else is open and gets the key
    e.preventDefault();
    open();
  }
  function install() {
    if (installed) return;
    installed = true;
    window.addEventListener('keydown', onKey, true);   // capture: sees the state before anyone reacts to the key
    const lg = deps.logo;
    if (lg) {
      lg.setAttribute('role', 'button'); lg.setAttribute('tabindex', '0'); lg.setAttribute('title', 'Menu (Esc)');
      lg.addEventListener('click', () => (S ? close() : open()));
      lg.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(); } });
    }
  }
  return { install, open, close, isOpen: () => !!S };
}
