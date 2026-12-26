// Production check accounts (2026-11-02, the user's conditions, not negotiable):
//   · read-only: they sign in and read. The portal, the wall and the agent refuse every write from an account whose
//     app_metadata has check_account (set only with the service key) — a check cannot write even by mistake;
//   · obviously synthetic, cannot receive mail: check-<role>-<random>@check.invalid (.invalid never resolves);
//   · never above the role under test, and never admin or developer: "user", and below it "client" (an approved client
//     with an invented scope that matches nothing, its row removed with it) and "unknown" (a role nobody planned for);
//   · deleted at the end of the run; the run FAILS if cleanup fails (a leftover account is the 26-account hole again);
//   · a standing list: `list` shows every check account that exists, at any time;
//   · in the audit trail: check_account.created / check_account.deleted rows (agent_audit_log);
//   · reports carry counts and status codes, never passenger or flight data.
// Runs INSIDE the portal container (its own env); scripts/check-accounts.sh copies it in and runs it from the server:
//   scripts/check-accounts.sh list
//   scripts/check-accounts.sh run <check name in scripts/prod-checks>
import crypto from "node:crypto";
import path from "node:path";
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL, SVC = process.env.SUPABASE_SERVICE_ROLE_KEY, ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (!SB || !SVC || !ANON) { console.error("CANNOT TELL: run inside the portal container (no Supabase settings here)"); process.exit(2); }
const BASE = process.env.CHECK_BASE_URL || "https://clearway.verxyl.com";
const H = { apikey: SVC, authorization: `Bearer ${SVC}`, "content-type": "application/json" };
const ROLES = new Set(["user", "client", "unknown"]);   // never admin, never developer; client and unknown are below user
const audit = (kind, email, detail) => fetch(`${SB}/rest/v1/agent_audit_log`, { method: "POST", headers: { ...H, prefer: "return=minimal" }, body: JSON.stringify([{ kind, user_email: email, actor_email: "check-accounts tool", success: true, confirmation_status: "not_required", detail }]) }).then((r) => r.ok);

async function listAll() {
  const out = [];
  for (let page = 1; page < 50; page += 1) {
    const r = await fetch(`${SB}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: H }); const j = await r.json();
    for (const u of j.users ?? []) if (u.app_metadata?.check_account === true) out.push(u);
    if ((j.users ?? []).length < 200) break;
  }
  return out;
}

// what each role writes into app_metadata (check_role names it in `list`); the unknown one is a string no code knows
const META = { user: {}, client: { role: "client", client_status: "approved" }, unknown: { role: "check-unplanned-role" } };

async function make(role, check, mod = {}, index = 0) {
  if (!ROLES.has(role)) throw new Error(`refused: a check account is never "${role}" (only: ${[...ROLES].join(", ")})`);
  const email = `check-${role}-${crypto.randomBytes(5).toString("hex")}@check.invalid`, password = crypto.randomBytes(24).toString("base64url");
  const r = await fetch(`${SB}/auth/v1/admin/users`, { method: "POST", headers: H, body: JSON.stringify({ email, password, email_confirm: true, app_metadata: { is_approved: true, check_account: true, check_role: role, ...META[role] }, user_metadata: { full_name: "Check account (synthetic)" } }) }); // metadata-ok: a display name for a synthetic account
  const u = await r.json(); if (!u.id) throw new Error(`the check account was not made (${r.status})`);
  await fetch(`${SB}/rest/v1/user_preferences?on_conflict=user_id`, { method: "POST", headers: { ...H, prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ user_id: u.id, is_admin: false, is_developer: false, is_approved: true, display_name: "Check account" }) });
  if (role === "client") {
    // the most a client can be (every switch the check names, the documents level), on a scope that matches nothing;
    // inserted directly, so no decision row is written and no email goes. If it cannot be made, the account goes too.
    // CHECK_CLIENT_OPERATOR (2026-11-12): a real operator id, for a counts-only probe of what a client of that operator is sent
    const row = await fetch(`${SB}/rest/v1/clients`, { method: "POST", headers: { ...H, prefer: "return=minimal" }, body: JSON.stringify({ user_id: u.id, email, person_name: "Check account (synthetic)", company: "Check (synthetic)", kind: "operator", status: "approved", scope: [{ kind: "operator", value: process.env.CHECK_CLIENT_OPERATOR || "check-matches-nothing" }], switches: mod.CLIENT_SWITCHES_FOR?.(index) ?? mod.CLIENT_SWITCHES ?? ["flight_board"], passenger_level: "documents", decided_at: new Date().toISOString() }) });
    if (!row.ok) { await fetch(`${SB}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: H }); throw new Error(`the check client's row was not made (${row.status}); its account was removed`); }
  }
  await audit("check_account.created", email, { role, check });
  const s = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email, password }) })).json();
  if (!s.access_token) throw new Error("the check account could not sign in");
  const ref = new URL(SB).hostname.split(".")[0];
  return { id: u.id, email, role, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s)).toString("base64")}`, bearer: s.access_token };
}

async function remove(acct, check) {
  if (acct.role === "client") { const d = await fetch(`${SB}/rest/v1/clients?user_id=eq.${acct.id}`, { method: "DELETE", headers: H }); if (!d.ok) return false; }
  await fetch(`${SB}/rest/v1/user_preferences?user_id=eq.${acct.id}`, { method: "DELETE", headers: H });
  await fetch(`${SB}/auth/v1/admin/users/${acct.id}`, { method: "DELETE", headers: H });
  const gone = (await fetch(`${SB}/auth/v1/admin/users/${acct.id}`, { headers: H })).status === 404;
  if (gone) await audit("check_account.deleted", acct.email, { role: acct.role, check });
  return gone;
}

const [cmd, name] = process.argv.slice(2);
if (cmd === "list") {
  const all = await listAll();
  console.log(`${all.length} check account(s) exist`);
  for (const u of all) console.log(`  ${u.email} · created ${u.created_at} · role ${u.app_metadata?.check_role ?? "user"}`);
  process.exit(0);
}
if (cmd !== "run" || !/^[a-z0-9-]+$/.test(String(name ?? ""))) { console.error("usage: check-accounts.mjs list | run <check>"); process.exit(2); }
const mod = await import(path.join(path.dirname(new URL(import.meta.url).pathname), "prod-checks", `${name}.mjs`));
const made = []; let failures = 0, cleanupFailed = false;
const ok = (c, what, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${what}${d !== "" ? `  · ${d}` : ""}`); if (!c) failures += 1; };
try {
  // CLIENT_SWITCHES_FOR(index) (2026-12-26): a check that needs a second client with fewer switches says which, by position
  for (const [i, role] of (mod.ROLES ?? ["user"]).entries()) made.push(await make(role, name, mod, i));
  await mod.check({ base: BASE, accounts: made, ok });
} catch (e) { ok(false, "the check ran", e.message); }
finally {
  for (const a of made) { const gone = await remove(a, name).catch(() => false); if (!gone) cleanupFailed = true; console.log(`${gone ? "removed" : "NOT REMOVED"}  check account ${a.email.replace(/^(check-\w+-)\w+/, "$1…")}`); }
  const left = (await listAll()).length;
  console.log(`${left} check account(s) left on production`);
  if (left > 0) cleanupFailed = true;
}
if (cleanupFailed) { console.log("\nCLEANUP FAILED — a check account is left on production: the run fails"); process.exit(1); }
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
