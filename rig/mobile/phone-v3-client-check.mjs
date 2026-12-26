// The phone app (v3) as a CLIENT: /digital-wall/phone/ through the rig's sign-in shell (:3989), signed in as an
// invented client account. What it proves: the client rules hold on the phone (only granted flights; no checklist, no
// staff notes or actions, no agent, AIP or documents; passengers only with the switch; the operator and aircraft
// filter and the start page are saved on the ACCOUNT); the staff code is never downloaded (every request of every
// client session is looked at); ?view=flights and #account are honoured and staff page names are ignored; a flight
// outside the grants reads exactly like a flight that never was; the support address shows when the setting has one;
// and every client screen passes the phone rules at 390 and 360 px, light and dark.
//   node --env-file=.env.rig rig/mobile/phone-v3-client-check.mjs     (ONLY=first,flight runs some parts)
// Needs rig/up.sh and rig/shell.sh (the sign-in shell) and the built wall pages. Staff: phone-v3-check.mjs.
// The account, its row and the support-address setting are this check's own; what it changes it puts back.
import { chromium } from "playwright";
import { settled, until } from "../lib/settle.mjs";
import {
  APP, OUT, COMBOS, makeOk, phoneContext, openApp, tap, gone, count, firePoll, auditLayer, viewportMeta, metaIsFine,
  feedControl, steady, denseFeed, editFlight, textOf, parts, servicesStandIn } from "./phone-v3-lib.mjs";

const SB = process.env.NEXT_PUBLIC_SUPABASE_URL, ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SVC = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(SB))) { console.error("Refused: the rig's local Supabase only."); process.exit(2); }
const B = process.env.RIG_SIGNIN_BASE || "http://127.0.0.1:3989";
const EMAIL = "rig-phone-v3@rig.invalid", PERSON = "Rig Phone Person", COMPANY = "Rig Phone Charter Co", PASSWORD = "rig-access-check-only";
const HELP = "rig-phone-help@rig.invalid";                      // an invented support address, set and taken off again below
const OPR = "cwy-cwy", GRANTED = ["LY-TST", "LY-TSU"];          // the grants: two aircraft of the rig's operator, not the other two
const ALL_ON = ["flight_board", "weather", "notams", "radar"];
const H = { apikey: SVC, authorization: `Bearer ${SVC}`, "content-type": "application/json" };
const svc = (path, init = {}) => fetch(`${SB}${path}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const near = (b) => steady(b, T0);
const { ok, state } = makeOk();
const part = parts(ok);
const shot = (page, name) => page.screenshot({ path: `${OUT}/phone-v3-client-${name}.png` }).catch(() => {});
const closeFlight = async (page) => { await tap(page, '[data-flight-sheet] button[aria-label="Close flight"]'); return gone(page, "[data-open-flight]"); };
const closeSheet = async (page, name) => { await tap(page, `[data-sheet="${name}"] [role=dialog] button[aria-label="Close"]`); return gone(page, `[data-sheet="${name}"]`); };
const backTo = async (page, from) => { await tap(page, `[data-page="${from}"] [data-back]`); return gone(page, `[data-page="${from}"]`); };
const view = (page) => page.locator("[data-phone-app]").first().getAttribute("data-current-view").catch(() => null);
const prefsOf = (page) => page.evaluate(() => fetch("/api/client/prefs", { cache: "no-store" }).then((r) => r.json()).then((d) => d.prefs || null).catch(() => null));
// the Flights list opens on Day (v4); the rig's flights cross midnight, so this account's span is Week (put back at the end)
const setSpan = (listSpan) => fetch(`${B}/digital-wall/api/phone/prefs`, { method: "PUT", headers: { "content-type": "application/json", cookie: `${cookie.name}=${cookie.value}` }, body: JSON.stringify({ prefs: { listSpan } }) }).then((r) => r.json()).catch(() => null);
const pathOf = (page) => { const u = new URL(page.url()); return `${u.pathname}${u.search}${u.hash}`; };

// ── the account: an approved client who may see two aircraft, with names of passengers
let r = await svc("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASSWORD, email_confirm: true, user_metadata: { full_name: PERSON }, app_metadata: { role: "client", is_approved: true, client_status: "approved" } }) });
let u = await r.json(); if (!r.ok) { const list = await (await svc("/auth/v1/admin/users?page=1&per_page=200")).json(); u = (list.users ?? []).find((x) => x.email === EMAIL); }
if (!u?.id) { console.error("The rig's sign-in service did not make the account."); process.exit(1); }
const uid = u.id;
const resetAccount = () => svc(`/auth/v1/admin/users/${uid}`, { method: "PUT", body: JSON.stringify({ password: PASSWORD, user_metadata: { full_name: PERSON, client_prefs: null }, app_metadata: { role: "client", is_approved: true, client_status: "approved" } }) });
await resetAccount();
// the account's saved view (start page, filter) emptied; the password is left alone, since changing it ends every session
const clearPrefs = () => svc(`/auth/v1/admin/users/${uid}`, { method: "PUT", body: JSON.stringify({ user_metadata: { full_name: PERSON, client_prefs: null } }) });
const scope = GRANTED.map((value) => ({ kind: "registration", value }));
const rowOf = (extra = {}) => ({ user_id: uid, email: EMAIL, person_name: PERSON, company: COMPANY, kind: "operator", note: "", status: "approved", scope, switches: ALL_ON, passenger_level: "names", consent: true, decided_at: new Date().toISOString(), decision_note: "", ...extra });
const existing = await (await svc(`/rest/v1/clients?user_id=eq.${uid}&select=id`)).json();
if (existing[0]) await svc(`/rest/v1/clients?id=eq.${existing[0].id}`, { method: "PATCH", body: JSON.stringify(rowOf()) });
else await svc("/rest/v1/clients", { method: "POST", body: JSON.stringify(rowOf()) });
const setRow = async (patch) => { await svc(`/rest/v1/clients?user_id=eq.${uid}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) }); await sleep(11_000); };   // the wall keeps a client's grants for ten seconds
// the support address is a setting other checks set too: remember it, and put it back at the end
const helpWas = (await (await svc("/rest/v1/app_settings?key=eq.clients.support_email&select=value")).json().catch(() => []))?.[0]?.value ?? null;
const setHelp = (email) => svc("/rest/v1/app_settings?on_conflict=key", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ key: "clients.support_email", value: { email }, updated_by_email: "rig/phone-v3-client-check" }) });
await setHelp("");
await sleep(11_000);

const session = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
ok(Boolean(session?.access_token), "the invented client account signs in on the rig");
if (!session?.access_token) { console.log("\n1 FAILED"); process.exit(1); }
const cookie = { name: `sb-${new URL(SB).hostname.split(".")[0]}-auth-token`, value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64")}`, url: B };

{ const j = await setSpan("week"); ok(j?.prefs?.listSpan === "week", "a client's own phone setting is saved on their account", JSON.stringify(j)); }
const browser = await chromium.launch();
const asked = [];                                               // every request of every client session, for the last part
/** A phone signed in as the client, the feed under the suite's hand, and the app open. */
async function start({ theme = "light", width = 390, path = APP, feed = near, before = null, wait } = {}) {
  const ctx = await phoneContext(browser, { theme, width });
  await ctx.addCookies([cookie]);
  ctx.on("request", (q) => asked.push(q.url()));
  const fc = await feedControl(ctx);
  fc.change = feed;
  if (before) await before(ctx, fc);
  const { page, errors } = await openApp(ctx, B, path, wait === undefined ? {} : { wait });
  return { ctx, fc, page, errors };
}
const api = (page, path) => page.evaluate((p) => fetch(p, { cache: "no-store" }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) })).catch(() => ({ status: 0, body: null })), path);

// what the wall itself gives this client (asked with the client's own session)
let OUTSIDE = null, AIR = null, PLAIN = null, OTHER = null;
const feed0 = await fetch(`${B}/digital-wall/api/timeline/flights`, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((x) => x.json()).catch(() => null);
const mine = (feed0?.aircraft || []).flatMap((a) => (a.flights || []).map((f) => ({ ...f, reg: a.registration, id: `${a.oprId}:${f.flightNid}` }))).filter((f) => !f.isCnl);
// the Flights list's own read: the day's whole range, outside the wall's window (2026-12-26). Still only this client's
// granted aircraft.
const dayIso = (off) => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + off)).toISOString(); };
const feedList = await fetch(`${B}/digital-wall/api/timeline/flights?allOperators=true&refresh=false&list=true&from=${dayIso(-1)}&to=${dayIso(62)}`, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((x) => x.json()).catch(() => null);
const mineList = (feedList?.aircraft || []).flatMap((a) => (a.flights || []).map((f) => ({ ...f, reg: a.registration, id: `${a.oprId}:${f.flightNid}` })));
const regs0 = [...new Set((feed0?.aircraft || []).map((a) => a.registration))].sort();

// ════════════════════════════════════════════════════════════════════════════ first run, and where the account starts
await part("first", async () => {
  const s = await start({});
  const { page } = s;
  ok(new URL(page.url()).pathname.replace(/\/$/, "") === "/digital-wall/phone" && await page.locator("[data-phone-app]").getAttribute("data-role") === "client", "a signed-in client at /digital-wall/phone/ gets the phone app, as a client", `${pathOf(page)} · role ${await page.locator("[data-phone-app]").getAttribute("data-role").catch(() => null)}`);
  ok(metaIsFine(await viewportMeta(page)), "the page does not zoom by itself and does not block zoom", await viewportMeta(page));
  ok(await count(page, "[data-onboarding]") === 1 && await count(page, "[data-onboarding-choice]") === 2, "first visit: the account has no start page yet, so the phone asks (Timeline or Flights)", await textOf(page, "[data-onboarding]"));
  await auditLayer(ok, page, "onboarding 390 light", "[data-onboarding]", { theme: "light", shot: "phone-v3-client-onboarding-390-light" });
  { const steps = (await textOf(page, "[data-onboarding]")).match(/STEP\s+\d+\s+OF\s+\d+/gi) || [];
    ok(await count(page, "[data-onboarding] [data-back]") === 0 && steps.length === 1 && /^STEP 3 OF 3$/i.test(steps[0]), "first run: the set-up page offers no Back (behind it is only the spent set-password link, or nothing) and reads STEP 3 OF 3 once", `${await count(page, "[data-onboarding] [data-back]")} Back · ${steps.join(" · ") || "no step label"}`); }
  // a save the server refuses: words, and the app does not go on as if it had been saved
  await s.ctx.route(/\/api\/client\/prefs/, (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "rig: refused" }) }) : route.fallback()));
  await tap(page, '[data-onboarding-choice="flights"]'); await tap(page, '[data-onboarding-open="flights"]');
  await page.waitForFunction(() => (document.querySelector("[data-onboarding-note]")?.textContent || "").trim().length > 3, null, { timeout: 8000 }).catch(() => {});
  ok(await count(page, "[data-onboarding]") === 1 && (await textOf(page, "[data-onboarding-note]")).length > 3 && !/rig: refused/.test(await textOf(page, "[data-onboarding]")), "a start page the server did not save: plain words say so and the question stays", await textOf(page, "[data-onboarding-note]"));
  await s.ctx.unroute(/\/api\/client\/prefs/);
  await tap(page, '[data-onboarding-open="flights"]'); await gone(page, "[data-onboarding]");
  ok(await count(page, "[data-onboarding]") === 0 && await view(page) === "flights" && await count(page, "[data-flight-row]") >= 1, "choosing Flights opens the flights list", `view ${await view(page)}`);
  ok((await prefsOf(page))?.start === "flights", "the choice is saved on the account", JSON.stringify(await prefsOf(page)));
  // the grants, as the wall cuts them (and the browser gets the same answer)
  const feed = (await api(page, "/digital-wall/api/timeline/flights"))?.body;
  const regs = [...new Set((feed?.aircraft || []).map((a) => a.registration))].sort();
  ok(mine.length >= 2 && regs0.length >= 1 && regs0.every((x) => GRANTED.includes(x)) && regs.join() === regs0.join(), "the wall gives this client only the aircraft granted to them", `${regs.join(", ")} · ${mine.length} flights`);
  await s.ctx.close();

  // another phone, the same account: no question, and it starts where the account says
  const again = await start({});
  ok(await count(again.page, "[data-onboarding]") === 0 && await view(again.page) === "flights", "another phone on the same account starts on Flights without being asked: the start page belongs to the account", `view ${await view(again.page)}`);
  await again.ctx.close();
});
if (mine.length < 2) { ok(false, "the client has flights to look at (rig/up.sh, and the wall's grants)", `${mine.length}`); await browser.close(); console.log(`\n${state.n} checks · ${state.failures} FAILED`); process.exit(1); }
AIR = mine.find((f) => f.movementState === "airborne") || mine[0];
PLAIN = mine.find((f) => f !== AIR && !["airborne", "arrived"].includes(f.movementState)) || mine[1];
OTHER = mine.find((f) => f !== AIR && f !== PLAIN) || mine[1];
// a flight of the same operator on an aircraft NOT granted (asked from the rig's staff side, where sign-in is off)
{
  const staffFeed = await fetch(`${process.env.RIG_SHELL_URL || "http://127.0.0.1:3999"}/digital-wall/api/timeline/flights?allOperators=true&refresh=false`).then((x) => x.json()).catch(() => null);
  const out = (staffFeed?.aircraft || []).filter((a) => !GRANTED.includes(a.registration)).flatMap((a) => (a.flights || []).map((f) => ({ ...f, reg: a.registration, id: `${a.oprId}:${f.flightNid}` })));
  OUTSIDE = out[0] || null;
  ok(Boolean(OUTSIDE), "the rig has a flight outside this client's grants to try", OUTSIDE ? `${OUTSIDE.reg}` : "none");
}

// ════════════════════════════════════════════════════════════════════════════ the grants, the addresses, the rail
await part("scope", async () => {
  const s = await start({ path: `${APP}?view=timeline` });
  const { page } = s;
  await tap(page, '[data-rail-btn="timeline"]', "[data-pill]");
  await tap(page, '[data-bottom-bar] [data-seg="DAY"]', '[data-range="DAY"]');
  const pills = await page.evaluate(() => [...document.querySelectorAll("[data-pill]")].map((p) => p.getAttribute("data-pill")));
  ok(pills.length === mine.length && mine.every((f) => pills.includes(f.flightNo)) && !(OUTSIDE && pills.includes(OUTSIDE.flightNo)), "the timeline shows the granted flights and no other", `${pills.join(" ")}${OUTSIDE ? ` · not ${OUTSIDE.flightNo}` : ""}`);
  const rail = await page.evaluate(() => [...document.querySelectorAll("[data-rail-btn]")].map((b) => b.getAttribute("data-rail-btn")));
  ok(rail.join(",") === "timeline,flights,settings", "the rail of a client without the Airport search switch: Timeline, Flights, Settings (Account is inside it); no Airport info, no Wall menu", rail.join(","));
  ok(await count(page, "[data-checks-grid]") + await count(page, "[data-menu-row]") + await count(page, "[data-more-item]") === 0, "no staff control is drawn on the first screen");
  await shot(page, "timeline-390-light");
  await tap(page, '[data-rail-btn="flights"]', "[data-flight-row]");
  const rows = await page.evaluate(() => [...document.querySelectorAll("[data-flight-row]")].map((x) => x.getAttribute("data-flight-row")));
  ok(rows.length >= 1 && rows.every((id) => mineList.some((f) => f.id === id)) && mineList.length >= mine.length && mineList.every((f) => GRANTED.includes(f.reg)), "the flights list has the granted flights and no other (its own longer read)", `${rows.length} rows`);
  await shot(page, "list-390-light");
  await s.ctx.close();

  // the addresses
  const ctx = (await start({ wait: "[data-flight-row], [data-pill]" })).ctx;
  const visit = async (path, wait) => { const o = await openApp(ctx, B, path, wait ? { wait } : {}); return o.page; };
  let p = await visit(`${APP}?view=flights`);
  ok(await view(p) === "flights" && await count(p, "[data-flight-row]") >= 1, "?view=flights opens the flights list for a client", `view ${await view(p)}`);
  await p.close();
  p = await visit(`${APP}?view=timeline`);
  ok(await view(p) === "timeline" && await count(p, "[data-pill]") >= 1, "?view=timeline opens the timeline, whatever the account's start page", `view ${await view(p)}`);
  await p.close();
  p = await visit(`${APP}#account`, '[data-page="settings"][data-settings-at="account"]');
  ok(await count(p, '[data-page="settings"] [data-account="client"]') === 1, "#account opens Settings at its Account part for a client");
  ok(await backTo(p, "settings") && await count(p, "[data-page]") === 0 && await count(p, "[data-flight-row], [data-pill]") >= 1, "Back from it leads to the first screen");
  await p.close();
  for (const name of ["more", "notam", "limits", "important", "operators", "aircraft", "caa", "reports", "wall-settings", "service-status"]) {
    p = await visit(`${APP}#${name}`);
    const fine = await count(p, "[data-page]") === 0 && await count(p, "[data-staff-console]") === 0 && await count(p, "[data-flight-row], [data-pill]") >= 1 && new URL(p.url()).hash === "";
    ok(fine, `the staff page name #${name} is ignored for a client: the first screen, and the name is taken off the address`, `${await count(p, "[data-page]")} page(s) · ${pathOf(p)}`);
    await p.close();
  }

  // a flight outside the grants reads exactly like a flight that never was
  const words = async (id) => { const q = await visit(`${APP}?flight=${encodeURIComponent(id)}`, "[data-flight-gone], [data-open-flight]"); await q.waitForSelector("[data-flight-gone]", { timeout: 15000 }).catch(() => {}); const t = (await textOf(q, "[data-flight-gone]")).replace(/\d\d:\d\dZ?/g, "hh:mm"); const n = await count(q, "[data-flight-sheet] [data-flight-callsign]"); await shot(q, `flight-gone-${id.replace(/\W+/g, "-")}`); await q.close(); return { t, n }; };
  if (OUTSIDE) {
    const out = await words(OUTSIDE.id), never = await words(`${OPR}:999999`);
    ok(out.t.length > 10 && /no longer on the schedule/.test(out.t) && out.t === never.t, "a link to a flight outside the grants says the same as a link to a flight that never was", `outside: ${out.t} · never: ${never.t}`);
    ok(!out.t.includes(OUTSIDE.flightNo) && !out.t.includes(OUTSIDE.reg) && out.n === 0, "and it names neither the flight nor its aircraft");
    const info = await api((await start({})).page, `/digital-wall/api/flight-info?flightNid=${OUTSIDE.flightNid}&oprId=${OPR}`);
    ok(info.status === 404 || info.status === 403, "the wall refuses that flight's details to this client", `status ${info.status}`);
  }
  p = await visit(`${APP}?flight=${encodeURIComponent(PLAIN.id)}`, "[data-open-flight]");
  const old = await p.evaluate(() => fetch("/m/wall", { cache: "no-store" }).then((x) => ({ status: x.status, at: new URL(x.url).pathname })).catch(() => ({ status: 0, at: "" })));
  ok(old.status === 404, "the portal's old phone address /m/wall stays closed to a client, as every portal page is (404)", `${old.status} ${old.at}`);
  const lim = await fetch(`${B}/digital-wall/api/timeline/limitations`, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) })).catch(() => ({ status: 0, body: null }));
  ok(lim.status === 404 && !Array.isArray(lim.body?.limitations), "the ops notes are not granted to this client: the wall answers the app's ask for limitations with 404", `status ${lim.status}`);
  ok(await count(p, `[data-open-flight="${PLAIN.id}"]`) === 1 && (await textOf(p, "[data-flight-callsign]")).includes(PLAIN.flightNo), "a link to a granted flight opens it", await textOf(p, "[data-flight-callsign]"));
  await p.close();
  await ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ the flight a client sees
const NAMES = ["Invented Passenger One", "Invented Passenger With A Very Long Family Name Of Many Letters Two", "I. Three"];
const paxStandIn = (ctx) => ctx.route(/\/digital-wall\/api\/flight-passengers/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, count: NAMES.length, passengers: NAMES.map((name, i) => ({ id: `rig-${i}`, name })), readAt: new Date().toISOString() }) }));
const STAFF_ONLY = ["[data-checks-grid]", "[data-open-services]", "[data-open-limits]", "[data-flight-foot]", "[data-mark-checked]", "[data-staff-failed]", "[data-open-checks]", "[data-passenger-viewer]"];

await part("flight", async () => {
  const s = await start({ path: `${APP}?view=timeline` });
  const { page } = s;
  await tap(page, '[data-bottom-bar] [data-seg="DAY"]', '[data-range="DAY"]');
  await tap(page, `[data-pill="${AIR.flightNo}"]`, "[data-open-flight]");
  await settled(page, { timeout: 8000 });
  ok(await count(page, `[data-open-flight="${AIR.id}"]`) === 1 && (await textOf(page, "[data-flight-callsign]")).includes(AIR.flightNo), "one tap on a pill opens the flight", await textOf(page, "[data-flight-callsign]"));
  const there = []; for (const sel of STAFF_ONLY) if (await count(page, sel)) there.push(sel);
  ok(there.length === 0, "the flight has no checks grid, no Service status, no Limitations button, no Mark checked, no staff passenger viewer", there.join(" "));
  ok(!/checklist|mark checked|service status|ops agent|leon/i.test(await textOf(page, "[data-open-flight]")), "and none of their words, nor the scheduling system's name");
  ok(await count(page, 'button[data-airport][data-side="dep"]') === 1 && await count(page, 'button[data-airport][data-side="arr"]') === 1 && await count(page, "a[data-fr24]") === 1 && await count(page, "[data-open-map]") === 0 && await count(page, "[data-open-pax]") === 1 && await count(page, "[data-open-services]") === 0, "with the switches on: both airports open, Flightradar24 and Passengers are there; no Services row without its switch");
  await shot(page, "flight-390-light");

  // an airport: weather and NOTAMs, to read only
  await tap(page, 'button[data-airport][data-side="dep"]', '[data-sheet="airport"] [role=dialog]');
  await page.waitForSelector("[data-airport-sheet] [data-weather], [data-airport-sheet] [data-weather-none], [data-airport-sheet] [data-notam]", { timeout: 10000 }).catch(() => {});
  ok(await count(page, "[data-airport-sheet] [data-metar]") === 1 && await count(page, "[data-airport-sheet] [data-taf]") === 1 && await count(page, "[data-airport-sheet] [data-notams]") === 1, "one tap on an airport opens its sheet: METAR, TAF and the NOTAMs in force");
  ok(await count(page, "[data-aip-open], [data-aip-none]") === 0 && !/\bAIP\b/.test(await textOf(page, "[data-airport-sheet]")), "a client's Airport sheet has no AIP button and no word of one");
  ok(await count(page, "[data-airport-sheet] [data-notam]") >= 1 && await count(page, "[data-airport-sheet] [data-new]") === 0 && await count(page, "[data-airport-sheet] [data-ack], [data-airport-sheet] [data-mark-airport]") === 0, "the NOTAMs of the airport are listed, with nothing to mark or acknowledge", `${await count(page, "[data-airport-sheet] [data-notam]")} NOTAMs at ${AIR.adep?.icao}`);
  await shot(page, "sheet-airport-notams-390-light");
  await closeSheet(page, "airport");

  // Flightradar24 instead of the map (v4)
  ok(await page.locator("a[data-fr24]").getAttribute("href") === `https://www.flightradar24.com/${AIR.reg.replace(/-/g, "")}`, "Flightradar24 opens the aircraft by its registration", await page.locator("a[data-fr24]").getAttribute("href").catch(() => "none"));

  // passengers: what the wall answers for this client, names at most
  await tap(page, "[data-open-pax]", '[data-sheet="passengers"] [role=dialog]');
  await page.waitForSelector("[data-pax-row], [data-pax-none], [data-pax-failed]", { timeout: 12000 }).catch(() => {});
  const real = await textOf(page, '[data-sheet="passengers"]');
  ok(await count(page, '[data-sheet="passengers"]') === 1 && /shares names only/.test(real) && (await count(page, "[data-pax-row]") >= 1 || await count(page, "[data-pax-none]") === 1), "the Passengers button opens the client's sheet: names only, or ‘none entered yet’", real.slice(0, 140));
  ok(!/passport|nationality|date of birth|expires|document no/i.test(real.replace("Documents stay with the ops team.", "")) && await count(page, '[data-sheet="passengers"] button:not([aria-label="Close"])') === 0, "no document, and nothing to tap that could show one");
  await closeSheet(page, "passengers");
  ok(await closeFlight(page) && await count(page, "[data-pill]") >= mine.length, "closing the flight returns to the timeline");
  await s.ctx.close();

  // with names to show (a stand-in answers with invented ones)
  const n = await start({ path: `${APP}?flight=${encodeURIComponent(PLAIN.id)}`, before: paxStandIn, wait: "[data-open-flight]" });
  await tap(n.page, "[data-open-pax]", "[data-pax-row]");
  ok(await count(n.page, "[data-pax-row]") === NAMES.length && (await textOf(n.page, '[data-sheet="passengers"]')).includes(NAMES[0]), "names the wall gives are listed, one row each", `${await count(n.page, "[data-pax-row]")} rows`);
  await auditLayer(ok, n.page, "sheet passengers 390 light", '[data-sheet="passengers"]', { theme: "light", shot: "phone-v3-client-sheet-passengers-390-light" });
  await n.ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ with every switch off
await part("switches", async () => {
  await setRow({ switches: ["flight_board"], passenger_level: "off" });
  try {
    const s = await start({ path: `${APP}?flight=${encodeURIComponent(PLAIN.id)}`, wait: "[data-open-flight]" });
    const { page } = s;
    await settled(page, { timeout: 8000 });
    ok(await count(page, `[data-open-flight="${PLAIN.id}"]`) === 1, "with only the flight board granted, the flight still opens");
    ok(await count(page, "[data-open-pax]") === 0, "passengers switched off: no Passengers button");
    ok(await count(page, "button[data-airport]") === 0 && await count(page, "[data-wx-cat]") === 0, "weather and NOTAMs switched off: the airports are words, not buttons, with no weather mark", `${await count(page, "button[data-airport]")} buttons`);
    ok(await count(page, "[data-open-map], [data-fr24]") === 0, "the flight radar switched off: no Flightradar24 link");
    const pax = await api(page, `/digital-wall/api/flight-passengers?flightNid=${PLAIN.flightNid}&oprId=${OPR}`);
    ok(pax.status !== 200 && !Array.isArray(pax.body?.passengers), "and the wall itself refuses the passengers of that flight", `status ${pax.status}`);
    await shot(page, "flight-bare-390-light");
    await closeFlight(page);
    await tap(page, '[data-rail-btn="settings"]', '[data-page="settings"] [data-account]');
    ok(await count(page, '[data-account-passengers="off"]') === 1, "the Account page says passengers are not shared", await textOf(page, "[data-account-passengers]"));
    await s.ctx.close();
  } finally { await setRow({ switches: ALL_ON, passenger_level: "names" }); }
});

// ════════════════════════════════════════════════════════════════════════════ the filter and the start page, on the account
await part("account-prefs", async () => {
  const s = await start({ path: `${APP}?view=timeline` });
  const { page } = s;
  await tap(page, '[data-bottom-bar] [data-seg="DAY"]', '[data-range="DAY"]');
  const HIDE = OTHER.reg !== AIR.reg ? OTHER.reg : GRANTED.find((g) => g !== AIR.reg);
  await tap(page, "[data-filter-btn]", '[data-sheet="filter"]');
  const listed = await page.evaluate(() => [...document.querySelectorAll("[data-filter-aircraft]")].map((x) => x.getAttribute("data-filter-aircraft")));
  ok(listed.length === GRANTED.length && listed.every((x) => GRANTED.includes(x)) && await count(page, "[data-filter-operator]") === 1, "the filter lists the client's operator and aircraft, and no other", listed.join(", "));
  await shot(page, "sheet-filter-390-light");
  await tap(page, `[data-filter-aircraft="${HIDE}"] [role=switch]`);
  await until(async () => ((await prefsOf(page))?.hidden?.registrations || []).includes(HIDE), { timeout: 8000 }).catch(() => {});
  ok(((await prefsOf(page))?.hidden?.registrations || []).includes(HIDE) && await page.locator(`[data-filter-aircraft="${HIDE}"] [role=switch]`).getAttribute("aria-checked") === "false", "switching an aircraft off saves it on the account", JSON.stringify((await prefsOf(page))?.hidden));
  await closeSheet(page, "filter");
  const left = mine.filter((f) => f.reg !== HIDE).length;
  ok(await count(page, "[data-pill]") === left && await count(page, "[data-filter-banner]") === 1, "its flights leave the timeline, and a line says one aircraft is hidden", `${await count(page, "[data-pill]")} pills · ${await textOf(page, "[data-filter-banner]")}`);
  await s.ctx.close();

  const again = await start({ path: `${APP}?view=timeline` });
  await tap(again.page, '[data-bottom-bar] [data-seg="DAY"]', '[data-range="DAY"]');
  ok(await count(again.page, "[data-pill]") === left && await count(again.page, "[data-filter-banner]") === 1, "another phone on the account has the same aircraft hidden: the filter belongs to the account", `${await count(again.page, "[data-pill]")} pills`);
  // a save the server refuses: the switch goes back and words say so
  await again.ctx.route(/\/api\/client\/prefs/, (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "rig: refused" }) }) : route.fallback()));
  await tap(again.page, "[data-filter-btn]", '[data-sheet="filter"]');
  await tap(again.page, `[data-filter-aircraft="${HIDE}"] [role=switch]`);
  await again.page.waitForSelector("[data-filter-failed]", { timeout: 8000 }).catch(() => {});
  ok(await count(again.page, "[data-filter-failed]") >= 1 && /back as it was/.test(await textOf(again.page, "[data-filter-failed]")) && await again.page.locator(`[data-filter-aircraft="${HIDE}"] [role=switch]`).getAttribute("aria-checked") === "false", "a filter change the server did not save: words say so and the switch is back as it was", await textOf(again.page, "[data-filter-failed]"));
  await again.ctx.unroute(/\/api\/client\/prefs/);
  // the whole operator off, then everything back
  await tap(again.page, '[data-filter-switch="operator"]');
  await until(async () => ((await prefsOf(again.page))?.hidden?.operators || []).includes(OPR), { timeout: 8000 }).catch(() => {});
  ok(((await prefsOf(again.page))?.hidden?.operators || []).includes(OPR), "switching the operator off saves that on the account too", JSON.stringify((await prefsOf(again.page))?.hidden));
  await closeSheet(again.page, "filter");
  ok(await count(again.page, "[data-pill]") === 0 && await count(again.page, '[data-empty="filtered"]') === 1, "with everything hidden the timeline says so, with a way back", await textOf(again.page, "[data-empty]"));
  await shot(again.page, "filtered-empty-390-light");
  await tap(again.page, '[data-empty="filtered"] button');
  await until(async () => { const h = (await prefsOf(again.page))?.hidden; return !(h?.operators || []).length && !(h?.registrations || []).length; }, { timeout: 8000 }).catch(() => {});
  const h = (await prefsOf(again.page))?.hidden;
  ok(await count(again.page, "[data-pill]") === mine.length && !(h?.operators || []).length && !(h?.registrations || []).length, "‘Show all aircraft’ brings every flight back and clears the account's filter", JSON.stringify(h));

  // Settings: the start page is the account's; the desk display has its own page
  await tap(again.page, '[data-rail-btn="settings"]', '[data-page="settings"]');
  ok(await count(again.page, '[data-settings-row="desktop-display"]') === 1 && /\/client\/settings$/.test(await again.page.locator('[data-settings-row="desktop-display"]').getAttribute("href") || ""), "Settings links to the desk timeline's display settings", await again.page.locator('[data-settings-row="desktop-display"]').getAttribute("href").catch(() => "none"));
  ok(await count(again.page, '[data-settings-control="notify-services"]') === 0 && await count(again.page, '[data-settings-control="notify-delays"]') === 1, "the notification switches of a client have no ‘Service confirmations’");
  await tap(again.page, '[data-settings-control="start"] [data-seg="timeline"]');
  await until(async () => (await prefsOf(again.page))?.start === "timeline", { timeout: 8000 }).catch(() => {});
  ok((await prefsOf(again.page))?.start === "timeline" && await again.page.locator('[data-settings-control="start"] [data-seg="timeline"]').getAttribute("aria-checked") === "true", "the start page chosen in Settings is saved on the account", JSON.stringify(await prefsOf(again.page)));
  await tap(again.page, '[data-settings-control="theme"] [data-seg="dark"]');
  ok(await again.page.locator("[data-phone-app]").getAttribute("data-cw3") === "dark", "the theme changes at once");
  await tap(again.page, '[data-settings-control="theme"] [data-seg="light"]');
  await tap(again.page, '[data-settings-row="clocks"]', '[data-page="clocks"]');
  ok(await count(again.page, '[data-page="clocks"]') === 1 && await backTo(again.page, "clocks"), "World clocks opens from Settings and Back returns");
  await again.ctx.close();
  const third = await start({});
  ok(await view(third.page) === "timeline" && await count(third.page, "[data-pill]") >= 1, "the next visit starts on the timeline");
  await third.ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ notifications, the Account page, the support address
await part("account", async () => {
  const s = await start({ path: `${APP}?view=timeline` });
  const { page, fc } = s;
  await tap(page, "[data-bell]", '[data-sheet="notifications"]');
  ok(await count(page, "[data-notif-empty]") === 1, "the bell opens the notifications; with no news it says so", await textOf(page, "[data-notif-empty]"));
  await closeSheet(page, "notifications");
  // one flight departs, one is cancelled: a client hears of the departure only
  fc.change = (b) => editFlight(editFlight(near(b), PLAIN.flightNid, (x) => ({ ...x, movementState: "airborne", isAirborne: true })), OTHER.flightNid, (x) => ({ ...x, isCnl: true, status: "CANCELLED" }));
  await until(async () => { await firePoll(page); return (await count(page, "[data-bell] [data-badge]")) === 1; }, { timeout: 20000, every: 1500 }).catch(() => {});
  await tap(page, "[data-bell]", '[data-sheet="notifications"]');
  ok(await count(page, '[data-notif="DEP"]') === 1 && await count(page, '[data-notif="CNX"]') === 0 && await count(page, '[data-notif="NTM"]') === 0, "a departure is announced; a cancellation and NOTAM rounds are not (staff matters)", `${await count(page, "[data-notif]")} item(s): ${await textOf(page, "[data-notif]")}`);
  await shot(page, "notifications-390-light");
  await page.locator('[data-notif="DEP"]').first().click(); await page.waitForSelector("[data-open-flight]", { timeout: 8000 }).catch(() => {});
  ok(await count(page, `[data-open-flight="${PLAIN.id}"]`) === 1 && await count(page, '[data-sheet="notifications"]') === 0, "one tap on it closes the sheet and opens that flight");
  await closeFlight(page);
  fc.change = near;

  // the Account page (no support address set)
  await tap(page, '[data-rail-btn="settings"]', '[data-page="settings"] [data-account]');
  const acc = '[data-page="settings"]';
  ok((await textOf(page, "[data-account-you]")).includes(EMAIL) && (await textOf(page, "[data-account-company]")).includes(COMPANY) && /Client · view only/.test(await textOf(page, "[data-account-access]")), "Account says who is signed in, the company, and ‘Client · view only’", `${await textOf(page, "[data-account-you]")} · ${await textOf(page, "[data-account-access]")}`);
  ok(await count(page, "[data-account-grant]") === 1 && (await textOf(page, "[data-account-grant]")).includes(GRANTED[0]) && (await textOf(page, "[data-account-grant]")).includes(GRANTED[1]), "it lists what the client can see: the operator and the granted aircraft", await textOf(page, "[data-account-grant]"));
  ok(await count(page, '[data-account-passengers="on"]') === 1 && await count(page, "[data-signout]") === 1 && await count(page, "[data-account-profile]") === 0, "passengers ‘on’, a Sign out button, and no staff profile link", await textOf(page, "[data-account-passengers]"));
  ok(await count(page, `${acc} a[href^="mailto:"]`) === 0 && !/@/.test((await textOf(page, acc)).replace(EMAIL, "")) && (await textOf(page, acc)).includes("Granted by Clearway ops."), "no support address set: no address is shown and no ‘write to’ link; the footer has the company's name only", (await textOf(page, acc)).slice(-90));
  await shot(page, "page-account-390-light");
  await tap(page, "[data-account-password]", '[data-sheet] [data-password-form]');
  ok(await count(page, "[data-password-form]") === 1 && await count(page, "[data-change-password]") === 1 && await count(page, '[data-password-form] input[type="password"]') >= 2, "Change password opens its sheet with the fields");
  await auditLayer(ok, page, "sheet password 390 light", "[data-sheet]:has([data-password-form])", { theme: "light", shot: "phone-v3-client-sheet-password-390-light" });
  await page.keyboard.press("Escape"); await gone(page, "[data-password-form]");
  ok(await count(page, "[data-password-form]") === 0, "Escape closes it, nothing changed");
  await s.ctx.close();

  // with a support address
  await setHelp(HELP);
  try {
    await sleep(1500);
    const w = await start({ path: `${APP}#account`, wait: '[data-page="settings"][data-settings-at="account"]' });
    await until(async () => { const me = await api(w.page, "/api/client/me"); return me.body?.supportEmail === HELP; }, { timeout: 30000, every: 2000 }).catch(() => {});
    await w.page.reload({ waitUntil: "load" }); await w.page.waitForSelector(`${acc} a[href^="mailto:"]`, { timeout: 15000 }).catch(() => {}); await settled(w.page);
    ok(await w.page.locator(`${acc} a[href^="mailto:"]`).getAttribute("href").catch(() => "") === `mailto:${HELP}`, "with a support address set, Account says where to write, as a link", await w.page.locator(`${acc} a[href^="mailto:"]`).getAttribute("href").catch(() => "none"));
    const whole = await textOf(w.page, acc);
    ok(whole.split(HELP).length >= 3, "and the footer line has the address after the company's name", whole.slice(-110));
    await auditLayer(ok, w.page, "page account with address 390 light", acc, { theme: "light", shot: "phone-v3-client-page-account-address-390-light" });
    await w.ctx.close();
  } finally { await setHelp(""); }
});

// ════════════════════════════════════════════════════════════════════════════ a broken part
await part("boundary", async () => {
  const s = await start({ path: `${APP}#account`, wait: '[data-page="settings"][data-settings-at="account"]' });
  const { page } = s;
  await page.evaluate(() => { window.__CW_THROW__ = "phone/page/settings"; window.dispatchEvent(new Event("cw-throw-probe")); });
  await page.waitForSelector('[data-page="settings"] [data-part-failed]', { timeout: 8000 }).catch(() => {});
  ok(await count(page, '[data-page="settings"] [data-part-failed]') === 1 && /This part failed\./.test(await textOf(page, "[data-part-failed]")) && await page.locator('[data-page="settings"] [data-back]').isVisible(), "a page whose body breaks says ‘This part failed.’ with Reload; its bar and Back stay", await textOf(page, "[data-part-failed]"));
  await shot(page, "part-failed-page-390-light");
  await page.evaluate(() => { window.__CW_THROW__ = ""; });
  await tap(page, '[data-page="settings"] [data-part-reload]', "[data-account-you]");
  ok(await count(page, "[data-account-you]") === 1 && await count(page, "[data-part-failed]") === 0, "Reload draws it again");
  await backTo(page, "settings");
  ok(await count(page, "[data-pill], [data-flight-row]") >= 1, "and the rest of the app worked all along");
  await s.ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ every client screen, four phones
// A busy day made of the client's own flights (copies, two at once in a lane, long callsign and registration).
const busy = (b) => denseFeed(near(b), T0);

/**
 * The rail against the Flights list (2026-11-15, it used to float over the time column of the lower rows): the list
 * scrolled to its top, its middle and its end; at each, no text of a row lies under the rail, the time of every row
 * in view takes a tap itself, and at the end the last row is wholly in view. Returns the faults found, as words.
 */
const railFaults = (page) => page.evaluate(async () => {
  const sc = document.querySelector("[data-list-scroll]"); const railEl = document.querySelector("[data-rail]");
  if (!sc || !railEl) return { faults: ["no list or no rail"], max: 0, rows: 0 };
  const faults = []; let rows = 0;
  for (const where of ["top", "middle", "end"]) {
    sc.scrollTop = where === "end" ? sc.scrollHeight : where === "middle" ? Math.round((sc.scrollHeight - sc.clientHeight) / 2) : 0;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rail = railEl.getBoundingClientRect(), view = sc.getBoundingClientRect();
    const all = [...sc.querySelectorAll("[data-flight-row]")];
    for (const row of all) {
      const r = row.getBoundingClientRect(); if (r.bottom <= view.top + 33 || r.top >= view.bottom - 1) continue;   // out of view, or under the day's sticky head
      rows += 1; const id = row.getAttribute("data-flight-row");
      for (const el of row.querySelectorAll(":scope > span")) { const b = el.getBoundingClientRect(); if (b.width > 0 && b.bottom > rail.top + 1 && b.top < rail.bottom - 1 && b.left < rail.right - 1 && b.right > rail.left + 1) { faults.push(`${where}: ${id} has text under the rail`); break; } }
      const t = row.firstElementChild.getBoundingClientRect(); const y = Math.min(Math.max((t.top + t.bottom) / 2, view.top + 34), view.bottom - 2);
      if (y >= t.top && y <= t.bottom) { const hit = document.elementFromPoint(t.left + Math.min(t.width / 2, 20), y); if (!hit || !row.contains(hit)) faults.push(`${where}: a tap on ${id}'s time lands on ${hit ? (hit.closest("[data-rail]") ? "the rail" : hit.tagName) : "nothing"}`); }
    }
    if (where === "end" && all.length) { const last = all[all.length - 1].getBoundingClientRect(); if (last.bottom > view.bottom + 1) faults.push(`end: the last row is cut (${Math.round(last.bottom - view.bottom)} px below the list)`); }
  }
  sc.scrollTop = 0;
  return { faults, max: sc.scrollHeight - sc.clientHeight, rows };
});
await part("audit", async () => {
  for (const [theme, width] of COMBOS) {
    const tag = (n) => `${n} ${width} ${theme}`;
    const s = await start({ theme, width, feed: busy, before: paxStandIn, path: `${APP}?view=timeline` });
    const { page, errors } = s;
    const aud = (name, root, opts = {}) => auditLayer(ok, page, tag(name), root, { theme, shot: `phone-v3-client-${name.replace(/[^a-z0-9]+/gi, "-")}-${width}-${theme}`, ...opts });
    const sheetAud = async (name, opener, sheet = name) => {
      await tap(page, opener, `[data-sheet="${sheet}"] [role=dialog]`);
      if (await count(page, `[data-sheet="${sheet}"]`) === 0) { ok(false, `${tag(name)}: the sheet opens`); return; }
      await aud(`sheet ${name}`, `[data-sheet="${sheet}"]`);
      await closeSheet(page, sheet);
    };
    await tap(page, '[data-bottom-bar] [data-seg="12H"]', '[data-range="12H"]');
    await aud("timeline", "[data-phone-column]");
    await sheetAud("filter", "[data-filter-btn]");
    await sheetAud("notifications", "[data-bell]");
    await tap(page, '[data-rail-btn="flights"]', "[data-flight-row]");
    await aud("flights list", "[data-phone-column]");
    { const rf = await railFaults(page); ok(rf.max > 200 && rf.rows >= 8 && rf.faults.length === 0, `${tag("flights list")}: the rail never lies over a row (top, middle and end of a long list): every row's time takes its own tap, the last row is whole`, rf.faults.length ? rf.faults.slice(0, 4).join(" · ") : `${rf.rows} rows looked at, list ${rf.max} px longer than the screen`); }
    await tap(page, `[data-flight-row="${PLAIN.id}"]`, "[data-open-flight]");
    await settled(page, { timeout: 8000 });
    await aud("flight", "[data-open-flight]");
    await tap(page, 'button[data-airport][data-side="dep"]', '[data-sheet="airport"] [role=dialog]');
    await aud("sheet airport", '[data-sheet="airport"]');
    await closeSheet(page, "airport");
    await sheetAud("passengers", "[data-open-pax]");
    await closeFlight(page);
    for (const name of ["settings"]) {
      await tap(page, `[data-rail-btn="${name}"]`, `[data-page="${name}"]`);
      await aud(`page ${name}`, `[data-page="${name}"]`);
      if (name === "settings") { await tap(page, '[data-settings-row="clocks"]', '[data-page="clocks"]'); await aud("page clocks", '[data-page="clocks"]'); await backTo(page, "clocks"); }
      await backTo(page, name);
    }
    ok(errors.length === 0, `${tag("the whole walk")}: no error on the page`, errors.slice(0, 3).join(" · "));
    await s.ctx.close();
  }
  // nothing granted is flying: the words for an empty day, and the first question in the dark at 360
  const e = await start({ theme: "dark", width: 360, path: `${APP}?view=timeline`, before: (_c, fc) => { fc.mode = "empty"; } });
  await auditLayer(ok, e.page, "timeline with no flights 360 dark", "[data-phone-column]", { theme: "dark", shot: "phone-v3-client-empty-timeline-360-dark" });
  ok(await count(e.page, "[data-empty]") === 1 && !/leon/i.test(await textOf(e.page, "[data-empty]")), "an empty day says so in plain words", await textOf(e.page, "[data-empty]"));
  await e.ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ asked again when the account has no start page
await part("onboarding", async () => {
  await clearPrefs();
  const o = await start({ theme: "dark", width: 360 });
  ok(await count(o.page, "[data-onboarding]") === 1, "an account with no start page is asked again");
  await auditLayer(ok, o.page, "onboarding 360 dark", "[data-onboarding]", { theme: "dark", shot: "phone-v3-client-onboarding-360-dark" });
  await tap(o.page, '[data-onboarding-choice="timeline"]'); await tap(o.page, '[data-onboarding-open="timeline"]'); await gone(o.page, "[data-onboarding]");
  await until(async () => (await prefsOf(o.page))?.start === "timeline", { timeout: 8000 }).catch(() => {});
  ok(await count(o.page, "[data-onboarding]") === 0 && await view(o.page) === "timeline" && (await prefsOf(o.page))?.start === "timeline", "choosing Timeline opens the timeline and saves it", `view ${await view(o.page)} · ${JSON.stringify(await prefsOf(o.page))} · ${await textOf(o.page, "[data-onboarding-note]").catch(() => "")}`);
  await o.ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ ops' own notes never reach a client
// Limitations, Important notices and CAA details are ops' own (2026-11-15). Even if the account still carried the
// retired switches and the wall slipped a limitation into the flight's details, the phone draws none of it.
await part("notes", async () => {
  const slip = async (ctx) => {
    await ctx.route(/\/api\/client\/me(\?|$)/, async (route) => { try { const res = await route.fetch(); const j = await res.json(); const add = ["limitations", "important", "caa", "service_status", "notam_check_status"]; if (j && typeof j === "object") { if (Array.isArray(j.switches)) j.switches = [...j.switches, ...add]; if (j.client && Array.isArray(j.client.switches)) j.client.switches = [...j.client.switches, ...add]; } return route.fulfill({ response: res, json: j }); } catch { return route.fallback(); } });
    await ctx.route(/\/digital-wall\/api\/flight-info/, async (route) => { try { const res = await route.fetch(); const j = await res.json(); const notes = [{ id: "rig-lim", type: "LIM", title: "rig invented limitation", description: "rig: never shown to a client" }, { id: "rig-imp", type: "IMP", title: "rig invented important notice", description: "rig: never shown" }, { id: "rig-caa", type: "CAA", title: "rig invented authority", caa: { authorityName: "rig invented authority" } }]; if (j?.flight && typeof j.flight === "object") j.flight.limitations = notes; return route.fulfill({ response: res, json: j }); } catch { return route.fallback(); } });
  };
  const s = await start({ path: `${APP}?flight=${encodeURIComponent(PLAIN.id)}`, wait: "[data-open-flight]", before: slip });
  const { page } = s;
  await settled(page, { timeout: 8000 });
  ok(await count(page, `[data-open-flight="${PLAIN.id}"]`) === 1, "the flight opens (with the retired switches and a slipped limitation stood in)");
  ok(await count(page, "[data-open-notes]") === 0 && await count(page, '[data-sheet="notes"], [data-notes]') === 0, "a client's flight has no Notes button and no notes sheet");
  const words = await textOf(page, "[data-phone-app]");
  const seen = words.match(/\b(LIM|IMP|CAA)\b|limitation|important notice|authority contacts?|notes from ops|rig invented|service status|NOTAM check/gi) || [];
  ok(seen.length === 0, "no Limitations, Important or CAA words anywhere on the client's phone, nor service status or the NOTAM check", seen.slice(0, 4).join(", ") || `${words.length} characters read`);
  await closeFlight(page);
  const list = await textOf(page, "[data-phone-app]");
  ok(!/\b(LIM|IMP|CAA)\b|limitation|rig invented/i.test(list), "nor on the first screen behind it");
  await s.ctx.close();
});

// ════════════════════════════════════════════════════════════════════════════ what the client's browser asked for
await part("requests", async () => {
  const paths = [...new Set(asked.map((x) => { try { const v = new URL(x); return v.pathname; } catch { return x; } }))];
  const chunks = paths.filter((x) => /\/assets\/[^/]+\.(js|css)$/.test(x)).map((x) => x.split("/").pop());
  const STAFF_CHUNK = /^(staff|staffFlight|airports|ConsoleApp|ConsoleGate|OperatorsPage|AircraftPage|CaaPage|ReportsPage|SettingsPage|NotamCheckPage|LimitationsPage|ImportantPage|FlightsPage|WebhooksPage|DisplayApp|Board|passenger-viewer)-/;
  const badChunks = chunks.filter((x) => STAFF_CHUNK.test(x));
  ok(chunks.some((x) => /^PhoneApp-/.test(x)) && badChunks.length === 0, "in all these client sessions the browser never asked for the staff, console or display code", badChunks.length ? badChunks.join(" ") : `${chunks.length} files of the app, e.g. ${chunks.filter((x) => /\.js$/.test(x)).slice(0, 6).join(" ")}`);
  const STAFF_API = /\/api\/(flight-services|flight-checks|notam-check|limitations|important|caa|reports|operators|webhooks|agent|aip|aip-pdf|airport-lookup|airport-info|intake|documents)(\/|$)|\/api\/passenger|\/console\//;
  const badApis = paths.filter((x) => STAFF_API.test(x));
  const apis = paths.filter((x) => /\/api\//.test(x));
  ok(badApis.length === 0, "nor for a staff read: no service status, checks, NOTAM round, staff lists, reports, agent, AIP or documents", badApis.length ? badApis.join(" ") : `${apis.length} API paths`);
  const OPS_READS = /\/api\/(timeline\/limitations|limitations|important|caa|notam-check\/today)(\/|$|\?)/;
  const opsAsked = paths.filter((x) => OPS_READS.test(x));
  ok(opsAsked.length === 0, "the client's phone never asked for ops' own reads: /api/timeline/limitations, /api/limitations, /api/important, /api/caa, /api/notam-check/today", opsAsked.join(" ") || `${apis.length} API paths`);
  console.log(`      every API path asked: ${apis.join(" ")}`);
  console.log(`      every file of the app asked: ${chunks.join(" ")}`);
});

// ════════════════════════════════════════════════════════════════════════════ Service status, with its switch on (2026-12)
await part("services", async () => {
  const before = asked.length;
  await setRow({ switches: [...ALL_ON, "services"] });
  try {
    const s = await start({ before: (c1) => servicesStandIn(c1) }); const { page } = s;
    await tap(page, `[data-pill="${PLAIN.flightNo}"]`, "button[data-service-bar]");
    ok(/In process/.test(await textOf(page, "[data-service-bar]")), "with the Service status switch on the flight has the Services row", await textOf(page, "[data-service-bar]"));
    await tap(page, "button[data-service-bar]", "[data-service-item]");
    ok(/United Arab Emirates/.test(await textOf(page, '[data-sheet="services"]')) && await count(page, "[data-mark-checked], [data-checks-grid]") === 0, "one tap opens the list; nothing to mark", (await textOf(page, '[data-sheet="services"]')).slice(0, 120));
    await auditLayer(ok, page, "sheet services 390 light", '[data-sheet="services"]', { theme: "light", shot: "phone-v3-client-sheet-services-390-light" });
    await s.ctx.close();
    // and the wall's own answer, not the stand-in: the filtered list only
    const own = await fetch(`${B}/digital-wall/api/flight-services?flightNid=${PLAIN.flightNid}&oprId=${OPR}`, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    ok(own.status === 200 && Boolean(own.body?.filtered) && !("items" in own.body), "the wall gives this client the filtered list and never Leon's own rows", `${own.status} ${Object.keys(own.body || {}).join(" ")}`);
  } finally { await setRow({ switches: ALL_ON }); asked.length = before; }
});

// ════════════════════════════════════════════════════════════════════════════ Airport search, with its switch on (2026-12-26)
await part("airports", async () => {
  const before = asked.length;
  await setRow({ switches: [...ALL_ON, "airports"] });
  try {
    const s = await start({}); const { page } = s;
    const rail = await page.evaluate(() => [...document.querySelectorAll("[data-rail-btn]")].map((b) => b.getAttribute("data-rail-btn")));
    ok(rail.join(",") === "timeline,flights,settings,airports", "with the Airport search switch the rail gains Airport info, under the settings button; still no Wall menu", rail.join(","));
    await tap(page, '[data-rail-btn="airports"]', '[data-page="airports"]');
    await page.fill("[data-airport-search]", "EVRA"); await page.waitForSelector('[data-airport-row="EVRA"]', { timeout: 15000 }).catch(() => {});
    ok(await count(page, '[data-airport-row="EVRA"]') === 1, "Airport info finds EVRA", await textOf(page, "[data-airport-results]"));
    await tap(page, '[data-airport-row="EVRA"]', '[data-airport-sheet="EVRA"] [data-weather]');
    await page.waitForSelector('[data-airport-sheet="EVRA"] [data-notams]', { timeout: 40000 }).catch(() => {});
    ok(await count(page, '[data-airport-sheet="EVRA"] [data-metar]') === 1 && await count(page, '[data-airport-sheet="EVRA"] [data-taf]') === 1 && await count(page, '[data-airport-sheet="EVRA"] [data-notams]') === 1 && await count(page, "[data-aip-open], [data-aip-none]") === 1,
      "the same Airport sheet as staff's: METAR, TAF, NOTAMs and the AIP button", (await textOf(page, '[data-airport-sheet="EVRA"]')).slice(0, 100));
    ok(await count(page, '[data-airport-sheet] [data-new]') === 0 && !/mark checked|checked by|limitation|important|CAA/i.test(await textOf(page, '[data-airport-sheet="EVRA"]')), "and nothing of ops on it: no NEW marks of the NOTAM check, no limitations, notices or CAA");
    await auditLayer(ok, page, "sheet airport info 390 light", '[data-sheet="airport"]', { theme: "light", shot: "phone-v3-client-airport-info-390-light" });
    await closeSheet(page, "airport"); await page.fill("[data-airport-search]", ""); await page.waitForSelector('[data-airport-recent] [data-airport-row="EVRA"]', { timeout: 8000 }).catch(() => {});
    ok(await count(page, '[data-airport-recent] [data-airport-row="EVRA"]') === 1, "the airport is in the recent list");
    await auditLayer(ok, page, "page airport info 390 light", '[data-page="airports"]', { theme: "light", shot: "phone-v3-client-page-airports-390-light" });
    ok(s.errors.length === 0, "no page error on Airport info", s.errors.slice(0, 2).join(" | ")); await s.ctx.close();
    // from a flight: an airport opens the same sheet, with the AIP button
    const f = await start({}); await tap(f.page, `[data-pill="${PLAIN.flightNo}"]`, "[data-open-flight]"); await settled(f.page, { timeout: 8000 });
    await tap(f.page, 'button[data-airport][data-side="dep"]', "[data-airport-sheet] [data-weather]");
    ok(await count(f.page, "[data-airport-sheet]") === 1 && await count(f.page, "[data-aip-open], [data-aip-none]") === 1, "an airport of a flight opens the Airport sheet, with the AIP button");
    await f.ctx.close();
    // the desk's Airports address on a phone: the phone app opens Airport info
    const d = await start({ path: `${APP}#airports` }); await d.page.waitForSelector('[data-page="airports"]', { timeout: 15000 }).catch(() => {});
    ok(await count(d.page, '[data-page="airports"]') === 1, "“#airports” (where the desk's Airports page sends a phone) opens Airport info");
    await d.ctx.close();
    // what was asked for: the three airport reads and the account's prefs; never ops' reads, the portal's AIP or the staff code
    const paths = [...new Set(asked.slice(before).map((x) => { try { return new URL(x).pathname; } catch { return x; } }))];
    const bad = paths.filter((x) => /\/api\/(timeline\/limitations|limitations|important|caa|notam-check|flight-checks|reports|operators|webhooks|agent|aip\/|intake|documents|fleet|alerts)(\/|$)|\/console\//.test(x) || /\/assets\/(staff|staffFlight|ConsoleApp|ConsoleGate|NotamCheckPage|SettingsPage|DisplayApp|Board)-/.test(x));
    ok(paths.some((x) => /\/api\/airport-info$/.test(x)) && paths.some((x) => /\/api\/airport-lookup$/.test(x)) && bad.length === 0, "with the switch on the phone asked for the airport search and the airport, and for no ops read, staff tool or staff code", bad.join(" "));
  } finally { await setRow({ switches: ALL_ON }); asked.length = before; }
  // off again: the rail is back to three, and "#airports" opens nothing
  const o = await start({ path: `${APP}#airports` }); await settled(o.page, { timeout: 8000 });
  const railOff = await o.page.evaluate(() => [...document.querySelectorAll("[data-rail-btn]")].map((b) => b.getAttribute("data-rail-btn")));
  ok(railOff.join(",") === "timeline,flights,settings" && await count(o.page, '[data-page="airports"]') === 0, "switched off again: no Airport info in the rail, and “#airports” opens nothing", railOff.join(","));
  await o.ctx.close(); asked.length = before;
});

// ════════════════════════════════════════════════════════════════════════════ the session, for real (2026-12)
await part("session", async () => {
  // Airport info without the Airport search switch: the wall answers a client 404 on all three reads
  for (const path of ["/digital-wall/api/airport-info?icao=EVRA", "/digital-wall/api/airport-lookup?q=EVRA", "/digital-wall/api/aip-pdf?icao=EVRA"]) {
    const a = await fetch(`${B}${path}`, { headers: { cookie: `${cookie.name}=${cookie.value}` } }); ok(a.status === 404, `${path.split("?")[0]} does not exist for a client`, `status ${a.status}`);
  }
  // an access token that has run out, with a refresh token that is still good: what a phone locked for an hour holds
  const spent = async () => {
    const j = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
    const past = Math.floor(Date.now() / 1000) - 600;
    const [h, p, sig] = j.access_token.split("."); const body = { ...JSON.parse(Buffer.from(p, "base64url").toString()), exp: past };
    const dead = { ...j, access_token: [h, Buffer.from(JSON.stringify(body)).toString("base64url"), sig].join("."), expires_at: past, expires_in: 0 };
    return `${cookie.name}=base64-${Buffer.from(JSON.stringify(dead)).toString("base64")}`;
  };
  let c = await spent();
  const wall = await fetch(`${B}/digital-wall/api/user`, { headers: { cookie: c } });
  ok(wall.status === 401, "the wall itself does not renew: a token that ran out is refused there", `status ${wall.status}`);
  const keep = await fetch(`${B}/api/auth/keep`, { headers: { cookie: c } }); const kj = await keep.json().catch(() => null);
  const cookiesOf = (res) => (res.headers.getSetCookie?.() || []).filter((x) => /auth-token/.test(x) && !/auth-token[^=]*=;/.test(x)).map((x) => x.split(";")[0]).join("; ");
  ok(kj?.signedIn === true && cookiesOf(keep).length > 50, "/api/auth/keep renews it and sends the new cookies", JSON.stringify({ ...kj, cookies: cookiesOf(keep).length > 50 }));
  ok((await fetch(`${B}/digital-wall/api/user`, { headers: { cookie: cookiesOf(keep) } })).status === 200, "…and with them the wall lets the person in again");
  const none = await (await fetch(`${B}/api/auth/keep`)).json().catch(() => null);
  ok(none?.ok === true && none.signedIn === false, "asked by nobody it says so, and nothing else", JSON.stringify(none));
  c = await spent();
  const login = await fetch(`${B}/login?next=${encodeURIComponent(APP)}`, { headers: { cookie: c }, redirect: "manual" });
  ok([302, 307, 308].includes(login.status) && new URL(login.headers.get("location"), B).pathname === APP, "Sign in with a session that can be renewed comes straight back to the phone app", `${login.status} ${login.headers.get("location")}`);
  ok(cookiesOf(login).length > 50 && (await fetch(`${B}/digital-wall/api/user`, { headers: { cookie: cookiesOf(login) } })).status === 200, "…and carries the renewed cookies (without them the phone showed the sign-in card again: ‘Sign in’ did nothing)");
});

await setSpan(null);
await browser.close();
// what this check set, put back: the support address as it was, the account's view preferences empty
await clearPrefs();
if (helpWas && typeof helpWas === "object") await svc("/rest/v1/app_settings?on_conflict=key", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ key: "clients.support_email", value: helpWas, updated_by_email: "rig/phone-v3-client-check" }) });
console.log(`\n${state.n} checks · ${state.failures ? `${state.failures} FAILED` : "all passed"}`);
process.exit(state.failures ? 1 : 0);
