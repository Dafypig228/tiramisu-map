/**
 * desk/solve-math.js — S1, the page he solves a math question on. NUET (a photo)
 * and SAT (text + LaTeX, multiple choice or a typed answer) share this one card.
 *
 * The accepted design is Solve-Math (cream card, grip, Aa, adaptive options,
 * pen marks, a quiet question-bank run). This is that design in plain DOM. The
 * card lives in the world layer, so the board and the camera treat it as they
 * treat the old question card, which stays in the page, invisible, because a
 * lot of code still reads it.
 *
 * What it owns: the card, the option marks (the pure part is option-marks.js),
 * the Check / try again / Show answer run, the count-up clock. What it does not
 * own: ink (the board), answers and progress (app.js, reached through deps),
 * and which question is open. It writes nothing of its own to the board except
 * one tag on a stroke (`optMark`), so a crossed-out option comes back with its
 * ink after a reload and goes when that ink goes.
 *
 * Nothing runs while he draws. `onStroke` is called once, from pointer-up.
 *
 * SAT: the prompt and the options are bank HTML with $LaTeX$, rendered by
 * deps.renderMath; a question with no choices is a typed answer (grid-in) and
 * gets a field in place of the options (no pen marks there). A photo question has no separate figure (the photo is
 * the whole question), so there is no drag-out for it. The "Unsure" toggle in
 * the design has no data behind it yet, so it is not drawn.
 */
import { areaOf, classify, touchesArea } from './option-marks.js';
import { topicShort } from '../world/exam.js';

export const FS_KEY = 'tira.questionFs';
export const POS_KEY = 'tira.cardPos';
export const FS_MIN = 14;
export const FS_MAX = 26;

/** The font size he last chose, clamped; 18 when nothing valid is stored. */
export function readFs(storage) {
  try { const v = parseInt(storage.getItem(FS_KEY), 10); if (v >= FS_MIN && v <= FS_MAX) return v; } catch { /* default */ }
  return 18;
}
/** Where he left the card ({x, y} in board units) or null for "where it starts". */
export function readPos(storage) {
  try {
    const q = JSON.parse(storage.getItem(POS_KEY) || 'null');
    if (q && Number.isFinite(q.x) && Number.isFinite(q.y)) return { x: q.x, y: q.y };
  } catch { /* default */ }
  return null;
}
/** Card width in board units. A photo question is as wide as the size he picked. */
export function cardWidth(fs, isStack, isPhoto) {
  if (isPhoto) return Math.round(560 + (fs - 18) * 24);
  return Math.round((isStack ? 560 : 500) + (fs - 18) * (isStack ? 16 : 14));
}

/**
 * How many characters an option shows once the HTML and the LaTeX are out of
 * the way: `$\\frac{3}{4}$` is 3 ("3/4"), `$22\\%$` is 3, a math picture is 5.
 * Only a first guess for the layout (the card measures the real thing after it
 * is drawn), but it is what decides "row of boxes" against "stacked rows".
 * @param {string} v
 * @returns {number}
 */
export function visibleLength(v) {
  let t = String(v ?? '');
  t = t.replace(/<img\b[^>]*>/gi, '\u00a4\u00a4\u00a4\u00a4\u00a4').replace(/<[^>]*>/g, '');
  t = t.replace(/&nbsp;/g, ' ').replace(/&(lt|gt|amp|quot|#39);/g, 'x');
  t = t.replace(/\\[$%&#_{}]/g, '\u00a4');                       // an escaped sign is one sign
  t = t.replace(/\{,\}/g, ',');
  for (let i = 0; i < 4; i++) t = t.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2');
  for (let i = 0; i < 4; i++) t = t.replace(/\\sqrt\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g, '\u00a4$1');
  t = t.replace(/\\(?:text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}/g, '$1');
  t = t.replace(/\\(?:left|right|,|;|:|!|quad|qquad|displaystyle)/g, '');
  t = t.replace(/\\[a-zA-Z]+/g, '\u00a4');                      // \pi, \le, \theta: one sign each
  t = t.replace(/[$^_{}\\]/g, '').replace(/\s+/g, ' ').trim();
  return t.length;
}

/**
 * Adaptive layout: a row when every option is short (9 visible characters or
 * fewer), else stacked rows. @param {string[]} values
 */
export function optionsStacked(values) {
  return values.some((v) => visibleLength(v) > 9 || v.includes('class="wq-opt"')); // a picture option (ingested paper) gets a row of its own
}

/** A question with no choices is answered by typing it (SAT grid-in). @param {Object} q */
export function isGridIn(q) {
  if (!q || q.photo) return false;
  if (q.type === 'gridin') return true;
  return q.type !== 'mcq' && !(q.choices && Object.keys(q.choices).length);
}

/** Typed answer against the key: "3/4" and "0.75" are the same number. (The check app.js has always made.) */
export function gridMatches(val, answer) {
  const num = (x) => { const s = String(x).trim(); return s.includes('/') ? Number(s.split('/')[0]) / Number(s.split('/')[1]) : Number(s); };
  return Math.abs(num(val) - num(answer)) < 0.001;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Time on the question: from the start to the end (or now), minus the time it was paused. */
export function elapsedMs(S, now = Date.now()) {
  return Math.max(0, (S.tEnd || S.pausedAt || now) - S.t0 - (S.pausedMs || 0));
}
/** Stop the clock at `now` (a pause he asked for, or the tab going away: `auto`). */
export function clockPause(S, now = Date.now(), auto = false) {
  if (!S || S.tEnd || S.pausedAt) return false;
  S.pausedAt = now; S.autoPaused = !!auto;
  return true;
}
/** Start it again. With `onlyAuto`, a pause he asked for stays. */
export function clockResume(S, now = Date.now(), onlyAuto = false) {
  if (!S || S.tEnd || !S.pausedAt || (onlyAuto && !S.autoPaused)) return false;
  S.pausedMs = (S.pausedMs || 0) + (now - S.pausedAt); S.pausedAt = 0; S.autoPaused = false;
  return true;
}
const fmt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const ICON = {
  x: 'M6 6l12 12M18 6L6 18',
  back: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  pause: 'M9 5.5v13M15 5.5v13',
  play: 'M8 5.5v13l10.5-6.5z',
  eyeOn: 'M3 12s4-6 9-6 9 6 9 6-4 6-9 6-9-6-9-6zM14.5 12a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0',
  eyeOff: 'M3 3l18 18M10.6 6.1A9.7 9.7 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-2.7 3.3M6.4 6.4C4.2 7.9 3 12 3 12s4 6 9 6a8.7 8.7 0 0 0 4.2-1.1',
};
const svg = (d, w = 10, sw = 3.4) => `<svg aria-hidden="true" width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"></path></svg>`;

/**
 * A "run" changes what the card is for. The question bank (no run) checks each
 * answer. In a set, Blind Review and the reveal (src/desk/set-run.js) the card
 * only records picks and says nothing about right or wrong until the reveal.
 * @typedef {Object} Run
 * @property {'set'|'br'|'reveal'} kind
 * @property {string} chip                 text of the chip (Q3, "Q2 · 1 of 3")
 * @property {string} [chipBg]
 * @property {string} [chipFg]
 * @property {string} [note]               small text after the chip
 * @property {string} foot                 the line at the bottom
 * @property {{label: string, onClick: () => void}|null} main     the gold button
 * @property {{label: string, onClick: () => void}|null} [second] a plain button beside it
 * @property {(v: string|null) => void} onPick   he picked, unpicked, or typed: the pick (or typed value) now
 * @property {(() => {text: string, cls?: string}|null)} [clock]  the set's clock; null = no clock pill
 * @property {boolean} [locked]            reveal: nothing can be picked or crossed
 * @property {'br'} [pickStyle]            Blind Review draws a pick in the second ink colour
 * @property {Object<string,{t:string,c:string,bad?:boolean}>} [tags]  reveal: a tag under an option
 * @property {string} [rightL]             reveal: the right option
 * @property {{t:string,c:string,ok:boolean}} [gridTag]   reveal: what to say under a typed answer
 */

/**
 * @param {Object} deps
 * @param {HTMLElement} deps.mount           the world layer: the card goes in here
 * @param {HTMLElement} deps.clockBefore     the clock pill is put in front of this
 * @param {Storage} deps.storage
 * @param {{x:number,y:number,z:number}} deps.cam
 * @param {(sx:number, sy:number) => {x:number,y:number}} deps.screenToWorld
 * @param {() => Object[]} deps.objects      the live board
 * @param {(keep:(o:Object)=>boolean, undoable:boolean) => void} deps.removeInk
 * @param {(patch:Object) => void} deps.setAnswer
 * @param {(q:Object, ok:boolean, shown:string) => void} deps.recordAnswer
 * @param {() => void} deps.next
 * @param {() => boolean} deps.isStarred
 * @param {() => void} deps.toggleStar
 * @param {(world:{x:number,y:number}) => void} deps.copyFigure
 * @param {(rect:{x:number,y:number,w:number,h:number}) => ({move:(dx:number,dy:number)=>void, end:()=>void}|null)} [deps.grabInk]
 *        takes the board objects whose centre is inside the card's rect; move(dx, dy) is the offset from where the grab began
 * @param {(el:Element) => void} deps.renderMath
 * @param {(s:string) => void} deps.toast
 */
export function createSolveMath(deps) {
  const root = document.createElement('div');
  root.className = 's1-card';
  root.style.display = 'none';
  deps.mount.appendChild(root);

  const clockEl = document.createElement('span');
  clockEl.className = 's1-clock';
  clockEl.style.display = 'none';
  deps.clockBefore.parentNode.insertBefore(clockEl, deps.clockBefore);

  const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Everything about the open question that is not on the board. */
  let S = null;
  let fs = readFs(deps.storage);
  let pos = readPos(deps.storage);
  let tick = 0, hintTimer = 0, rafRefresh = 0, timerHidden = false;
  try { timerHidden = deps.storage.getItem('tira.s1ClockHidden') === '1'; } catch { /* shown */ }

  const q = () => S && S.q;
  const vals = () => { if (S && S.grid) return []; const c = (S && S.q.choices) || {}; return Object.keys(c).map((k) => [k, String(c[k] ?? '')]); };
  const isStack = () => !!S && !S.grid && (S.forceStack || optionsStacked(vals().map((v) => v[1])));
  const isCrossed = (l) => S.xCrossed.has(l) || S.inkCrossed.has(l);
  const isTried = (l) => S.tried.includes(l);

  // ---------- geometry ----------
  function optRects() {
    const out = [];
    root.querySelectorAll('[data-opt]').forEach((n) => {
      const b = n.getBoundingClientRect();
      const a = deps.screenToWorld(b.left, b.top), c = deps.screenToWorld(b.right, b.bottom);
      const dt = n.querySelector('.s1Let'), r = { l: n.getAttribute('data-opt'), x: a.x, y: a.y, w: c.x - a.x, h: c.y - a.y };
      if (dt) { const d = dt.getBoundingClientRect(), m = deps.screenToWorld((d.left + d.right) / 2, (d.top + d.bottom) / 2); r.dot = { x: m.x, y: m.y }; }
      out.push(r);
    });
    return out;
  }
  function place() {
    const w = S ? cardWidth(fs, isStack(), !!S.q.photo) : 560;
    root.style.width = w + 'px';
    const p = pos || { x: -Math.round(w / 2), y: -240 };
    root.style.left = Math.round(p.x) + 'px';
    root.style.top = Math.round(p.y) + 'px';
  }

  // ---------- drawing the card ----------
  function renderShell() {
    const Q = S.q;
    root.innerHTML = `
      <div class="s1Head">
        <button type="button" class="s1Grip s1-hit" title="Drag to move the card · double-click to put it back" aria-label="Move the card"><svg aria-hidden="true" width="10" height="16" viewBox="0 0 10 16" fill="#B9A08A"><circle cx="2.5" cy="3" r="1.5"/><circle cx="7.5" cy="3" r="1.5"/><circle cx="2.5" cy="8" r="1.5"/><circle cx="7.5" cy="8" r="1.5"/><circle cx="2.5" cy="13" r="1.5"/><circle cx="7.5" cy="13" r="1.5"/></svg></button>
        <span class="s1Chip"${S.run && S.run.chipBg ? ` style="background:${S.run.chipBg};color:${S.run.chipFg || 'inherit'}"` : ''}>${S.run ? esc(S.run.chip) : Q.photo ? esc(topicShort(Q)) + ' · ' + esc(String(Q.num || '').replace('#', 'Q')) : esc(String(Q.num || ''))}</span>${S.run && S.run.note ? `<span class="s1Note">${esc(S.run.note)}</span>` : ''}
        <span class="s1Aa"><span class="s1AaL">A<span>a</span></span>
          <button type="button" class="s1Btn s1-hit" data-fs="-1" aria-label="Smaller text">−</button>
          <span class="s1FsN"></span>
          <button type="button" class="s1Btn s1-hit" data-fs="1" aria-label="Bigger text">+</button></span>
        <button type="button" class="s1Star s1Press s1-hit" aria-label="Star this question" title="Star it to find it again"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/></svg></button>
      </div>
      <div class="s1Body"></div>
      <div class="s1Hint" hidden></div>
      <div class="s1Opts"></div>
      <div class="s1Foot"></div>
      <div class="s1Ink"></div>`;
    const grip = root.querySelector('.s1Grip');
    grip.addEventListener('pointerdown', gripDown);
    grip.addEventListener('dblclick', () => {
      try { deps.storage.removeItem(POS_KEY); } catch { /* ok */ }
      const r0 = worldRect(), x0 = r0.x, y0 = r0.y;
      const g = deps.grabInk && deps.grabInk(r0); // opens the undo step while the card is still where it was
      pos = null; root.classList.add('s1-glide'); place(); setTimeout(() => root.classList.remove('s1-glide'), 340);
      if (g) { // the ink on the card goes back with it
        g.move((parseFloat(root.style.left) || 0) - x0, (parseFloat(root.style.top) || 0) - y0);
        g.end();
      }
    });
    root.querySelectorAll('[data-fs]').forEach((b) => b.addEventListener('click', () => setFs(fs + Number(b.dataset.fs))));
    root.querySelector('.s1Star').addEventListener('click', () => { deps.toggleStar(); paintStar(); });
    renderBody();
  }
  function paintStar() {
    const b = root.querySelector('.s1Star'); if (b) b.classList.toggle('on', !!deps.isStarred());
  }
  function renderBody() {
    const Q = S.q, body = root.querySelector('.s1Body');
    root.querySelector('.s1FsN').textContent = fs;
    if (Q.photo) {
      // An image-only source shows its crop (ARCHITECTURE.md D1): the photo sits where the question text would.
      body.innerHTML = Q.diagramHtml || '';
      const img = body.querySelector('img');
      if (img) { img.className = 's1Photo'; img.style.maxHeight = Math.round(520 * cardWidth(fs, false, true) / 560) + 'px'; img.draggable = false; }
    } else {
      // A picture or an svg can be dragged out onto the board (the same copy the old card had). A table is just shown.
      const dragFig = /<(img|svg)\b/i.test(Q.diagramHtml || '');
      body.innerHTML = `<div class="s1Q" style="font:500 ${fs}px Fredoka, sans-serif;line-height:1.4"></div>${dragFig ? '<div class="s1Fig" title="Drag onto the board to draw on it"><span class="s1FigBox"></span><span class="s1FigTag">drag</span></div>' : ''}`;
      const qt = body.querySelector('.s1Q'); qt.innerHTML = Q.prompt || '';
      deps.renderMath(qt);
      const fig = body.querySelector('.s1Fig');
      if (fig) { fig.querySelector('.s1FigBox').innerHTML = Q.diagramHtml; fig.addEventListener('pointerdown', figDown); }
      else if (Q.diagramHtml) {
        const t = document.createElement('div'); t.className = 's1Tbl'; t.innerHTML = Q.diagramHtml;
        body.style.flexWrap = 'wrap'; body.appendChild(t); deps.renderMath(t);
      }
    }
    place();
    renderOpts(); renderFoot(); renderInk(); paintStar();
  }
  function renderOpts() {
    if (!S) return;
    if (S.grid) { renderGrid(); return; }
    const list = vals(), stack = isStack();
    const optH = stack ? Math.round(fs * 2.6) : Math.round(fs * 3.9), ofs = stack ? Math.max(13, Math.round(fs * 0.83)) : fs;
    const el = root.querySelector('.s1Opts');
    el.style.cssText = `display:flex;flex-direction:${stack ? 'column' : 'row'};gap:${stack ? 7 : 8}px;margin-top:16px`;
    const ans = S.q.answer, fx = S.fx; S.fx = null;
    el.innerHTML = list.map(([l, v]) => {
      const run = S.run, rt = run && run.tags && run.tags[l], bad = !!(rt && rt.bad);
      const tried = isTried(l), right = run ? (run.kind === 'reveal' && l === run.rightL) : (!!S.status && l === ans);
      const x = (isCrossed(l) || tried) && !right && !bad, p = (l === S.pick || bad) && !right;
      let tag = '', tagC = '#8A6A52';
      if (rt) { tag = rt.t; tagC = rt.c; }
      if (tried) { tag = l === S.first ? 'first try ✗' : 'not this one'; tagC = '#C2452D'; }
      if (right && !run) { tag = S.status === 'shown' ? 'answer' : (S.first === ans || !S.first ? 'right · 1st try' : 'right'); tagC = '#4E7A2E'; }
      const anim = fx && fx.l === l ? `s1${fx.kind} .${fx.kind === 'Right' ? 42 : fx.kind === 'Wrong' ? 44 : 26}s cubic-bezier(.22,.8,.3,1)` : 'none';
      const brP = !!(run && run.pickStyle === 'br');
      const bg = right ? '#E4F0D6' : bad ? '#F7DDD5' : p ? (brP ? '#FBE3DC' : '#F6E6D0') : x ? '#F7EFE4' : '#FFF9F0';
      const dot = right ? '#A8C98E' : bad ? '#D2553F' : p ? (brP ? '#D2553F' : '#4A2E1E') : 'transparent';
      const bd = x ? '#C9B29A' : '#4A2E1E', fg = x ? '#A08670' : '#2A1D16';
      // picked stays in its place: no turn, no overlap; a gold fill, a heavier outline (inset, so nothing moves) and a filled dot
      const sh = x ? 'none' : (p ? '0 3px 0 #4A2E1E, inset 0 0 0 1.5px #4A2E1E' : right ? '0 3px 0 #4A2E1E' : '0 2px 0 #4A2E1E');
      const tf = p || right ? 'translateY(-1px)' : 'none';
      const letFg = p ? '#FFF9F0' : fg;
      const bare = v === '';
      return `<span class="s1Opt" data-opt="${esc(l)}" style="flex:${stack ? 'none' : '1'};min-height:${optH}px;padding:${stack ? '6px 30px 6px 10px' : '0'};border:2px solid ${bd};background:${bg};box-shadow:${sh};opacity:${x ? 0.62 : 1};transform:${tf};animation:${anim};flex-direction:${stack ? 'row' : 'column'};justify-content:${stack ? 'flex-start' : 'center'};gap:${stack ? 10 : 2}px">
        <button type="button" class="s1Let s1-hit" data-pick="${esc(l)}" aria-label="Pick ${esc(l)}" title="Pick ${esc(l)}" style="position:${stack ? 'static' : 'absolute'};width:${stack ? 22 : 18}px;height:${stack ? 22 : 18}px;border:1.5px solid ${bd};background:${dot};color:${letFg}">${bare ? '' : esc(l)}</button>
        <span class="s1OT" style="margin-top:${stack || bare ? 0 : 6}px;font:${p || right ? 600 : 500} ${bare ? Math.round(ofs * 1.15) : ofs}px Fredoka, sans-serif;color:${fg};text-decoration:${x && !bare ? 'line-through' : 'none'}">${bare ? esc(l) : v}</span>
        <button type="button" class="s1X s1-hit" data-x="${esc(l)}"${run && run.locked ? ' hidden' : ''} title="${x ? 'Bring ' + esc(l) + ' back' : 'Cross out ' + esc(l)}" aria-label="${x ? 'Bring ' + esc(l) + ' back' : 'Cross out ' + esc(l)}" style="background:${x ? '#F6E6D0' : '#FFF9F0'};opacity:${x ? 1 : ''}">${svg(x ? ICON.back : ICON.x)}</button>
        <span class="s1Tag" style="position:${stack ? 'static' : 'absolute'};margin-left:${stack ? 'auto' : 0};color:${tagC}">${esc(tag)}</span>${peerBadge(l)}
      </span>`;
    }).join('');
    el.querySelectorAll('.s1Let').forEach((b) => b.addEventListener('click', () => choose(b.dataset.pick)));
    el.querySelectorAll('.s1X').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const l = b.dataset.x;
      if (S.run ? S.run.locked : (S.status && l === S.q.answer)) return;
      if (isTried(l) && !isCrossed(l)) return;
      toggleCross(l);
    }));
    if (!S.q.photo) { deps.renderMath(el); fitCheck(); }
  }
  /** A friend's pick, from the room: their initial on the option, ringed green or red once they have checked. */
  function peerBadge(l) {
    const p = S.peer;
    if (!p || !p.pick || p.pick !== l) return '';
    return `<span class="s1Peer ${p.result || ''}" title="${esc(p.name)}${p.result ? ' · ' + (p.result === 'correct' ? 'right' : 'not yet') : ''}" style="background:${esc(p.color || '#6E5A4C')}">${esc(p.letter)}</span>`;
  }
  /**
   * The first guess at row or stacked is by character count. LaTeX pictures and
   * wide fractions only show their real width once drawn, so measure: if the row
   * does not fit, go to stacked rows (and stay there for this question and size).
   */
  function fitCheck() {
    if (!S || S.grid || S.q.photo || S.forceStack || isStack()) return;
    const me = S;
    const over = () => {
      const el = root.querySelector('.s1Opts');
      if (!el) return false;
      if (el.scrollWidth > el.clientWidth + 1) return true;
      return [...el.querySelectorAll('.s1OT')].some((n) => n.scrollWidth > n.parentElement.clientWidth - 6);
    };
    const go = () => {
      if (S !== me || S.forceStack || !over()) return;
      S.forceStack = true; place(); renderOpts(); renderFoot();
    };
    const wait = [...root.querySelectorAll('.s1Opts img')].filter((i) => !i.complete);
    if (wait.length) Promise.all(wait.map((i) => new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }))).then(go);
    requestAnimationFrame(go); setTimeout(go, 600);
  }
  /** The typed-answer field of a grid-in question: built once, then only repainted (so typing is never interrupted). */
  function renderGrid() {
    const el = root.querySelector('.s1Opts'), Q = S.q;
    el.style.cssText = 'display:block;margin-top:16px';
    let inp = el.querySelector('.s1GridIn');
    if (!inp) {
      el.innerHTML = '<div class="s1Grid"><input class="s1GridIn s1-hit" type="text" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Your answer" placeholder="Your answer"><span class="s1GridTag"></span></div>';
      inp = el.querySelector('.s1GridIn');
      inp.value = S.val;
      inp.addEventListener('input', () => {
        S.val = inp.value; S.wrongNow = false;
        clearTimeout(S.sendT);
        const me = S;
        S.sendT = setTimeout(() => { if (S !== me || S.status) return; if (S.run) S.run.onPick(me.val.trim() || null); else deps.setAnswer({ val: me.val, result: null }); }, S.run ? 700 : 300);
        paintGrid(); paintMain();
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); check(); } if (e.key !== 'Escape') e.stopPropagation(); });
    }
    paintGrid();
  }
  function paintGrid() {
    const inp = root.querySelector('.s1GridIn'), tag = root.querySelector('.s1GridTag');
    if (!inp || !S) return;
    const st = S.status, Q = S.q, run = S.run;
    inp.style.font = `500 ${fs}px Fredoka, sans-serif`;
    inp.disabled = !!st || !!(run && run.locked);
    if (run && run.gridTag) { inp.classList.toggle('right', run.gridTag.ok); inp.classList.toggle('wrong', !run.gridTag.ok); tag.textContent = run.gridTag.t; tag.style.color = run.gridTag.c; return; }
    inp.classList.toggle('right', st === 'right' || st === 'shown');
    inp.classList.toggle('wrong', !!S.wrongNow && !st);
    let t = '', c = '#8A6A52';
    if (st === 'right') { t = S.first === S.val.trim() ? 'right · 1st try' : 'right'; c = '#4E7A2E'; }
    else if (st === 'shown') { t = 'answer · ' + Q.answer; c = '#4E7A2E'; }
    else if (S.wrongNow) { t = S.tried[0] === S.val.trim() ? 'first try ✗' : 'not this one'; c = '#C2452D'; }
    tag.textContent = t; tag.style.color = c;
    const p = S.peer;
    let b = root.querySelector('.s1Grid .s1Peer');
    if (p && p.val && !st) {
      if (!b) { b = document.createElement('span'); root.querySelector('.s1Grid').appendChild(b); }
      b.className = 's1Peer s1PeerG ' + (p.result || ''); b.style.background = p.color || '#6E5A4C'; b.textContent = p.letter; b.title = p.name + (p.result ? ' · ' + (p.result === 'correct' ? 'right' : 'not yet') : '');
    } else if (b) b.remove();
    if (S.fx && S.fx.grid) { const k = S.fx.kind; S.fx = null; if (!calm()) { inp.style.animation = 'none'; void inp.offsetWidth; inp.style.animation = `s1${k} .4s cubic-bezier(.22,.8,.3,1)`; } }
  }
  function paintMain() {
    const m = root.querySelector('.s1Main');
    if (m && S && !S.run) m.style.opacity = !S.status && !(S.grid ? S.val.trim() : S.pick) ? 0.55 : 1;
  }
  function checkGrid() {
    const Q = S.q, val = S.val.trim();
    if (!val) return;
    if (!Q.answer) { deps.toast('No answer key saved for this one'); return; }
    clearTimeout(S.sendT);
    if (!S.first) S.first = val;
    if (gridMatches(val, Q.answer)) {
      S.status = 'right'; S.val = val; S.wrongNow = false; S.fx = { grid: true, kind: 'Right' }; endClock();
      deps.setAnswer({ val, result: 'correct' });
      deps.recordAnswer(Q, true, val);
    } else {
      S.tried.push(val); S.wrongNow = true; S.fx = { grid: true, kind: 'Wrong' };
      deps.setAnswer({ val, result: 'wrong' });
      deps.recordAnswer(Q, false, val);
    }
    renderOpts(); renderFoot(); paintClock();
  }
  function foot() {
    if (S.run) return S.run.foot;
    const Q = S.q, st = S.status, tried = S.tried.length;
    if (st === 'right') return S.first === Q.answer ? 'Right on the first try.' : 'Right. Your first try is saved too.';
    if (st === 'shown') return 'Answer shown. Your tries are saved.';
    if (tried) return 'Not this one. Try again, or show the answer.';
    if (S.grid) return 'Type the answer, then Check. 3/4 and 0.75 both work.';
    return 'Circle an option with the pen to pick it, slash one to cross it out. Tap its dot to pick it.';
  }
  function renderFoot() {
    if (!S) return;
    const Q = S.q, st = S.status, tried = S.tried.length;
    const hasHint = !!(Q.hint && (!Array.isArray(Q.hint) || Q.hint.length));
    const f = root.querySelector('.s1Foot');
    const stack = isStack();
    f.style.marginTop = (stack ? 16 : 24) + 'px';
    if (S.run) { // a set, Blind Review or the reveal: no Check, no hint, no Show answer
      const r = S.run;
      f.innerHTML = `<span class="s1FootT" style="color:#8A6A52">${esc(r.foot)}</span>
        ${r.second ? `<button type="button" class="s1Show s1Press s1-hit">${esc(r.second.label)}</button>` : ''}
        ${r.main ? `<button type="button" class="s1Main s1Press s1-hit">${esc(r.main.label)}<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button>` : ''}`;
      const m = f.querySelector('.s1Main'); if (m) m.addEventListener('click', r.main.onClick);
      const sc = f.querySelector('.s1Show'); if (sc) sc.addEventListener('click', r.second.onClick);
      root.querySelector('.s1Hint').hidden = true;
      return;
    }
    f.innerHTML = `<span class="s1FootT" style="color:${tried && !st ? '#C2452D' : '#8A6A52'}">${esc(foot())}</span>
      ${hasHint && !st && !S.hintOpen ? '<button type="button" class="s1Hold s1-hit" title="Hold to open a hint"><span class="s1HoldFill"></span><span style="position:relative">Hint · hold</span></button>' : ''}
      ${!st && tried ? '<button type="button" class="s1Show s1Press s1-hit">Show answer</button>' : ''}
      <button type="button" class="s1Main s1Press s1-hit" style="opacity:${!st && !(S.grid ? S.val.trim() : S.pick) ? 0.55 : 1}">${st ? 'Next' : 'Check'}<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button>`;
    f.querySelector('.s1Main').addEventListener('click', check);
    const sh = f.querySelector('.s1Show'); if (sh) sh.addEventListener('click', showAnswer);
    const hb = f.querySelector('.s1Hold');
    if (hb) {
      hb.addEventListener('pointerdown', (e) => { e.preventDefault(); holdStart(hb); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => hb.addEventListener(t, holdStop));
    }
    const hint = root.querySelector('.s1Hint');
    if (S.hintOpen) { hint.hidden = false; hint.innerHTML = `<span class="s1HintTag">hint</span>${esc(Array.isArray(Q.hint) ? Q.hint[0] : Q.hint)}`; } else hint.hidden = true;
  }
  function renderInk() {
    const n = S ? S.inkN : 0;
    root.querySelector('.s1Ink').innerHTML = `<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l4-1 11-11-3-3L5 16z"/></svg>Your ink is kept with this question${n ? ` · ${n} ${n === 1 ? 'stroke' : 'strokes'}` : ''}`;
  }

  // ---------- doing things ----------
  function setFs(v) {
    v = Math.max(FS_MIN, Math.min(FS_MAX, v));
    if (v === fs) return;
    fs = v; try { deps.storage.setItem(FS_KEY, String(v)); } catch { /* ok */ }
    if (S) { S.forceStack = false; renderBody(); }
  }
  /** A pick changed: the room hears it in the bank; a run keeps it to itself (answers stay closed). */
  function say(patch) {
    if (S.run) S.run.onPick(patch.pick === undefined ? null : patch.pick);
    else deps.setAnswer(patch);
  }
  function choose(l) {
    if (!S || S.status || isTried(l) || (S.run && S.run.locked)) return;
    if (S.pick === l) { // picking the picked one again lets go of it (and the room hears it like a pick)
      S.pick = null; S.fx = { l, kind: 'Sink' };
      say({ pick: null, result: null });
      renderOpts(); renderFoot(); return;
    }
    S.pick = l; S.fx = { l, kind: 'Sink' };
    if (S.xCrossed.has(l)) S.xCrossed.delete(l);
    say({ pick: l, result: null });
    renderOpts(); renderFoot();
  }
  /** Cross an option out, or bring it back (and take its pen marks off the board). */
  function toggleCross(l, fromStroke) {
    if (isCrossed(l)) {
      S.xCrossed.delete(l);
      if (S.inkCrossed.has(l)) { deps.removeInk((o) => o.optMark !== l, !fromStroke); S.inkCrossed.delete(l); }
    } else {
      S.xCrossed.add(l); S.crossedAt.set(l, Date.now());
      if (S.pick === l) { S.pick = null; say({ pick: null, result: null }); }
    }
    renderOpts(); renderFoot();
  }
  function check() {
    if (!S) return;
    if (S.run) { if (S.run.main) S.run.main.onClick(); return; } // Enter is "Next" in a run
    if (S.status) { deps.next(); return; }
    if (S.grid) { checkGrid(); return; }
    const pick = S.pick, Q = S.q;
    if (!pick) return;
    if (!Q.answer) { deps.toast('No answer key saved for this one'); return; }
    if (!S.first) S.first = pick;
    if (pick === Q.answer) {
      S.status = 'right'; S.fx = { l: pick, kind: 'Right' }; endClock();
      deps.setAnswer({ pick, result: 'correct' });
      deps.recordAnswer(Q, true, pick);
    } else {
      S.tried.push(pick); S.pick = null; S.fx = { l: pick, kind: 'Wrong' };
      deps.setAnswer({ pick, result: 'wrong' });
      deps.recordAnswer(Q, false, pick);
    }
    renderOpts(); renderFoot(); paintClock();
  }
  function showAnswer() {
    if (!S || S.status) return;
    S.status = 'shown'; S.pick = null; endClock();
    deps.setAnswer({ pick: null, result: null });
    renderOpts(); renderFoot(); paintClock();
  }
  function holdStart(btn) {
    clearInterval(hintTimer);
    let fill = 0; const bar = btn.querySelector('.s1HoldFill');
    hintTimer = setInterval(() => {
      fill = Math.min(100, fill + 10);
      if (bar) bar.style.width = fill + '%';
      if (fill >= 100) { clearInterval(hintTimer); S.hintOpen = true; renderFoot(); }
    }, 50);
  }
  function holdStop() {
    clearInterval(hintTimer);
    const bar = root.querySelector('.s1HoldFill'); if (bar) bar.style.width = '0%';
  }

  const worldRect = () => ({ x: parseFloat(root.style.left) || 0, y: parseFloat(root.style.top) || 0, w: root.offsetWidth, h: root.offsetHeight });
  // ---------- the card moves only by its grip (and what is written on it moves with it) ----------
  function gripDown(e) {
    e.preventDefault();
    const grip = e.currentTarget;
    try { grip.setPointerCapture(e.pointerId); } catch { /* ok */ }
    const startX = e.clientX, startY = e.clientY;
    const p0 = pos || { x: parseFloat(root.style.left) || 0, y: parseFloat(root.style.top) || 0 };
    root.classList.add('s1-drag'); grip.classList.add('on');
    const ink = deps.grabInk ? deps.grabInk(worldRect()) : null;
    const move = (ev) => {
      pos = { x: p0.x + (ev.clientX - startX) / deps.cam.z, y: p0.y + (ev.clientY - startY) / deps.cam.z };
      root.style.left = Math.round(pos.x) + 'px'; root.style.top = Math.round(pos.y) + 'px';
      if (ink) ink.move(Math.round(pos.x) - Math.round(p0.x), Math.round(pos.y) - Math.round(p0.y));
    };
    const up = () => {
      if (ink) ink.end();
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
      root.classList.remove('s1-drag'); grip.classList.remove('on');
      try { deps.storage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* ok */ }
    };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  }

  // ---------- a figure dragged out of the card (questions that have one) ----------
  function figDown(e) {
    e.preventDefault(); e.stopPropagation();
    const src = e.currentTarget.querySelector('.s1FigBox');
    const ghost = document.createElement('div');
    ghost.className = 's1-ghost'; ghost.innerHTML = src.innerHTML;
    document.body.appendChild(ghost);
    const at = (ev) => { ghost.style.left = (ev.clientX - 60) + 'px'; ghost.style.top = (ev.clientY - 44) + 'px'; };
    at(e);
    const move = (ev) => at(ev);
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      ghost.remove();
      const b = root.getBoundingClientRect();
      const outside = ev.clientX < b.left || ev.clientX > b.right || ev.clientY < b.top || ev.clientY > b.bottom;
      if (outside && ev.type === 'pointerup') deps.copyFigure(deps.screenToWorld(ev.clientX, ev.clientY));
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  // ---------- the clock ----------
  /** Check or Show answer stops the clock; a pause that is still on counts as over. */
  function endClock() {
    const now = Date.now();
    if (S.pausedAt) { S.pausedMs += now - S.pausedAt; S.pausedAt = 0; }
    S.tEnd = now;
  }
  function togglePause() {
    if (!S || S.tEnd || S.run) return;
    const now = Date.now();
    if (S.pausedAt) clockResume(S, now); else clockPause(S, now, false);
    paintClock();
  }
  // The clock does not run while the tab is hidden (question bank only; a set keeps counting and logs the time away).
  document.addEventListener('visibilitychange', () => {
    if (!S || S.run || S.tEnd) return;
    if (document.visibilityState === 'hidden') clockPause(S, Date.now(), true); else clockResume(S, Date.now(), true);
    paintClock();
  });
  function paintClock() {
    if (!S) { clockEl.style.display = 'none'; return; }
    if (S.run) { // a set shows its own total; Blind Review and the reveal show none
      const c = S.run.clock && S.run.clock();
      clockEl.classList.remove('paused'); clockEl.classList.toggle('s1-set', !!c && c.cls !== 'plain'); clockEl.classList.toggle('s1-over', !!c && c.cls === 'over');
      clockEl.style.display = c ? '' : 'none';
      if (c) clockEl.innerHTML = `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M20 13a8 8 0 1 1-16 0a8 8 0 1 1 16 0M12 9v4l2 2M10 2h4"/></svg><span class="s1ClockT">${esc(c.text)}</span>`;
      return;
    }
    clockEl.classList.remove('s1-set', 's1-over');
    clockEl.style.display = '';
    const t = fmt(elapsedMs(S)), paused = !!S.pausedAt, over = !!S.tEnd;
    clockEl.classList.toggle('paused', paused);
    clockEl.innerHTML = `${paused ? svg(ICON.pause, 17, 2.6) : '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M20 13a8 8 0 1 1-16 0a8 8 0 1 1 16 0M12 9v4l2 2M10 2h4"/></svg>'}<span class="s1ClockT" ${over ? '' : 'title="' + (paused ? 'Resume' : 'Pause') + '" style="cursor:pointer"'}>${timerHidden ? '' : t}</span>${over ? '' : `<button type="button" class="s1EyeB s1PauseB" title="${paused ? 'Resume the clock' : 'Pause the clock'}" aria-label="${paused ? 'Resume the clock' : 'Pause the clock'}">${svg(paused ? ICON.play : ICON.pause, 17, 2.4)}</button>`}<button type="button" class="s1EyeB" title="${timerHidden ? 'Show the clock' : 'Hide the clock'}" aria-label="${timerHidden ? 'Show the clock' : 'Hide the clock'}">${svg(timerHidden ? ICON.eyeOff : ICON.eyeOn, 17, 2.2)}</button>`;
    const pb = clockEl.querySelector('.s1PauseB'); if (pb) pb.onclick = togglePause;
    const ct = clockEl.querySelector('.s1ClockT'); if (ct && !over) ct.onclick = togglePause;
    clockEl.querySelector('.s1EyeB:not(.s1PauseB)').onclick = () => { timerHidden = !timerHidden; try { deps.storage.setItem('tira.s1ClockHidden', timerHidden ? '1' : '0'); } catch { /* ok */ } paintClock(); };
  }

  // ---------- keeping in step with the board ----------
  /** Re-read what the board knows: marks on strokes, and how many strokes there are. */
  function refresh() {
    if (!S) return;
    const objs = deps.objects(), marks = new Set();
    let n = 0;
    for (const o of objs) { if (o.type === 'stroke') { n++; if (o.optMark) marks.add(o.optMark); } }
    let changed = marks.size !== S.inkCrossed.size;
    marks.forEach((m) => { if (!S.inkCrossed.has(m)) changed = true; });
    S.inkCrossed = marks;
    if (n !== S.inkN) { S.inkN = n; renderInk(); }
    if (changed) { renderOpts(); renderFoot(); }
  }
  const soon = () => { if (rafRefresh) return; rafRefresh = requestAnimationFrame(() => { rafRefresh = 0; refresh(); }); };
  // Pointer-up and key-up are both outside any stroke; this is where undo, erase and a peer's changes get noticed.
  window.addEventListener('pointerup', soon);
  window.addEventListener('keyup', soon);

  return {
    /** Where he left the card ({x, y}) or null for "where it starts": the extra state of an undo step. */
    getPos: () => (pos ? { x: pos.x, y: pos.y } : null),
    /** Put the card somewhere (undo / redo) and remember it like a drag does. */
    setPos(v) {
      pos = v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x, y: v.y } : null;
      try { if (pos) deps.storage.setItem(POS_KEY, JSON.stringify(pos)); else deps.storage.removeItem(POS_KEY); } catch { /* ok */ }
      root.classList.add('s1-glide'); place(); setTimeout(() => root.classList.remove('s1-glide'), 340);
    },
    /** Is the S1 card the one on screen? */
    active: () => !!S,
    /** Open a question on this page. Call after its board is loaded. */
    show(question, opts = {}) {
      clearInterval(tick); holdStop();
      S = { q: question, run: opts.run || null, grid: isGridIn(question), val: opts.val || '', wrongNow: false, forceStack: false, peer: null, sendT: 0, pick: null, tried: [], first: null, status: null, fx: null, hintOpen: false,
        xCrossed: new Set(), crossedAt: new Map(), inkCrossed: new Set(), inkN: 0, t0: Date.now(), tEnd: 0, pausedAt: 0, pausedMs: 0 };
      if (opts.pick) S.pick = opts.pick;
      (opts.xCrossed || []).forEach((l) => S.xCrossed.add(l));
      root.style.display = '';
      document.body.classList.add('s1-on');
      root.classList.toggle('s1-br', !!(S.run && S.run.kind === 'br'));
      renderShell(); refresh(); paintClock();
      tick = setInterval(() => {
        if (!S) return;
        const t = clockEl.querySelector('.s1ClockT');
        if (S.run) { const c = S.run.clock && S.run.clock(); if (c && t) { t.textContent = c.text; clockEl.classList.toggle('s1-over', c.cls === 'over'); } return; }
        if (!S.tEnd && !S.pausedAt && t && !timerHidden) t.textContent = fmt(elapsedMs(S));
      }, 1000);
    },
    /** Back to the ordinary question card. */
    hide() {
      clearInterval(tick); holdStop();
      S = null; root.style.display = 'none'; clockEl.style.display = 'none'; clockEl.classList.remove('s1-set', 's1-over');
      document.body.classList.remove('s1-on'); root.classList.remove('s1-br');
    },
    /** The Check button / Enter. */
    check,
    refresh,
    /**
     * A pen stroke has just ended. Looks at it only if it reaches the options.
     * @param {Object} obj  the finished stroke ({ type: 'stroke', points })
     * @returns {'drop'|null} 'drop' = it was the stroke that brought an option back; remove it
     */
    onStroke(obj) {
      if (!S || S.grid || (S.run && S.run.locked) || !obj || obj.type !== 'stroke' || !Array.isArray(obj.points) || obj.points.length < 4) return null;
      const rects = optRects();
      if (!touchesArea(obj.points, areaOf(rects))) return null;
      const hit = classify(obj.points, rects, { minLen: 28 / (deps.cam.z || 1) });
      if (!hit) return null;
      if (hit.kind === 'circle') { choose(hit.l); return null; }
      if (isCrossed(hit.l)) {
        // The second stroke of an X, soon after the first, keeps it crossed. Later, a slash brings it back.
        if (Date.now() - (S.crossedAt.get(hit.l) || 0) < 2000) { obj.optMark = hit.l; S.inkCrossed.add(hit.l); renderOpts(); renderFoot(); return null; }
        toggleCross(hit.l, true); return 'drop';
      }
      if (S.run ? S.run.locked : (S.status && hit.l === S.q.answer)) return null;
      obj.optMark = hit.l; S.inkCrossed.add(hit.l); S.crossedAt.set(hit.l, Date.now());
      if (S.pick === hit.l) { S.pick = null; say({ pick: null, result: null }); }
      renderOpts(); renderFoot();
      return null;
    },
    /**
     * The room's shared answer, as app.js paints it. Only a friend's state shows (as a badge on the
     * option, or their typed value in a grid-in); it never changes what he has picked himself.
     * @param {{qid:string,byPeer?:string,pick?:string,val?:string,result?:string|null}|null} st
     * @param {{mine:boolean,name:string,color:string,letter:string}} [who]
     */
    shared(st, who) {
      if (!S || S.run) return; // a set is solo: nothing a friend picked shows while the answers are closed
      const here = !!st && st.qid === S.q.id;
      if (here && (!who || who.mine)) return; // his own answer: nothing to show
      const had = !!S.peer;
      if (!here) { S.peer = null; if (!had) return; }
      else S.peer = { pick: st.pick || null, val: st.val || '', result: st.result || null, name: who.name, color: who.color, letter: who.letter };
      if (S.grid) {
        const inp = root.querySelector('.s1GridIn');
        if (S.peer && S.peer.val && inp && !S.status && document.activeElement !== inp && S.peer.val !== S.val) { S.val = S.peer.val; inp.value = S.val; paintMain(); }
        paintGrid();
      } else renderOpts();
    },
    /** What is on the card now, for a run to keep: the pick or typed value, and which options are crossed (by button or by pen). */
    getState() {
      if (!S) return null;
      return { pick: S.pick, val: S.val, grid: S.grid, xCrossed: [...S.xCrossed], crossed: vals().map((v) => v[0]).filter((l) => isCrossed(l)) };
    },
    /** For tests and the room: who is open. */
    question: q,
    calm,
  };
}
