// Keep the session alive (2026-12-13). The wall's pages (the phone app above all) only READ the sign-in cookie: the wall
// backend checks the access token in it and never renews it, and nothing of the portal runs on those pages. So an hour
// after the last portal page the token ran out and the phone said "signed out" in the middle of a shift, sooner when
// the phone had been locked (its timers stop). The phone app asks this address when it comes back to the foreground
// and every few minutes while it is open: the session is renewed here when it has under ten minutes left (or has
// already run out and the refresh token is still good), and the new cookies go back with the answer.
// Answers the same shape signed in or out, and nothing about the person: { ok, signedIn, expiresAt }. Under /api/auth/,
// which middleware.ts lets through before it knows who is asking; it reads and writes only the asker's own cookies.
import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const RENEW_UNDER_S = 10 * 60;
const out = (signedIn: boolean, expiresAt: number | null) =>
  NextResponse.json({ ok: true, signedIn, expiresAt: expiresAt ? new Date(expiresAt * 1000).toISOString() : null }, { headers: { "cache-control": "no-store" } });

export async function GET() {
  let supabase;
  try { supabase = createSupabaseServerClient(); } catch { return out(false, null); }
  try {
    // getSession reads the cookie and renews an expired session by itself; one that is only close to running out is
    // renewed here. Either way the cookie store is written by the client (lib/supabase/server.ts setAll).
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return out(false, null);
    const left = (session.expires_at ?? 0) - Math.floor(Date.now() / 1000);
    if (left < RENEW_UNDER_S) {
      const { data, error } = await supabase.auth.refreshSession();
      if (error || !data.session) return out(false, null);
      return out(true, data.session.expires_at ?? null);
    }
    // the token must still be good at Supabase (a sign-out elsewhere, a removed account): ask, do not trust the cookie
    const { data: { user } } = await supabase.auth.getUser();
    return out(Boolean(user), user ? session.expires_at ?? null : null);
  } catch {
    return out(false, null);
  }
}
