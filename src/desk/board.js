/**
 * desk/board.js — the stroke format and the board's API.
 *
 * ARCHITECTURE.md, "The ink model". A stroke has four separate properties,
 * because one "role" field cannot express a Blind Review pass on a redo inside
 * a room. Masks are not ink.
 *
 * The board shows whatever World object is open. It knows nothing about sets,
 * exams or rooms: those are tools, and tools talk to the board through this
 * API, never by reaching into its arrays.
 *
 * Contract only. The drawing engine has not moved here yet; MAP.md says what
 * will. Nothing in this file runs on import.
 */

/**
 * @typedef {Object} Surface
 *   What the board is open on. `kind` says which of SURFACES it is and `id`
 *   says which one — a question id, a source id, a topic id. Everything else a
 *   kind needs sits beside them (`page` for a PDF page, `room` for whose board
 *   it is, `pass` once ink is kept per pass). A descriptor, not a string, so a
 *   new kind is a new case in `storageKey` and nothing else changes.
 * @property {string} kind   One of SURFACES.
 * @property {string|null} id  null when nothing real is open yet.
 * @property {string} [room]
 * @property {number} [page]
 * @property {string} [pass]
 */

/** What a stroke is on, and therefore which coordinates its points are in. */
export const SURFACES = Object.freeze([
  'card',       // a question card
  'page_norm',  // a PDF page, in fractions of the page, so zoom cannot shift it
  'study',      // a study page
  'world',      // the open canvas
]);

/** Which pass the stroke belongs to. Blind Review writes in the second colour. */
export const PASSES = Object.freeze([
  'first',          // the first pass at the question
  'blind',          // Blind Review, after the answer is hidden again
  'recall_check',   // checking what he wrote down from memory
]);

/** Who owns the ink. His undo must never remove a friend's strokes. */
export const OWNERS = Object.freeze(['mine', 'room', 'friend']);

export const TOOLS = Object.freeze(['pen', 'highlighter', 'laser', 'shape', 'text']);

/** Masks are a surface treatment, not ink: PDF covers, occlusion boxes, option flaps. */
export const MASK_KINDS = Object.freeze(['cover', 'occlusion', 'flap', 'ghost']);

/**
 * @typedef {[number, number, number, number]} Point
 *   [x, y, pressure, t]. `t` is required: replay at real pace and time-per-question
 *   both read it, and a stroke without it cannot be replayed.
 */

/**
 * @typedef {Object} Stroke
 * @property {string} id
 * @property {string} tool      One of TOOLS.
 * @property {string} color
 * @property {number} w         Width.
 * @property {string} surface   One of SURFACES.
 * @property {number} attempt   First try = 1, redo #1 = 2. Separate records, so
 *                              "first try vs redo" is a comparison of two attempts.
 * @property {string} pass      One of PASSES.
 * @property {string} owner     One of OWNERS.
 * @property {Point[]} pts
 */

/**
 * @typedef {Object} Mask
 * @property {string} id
 * @property {string} kind      One of MASK_KINDS.
 * @property {string} surface   One of SURFACES.
 * @property {number[]} box     [x0, y0, x1, y1] in the surface's coordinates.
 * @property {boolean} lifted   True while the thing underneath is being shown.
 */

/**
 * The board API. A tool may do these things and nothing else; in particular no
 * tool may hold a reference to the board's own arrays.
 *
 * This is the shape to implement at step 8, and the list to check a move
 * against. It is documentation, not a base class: there is no `new Board()`
 * here, because the drawing engine has not moved yet.
 *
 * @typedef {Object} BoardApi
 * @property {(surface: Surface | (() => Surface)) => void} open
 *   Show a surface. The board forgets nothing: ink is keyed by the surface, and
 *   reopening the same one brings it back.
 * @property {() => Readonly<Stroke[]>} strokes
 *   A read-only view. Callers must not mutate it.
 * @property {(s: Stroke) => void} addStroke
 * @property {(ids: string[]) => void} removeStrokes
 * @property {(m: Mask) => void} addMask
 * @property {(id: string, lifted: boolean) => void} liftMask
 * @property {(owner: string) => void} undo
 *   Undo only `owner`'s last act. Situation 9: his undo never removes a friend's.
 * @property {(owner: string) => void} redo
 * @property {(pass: string) => void} setPass
 *   Switch to Blind Review without touching first-pass ink.
 * @property {(attempt: number) => void} setAttempt
 * @property {(fn: (ev: { type: string, stroke?: Stroke }) => void) => () => void} on
 *   Subscribe. Returns an unsubscribe. The room and the log listen here instead
 *   of being called by the board.
 */

/** The methods above, as a list, so a move can be checked against it. */
export const BOARD_API = Object.freeze([
  'open', 'strokes', 'addStroke', 'removeStrokes', 'addMask', 'liftMask',
  'undo', 'redo', 'setPass', 'setAttempt', 'on',
]);

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isStr = (x) => typeof x === 'string' && x.length > 0;

/**
 * @param {*} pt
 * @param {string} where
 * @returns {string[]} problems
 */
export function validatePoint(pt, where) {
  if (!Array.isArray(pt) || pt.length !== 4) return [`${where}: a point is [x, y, pressure, t]`];
  if (!pt.every(Number.isFinite)) return [`${where}: a point value is not a number`];
  const p = [];
  if (pt[2] < 0 || pt[2] > 1) p.push(`${where}: pressure must be 0..1`);
  if (pt[3] < 0) p.push(`${where}: t must not be negative`);
  return p;
}

/**
 * @param {*} s
 * @returns {string[]} problems
 */
export function validateStroke(s) {
  if (!isObj(s)) return ['stroke: not an object'];
  const p = [];
  const at = isStr(s.id) ? s.id : '(no id)';
  if (!isStr(s.id)) p.push('stroke: no id');
  if (!TOOLS.includes(s.tool)) p.push(`${at}: tool "${s.tool}" is not one of ${TOOLS.join(', ')}`);
  if (!isStr(s.color)) p.push(`${at}: no colour`);
  if (!Number.isFinite(s.w) || s.w <= 0) p.push(`${at}: w must be a positive number`);
  if (!SURFACES.includes(s.surface)) p.push(`${at}: surface "${s.surface}" is not one of ${SURFACES.join(', ')}`);
  if (!PASSES.includes(s.pass)) p.push(`${at}: pass "${s.pass}" is not one of ${PASSES.join(', ')}`);
  if (!OWNERS.includes(s.owner)) p.push(`${at}: owner "${s.owner}" is not one of ${OWNERS.join(', ')}`);
  if (!(Number.isInteger(s.attempt) && s.attempt >= 1)) p.push(`${at}: attempt must be an integer from 1`);

  if (!Array.isArray(s.pts) || s.pts.length === 0) {
    p.push(`${at}: no points`);
  } else {
    s.pts.forEach((pt, i) => p.push(...validatePoint(pt, `${at}: pts[${i}]`)));
    // Replay reads t in order; a stroke whose time goes backwards cannot be played.
    for (let i = 1; i < s.pts.length; i++) {
      if (Array.isArray(s.pts[i]) && Array.isArray(s.pts[i - 1]) && s.pts[i][3] < s.pts[i - 1][3]) {
        p.push(`${at}: pts[${i}] goes back in time`);
        break;
      }
    }
    // page_norm is in fractions of the page so that zoom cannot shift a cover
    // off the answer it hides (situation 8).
    if (s.surface === 'page_norm') {
      const bad = s.pts.find((pt) => Array.isArray(pt) && (pt[0] < 0 || pt[0] > 1 || pt[1] < 0 || pt[1] > 1));
      if (bad) p.push(`${at}: page_norm points must be fractions of the page, 0..1`);
    }
  }
  return p;
}

/**
 * @param {*} m
 * @returns {string[]} problems
 */
export function validateMask(m) {
  if (!isObj(m)) return ['mask: not an object'];
  const p = [];
  const at = isStr(m.id) ? m.id : '(no id)';
  if (!isStr(m.id)) p.push('mask: no id');
  if (!MASK_KINDS.includes(m.kind)) p.push(`${at}: kind "${m.kind}" is not one of ${MASK_KINDS.join(', ')}`);
  if (!SURFACES.includes(m.surface)) p.push(`${at}: surface "${m.surface}" is not one of ${SURFACES.join(', ')}`);
  if (!Array.isArray(m.box) || m.box.length !== 4 || !m.box.every(Number.isFinite)) {
    p.push(`${at}: box must be [x0, y0, x1, y1]`);
  } else if (m.surface === 'page_norm' && !m.box.every((n) => n >= 0 && n <= 1)) {
    p.push(`${at}: a page_norm box must be fractions of the page, 0..1`);
  }
  if (m.lifted !== undefined && typeof m.lifted !== 'boolean') p.push(`${at}: lifted must be true or false`);
  return p;
}

/**
 * @param {{ strokes?: Stroke[], masks?: Mask[] }} board
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function validate(board) {
  const problems = [];
  if (!isObj(board)) return { ok: false, problems: ['board: not an object'] };

  const seen = new Set();
  for (const s of board.strokes || []) {
    problems.push(...validateStroke(s));
    if (isObj(s) && isStr(s.id)) {
      if (seen.has(s.id)) problems.push(`${s.id}: duplicate id`);
      seen.add(s.id);
    }
  }
  for (const m of board.masks || []) {
    problems.push(...validateMask(m));
    if (isObj(m) && isStr(m.id)) {
      if (seen.has(m.id)) problems.push(`${m.id}: duplicate id`);
      seen.add(m.id);
    }
  }
  return { ok: problems.length === 0, problems };
}

/* ------------------------------------------------------------------ *
 * The live board.
 *
 * Section 6 step 8. Everything above is the contract; this is the one
 * piece of state it describes that has actually moved: the array of what
 * is on the board.
 *
 * It is a `const` that is never replaced. It used to be a `let` in app.js
 * that eighteen places reassigned — the room overwriting it from a
 * snapshot, the eraser filtering it, load and import replacing it — and
 * while it could be reassigned, nothing could hold on to it, so no part of
 * the Desk could be moved out without carrying app.js with it.
 *
 * Now the board owns it: `setObjects` and `keepObjects` change its
 * contents in place, so a module that imports `objects` always sees the
 * board as it is now.
 *
 * It is still the raw array app.js draws from, not the read-only view
 * `BoardApi.strokes()` describes, and the objects in it are still today's
 * shape, not `Stroke`. Those are the next moves, not this one.
 * ------------------------------------------------------------------ */

/** What is on the board right now. Mutated in place; never reassigned. */
export const objects = [];

/**
 * Replace everything on the board.
 * @param {Object[]} next  Copied in; the caller's array is not kept.
 */
export function setObjects(next) {
  objects.length = 0;
  if (!Array.isArray(next)) return;
  for (let i = 0; i < next.length; i++) objects.push(next[i]);
}

/**
 * Keep the objects that pass, drop the rest. The erasers, the room's
 * deletes and "clear my ink" are all this.
 * @param {(o: Object, i: number) => boolean} pred
 */
export function keepObjects(pred) {
  let w = 0;
  for (let i = 0; i < objects.length; i++) if (pred(objects[i], i)) objects[w++] = objects[i];
  objects.length = w;
}

/* ------------------------------------------------------------------ *
 * What is open, and where it is kept.
 *
 * Section 6 step 8. The board is open on a Surface, and the surface is
 * the only thing that decides where its ink is stored. Today there is one
 * kind, `card` (a question card, in a room), and `storageKey` maps it to
 * the key the site has always used. A PDF page or a topic is a new case
 * in that one function; nothing that calls save or load changes.
 *
 * The keys are legacy on purpose: boards he drew months ago must open.
 *   room_<ROOM>_q_<questionId>   where everything is written today
 *   q_<questionId>               read-only, his pre-room local drawings
 * ------------------------------------------------------------------ */

import { idbGet, idbSet } from '../core/db.js';

/** @type {Surface|(() => Surface)|null} */
let openSurface = null;

/**
 * Open a surface.
 *
 * Takes a descriptor, or a function that returns one. The function form is
 * for now: app.js still owns switching questions and joining rooms, so the
 * board asks what is open rather than being told, and no path can change
 * the question without the board noticing and save ink under the wrong key.
 * When question switching moves into the Desk, the descriptor form becomes
 * the only one and the function form goes.
 *
 * @param {Surface|(() => Surface)} surfaceOrFn
 */
export function open(surfaceOrFn) {
  openSurface = surfaceOrFn;
}

/** @returns {Surface|null} What is open right now. */
export function surface() {
  const s = typeof openSurface === 'function' ? openSurface() : openSurface;
  return s && typeof s === 'object' ? s : null;
}

/**
 * Where this surface's ink is written.
 * @param {Surface|null} [s]
 * @returns {string|null} null when nothing real is open, or when the kind is
 *   not one the store knows yet.
 */
export function storageKey(s = surface()) {
  if (!s || !s.id) return null;
  if (s.kind === 'card') return `room_${s.room || 'LOCAL'}_q_${s.id}`;
  return null;
}

/**
 * Every key worth reading for this surface: where it is written first, then
 * the older places, oldest last. Reading falls through them; writing only
 * ever uses the first.
 * @param {Surface|null} [s]
 * @returns {string[]}
 */
export function storageKeys(s = surface()) {
  const key = storageKey(s);
  if (!key) return [];
  // Before rooms, a local board was just `q_<id>`. Still his work; still opens.
  if (s.kind === 'card' && (s.room || 'LOCAL') === 'LOCAL') return [key, `q_${s.id}`];
  return [key];
}

/** @type {(() => Object)|null} */
let collectExtras = null;
/** @type {((record: Object) => void)|null} */
let applyExtras = null;

/**
 * What else rides along with the ink.
 *
 * The board keeps strokes. A saved board also holds a Desmos state, pasted
 * photos, on-board widgets and a replaced figure — none of which the board
 * knows anything about, and none of which it is going to import. The screen
 * that owns them hands over `collect` (what to add to the record) and
 * `apply` (what to do with a record that was read), and this file stays a
 * store of ink with a payload it does not open.
 *
 * @param {{ collect?: () => Object, apply?: (record: Object) => void }} fns
 */
export function bindExtras({ collect = null, apply = null } = {}) {
  collectExtras = collect;
  applyExtras = apply;
}

/**
 * Write the open surface's board. A surface with no key (nothing open) is
 * not an error: there is simply nothing to save.
 * @returns {Promise<void>}
 */
export async function saveWorkspace() {
  const key = storageKey();
  if (!key) return;
  await idbSet(key, { objects, ...(collectExtras ? collectExtras() : null) });
}

/**
 * Read the open surface's board back, falling through the older keys.
 * @returns {Promise<Object|null>} the record, or null when there is none.
 */
export async function loadWorkspace() {
  const keys = storageKeys();
  let rec = null;
  for (const k of keys) {
    rec = await idbGet(k);
    if (rec) break;
  }
  if (!rec) return null;
  setObjects(rec.objects || []);
  if (applyExtras) applyExtras(rec);
  return rec;
}

/**
 * Another question's saved board, read without opening it (the end-of-set
 * thumbnails). Same room as the open surface; null when there is none.
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
export async function readBoardOf(id) {
  const s = surface();
  for (const k of storageKeys({ kind: 'card', id, room: (s && s.room) || 'LOCAL' })) {
    const rec = await idbGet(k);
    if (rec) return rec;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Undo.
 *
 * Situation 9: his undo never removes a friend's stroke. An entry holds
 * the "before" of only the objects his own action changed, and anything a
 * peer touched while it was open is marked and left alone.
 *
 * The stacks are per question, not per storage key: switching rooms on the
 * same question keeps the stack, which is what the site has always done.
 * ------------------------------------------------------------------ */

/** @type {Object<string, Array>} */
const undoStacks = {};
/** @type {Object<string, Array>} */
const redoStacks = {};
const UNDO_DEPTH = 80;

/** @type {{ key: string, before: Map<string,string>, remote: Set<string> }|null} */
let undoOpen = null;

/** @type {(() => boolean)|null} */
let isDrawing = null;
/** @type {(() => void)|null} */
let afterChange = null;

/**
 * What the undo stack needs from the screen it is under.
 * @param {{ isDrawing?: () => boolean, afterChange?: () => void }} fns
 *   `isDrawing` keeps an entry open while a stroke is still being drawn;
 *   `afterChange` is what the screen does once an undo or a redo has been
 *   applied — clear the selection, repaint, save, tell the room.
 */
export function bindUndo({ isDrawing: drawing = null, afterChange: after = null } = {}) {
  isDrawing = drawing;
  afterChange = after;
}

/**
 * One piece of state outside the objects that rides along with an undo step
 * (S1 uses it for where the card sits, so undoing a drag puts the card back
 * together with the ink it carried). `get` returns something JSON-able; `set`
 * puts a value back. A step only carries it if it changed during that step.
 * @type {{ get: () => any, set: (v: any) => void }|null}
 */
let extraState = null;
/** An open step is kept open (not closed on the next turn) while a gesture that is not a stroke goes on. */
let held = false;

/** @param {{ get: () => any, set: (v: any) => void }|null} api */
export function bindUndoExtra(api) { extraState = api; }
/** Keep the open step open across turns (a card drag) or let it close again. @param {boolean} on */
export function holdUndo(on) { held = !!on; }

/** The bucket these entries belong to: the thing being worked on, not the room. */
function undoKey() {
  const s = surface();
  return (s && s.id) || '';
}

function objMap() {
  return new Map(objects.filter((o) => o && o.id).map((o) => [o.id, JSON.stringify(o)]));
}

/** Close the open entry and keep it, if his action actually changed anything. */
export function closeUndo() {
  const e = undoOpen;
  if (!e) return;
  undoOpen = null;
  const now = objMap();
  const ids = new Set([...e.before.keys(), ...now.keys()]);
  const changes = [];
  ids.forEach((id) => {
    if (!e.remote.has(id) && e.before.get(id) !== now.get(id)) {
      changes.push([id, e.before.has(id) ? e.before.get(id) : null]);
    }
  });
  const exNow = extraState ? JSON.stringify(extraState.get()) : undefined;
  const exChanged = e.ex !== undefined && e.ex !== exNow;
  if (!changes.length && !exChanged) return;
  if (exChanged) changes.ex = { v: JSON.parse(e.ex) };
  const u = undoStacks[e.key] || (undoStacks[e.key] = []);
  u.push(changes);
  if (u.length > UNDO_DEPTH) u.shift();
  redoStacks[e.key] = [];
}

/** Start an entry: call it before changing anything. */
export function pushUndo() {
  closeUndo();
  const e = undoOpen = { key: undoKey(), before: objMap(), remote: new Set(), ex: extraState ? JSON.stringify(extraState.get()) : undefined };
  // An action that is one gesture (a stroke, a drag) keeps the entry open
  // until the gesture ends; anything else closes on the next turn of the loop.
  setTimeout(() => { if (undoOpen === e && !held && !(isDrawing && isDrawing())) closeUndo(); }, 0);
}

/** Throw the open entry away — the action it was for did not happen. */
export function dropUndo() {
  undoOpen = null;
}

/** A peer changed this object while his entry was open: it is not his to undo. */
export function noteRemote(id) {
  if (undoOpen && id) undoOpen.remote.add(id);
}

/** Apply a list of [id, json|null] and return the list that undoes it. */
function applyChanges(changes) {
  const inv = [];
  if (changes.ex && extraState) { inv.ex = { v: extraState.get() }; extraState.set(changes.ex.v); }
  changes.forEach(([id, json]) => {
    const i = objects.findIndex((o) => o.id === id);
    inv.push([id, i >= 0 ? JSON.stringify(objects[i]) : null]);
    if (json === null) { if (i >= 0) objects.splice(i, 1); }
    else { const o = JSON.parse(json); if (i >= 0) objects[i] = o; else objects.push(o); }
  });
  return inv;
}

/** Undo his last act on what is open. */
export function undo() {
  closeUndo();
  const key = undoKey(), u = undoStacks[key];
  if (!u || !u.length) return;
  (redoStacks[key] || (redoStacks[key] = [])).push(applyChanges(u.pop()));
  if (afterChange) afterChange();
}

/** Redo it. */
export function redo() {
  closeUndo();
  const key = undoKey(), r = redoStacks[key];
  if (!r || !r.length) return;
  (undoStacks[key] || (undoStacks[key] = [])).push(applyChanges(r.pop()));
  if (afterChange) afterChange();
}
