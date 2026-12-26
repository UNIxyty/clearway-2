// Admin › Clients, the page itself (2026-11-02): the same page padding as every portal page, nothing overlapping at any
// width with the editor open, and every field takes a whole word without losing focus (the editor used to be declared
// inside the page, so each keystroke remounted it and focus fell to <body> after one letter).
//   node --env-file=.env.rig rig/clients-page-check.mjs
// Seeds two invented clients (one waiting, one approved) with the service key, signs in as the rig admin through the
// sign-in proxy (:3989), and removes nothing it did not make.
// 2026-11-15: four switches exist and seven are retired (lib/clients/switches.mjs). The approved client's row STORES
// the retired ones, as a row from before that day does, so every measurement here is of such a row; a section of its
// own proves the page shows and saves only the four, and that the decision log keeps the words of old decisions.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { settled } from "./lib/settle.mjs";
import { textOverlaps } from "./lib/overlap.mjs";
import { SWITCH_KEYS, RETIRED_SWITCH_KEYS } from "../lib/clients/switches.mjs";

const SB = process.env.NEXT_PUBLIC_SUPABASE_URL, ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SVC = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(SB))) { console.error("Refused: the rig's local Supabase only."); process.exit(2); }
const B = process.env.RIG_SHELL_URL || (process.env.RIG_SIGNIN_BASE || "http://127.0.0.1:3989");
const OUT = "rig/.scratch/shots";
let failures = 0; const ok = (c, what, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${what}${d ? `  · ${String(d).slice(0, 300)}` : ""}`); if (!c) failures += 1; };
const H = { apikey: SVC, authorization: `Bearer ${SVC}`, "content-type": "application/json" };
const svc = (path, init = {}) => fetch(`${SB}${path}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
const PW = JSON.parse(readFileSync("rig/dark-audit.mjs", "utf8").match(/token\?grant_type=password[^\n]*?password: ("[^"]+")/)[1]);
const session = async (email, password = PW) => (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email, password }) })).json();
const cookie = (s) => ({ name: `sb-${new URL(SB).hostname.split(".")[0]}-auth-token`, value: `base64-${Buffer.from(JSON.stringify(s)).toString("base64")}`, url: B });

// ── two invented clients: one waiting, one approved ──
async function userFor(email) {
  let r = await svc("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email, password: `rig-${Math.random().toString(36).slice(2)}-only`, email_confirm: true, app_metadata: { role: "client", client_status: "requested" } }) });
  let u = await r.json();
  if (!r.ok) { const l = await (await svc(`/auth/v1/admin/users?page=1&per_page=500`)).json(); u = (l.users ?? []).find((x) => x.email === email); }
  if (!u?.id) throw new Error(`no auth user for ${email}`);
  return u.id;
}
async function seed(email, person, company, status) {
  // A previous run's row cannot always be deleted (decisions reference it, and decisions are append-only): put it
  // back to the fresh state instead, or make it when there is none (2026-11-12; as rig/client-ui-check.mjs does).
  const row = { user_id: await userFor(email), email, person_name: person, company, kind: "broker", note: status === "requested" ? "Invented for the Clients page check." : "", status,
    scope: status === "approved" ? [{ kind: "operator", value: "cwy-cwy" }, { kind: "registration", value: "LY-TST" }] : [], switches: status === "approved" ? ["flight_board", "weather", ...RETIRED_SWITCH_KEYS] : [],   // a row from before the switches were retired: no migration empties it
    passenger_level: "off", consent: false, requested_at: new Date(Date.now() - 3600e3).toISOString(), decided_at: status === "approved" ? new Date().toISOString() : null };
  const had = await (await svc(`/rest/v1/clients?email=eq.${encodeURIComponent(email)}&select=id`)).json().catch(() => []);
  const r = had?.[0]
    ? await svc(`/rest/v1/clients?id=eq.${had[0].id}`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify(row) })
    : await svc("/rest/v1/clients", { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify(row) });
  const out = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`seed ${email}: ${r.status} ${JSON.stringify(out).slice(0, 200)}`);
  return out[0];
}
const LONG_BY = "a-very-long-person-name.with-a-long-company-part+client-of-rig-invented@example-of-a-long-domain.invalid";   // the decision log's long "By" case (decisions are append-only: inserted once)
const waitingRow = await seed("rig-clients-page-waiting@rig.invalid", "Rig Waiting Person", "Rig Waiting Brokers (invented)", "requested");
const approvedRow = await seed("rig-clients-page-approved@rig.invalid", "Rig Approved Person", "Rig Approved Air (invented)", "approved");

const admin = await session("rig-access-admin@rig.invalid");
const browser = await chromium.launch();

// ── padding and overlap, at full width, with the rail, the rail's own band, narrow, and a phone ──
const WIDTHS = [[1440, "full", false], [1250, "full, short", false], [1440, "rail", true], [1100, "rail band", false], [880, "narrow", false], [390, "phone", false]];
for (const [width, label, collapsed] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width, height: 1000 } });
  await ctx.addCookies([cookie(admin)]);
  if (collapsed) await ctx.addInitScript(() => { try { localStorage.setItem("cw-shell-collapsed", "1"); } catch { /* */ } });
  const page = await ctx.newPage();
  await page.goto(`${B}/admin/clients`, { waitUntil: "load" });
  // The page must have rendered its rows and opened the editor before anything is measured: an error page has nothing
  // that overlaps and nothing past the edge, so every layout assertion would pass on it (seen 2026-11-02, on a portal
  // that had not started). No rows or no editor → FAIL, and this width's measurements are skipped, not passed.
  const rendered = await page.waitForSelector(`[data-client-request="${waitingRow.id}"]`, { timeout: 20000 }).then(() => true, () => false);
  if (rendered) await page.locator(`[data-client-request="${waitingRow.id}"] [data-review]`).click().catch(() => {});
  const editorOpen = rendered && await page.waitForSelector(`[data-client-editor="${waitingRow.id}"]`, { timeout: 10000 }).then(() => true, () => false);
  ok(rendered && editorOpen, `${width} ${label}: the page rendered its rows and the editor opened`, rendered && editorOpen ? "" : rendered ? "no editor" : `no rows (title "${await page.title().catch(() => "")}")`);
  if (!rendered || !editorOpen) { await page.screenshot({ path: `${OUT}/clients-${width}-${label.replace(/\s+/g, "-")}.png`, fullPage: true }); await ctx.close(); continue; }
  await settled(page);
  // CLIENTS_CHECK_SELFTEST=overlap: stack every button of the page at one spot (2026-11-02: a gentler fault, the editor's
  // fields lifted 60px, landed in empty space and proved nothing), at
  // 1440 only. The overlap assertion at that width must then FAIL; it proves the detector can see an overlap at all.
  if (process.env.CLIENTS_CHECK_SELFTEST === "overlap" && width === 1440 && !collapsed) await page.addStyleTag({ content: process.env.CLIENTS_CHECK_FAULT_CSS || `[data-admin-clients] button { position: absolute !important; top: 40px !important; left: 40px !important; }` });
  const m = await page.evaluate(() => {
    const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cw-page-pad"));
    // the page's content root; without its marker (an older page) measure the main area's content instead, and say so
    const marked = document.querySelector("[data-admin-clients]");
    const root = marked ?? document.querySelector("main")?.firstElementChild ?? document.body;
    const main = root?.parentElement?.getBoundingClientRect();
    const card = root?.firstElementChild?.getBoundingClientRect();
    const inset = card && main ? Math.round(card.left - main.left) : null;
    // overlap: visible leaves that carry text, and every control, pairwise (never an element and its own ancestor)
    const leaves = [...root.querySelectorAll("*")].filter((e) => {
      const s = getComputedStyle(e); if (s.visibility === "hidden" || s.display === "none" || +s.opacity === 0) return false;
      const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false;
      const control = /^(BUTTON|INPUT|TEXTAREA|SELECT|A)$/.test(e.tagName) || e.getAttribute("role") === "switch";
      const text = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      return control || text;
    });
    const label = (e) => `<${e.tagName.toLowerCase()}> "${(e.innerText || e.value || e.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    const hits = [];
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i], b = leaves[j]; if (a.contains(b) || b.contains(a)) continue;
      const r = a.getBoundingClientRect(), q = b.getBoundingClientRect();
      const w = Math.min(r.right, q.right) - Math.max(r.left, q.left), h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      if (w > 2 && h > 2) hits.push(`${label(a)} × ${label(b)} (${Math.round(w)}×${Math.round(h)})`);
    }
    // overflow: nothing past the right edge of the page's content unless an ancestor scrolls or clips sideways
    const clips = (e) => { for (let x = e.parentElement; x && x !== root; x = x.parentElement) { const ov = getComputedStyle(x).overflowX; if (ov !== "visible") return true; } return false; };
    const right = root.getBoundingClientRect().right;
    const out = leaves.filter((e) => e.getBoundingClientRect().right > right + 1 && !clips(e)).map(label);
    return { marked: Boolean(marked), pad, inset, hits: hits.slice(0, 8), nHits: hits.length, out: out.slice(0, 6), pageScroll: document.documentElement.scrollWidth - innerWidth };
  });
  if (width === 1440 && label === "full") ok(m.marked, "the page marks its content root (data-admin-clients)");
  // the portal's rule (app/globals.css): 32 full, 24 with the rail (900–1199 always, or collapsed from 1200), 20 below 900
  const want = width < 900 ? 20 : width < 1200 || collapsed ? 24 : 32;
  ok(m.inset === want && m.pad === want, `${width} ${label}: the page padding is the portal's ${want}px (--cw-page-pad), not its own`, `cards inset ${m.inset}px · --cw-page-pad ${Number.isNaN(m.pad) ? "not defined" : `${m.pad}px`}`);
  ok(m.nHits === 0, `${width} ${label}: nothing overlaps on the page, editor open`, m.hits.join(" | "));
  ok(m.out.length === 0 && m.pageScroll <= 0, `${width} ${label}: nothing runs past the edge, no sideways scroll`, `${m.out.join(" | ")} · page scroll ${m.pageScroll}`);
  await page.screenshot({ path: `${OUT}/clients-${width}-${label.replace(/\s+/g, "-")}.png`, fullPage: true });
  await ctx.close();
}

// ── every field takes a whole word, and focus never leaves it ──
async function typeWord(page, locator, word, what) {
  await locator.click();
  const steps = [];
  for (const ch of word) {
    await page.keyboard.type(ch);
    steps.push(await locator.evaluate((el) => ({ focused: document.activeElement === el, value: el.value })).catch(() => ({ focused: false, value: "(gone)" })));
  }
  const lost = steps.findIndex((s) => !s.focused);
  const value = await locator.inputValue().catch(() => "(gone)");
  ok(lost === -1 && value.endsWith(word), `${what}: "${word}" typed in full, focus never left`, lost === -1 ? `value "${value}"` : `focus lost after letter ${lost + 1}; value "${value}"`);
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.addCookies([cookie(admin)]);
  const page = await ctx.newPage();
  await page.goto(`${B}/admin/clients`, { waitUntil: "load" });
  await page.waitForSelector(`[data-client-request="${waitingRow.id}"] [data-review]`, { timeout: 20000 });
  await page.locator(`[data-client-request="${waitingRow.id}"] [data-review]`).click();
  const editor = page.locator(`[data-client-editor="${waitingRow.id}"]`);
  await editor.waitFor({ timeout: 10000 });
  const fields = editor.locator("input:not([type=checkbox]):not([type=radio]), textarea");
  const n = await fields.count();
  ok(n >= 1, "the editor has text fields to type into", n);
  for (let i = 0; i < n; i += 1) await typeWord(page, fields.nth(i), "KlasJet", `editor field ${i + 1} (${await fields.nth(i).getAttribute("aria-label") ?? "unlabelled"})`);
  // the page's own fields outside the editor (search, settings)
  const pageFields = page.locator("[data-admin-clients] input:not([type=checkbox]):not([type=radio]), [data-admin-clients] textarea").filter({ hasNot: page.locator("[data-client-editor] *") });
  const outside = await page.locator("[data-admin-clients] input:not([type=checkbox]):not([type=radio]):not([data-client-editor] input), [data-admin-clients] textarea:not([data-client-editor] textarea)").count();
  for (let i = 0; i < outside; i += 1) { const f = page.locator("[data-admin-clients] input:not([type=checkbox]):not([type=radio]):not([data-client-editor] input), [data-admin-clients] textarea:not([data-client-editor] textarea)").nth(i); await typeWord(page, f, "KlasJet", `page field ${i + 1} (${await f.getAttribute("aria-label") ?? "unlabelled"})`); await f.fill(""); }
  void pageFields;
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Cancel" }).first().click().catch(() => {});
  // the remove-confirm field in the modal, on the approved client
  await page.locator(`[data-client-approved="${approvedRow.id}"] [data-change]`).click();
  await page.locator(`[data-client-editor="${approvedRow.id}"]`).waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Remove access" }).first().click();
  const confirm = page.getByLabel("Company name to confirm");
  await confirm.waitFor({ timeout: 10000 });
  await typeWord(page, confirm, "Rig Approved Air", "remove confirm (in the dialog)");
  await page.getByRole("button", { name: "Keep access" }).click();
  await ctx.close();
}
// ── smart search: real records only, prefix first, keyboard first, says so when nothing matches ──
{
  const { rankSuggestions } = await import("../lib/clients/suggest.mjs");
  const order = rankSuggestions([{ kind: "client", value: "c", label: "Cevennes Air", keys: ["Cevennes Air"] }, { kind: "operator", value: "evr", label: "EVRA Jets", keys: ["evr", "EVRA Jets"] }], "ev").map((i) => i.label);
  ok(order[0] === "EVRA Jets", "ranking: a prefix match comes before a match inside a word (EV → EVRA before Cevennes)", order.join(" › "));
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.addCookies([cookie(admin)]);
  const page = await ctx.newPage();
  await page.goto(`${B}/admin/clients`, { waitUntil: "load" });
  await page.locator(`[data-client-request="${waitingRow.id}"] [data-review]`).click();
  const ed = page.locator(`[data-client-editor="${waitingRow.id}"]`); await ed.waitFor({ timeout: 10000 });
  const scopeBox = ed.getByRole("combobox", { name: "Add to scope" });
  const firstOption = async () => (await page.locator("[data-suggestions] [role=option]").first().getAttribute("data-option").catch(() => null));
  await scopeBox.click(); await page.keyboard.type("kla");
  await page.locator("[data-suggestions] [role=option]").first().waitFor({ timeout: 10000 }).catch(() => {});
  ok(await firstOption() === "operator:klj", "scope: “kla” suggests the operator KlasJet first (by name; the code is klj)", await firstOption());
  await page.keyboard.press("Enter");
  ok(await ed.locator('[data-scope-entry="operator:klj"]').count() === 1, "scope: ↵ adds it", await ed.locator("[data-scope-entry]").evaluateAll((els) => els.map((e) => e.getAttribute("data-scope-entry")).join(", ")));
  await scopeBox.fill(""); await page.keyboard.type("ly-t");
  await page.locator('[data-suggestions] [data-option^="registration:"]').first().waitFor({ timeout: 10000 }).catch(() => {});
  const regs = await page.locator('[data-suggestions] [data-option^="registration:"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-option")));
  ok(regs.includes("registration:LY-TST"), "scope: “ly-t” suggests the fleet's LY-TST", regs.join(", "));
  const idx = (await page.locator("[data-suggestions] [role=option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-option")))).indexOf("registration:LY-TST");
  for (let i = 0; i < idx; i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  ok(await ed.locator('[data-scope-entry="registration:LY-TST"]').count() === 1, "scope: ↓ then ↵ takes the highlighted one");
  await scopeBox.fill(""); await page.keyboard.type("11-2026/3");
  await page.locator('[data-suggestions] [data-option^="trip:"]').first().waitFor({ timeout: 10000 }).catch(() => {});
  ok(await page.locator('[data-suggestions] [data-option^="trip:"]').count() >= 1, "scope: a trip number suggests real trips from the wall", await page.locator('[data-suggestions] [data-option^="trip:"]').count());
  await scopeBox.fill(""); await page.keyboard.type("zzqq-none");
  await page.locator("[data-no-match]").waitFor({ timeout: 5000 }).catch(() => {});
  ok(/No operator, aircraft or trip matches “zzqq-none”/.test(await page.locator("[data-no-match]").innerText().catch(() => "")), "scope: nothing matches → it says so (and offers no free-text add)");
  await page.keyboard.press("Escape");
  ok(await page.locator("[data-suggestions]").count() === 0, "scope: Esc closes the suggestions");
  await page.getByRole("button", { name: "Cancel" }).first().click();
  // the page search: a person opens their row; an aircraft filters to who can see it
  const find = page.getByRole("combobox", { name: "Find a client, an operator, an aircraft or a trip" });
  await find.click(); await page.keyboard.type("Rig Approved");
  await page.locator(`[data-suggestions] [data-option="client:${approvedRow.id}"]`).waitFor({ timeout: 10000 }).catch(() => {});
  const ci = (await page.locator("[data-suggestions] [role=option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-option")))).indexOf(`client:${approvedRow.id}`);
  for (let i = 0; i < ci; i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  ok(await page.locator(`[data-client-editor="${approvedRow.id}"]`).count() === 1, "page search: a person's name opens their client", ci);
  await page.getByRole("button", { name: "Cancel" }).first().click();
  await find.click(); await page.keyboard.type("LY-TST");
  await page.locator('[data-suggestions] [data-option="registration:LY-TST"]').waitFor({ timeout: 10000 }).catch(() => {});
  const ri = (await page.locator("[data-suggestions] [role=option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-option")))).indexOf("registration:LY-TST");
  for (let i = 0; i < ri; i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const filt = await page.locator("[data-clients-filter]").innerText().catch(() => "");
  ok(/can see LY-TST/.test(filt) && await page.locator(`[data-client-approved="${approvedRow.id}"]`).count() === 1, "page search: an aircraft lists the approved clients who can see it", filt.replace(/\s+/g, " "));
  await ctx.close();
  // the server refuses a scope entry that does not exist, whatever the page sends
  const res = await fetch(`${B}/api/admin/clients/${approvedRow.id}`, { method: "PATCH", headers: { "content-type": "application/json", cookie: `${cookie(admin).name}=${cookie(admin).value}` }, body: JSON.stringify({ scope: [{ kind: "operator", value: "no-such-operator" }, { kind: "operator", value: "cwy-cwy" }], switches: ["flight_board"], passengerLevel: "off" }) });
  const body = await res.json().catch(() => ({}));
  ok(res.status === 400 && /no operator no-such-operator in Leon/i.test(String(body.error)), "server: an operator that does not exist is refused, nothing saved", `${res.status} ${body.error ?? ""}`);
}

// ── The switches (2026-11-15): four exist; Limitations, Important notices, CAA details, Service status and NOTAM check
// status are retired with Documents and Airport & AIP search. The page neither shows nor saves a retired one, whatever
// the row stores and whatever a request carries; the decision log still says what an OLD decision granted. ──
{
  const RETIRED_LABELS = ["Limitations", "Important notices", "CAA details", /* "Service status" is a switch again since 2026-12-13, under the new key "services" */ "NOTAM check status", "Documents", "Airport & AIP search"];
  const adminCookie = `${cookie(admin).name}=${cookie(admin).value}`;
  const storedSwitches = async () => (await (await svc(`/rest/v1/clients?id=eq.${approvedRow.id}&select=switches`)).json())?.[0]?.switches ?? null;
  const before = await storedSwitches();
  ok(Array.isArray(before) && RETIRED_SWITCH_KEYS.every((k) => before.includes(k)), "the approved client's row stores the seven retired switches (seeded like a row from before 2026-11-15)", (before ?? []).join(","));
  // what the server tells the page
  const list = await fetch(`${B}/api/admin/clients`, { headers: { cookie: adminCookie } }); const listed = await list.json().catch(() => ({}));
  const offered = (listed.catalogue?.switches ?? []).map((x) => x.key);
  ok(list.status === 200 && offered.join(",") === SWITCH_KEYS.join(",") && SWITCH_KEYS.length === 6, "server: the page is offered the six switches that exist (Service status since 2026-12-13, Airport search since 2026-12-26) and no retired one", `${list.status} ${offered.join(",")}`);
  { // the aircraft picker's list (2026-12-14): each operator's WHOLE Leon fleet, not only the aircraft with flights
    const catR = await fetch(`${B}/api/admin/clients/catalogue`, { headers: { cookie: adminCookie } }); const catJ = await catR.json().catch(() => ({}));
    const fleetR = await fetch(`${B}/digital-wall/api/fleet`, { headers: { cookie: adminCookie, authorization: `Bearer ${admin.access_token}` } }); const fleetJ = await fleetR.json().catch(() => ({}));
    const bareOf = (r) => String(r ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const inCat = new Set((catJ.registrations ?? []).map((a) => bareOf(a.registration)));
    const missing = (fleetJ.aircraft ?? []).filter((a) => !inCat.has(bareOf(a.registration))).map((a) => a.registration);
    ok(catR.status === 200 && fleetR.status === 200 && (fleetJ.aircraft ?? []).length > 0 && missing.length === 0, "server: the picker's list holds every aircraft of every operator's Leon fleet (the wall's /api/fleet)", `${catR.status} ${fleetR.status} · fleet ${(fleetJ.aircraft ?? []).length} · missing ${missing.slice(0, 4).join(",")}`);
    ok((fleetJ.aircraft ?? []).every((a) => a.registration && a.oprId && a.operatorName), "server: each fleet aircraft names its registration and operator");
  }
  const mine = (listed.clients ?? []).find((c) => c.id === approvedRow.id);
  ok((mine?.switches ?? []).join(",") === "flight_board,weather", "server: the client is listed with today's switches only (the stored retired ones are dropped on read)", (mine?.switches ?? []).join(","));
  // two OLD decisions, as the log holds them from before the retirement. Decisions are append-only and the page lists
  // the newest 200, so they are written once and written again only when they have left the page's reach.
  const mark = "rig-old-decision-2026-11-15";
  const recent = await (await svc(`/rest/v1/client_decisions?select=note&order=created_at.desc&limit=150`)).json().catch(() => []);
  if (!(Array.isArray(recent) ? recent : []).some((d) => String(d.note ?? "").includes(mark))) await svc("/rest/v1/client_decisions", { method: "POST", body: JSON.stringify([
    { client_id: approvedRow.id, kind: "approved", actor_email: "rig-clients-page@rig.invalid", detail: { before: { scope: [], switches: [], passengerLevel: "off" }, after: { scope: [{ kind: "operator", value: "cwy-cwy" }], switches: ["flight_board", "weather", "notams", "radar", "service_status", "notam_check_status", "limitations", "important", "caa"], passengerLevel: "off" } }, note: `Invented for the rig: an approval with nine switches. ${mark}` },
    { client_id: approvedRow.id, kind: "changed", actor_email: "rig-clients-page@rig.invalid", detail: { before: { scope: [{ kind: "operator", value: "cwy-cwy" }], switches: ["flight_board", "weather", "limitations", "important", "caa"], passengerLevel: "off" }, after: { scope: [{ kind: "operator", value: "cwy-cwy" }], switches: ["flight_board", "weather", "radar"], passengerLevel: "off" } }, note: `Invented for the rig: three switches taken away. ${mark}` },
  ]) });
  // the page
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); await ctx.addCookies([cookie(admin)]);
  const page = await ctx.newPage(); await page.goto(`${B}/admin/clients`, { waitUntil: "load" });
  const row = page.locator(`[data-client-approved="${approvedRow.id}"]`);
  const there = await row.waitFor({ timeout: 20000 }).then(() => true, () => false);
  ok(there, "switches: the approved client's row rendered");
  if (there) {
    await settled(page);
    const dots = await row.locator(".cl-approved-wide-grid").evaluate((el) => ({ n: el.children.length, label: el.getAttribute("aria-label"), titles: [...el.children].map((c) => c.getAttribute("title")).join(" | "), cols: getComputedStyle(el).gridTemplateColumns.split(" ").length, shown: getComputedStyle(el).display })).catch(() => null);
    ok(dots?.n === 6 && dots.label === "2 of 6 switches" && (dots.shown === "none" || dots.cols === 6), "switches: the row draws six dots, one per switch that exists, and says “2 of 6 switches”", JSON.stringify(dots));
    const head = await page.locator(".cl-approved-head span.grid").evaluate((el) => [...el.children].map((c) => c.getAttribute("title")).join(" | ")).catch(() => "");
    ok(head === "Flight board | Weather | NOTAM information | Flight radar | Service status | Airport search", "switches: the table's heading has the six icons, in order", head);
    await row.locator("[data-change]").click();
    const ed = page.locator(`[data-client-editor="${approvedRow.id}"]`); await ed.waitFor({ timeout: 10000 }).catch(() => {});
    const shown = await ed.locator("[role=switch][data-switch]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-switch")}=${e.getAttribute("aria-checked")}`));
    ok(shown.join(",") === "flight_board=true,weather=true,notams=false,radar=false,services=false,airports=false", "switches: the editor shows the six switches and no other; the stored retired ones are not on, and the old service_status and airport_search keys turn neither Service status nor Airport search on", shown.join(","));
    const edText = await ed.innerText().catch(() => "");
    // Airport search (2026-12-26): last, next to Service status, off, with its line
    const apRow = await ed.locator('[role=switch][data-switch="airports"]').evaluate((e) => (e.closest("label, li, div")?.textContent ?? e.parentElement?.textContent ?? "").replace(/\s+/g, " ")).catch(() => "");
    ok(/Airport search/.test(edText) && /Search any airport and see its weather, NOTAMs and AIP page\./.test(edText), "switches: Airport search is in the editor with its line “Search any airport and see its weather, NOTAMs and AIP page.”", apRow.slice(0, 120));
    const named = RETIRED_LABELS.filter((l) => edText.includes(l));
    ok(edText.length > 0 && named.length === 0 && !/\bREFERENCE\b/.test(edText), "switches: the editor names no retired switch and has no empty REFERENCE group", `${named.join(", ")}${/\bREFERENCE\b/.test(edText) ? " · REFERENCE heading" : ""}`);
    // the decision log keeps the words of old decisions
    const words = await page.locator("[data-decision]").evaluateAll((els, m) => els.filter((e) => e.textContent.includes(m)).map((e) => `${e.getAttribute("data-decision")}: ${e.textContent.replace(/\s+/g, " ")}`), mark);
    const oldApproval = words.find((w) => w.startsWith("approved:")) ?? "", oldChange = words.find((w) => w.startsWith("changed:")) ?? "";
    ok(/\b9 switches\b/.test(oldApproval), "decision log: an old approval still says the nine switches it granted", oldApproval.slice(0, 200));
    ok(["+ Flight radar", "− Limitations (retired)", "− Important notices (retired)", "− CAA details (retired)"].every((w) => oldChange.includes(w)), "decision log: an old change still names the switches it took away, marked retired", oldChange.slice(0, 260));
    await page.screenshot({ path: `${OUT}/clients-switches-1440.png`, fullPage: true });
  }
  await ctx.close();
  // a save that carries retired switches stores none of them
  const save = (switches) => fetch(`${B}/api/admin/clients/${approvedRow.id}`, { method: "PATCH", headers: { "content-type": "application/json", cookie: adminCookie }, body: JSON.stringify({ switches, note: "Invented for the rig: a save carrying retired switches." }) });
  const only = await save(["limitations", "important", "caa", "service_status", "notam_check_status"]); const onlyBody = await only.json().catch(() => ({}));
  ok(only.status === 400 && /Flight board is required/.test(String(onlyBody.error)) && JSON.stringify(await storedSwitches()) === JSON.stringify(before), "server: a save of retired switches alone is a save of nothing: refused (Flight board is required), the row untouched", `${only.status} ${onlyBody.error ?? ""}`);
  const mixed = await save(["flight_board", "weather", "radar", ...RETIRED_SWITCH_KEYS]); const mixedBody = await mixed.json().catch(() => ({}));
  const after = await storedSwitches();
  ok(mixed.status === 200 && (mixedBody.client?.switches ?? []).join(",") === "flight_board,weather,radar", "server: a save carrying the seven retired switches beside three real ones answers with the three", `${mixed.status} ${(mixedBody.client?.switches ?? []).join(",")} ${mixedBody.error ?? ""}`);
  ok(Array.isArray(after) && after.join(",") === "flight_board,weather,radar" && !RETIRED_SWITCH_KEYS.some((k) => after.includes(k)), "server: …and the row now stores none of the retired ones (the old stored ones left with this save)", (after ?? []).join(","));
  const logged = (await (await svc(`/rest/v1/client_decisions?client_id=eq.${approvedRow.id}&kind=eq.changed&actor_email=eq.rig-access-admin%40rig.invalid&select=detail&order=created_at.desc&limit=1`)).json().catch(() => []))?.[0]?.detail;
  ok(Boolean(logged) && (logged.after?.switches ?? []).join(",") === "flight_board,weather,radar" && (logged.before?.switches ?? []).join(",") === "flight_board,weather", "server: the decision is logged with today's switches only, before and after", JSON.stringify(logged ?? null).slice(0, 220));
}

// ── The decision log with a long "By" value (2026-11-12, Dmitry's test): every column keeps to its own width, the
// email ends with … and carries the whole value, the date never wraps, and no two text boxes overlap, at 1280, 1440,
// 1920 and 390 ──
{
  const longBy = LONG_BY;
  const have = await (await svc(`/rest/v1/client_decisions?actor_email=eq.${encodeURIComponent(longBy)}&select=id&limit=1`)).json().catch(() => []);
  if (!have?.[0]) await svc("/rest/v1/client_decisions", { method: "POST", body: JSON.stringify({ client_id: waitingRow.id, kind: "changed", actor_email: longBy, detail: { from: "names", to: "documents" }, note: "Invented for the rig: a long actor address." }) });
  for (const width of [1280, 1440, 1920, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 1000 } }); await ctx.addCookies([cookie(admin)]); const page = await ctx.newPage();
    await page.goto(`${B}/admin/clients`, { waitUntil: "load" }); await page.waitForSelector(`[data-decision]`, { timeout: 20000 }).catch(() => {}); await settled(page);
    const m = await page.evaluate((who) => {
      const row = [...document.querySelectorAll("[data-decision]")].find((r) => r.textContent.includes(who.slice(0, 20))); if (!row) return null;
      const by = row.querySelector("[data-decision-by]"), when = row.querySelector("[data-decision-when]");
      const rb = by?.getBoundingClientRect(), rw = when?.getBoundingClientRect();
      return { found: true, byShown: Boolean(by) && getComputedStyle(by).display !== "none", ellipsis: by ? getComputedStyle(by).textOverflow === "ellipsis" && by.scrollWidth > by.clientWidth : false, title: by?.getAttribute("title") === who, whenLines: when ? Math.round(rw.height / parseFloat(getComputedStyle(when).lineHeight)) : null, covered: by && when ? Math.max(0, Math.min(rb.right, rw.right) - Math.max(rb.left, rw.left)) : 0, detail: /By a-very-long/.test(row.textContent) };
    }, longBy);
    if (width >= 900) {
      ok(Boolean(m?.found) && m.byShown && m.ellipsis && m.title && m.covered === 0 && m.whenLines === 1 && m.detail, `${width}: a long By value ends with …, keeps its column, carries the whole value, and the date is one line and uncovered`, JSON.stringify(m));
    } else ok(Boolean(m?.found), `${width}: the row is there (phone: By and When fold into the detail)`, JSON.stringify(m));
    const o = await textOverlaps(page, { root: "[data-admin-clients]" });
    ok(o.length === 0, `${width}: no two text boxes overlap on Admin › Clients`, o.map((x) => `"${x.a}" × "${x.b}" ${x.x}×${x.y}`).join(" · "));
    await page.screenshot({ path: `${OUT}/clients-decisions-${width}.png`, fullPage: width !== 390 });
    await ctx.close();
  }
}
await browser.close();

for (const r of [waitingRow, approvedRow]) { await svc(`/rest/v1/clients?id=eq.${r.id}`, { method: "DELETE" }); await svc(`/auth/v1/admin/users/${r.user_id}`, { method: "DELETE" }); }
// The approved row has decisions now (the switches section), so it cannot be deleted: decisions are append-only. It is
// left the way production leaves a client whose access ended: removed, emptied, kept. (No row → this changes nothing.)
await svc(`/rest/v1/clients?id=eq.${approvedRow.id}`, { method: "PATCH", body: JSON.stringify({ status: "removed", scope: [], switches: [], passenger_level: "off", consent: false }) });
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
