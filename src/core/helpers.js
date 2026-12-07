/**
 * core/helpers.js — the small things everything uses.
 *
 * Leaf code: nothing here reaches into the board, the World or a room. Moved
 * out of app.js unchanged (ARCHITECTURE.md section 6 step 6).
 */

/** @param {string} id @returns {HTMLElement} */
export const $ = (id) => document.getElementById(id);

/** @param {*} t @returns {string} safe to drop into innerHTML */
export const escHtml = (t) => String(t || '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
}[c]));

/** The first letter of a name, for an avatar. @param {*} n @returns {string} */
export const initial = (n) => (String(n || '?').trim()[0] || '?').toUpperCase();

/** @param {string} msg */
export function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._id);
  t._id = setTimeout(() => t.classList.remove('show'), 2200);
}

/**
 * A toast with one button on it.
 * @param {string} msg @param {string} label @param {Function} fn @param {number} [ms]
 */
export function toastAction(msg, label, fn, ms = 6000) {
  const t = $('toast');
  t.innerHTML = `${escHtml(msg)}<button class="tbtn tb bordered">${escHtml(label)}</button>`;
  t.querySelector('button').onclick = () => { t.classList.remove('show'); fn(); };
  t.classList.add('show');
  clearTimeout(t._id);
  t._id = setTimeout(() => t.classList.remove('show'), ms);
}

/**
 * KaTeX, which is loaded from vendor/ and may not be ready yet. Elements asked
 * for before it arrives are queued and rendered once it does, so a card drawn
 * early is not left with raw $...$ in it.
 */
const mathWaiting = new Set();

/** @param {HTMLElement} el */
export function renderMath(el) {
  if (!el) return;
  if (!window.renderMathInElement) {
    mathWaiting.add(el);
    if (window.__libsReady && !renderMath._hooked) {
      renderMath._hooked = true;
      window.__libsReady.then(() => {
        const els = [...mathWaiting];
        mathWaiting.clear();
        els.forEach((e) => { if (e.isConnected && window.renderMathInElement) renderMath(e); });
      });
    }
    return;
  }
  window.renderMathInElement(el, {
    delimiters: [
      { left: '$$', right: '$$', display: true },
      { left: '$', right: '$', display: false },
    ],
    throwOnError: false,
  });
}

/**
 * Who he is, across visits. Kept in localStorage so the same person keeps the
 * same colour and name in a room; replaced by the Supabase user id once he is
 * signed in, which is why this is a live binding with a setter rather than a
 * const: an importer cannot assign to it.
 */
export let clientId = '';

/**
 * Read it, or make one. Call this once, first thing at boot: nothing in a
 * module may touch storage on import, or the module cannot be loaded anywhere
 * but a browser — which is how this was caught.
 * @returns {string}
 */
export function initIdentity() {
  try {
    const got = localStorage.getItem('sat_wb_cid');
    if (got) { clientId = got; return clientId; }
    clientId = 'u_' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('sat_wb_cid', clientId);
  } catch {
    // private window, or storage blocked: still usable for this visit
    clientId = 'u_' + Math.random().toString(36).slice(2, 10);
  }
  return clientId;
}

/** @param {string} id the Supabase user id, once signed in */
export function setClientId(id) {
  if (id) clientId = id;
}

/** This tab, this visit. Two tabs are two peers, the same person. */
export const peerId = 'p_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
