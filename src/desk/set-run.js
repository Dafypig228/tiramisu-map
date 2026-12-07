/**
 * desk/set-run.js — the set of 5, its end screen, Blind Review and the reveal.
 *
 * The flow (CLAUDE.md section 6, "In"): a small set; picks are only recorded,
 * answers are not shown until the end; then three of the five come back to be
 * solved again, blind, in a second ink colour; then everything opens.
 *
 *   play    five questions on the S1 card, the slots in the top-left pill
 *   end     "Set done." and three snapshots of how he solved the ones that come back
 *   br      Blind Review of those three, new ink in the second colour
 *   reveal  the five again, answered: first pass, review pick, the answer
 *
 * This file drives the card (src/desk/solve-math.js) through a "run" object and
 * owns the top-left slots and the end screen. It does not own ink (the board),
 * progress (app.js, reached through deps) or which question is open (app.js's
 * switchQuestion, reached through deps.goTo, which asks `showOpts` for what the
 * card should be). Nothing here runs while he draws.
 *
 * The pure parts (picking the set, picking the three, the clock, W→R / R→W) are
 * exported on their own and tested in tools/check.mjs.
 */
import { gridMatches, isGridIn } from './solve-math.js';
import { profile } from '../core/profiles.js';

export const SET_SIZE = 5;
export const REVIEW_SIZE = 3;
export const STORE_KEY = 'tira.set';
/** The second ink colour (Blind Review). */
export const BR_INK = '#D2553F';
/** A wall-clock jump longer than this between two ticks means the laptop slept. */
export const SLEEP_GAP_MS = 30000;
/** Time one question is meant to take, from the exam's profile (core/profiles.js); null if the profile has none. */
export function paceMs(exam) { const p = profile(exam); return p && p.secondsPerQuestion ? p.secondsPerQuestion * 1000 : null; }

/* ------------------------------------------------------------------ *
 * Pure: choosing
 * ------------------------------------------------------------------ */

/** Fisher-Yates on a copy. @param {any[]} a @param {() => number} rnd */
export function shuffled(a, rnd = Math.random) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

/**
 * Five questions from a list: not tried first, then wrong, then the rest,
 * random inside each group.
 * @param {{id: string}[]} pool        the current exam's current (filtered) collection
 * @param {Object<string, {solved?:boolean, wrong?:boolean, wrongCount?:number}>} progress
 * @param {number} [n]
 * @param {() => number} [rnd]
 * @returns {string[]} ids
 */
export function pickSet(pool, progress, n = SET_SIZE, rnd = Math.random) {
  const st = (q) => (progress && progress[q.id]) || {};
  const fresh = [], wrong = [], rest = [];
  for (const q of pool) {
    const s = st(q);
    if (!s.solved && !s.wrong && !s.wrongCount) fresh.push(q);
    else if (s.wrong) wrong.push(q);
    else rest.push(q);
  }
  return [...shuffled(fresh, rnd), ...shuffled(wrong, rnd), ...shuffled(rest, rnd)].slice(0, n).map((q) => q.id);
}

/* ------------------------------------------------------------------ *
 * Pure: what is kept per question
 * ------------------------------------------------------------------ */

/** @param {string} id */
export function newRec(id) {
  return { id, pick: null, seq: [], ms: 0, awayMs: 0, awayN: 0, since: 0, hiddenAt: 0, crossed: [], xCrossed: [], br: null };
}
/** He is on this question from `now`. */
export function recEnter(rec, now) { rec.since = now; rec.hiddenAt = 0; }
/** He left it (or the set ended). Time on it is added; time the tab was hidden is logged. */
export function recLeave(rec, now) {
  if (rec.hiddenAt) { rec.awayMs += now - rec.hiddenAt; rec.awayN++; rec.hiddenAt = 0; }
  if (rec.since) { rec.ms += now - rec.since; rec.since = 0; }
}
/** The tab went away while he was on this question. The set's clock and this question's time stop; the time away is logged. */
export function recHide(rec, now) {
  if (!rec.since || rec.hiddenAt) return;
  rec.ms += Math.max(0, now - rec.since); rec.since = 0; rec.hiddenAt = now;
}
/** The tab came back: the clock starts again from here. */
export function recShow(rec, now) {
  if (!rec.hiddenAt) return;
  rec.awayMs += now - rec.hiddenAt; rec.awayN++; rec.hiddenAt = 0; rec.since = now;
}
/**
 * One tick of the heartbeat. If the wall clock jumped by more than `limit`
 * since the last tick (the laptop slept), that gap is paused time: banked up to
 * the last tick, logged as away, and the clock restarts at `now`.
 * @returns {boolean} true when a gap was cut out
 */
export function recGap(rec, lastTick, now, limit = SLEEP_GAP_MS) {
  if (!rec.since || rec.hiddenAt || !lastTick || now - lastTick <= limit) return false;
  rec.ms += Math.max(0, lastTick - rec.since); rec.since = now;
  rec.awayMs += now - lastTick; rec.awayN++;
  return true;
}
/** Time on the question so far, including the stretch in progress. */
export function recMs(rec, now) { return rec.ms + (rec.since ? Math.max(0, now - rec.since) : 0); }
/** A pick (or typed value) changed to `v`; null is "let go of it" and is not a step in the story. */
export function recPick(rec, v) {
  rec.pick = v == null || v === '' ? null : v;
  if (rec.pick !== null && rec.seq[rec.seq.length - 1] !== rec.pick) rec.seq.push(rec.pick);
}
/** How many times he changed his mind. */
export function changesOf(rec) { return Math.max(0, rec.seq.length - 1); }
/** "You went B → D → C", or '' if he never changed. @param {string[]} seq */
export function changeLine(seq) { return seq.length > 1 ? 'You went ' + seq.join(' → ') : ''; }
/** @param {number[]} a */
export function median(a) {
  if (!a.length) return 0;
  const b = a.slice().sort((x, y) => x - y), m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}
/** 2:40 @param {number} ms */
export function fmtMs(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** Is this set past the time it was meant to take? */
export function overtime(totalMs, n, exam) { const p = paceMs(exam); return p !== null && totalMs > n * p; }
/** "Hard #9" -> "#9": the number without its level, for every screen of a set. */
export function plainNum(num) { return String(num == null ? '' : num).replace(/^\s*(easy|medium|hard)\s+/i, ''); }
/** The number to show: without the level while a set is in play, with it in the bank. */
export function numLabel(q, inSet) { const n = q && q.num; return inSet ? plainNum(n) : String(n == null ? '' : n); }

/* ------------------------------------------------------------------ *
 * Pure: the three that come back
 * ------------------------------------------------------------------ */

/**
 * Three of the five, chosen by how he solved them, never by right or wrong:
 * the one where he changed his pick most, then the slowest, then random.
 * (If there is more than one of a kind, more changed ones come before random.)
 * @param {Object[]} recs     records with `ms` already final
 * @param {() => number} [rnd]
 * @returns {{id: string, reason: 'changed'|'slowest'|'random', tag: string, why: string, hover: string}[]} in set order
 */
export function pickReview(recs, rnd = Math.random) {
  const want = Math.min(REVIEW_SIZE, recs.length);
  const chosen = [];
  const left = () => recs.filter((r) => !chosen.some((c) => c.id === r.id));
  const byChanged = () => left().filter((r) => changesOf(r) > 0).sort((a, b) => changesOf(b) - changesOf(a) || b.ms - a.ms);
  const add = (r, reason) => chosen.push({ id: r.id, reason });
  const c1 = byChanged()[0]; if (c1) add(c1, 'changed');
  const sl = left().sort((a, b) => b.ms - a.ms)[0]; if (sl && chosen.length < want && sl.ms > 0) add(sl, 'slowest');
  for (const r of byChanged()) { if (chosen.length >= want) break; add(r, 'changed'); }
  for (const r of shuffled(left(), rnd)) { if (chosen.length >= want) break; add(r, 'random'); }
  const order = recs.map((r) => r.id);
  chosen.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return chosen.map((c) => {
    const r = recs.find((x) => x.id === c.id);
    if (c.reason === 'changed') {
      const n = changesOf(r);
      return { ...c, tag: 'changed', why: changeLine(r.seq), hover: `changed your answer ${n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times'}` };
    }
    if (c.reason === 'slowest') {
      const others = recs.filter((x) => x.id !== r.id).map((x) => x.ms);
      return { ...c, tag: 'slowest', why: `${fmtMs(r.ms)} here · others about ${fmtMs(median(others))}`, hover: `your slowest · ${fmtMs(r.ms)}` };
    }
    return { ...c, tag: 'random', why: 'Random, so the review stays blind', hover: 'picked at random' };
  });
}

/* ------------------------------------------------------------------ *
 * Pure: the answers
 * ------------------------------------------------------------------ */

/** Is this pick (or typed value) right for this question? A blank is not. */
export function isRight(q, v) {
  if (v == null || v === '') return false;
  return isGridIn(q) ? gridMatches(v, q.answer) : String(v) === String(q.answer);
}
/** What reviewing did to one answer. @returns {'W→R'|'R→W'|'R→R'|'W→W'} */
export function outcomeOf(firstOk, brOk) {
  return (firstOk ? 'R' : 'W') + '→' + (brOk ? 'R' : 'W');
}
/**
 * @param {{firstOk: boolean, brOk: boolean|null}[]} items  brOk is null for one that did not come back
 * @returns {{total: number, right: number, wToR: number, rToW: number}}
 */
export function tally(items) {
  let right = 0, wToR = 0, rToW = 0;
  for (const it of items) {
    if (it.firstOk) right++;
    if (it.brOk === null) continue;
    if (!it.firstOk && it.brOk) wToR++;
    if (it.firstOk && !it.brOk) rToW++;
  }
  return { total: items.length, right, wToR, rToW };
}
/** The line in the pill at the reveal. */
export function summaryLine(t) {
  return `${t.right}/${t.total} first pass · W→R ${t.wToR} · R→W ${t.rToW}`;
}

/** @param {any} s a stored set; null when it is not one we can resume */
export function sanitize(s) {
  if (!s || s.v !== 1 || !Array.isArray(s.ids) || !s.ids.length || !s.recs || typeof s.recs !== 'object') return null;
  if (!['play', 'end', 'br', 'reveal'].includes(s.phase)) return null;
  if (!s.ids.every((id) => s.recs[id])) return null;
  for (const id of s.ids) { s.recs[id].since = 0; s.recs[id].hiddenAt = 0; } // time while the page was closed is not time on the question
  s.cur = Math.max(0, Math.min(s.ids.length - 1, s.cur | 0));
  s.brIds = Array.isArray(s.brIds) ? s.brIds.filter((id) => s.ids.includes(id)) : [];
  s.brCur = Math.max(0, Math.min(Math.max(0, s.brIds.length - 1), s.brCur | 0));
  s.review = Array.isArray(s.review) ? s.review.filter((r) => s.ids.includes(r.id)) : [];
  return s;
}

/* ------------------------------------------------------------------ *
 * The flow
 * ------------------------------------------------------------------ */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IC = {
  changed: 'M4 12a8 8 0 0 1 14-5l2-2v6h-6l2-2a5 5 0 1 0 1 6',
  slowest: 'M20 13a8 8 0 1 1-16 0a8 8 0 1 1 16 0M12 9v4l2 2M10 2h4',
  random: 'M4 4h16v16H4zM9 9h.01M15 15h.01M15 9h.01M9 15h.01',
};

/**
 * @param {Object} deps
 * @param {Storage} deps.storage
 * @param {HTMLElement} deps.bar                the top-left bar; the slots go in it
 * @param {HTMLElement} deps.startAfter         the "Set of 5" button goes after this
 * @param {() => Object[]} deps.pool            the current exam's current collection, as questions
 * @param {(id: string) => number} deps.indexOf index of a question id in the bank
 * @param {(id: string) => Object|null} deps.question
 * @param {() => Object} deps.progress
 * @param {(idx: number) => Promise<void>} deps.goTo   opens the question; app.js asks showOpts for the card
 * @param {() => number} deps.currentIndex
 * @param {() => Promise<void>} deps.flush      saves the open board now
 * @param {() => string} deps.exam              'sat' | 'nuet'
 * @param {(id: string, w: number, h: number) => Promise<HTMLCanvasElement|null>} deps.inkThumb
 * @param {{on: (c: string) => void, off: () => void}} deps.ink  the pen's second colour
 * @param {{getState: () => Object|null, hide: () => void, show: (q: Object, o?: Object) => void}} deps.solve
 * @param {(q: Object, ok: boolean, shown: string) => void} deps.record   quiet, first try of its own
 * @param {(id: string, patch: Object) => void} deps.saveProgress
 * @param {(el: Element) => void} deps.renderMath
 * @param {(s: string) => void} deps.toast
 * @param {() => number} [deps.now]
 * @param {() => number} [deps.rnd]
 */
export function createSetRun(deps) {
  const now = deps.now || (() => Date.now());
  const rnd = deps.rnd || Math.random;
  /** @type {null|{v:1, exam:string, ids:string[], recs:Object, phase:string, cur:number, brIds:string[], brCur:number, review:Object[], total:number, revealed:boolean}} */
  let S = null;
  let overlay = null, backdrop = null, tickT = 0, skipT = 0;

  const bar = document.createElement('span');
  bar.id = 'setBar'; bar.className = 'setbar'; bar.style.display = 'none';
  deps.startAfter.insertAdjacentElement('afterend', bar);
  const startBtn = document.createElement('button');
  startBtn.type = 'button'; startBtn.className = 'tbtn tb'; startBtn.id = 'setStartBtn';
  startBtn.title = 'Five questions from this list. Answers open at the end.';
  startBtn.innerHTML = '<span>Set of 5</span>';
  deps.startAfter.insertAdjacentElement('afterend', startBtn);

  const rec = (id) => S.recs[id];
  const curId = () => (S.phase === 'br' ? S.brIds[S.brCur] : S.ids[S.cur]);
  const label = () => deps.exam() === 'nuet' ? 'NUET' : 'SAT';
  const save = () => { try { if (S) deps.storage.setItem(STORE_KEY, JSON.stringify(S)); else deps.storage.removeItem(STORE_KEY); } catch { /* not kept */ } };
  const totalMs = () => S.ids.reduce((a, id) => a + recMs(rec(id), now()), 0);
  const slotNo = (id) => S.ids.indexOf(id) + 1;

  /** Put what is on the card into its record (the pick, the typed value, what is crossed). */
  function takeCard(r) {
    const st = deps.solve.getState();
    if (!st) return;
    if (S.phase === 'play') { recPick(r, st.grid ? (st.val || '').trim() : st.pick); r.xCrossed = st.xCrossed; r.crossed = st.crossed; }
    else if (S.phase === 'br' && r.br) { brPick(r, st.grid ? (st.val || '').trim() : st.pick); r.crossed = st.crossed; }
  }
  function brPick(r, v) {
    if (!r.br) return;
    r.br.pick = v == null || v === '' ? null : v;
    if (r.br.pick !== null && r.br.seq[r.br.seq.length - 1] !== r.br.pick) r.br.seq.push(r.br.pick);
  }

  /* ---------- the top-left bar ---------- */
  function paintBar() {
    if (!S) { bar.style.display = 'none'; document.body.classList.remove('set-on'); startBtn.style.display = ''; return; }
    document.body.classList.add('set-on'); startBtn.style.display = 'none'; bar.style.display = '';
    const ph = S.phase, brSet = new Set(S.brIds), revSet = new Map(S.review.map((r) => [r.id, r]));
    const name = ph === 'play' ? `${label()} · set of 5` : ph === 'end' ? `${label()} · set done` : ph === 'br' ? 'Blind Review' : `${label()} · results`;
    const rots = [0, -5, 0, 4, -3];
    const slots = S.ids.map((id, i) => {
      const r = rec(id), cur = (ph === 'play' || ph === 'reveal') ? i === S.cur : (ph === 'br' && id === S.brIds[S.brCur]);
      let cls = 'setSlot', style = '', dot = '', tip = '';
      if (ph === 'play' && r.pick !== null) cls += ' filled';
      if (ph === 'end') {
        const rv = revSet.get(id);
        cls += ' filled';
        if (rv) { cls += ' lift'; style = `transform:translateY(-3px) rotate(${rots[i % 5]}deg)`; dot = '<span class="setDot"></span>'; tip = `<span class="setTip">${esc(rv.hover)}</span>`; }
      }
      if (ph === 'br') { if (!brSet.has(id)) cls += ' dim'; else cls += ' filled'; }
      if (ph === 'reveal') { const ok = isRight(deps.question(id), r.pick); cls += ok ? ' good' : ' bad'; }
      if (cur) cls += ' cur';
      return `<button type="button" class="${cls}" data-slot="${i}" style="${style}" title="${ph === 'play' ? 'Go to question ' + (i + 1) : ''}">${i + 1}${dot}${tip}</button>`;
    }).join('');
    let extra = '';
    if (ph === 'reveal') extra = `<span class="setSum">${esc(summaryLine(tallyAll()))}</span>`;
    bar.innerHTML = `<span class="setName">${esc(name)}</span><span class="setSlots">${slots}</span>${extra}<button type="button" class="setLeave" title="${ph === 'reveal' ? 'Done' : 'Leave this set'}" aria-label="Leave this set">×</button>`;
  }
  bar.addEventListener('click', (e) => {
    const lv = e.target.closest('.setLeave');
    if (lv) { if (!S) return; if (S.phase === 'reveal' || confirm('Leave this set? Nothing from it is recorded.')) leave(); return; }
    const b = e.target.closest('.setSlot'); if (!b || !S) return;
    const i = Number(b.dataset.slot), id = S.ids[i];
    if (S.phase === 'play') goSlot(i);
    else if (S.phase === 'br' && S.brIds.includes(id)) goBR(S.brIds.indexOf(id));
    else if (S.phase === 'reveal') goReveal(i);
  });
  startBtn.addEventListener('click', () => start());

  /* ---------- the card ---------- */
  function playRun() {
    const last = S.cur === S.ids.length - 1;
    const answered = S.ids.filter((id) => rec(id).pick !== null).length;
    return {
      kind: 'set', chip: `Q${S.cur + 1} of ${S.ids.length}`, chipBg: '#EBC27A', note: 'no topic inside a set',
      foot: answered === S.ids.length ? 'All answered. Picking only records it; answers come at the end.' : 'Picking only records it. Answers come at the end of the set.',
      main: { label: last ? 'Finish set' : 'Next', onClick: () => (last ? finish() : goSlot(S.cur + 1)) },
      second: last ? null : { label: answered === S.ids.length ? 'Finish set' : `Finish (${S.ids.length - answered} blank)`, onClick: () => finish() },
      onPick: (v) => { const r = rec(S.ids[S.cur]); recPick(r, v); save(); paintBar(); },
      clock: () => ({ text: fmtMs(totalMs()), cls: overtime(totalMs(), S.ids.length, S.exam) ? 'over' : '' }),
    };
  }
  function brRun() {
    const id = S.brIds[S.brCur], rv = S.review.find((r) => r.id === id), last = S.brCur === S.brIds.length - 1;
    return {
      kind: 'br', pickStyle: 'br', chip: `Q${slotNo(id)} · ${S.brCur + 1} of ${S.brIds.length}`, chipBg: BR_INK, chipFg: '#FFF9F0', note: rv ? rv.hover : '',
      foot: 'Your first pass stays. New ink is in the second colour. Answers are still closed.',
      main: { label: last ? 'Done' : `Next of ${S.brIds.length}`, onClick: () => (last ? finishBR() : goBR(S.brCur + 1)) },
      second: null,
      onPick: (v) => { brPick(rec(id), v); save(); },
      clock: () => ({ text: 'untimed', cls: 'plain' }),
    };
  }
  function revealRun() {
    const id = S.ids[S.cur], q = deps.question(id), r = rec(id), last = S.cur === S.ids.length - 1;
    const first = r.pick, br = r.br ? r.br.pick : undefined, ans = String(q.answer);
    const grid = isGridIn(q), ok1 = isRight(q, first);
    const mark = (ok) => (ok ? '✓' : '✗');
    const bits = [`First pass: ${first === null ? 'no answer' : first + ' ' + mark(ok1)}`];
    if (r.br) bits.push(`Review: ${br == null ? 'no answer' : br + ' ' + mark(isRight(q, br))}`);
    bits.push(`Answer: ${ans}`);
    const run = {
      kind: 'reveal', locked: true, chip: `Q${S.cur + 1} of ${S.ids.length}`, chipBg: '#EBC27A', note: ok1 ? 'right on the first pass' : 'not on the first pass',
      foot: bits.join(' · '),
      main: { label: last ? 'Done' : 'Next', onClick: () => (last ? leave() : goReveal(S.cur + 1)) },
      second: null, onPick() {}, clock: null,
    };
    if (grid) run.gridTag = { t: bits.join(' · '), c: ok1 ? '#4E7A2E' : '#C2452D', ok: ok1 };
    else {
      run.rightL = ans; run.tags = {};
      const tag = (l, t, c, bad) => { const o = run.tags[l]; run.tags[l] = o ? { t: o.t + ' · ' + t, c: o.c, bad: o.bad || bad } : { t, c, bad }; };
      if (first !== null) tag(first, 'first pass', ok1 ? '#4E7A2E' : '#C2452D', !ok1);
      if (r.br && br != null) tag(br, 'review', isRight(q, br) ? '#4E7A2E' : '#C2452D', !isRight(q, br));
      tag(ans, 'answer', '#4E7A2E', false);
    }
    return run;
  }
  /**
   * What the card should be for this question, or undefined for the ordinary
   * card. app.js's switchQuestion asks this every time it opens a question.
   * @param {Object} q
   * @returns {{run: Object, pick?: string, val?: string, xCrossed?: string[]}|undefined}
   */
  function showOpts(q) {
    if (!S || !q || S.phase === 'end') return undefined;
    if (S.phase === 'play') {
      if (q.id !== S.ids[S.cur]) return undefined;
      const r = rec(q.id);
      return { run: playRun(), pick: isGridIn(q) ? undefined : r.pick || undefined, val: isGridIn(q) ? r.pick || '' : '', xCrossed: r.xCrossed };
    }
    if (S.phase === 'br') {
      if (q.id !== S.brIds[S.brCur]) return undefined;
      const r = rec(q.id), p = (r.br && r.br.pick != null ? r.br.pick : r.pick);
      return { run: brRun(), pick: isGridIn(q) ? undefined : p || undefined, val: isGridIn(q) ? p || '' : '', xCrossed: r.xCrossed };
    }
    if (q.id !== S.ids[S.cur]) return undefined;
    return { run: revealRun(), xCrossed: rec(q.id).xCrossed };
  }

  /* ---------- moving about ---------- */
  async function goSlot(i) {
    if (!S || S.phase !== 'play') return;
    const r0 = rec(S.ids[S.cur]);
    takeCard(r0); recLeave(r0, now());
    S.cur = i; recEnter(rec(S.ids[i]), now());
    save(); paintBar();
    await deps.goTo(deps.indexOf(S.ids[i]));
    paintBar();
  }
  async function goBR(i) {
    if (!S || S.phase !== 'br') return;
    takeCard(rec(S.brIds[S.brCur]));
    S.brCur = i; save(); paintBar();
    await deps.flush();
    await deps.goTo(deps.indexOf(S.brIds[i]));
    paintBar();
  }
  async function goReveal(i) {
    if (!S || S.phase !== 'reveal') return;
    S.cur = i; save(); paintBar();
    await deps.goTo(deps.indexOf(S.ids[i]));
    paintBar();
  }

  /* ---------- start / finish ---------- */
  async function start() {
    if (S) return;
    const ids = pickSet(deps.pool(), deps.progress(), SET_SIZE, rnd);
    if (ids.length < 2) { deps.toast('Not enough questions in this list for a set'); return; }
    S = { v: 1, exam: deps.exam(), ids, recs: {}, phase: 'play', cur: 0, brIds: [], brCur: 0, review: [], total: 0, revealed: false };
    ids.forEach((id) => { S.recs[id] = newRec(id); });
    recEnter(rec(ids[0]), now());
    save(); paintBar();
    await deps.goTo(deps.indexOf(ids[0]));
  }
  async function finish() {
    if (!S || S.phase !== 'play') return;
    const r = rec(S.ids[S.cur]);
    takeCard(r); recLeave(r, now());
    await deps.flush();
    S.total = S.ids.reduce((a, id) => a + rec(id).ms, 0);
    S.review = pickReview(S.ids.map((id) => rec(id)), rnd);
    S.phase = 'end';
    save(); paintBar();
    await showEnd();
  }
  async function startBR() {
    if (!S || S.phase !== 'end') return;
    closeEnd();
    S.phase = 'br'; S.brIds = S.review.map((r) => r.id); S.brCur = 0;
    S.brIds.forEach((id) => { const r = rec(id); if (!r.br) r.br = { pick: r.pick, seq: [] }; });
    deps.ink.on(BR_INK);
    save(); paintBar();
    await deps.goTo(deps.indexOf(S.brIds[0]));
    paintBar();
  }
  async function finishBR() {
    if (!S || S.phase !== 'br') return;
    takeCard(rec(S.brIds[S.brCur]));
    deps.ink.off();
    await deps.flush();
    await reveal();
  }
  async function skipBR() {
    if (!S || S.phase !== 'end') return;
    closeEnd();
    await reveal();
  }
  /** Everything opens: record each first-pass answer (quietly, as its own first try), keep the review result. */
  async function reveal() {
    S.phase = 'reveal'; S.cur = 0;
    if (!S.revealed) {
      S.revealed = true;
      for (const id of S.ids) {
        const q = deps.question(id), r = rec(id);
        if (!q) continue;
        const ok1 = isRight(q, r.pick);
        deps.record(q, ok1, r.pick == null ? '' : String(r.pick));
        if (r.br) deps.saveProgress(id, { br: { pick: r.br.pick, outcome: outcomeOf(ok1, isRight(q, r.br.pick)), at: now() } });
      }
    }
    save(); paintBar();
    await deps.goTo(deps.indexOf(S.ids[0]));
    paintBar();
  }
  function tallyAll() {
    return tally(S.ids.map((id) => {
      const q = deps.question(id), r = rec(id);
      return { firstOk: isRight(q, r.pick), brOk: r.br ? isRight(q, r.br.pick) : null };
    }));
  }
  async function leave() {
    if (!S) return;
    const wasBR = S.phase === 'br';
    closeEnd(); if (wasBR) deps.ink.off();
    S = null; save(); paintBar();
    await deps.goTo(deps.currentIndex()); // back to the ordinary card on the question that is open
  }

  /* ---------- the end screen (S3) ---------- */
  function closeEnd() {
    clearInterval(skipT); clearInterval(tickT);
    if (overlay) { overlay.remove(); overlay = null; }
    if (backdrop) { backdrop.remove(); backdrop = null; }
    window.removeEventListener('keydown', endKey, true);
  }
  function endKey(e) {
    if (!S || S.phase !== 'end') return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); startBR(); }
  }
  /** One of the three: a small version of his question card as he left it, and his ink. */
  async function thumb(rv, i) {
    const q = deps.question(rv.id), r = rec(rv.id);
    const x = [24, 274, 524][i] ?? 24 + i * 250, y = [16, 4, 16][i] ?? 10, rot = [-4, 0, 4][i] ?? 0, crot = [-3, 2, -2][i] ?? 0;
    const grid = isGridIn(q);
    const opts = grid ? '' : Object.keys(q.choices || {}).map((l) => {
      const pk = r.pick === l, cx = (r.crossed || []).includes(l);
      return `<span class="mOpt" style="background:${pk ? '#F6E6D0' : '#FFF9F0'}">${esc(l)}${pk ? '<svg aria-hidden="true" width="24" height="22" viewBox="0 0 22 20" style="position:absolute;left:-5px;top:-4px" fill="none" stroke="#3D6BE0" stroke-width="1.8" stroke-linecap="round"><path d="M11 2 C 19 2 21 8 19 13 C 17 18 5 19 2 13 C 0 8 4 2 13 3"/></svg>' : ''}${cx ? '<svg aria-hidden="true" width="18" height="17" viewBox="0 0 18 16" style="position:absolute;left:-1px;top:-1px" fill="none" stroke="#C2452D" stroke-width="1.5" stroke-linecap="round"><path d="M2 14 L16 2"/></svg>' : ''}</span>`;
    }).join('');
    const body = q.photo ? (q.diagramHtml || '') : (q.prompt || '');
    const el = document.createElement('div');
    el.className = 'setThumb';
    el.style.cssText = `left:${x}px;top:${y}px;transform:rotate(${rot}deg)`;
    el.innerHTML = `<span class="mTag" style="transform:translateX(-50%) rotate(${crot}deg)"><span class="mDot"></span>${esc(rv.tag)}</span>
      <div class="mBox"><div class="mStage">
        <div class="mCard"><span class="mQ">Q${slotNo(rv.id)}</span><div class="mText${q.photo ? ' photo' : ''}">${body}</div>
          ${grid ? `<div class="mAns">${r.pick == null ? 'no answer' : esc(r.pick)}</div>` : `<div class="mOpts">${opts}</div>`}</div>
        <div class="mInk"></div></div>
        <div class="mWhy"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#8A6A52" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex:none;margin-top:1px"><path d="${IC[rv.reason]}"/></svg><span>${esc(rv.why)}</span></div></div>`;
    deps.renderMath(el.querySelector('.mText'));
    deps.inkThumb(rv.id, 86, 100).then((c) => { if (c && el.isConnected) el.querySelector('.mInk').appendChild(c); }).catch(() => {});
    return el;
  }
  async function showEnd() {
    closeEnd();
    deps.solve.hide();
    backdrop = document.createElement('div'); backdrop.className = 'setBack'; document.body.appendChild(backdrop);
    overlay = document.createElement('div'); overlay.className = 'setEnd';
    const n = S.review.length, total = S.total;
    overlay.innerHTML = `<div class="setTitle">Set done.</div>
      <div class="setPill"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M20 13a8 8 0 1 1-16 0a8 8 0 1 1 16 0M12 9v4l2 2M10 2h4"/></svg>${esc(fmtMs(total))} · answers still closed</div>
      <div class="setThumbs"></div>
      <div class="setExplain">Redo ${n === 1 ? 'this one' : 'these ' + n} without a timer, in the second ink colour, before any answer opens. ${n === 1 ? 'It was' : 'They were'} picked by how you solved ${n === 1 ? 'it' : 'them'}, not by right or wrong.</div>
      <div class="setTray"><button type="button" class="setSkip"><span class="fill"></span><span class="lbl">Skip · hold</span></button><span class="setSep"></span><button type="button" class="setGo">Start Blind Review<span class="kbd">↵</span></button></div>`;
    document.body.appendChild(overlay);
    const host = overlay.querySelector('.setThumbs');
    for (let i = 0; i < S.review.length; i++) host.appendChild(await thumb(S.review[i], i));
    overlay.querySelector('.setGo').addEventListener('click', startBR);
    const sk = overlay.querySelector('.setSkip'), fill = sk.querySelector('.fill'), lbl = sk.querySelector('.lbl');
    const stop = () => { clearInterval(skipT); fill.style.width = '0%'; lbl.textContent = 'Skip · hold'; };
    sk.addEventListener('pointerdown', (e) => {
      e.preventDefault(); clearInterval(skipT); let v = 0; lbl.textContent = 'keep holding…';
      skipT = setInterval(() => { v = Math.min(100, v + 5); fill.style.width = v + '%'; if (v >= 100) { clearInterval(skipT); skipBR(); } }, 50);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => sk.addEventListener(t, stop));
    window.addEventListener('keydown', endKey, true);
  }

  /* ---------- tab away, in a set ---------- */
  document.addEventListener('visibilitychange', () => {
    if (!S || S.phase !== 'play') return;
    const r = rec(S.ids[S.cur]);
    if (document.visibilityState === 'hidden') recHide(r, now()); else { recShow(r, now()); lastTick = now(); }
    save();
  });

  /* ---------- sleep: a jump in the wall clock is paused time ---------- */
  let lastTick = 0;
  setInterval(() => {
    const t = now();
    if (S && S.phase === 'play' && recGap(rec(S.ids[S.cur]), lastTick, t)) save();
    lastTick = t;
  }, 1000);

  /* ---------- coming back after a reload ---------- */
  async function resume() {
    let s = null;
    try { s = sanitize(JSON.parse(deps.storage.getItem(STORE_KEY) || 'null')); } catch { s = null; }
    if (!s || S) return false;
    S = s;
    paintBar();
    if (S.phase === 'play') { recEnter(rec(S.ids[S.cur]), now()); await deps.goTo(deps.indexOf(S.ids[S.cur])); }
    else if (S.phase === 'end') await showEnd();
    else if (S.phase === 'br') { deps.ink.on(BR_INK); await deps.goTo(deps.indexOf(S.brIds[S.brCur])); }
    else await deps.goTo(deps.indexOf(S.ids[S.cur]));
    paintBar();
    deps.toast('Set picked up where you left it');
    return true;
  }

  paintBar();
  return {
    active: () => !!S,
    phase: () => (S ? S.phase : null),
    start, resume, showOpts, leave,
    /** Level labels ("Medium #10") stay off every screen while a set is open, through reveal. */
    hidesDifficulty: () => !!S,
    numLabel: (q) => numLabel(q, !!S),
  };
}
