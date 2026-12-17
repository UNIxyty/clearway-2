// Keeping the sign-in alive on the wall's own pages (2026-12-13). These pages only read the sign-in cookie; the wall's
// backend never renews it. The portal does, at /api/auth/keep (app/api/auth/keep/route.ts): asked when the page comes
// back to the foreground (a locked phone stops every timer, so the token can run out unseen) and every few minutes
// while it is in front, the session lasts a working shift without a visit to a portal page.
const KEEP_PATH = '/api/auth/keep';
const EVERY_MS = 4 * 60_000;
const QUIET_MS = 5_000;

let running = null;
let lastAt = 0;
let lastAnswer = 'unknown';

/** Ask the portal to keep (renew) the session. Resolves 'in' | 'out' | 'unknown' (no answer). Asked at most once per 5 s. */
export function keepSession({ force = false } = {}) {
  if (running) return running;
  if (!force && Date.now() - lastAt < QUIET_MS) return Promise.resolve(lastAnswer);
  running = fetch(KEEP_PATH, { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j && j.ok === true ? (j.signedIn === true ? 'in' : 'out') : 'unknown'))
    .catch(() => 'unknown')
    .then((answer) => { running = null; lastAt = Date.now(); lastAnswer = answer; return answer; });
  return running;
}

/**
 * Calls `cb` when the page comes back to the foreground (shown again, restored from the back-forward cache, focused,
 * back online) and every four minutes while it is visible. Returns the way to stop.
 */
export function onForeground(cb) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let last = 0;
  const fire = (why) => { const now = Date.now(); if (now - last < 1_000) return; last = now; try { cb(why); } catch { /* the caller's own */ } };
  const onVis = () => { if (document.visibilityState === 'visible') fire('visible'); };
  const onShow = (e) => { if (e?.persisted) fire('pageshow'); };
  const onFocus = () => fire('focus');
  const onOnline = () => fire('online');
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pageshow', onShow);
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onOnline);
  const id = setInterval(() => { if (document.visibilityState === 'visible') fire('timer'); }, EVERY_MS);
  return () => {
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pageshow', onShow);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('online', onOnline);
    clearInterval(id);
  };
}

/** The sign-in address that comes back to this very page (path, query and hash). */
export function signInHref() {
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `/login?next=${encodeURIComponent(here)}`;
}
/** "Sign in": a full navigation, never a link a page script can swallow. */
export function goSignIn() { window.location.assign(signInHref()); }
