/**
 * core/account.js — signing in with Google, and signing out.
 *
 * The site signs everyone in anonymously (app.js initSupabase), so he already
 * has a user id and a pile of work under it. Signing in must keep that id:
 * linkIdentity() attaches Google to the anonymous user instead of replacing it.
 * If that Google account already belongs to another user (he signed in on
 * another device first), linking is refused with identity_already_exists, and
 * the fallback is a normal Google sign-in, which lands him in that account.
 * core/sync.js then sees the new user id and uploads this device's work into it.
 *
 * Google only goes through Supabase's OAuth redirect, so the page leaves and
 * comes back. Whatever went wrong arrives in the URL (query or hash), so the
 * parameters are read first, then removed from the address bar.
 *
 * Everything is handed in, so the parsing is checked in Node (tools/sync_test.mjs).
 * Nothing here touches the DOM.
 */

const AUTH_PARAMS = ['error', 'error_code', 'error_description', 'error_uri'];

/**
 * What the sign-in redirect left in the address.
 * @param {string} search  location.search
 * @param {string} hash    location.hash
 * @returns {{error:string, code:string, description:string, tokens:boolean}}
 */
export function parseAuthReturn(search, hash) {
  const q = new URLSearchParams(search || '');
  const h = new URLSearchParams((hash || '').replace(/^#/, ''));
  const get = (k) => q.get(k) || h.get(k) || '';
  return {
    error: get('error'),
    code: get('error_code'),
    description: get('error_description'),
    tokens: !!(h.get('access_token') || q.get('code')),
  };
}

/**
 * The same address without the sign-in error parameters. Everything else
 * (?room=…) stays.
 * @param {string} pathname @param {string} search @param {string} hash
 * @returns {string} path + search + hash, ready for history.replaceState
 */
export function cleanAuthUrl(pathname, search, hash) {
  const q = new URLSearchParams(search || '');
  const h = new URLSearchParams((hash || '').replace(/^#/, ''));
  AUTH_PARAMS.forEach((k) => { q.delete(k); h.delete(k); });
  const qs = q.toString(), hs = h.toString();
  return pathname + (qs ? '?' + qs : '') + (hs ? '#' + hs : '');
}

/** @param {{code?:string, message?:string, error_code?:string}|string} e */
function isAlreadyLinked(e) {
  const code = typeof e === 'string' ? e : (e && (e.code || e.error_code)) || '';
  const msg = typeof e === 'string' ? e : (e && e.message) || '';
  return code === 'identity_already_exists' || /already (linked|exists)|already been linked/i.test(msg);
}

/**
 * @param {Object} deps
 * @param {() => Object|null} deps.getClient   the live Supabase client
 * @param {(msg:string) => void} deps.toast
 * @param {{origin:string, pathname:string, search:string, hash:string}} deps.location
 * @param {{replaceState:Function}} deps.history
 * @param {() => Promise<*>} deps.reinit  runs initSupabase again (fresh anonymous user after sign-out)
 */
export function createAccount(deps) {
  const { getClient, toast, location, history, reinit } = deps;
  const redirectTo = () => { const q = new URLSearchParams(location.search || ''); [...AUTH_PARAMS, 'code'].forEach((k) => q.delete(k)); const qs = q.toString(); return location.origin + location.pathname + (qs ? '?' + qs : ''); };

  /** @returns {Promise<{connected:boolean, email:string, anonymous:boolean}>} */
  async function state() {
    const c = getClient();
    if (!c) return { connected: false, email: '', anonymous: true };
    try {
      const { data } = await c.auth.getSession();
      let u = data && data.session && data.session.user;
      if (!u) return { connected: true, email: '', anonymous: true };
      // The stored session can still carry the pre-link user; ask the server.
      try { const r = await c.auth.getUser(); if (r && r.data && r.data.user) u = r.data.user; } catch {}
      // After linkIdentity the user can keep an empty top-level email: the
      // Google address then lives on the identity or in user_metadata.
      const ids = Array.isArray(u.identities) ? u.identities : [];
      const g = ids.find((i) => i && i.provider === 'google');
      const email = u.email || (g && g.identity_data && g.identity_data.email) || (u.user_metadata && u.user_metadata.email) || '';
      const anonymous = u.is_anonymous === true && !g;
      return { connected: true, email, anonymous };
    } catch { return { connected: true, email: '', anonymous: true }; }
  }

  async function viaOAuth() {
    const { error } = await getClient().auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectTo() } });
    if (error) toast('Could not start Google sign-in. Check that Google is turned on in Supabase.');
  }

  /** The button. Leaves the page on success. */
  async function signIn() {
    const c = getClient();
    if (!c) { toast('Connect a sync server first (Sync server, advanced)'); return; }
    try {
      const { data } = await c.auth.getSession();
      const u = data && data.session && data.session.user;
      if (u && !u.is_anonymous) { toast('Already signed in'); return; }
      if (!u) return await viaOAuth();
      const { error } = await c.auth.linkIdentity({ provider: 'google', options: { redirectTo: redirectTo() } });
      if (!error) return;                       // the browser is leaving for Google
      if (isAlreadyLinked(error)) { toast('That Google account already has a Tiramisu account. Signing you in to it.'); return await viaOAuth(); }
      if (/manual.?linking/i.test((error.code || '') + ' ' + (error.message || ''))) toast('Account linking is switched off in Supabase.');
      else toast('Could not start Google sign-in.');
    } catch { toast('Could not start Google sign-in.'); }
  }

  async function signOut() {
    const c = getClient();
    if (!c) return;
    try {
      await c.auth.signOut({ scope: 'local' });   // this device only, not every device he is signed in on
      await reinit();                              // a fresh anonymous user
      toast('Signed out. Your work stays on this device.');
    } catch { toast('Could not sign out.'); }
  }

  /**
   * Boot, after the session is known: say what the redirect did, clean the
   * address, and for "already linked elsewhere" carry on to a normal sign-in.
   * @param {{error:string, code:string, description:string, tokens:boolean}} ret from parseAuthReturn, read BEFORE the client started
   */
  async function finishReturn(ret) {
    if (!ret || (!ret.error && !ret.tokens)) return;
    try { history.replaceState({}, '', cleanAuthUrl(location.pathname, location.search, location.hash)); } catch {}
    if (ret.error) {
      if (isAlreadyLinked({ code: ret.code, message: ret.description })) {
        toast('That Google account already has a Tiramisu account. Signing you in to it.');
        return await viaOAuth();
      }
      if (ret.error === 'access_denied') { toast('Sign-in cancelled.'); return; }
      toast('Google sign-in did not finish' + (ret.description ? ': ' + ret.description.replace(/\+/g, ' ') : '.'));
      return;
    }
    const s = await state();
    if (s.anonymous) { toast('Google sign-in did not finish. Try again.'); return; }
    toast(s.email ? 'Signed in as ' + s.email : 'Signed in');
  }

  return { state, signIn, signOut, finishReturn };
}
