// The client allow-list and the client's menu (2026-11-04), through a real console build with sign-in on.
//   1. lib/clients/allow.mjs on its own: what an approved client reaches, by switch; everything else is not on the list
//   2. every page and API of the portal is enumerated from app/: the list names only addresses that exist, and every
//      other address is outside it (the count is printed — the walk of all of them as a client is step 5)
//   3. a client with only the required switches: Timeline, Flights, Account, the start page, their own standing and
//      their preferences, nothing else — staff pages and APIs 404, the retired Airports and Documents 404
//   4. the retired switches (documents, airport_search, 2026-11-10; limitations, important, caa, service_status,
//      notam_check_status, 2026-11-15): marked retired, not among the four active ones, and granting nothing when
//      written on a row — the menu, their standing, and the wall's five ops-only reads (404) stay as they were
//   5. the page source and EVERY script the client's page loads carry none of the staff menu's labels
//   6. the whole bundle (rig/lib/bundle-sweep.mjs), and since 2026-11-15 the ops-only reads by NAME: no asset of the
//      client's own names /api/timeline/limitations, /api/limitations, /api/important, /api/caa or /api/notam-check
//      (the wall app's one entry chunk, which every visitor shares, still holds services/timelineApi.js and is
//      counted apart)
//   7. what the client's pages ASK for, a flight opened: only their own reads, and never one of those five
// Starts its own portal (:3982, this checkout's rig build, sign-in ON) and proxy (:3979, to the sign-in rig's agent
// :5176 and wall :5198). The rig's own services are not touched. Needs rig/build-portal.sh first.
//   node --env-file=.env.rig rig/client-allow-check.mjs
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
let failures = 0; const ok = (c, what, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${what}${d ? `  · ${String(d).slice(0, 220)}` : ""}`); if (!c) failures += 1; };
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL, ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SVC = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(SB))) { console.error("Refused: the rig's local Supabase only."); process.exit(2); }
if (!fs.existsSync(".next/standalone/server.js")) { console.error("no console build: run rig/build-portal.sh"); process.exit(2); }
const B = "http://127.0.0.1:3979";
const H = { apikey: SVC, authorization: `Bearer ${SVC}`, "content-type": "application/json" };
const svc = (p, init = {}) => fetch(`${SB}${p}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });

// ── 1. the list itself ──
const { clientMayReach, clientMenu, CLIENT_PAGES, CLIENT_APIS } = await import("../lib/clients/allow.mjs");
const { SWITCHES, ACTIVE_SWITCHES, RETIRED_SWITCH_KEYS, normaliseSwitches } = await import("../lib/clients/switches.mjs");
// retired 2026-11-10 (reference work) and 2026-11-15 (the ops room's own: a client never sees them)
const RETIRED_2026_11_10 = ["airport_search", "documents"], RETIRED_2026_11_15 = ["limitations", "important", "caa", "service_status", "notam_check_status"];
const RETIRED = [...RETIRED_2026_11_10, ...RETIRED_2026_11_15];
const few = new Set(["flight_board", "weather"]), all = new Set(ACTIVE_SWITCHES.map((w) => w.key)), old = new Set([...few, ...RETIRED]);
ok(["/client", "/client/flights", "/client/account", "/client/start"].every((p) => clientMayReach(p, "GET", few).ok) && clientMayReach("/api/client/me", "GET", few).ok && clientMayReach("/api/client/prefs", "GET", few).ok && clientMayReach("/api/client/prefs", "PUT", few).ok && clientMayReach("/api/client/account/password", "POST", few).ok && !clientMayReach("/api/auth/password/reset", "POST", few).ok, "Timeline, Flights, Account, the start page, their standing, their preferences and their password: every approved client (the public auth routes are not a client's)");
ok(!clientMayReach("/client/documents", "GET", few).ok && !clientMayReach("/client/documents", "GET", all).ok && !clientMayReach("/client/documents", "GET", old).ok, "Documents: on no list any more, with the old switches or every switch");
// Airports (2026-12-26): a page again, behind the NEW Airport search switch only; the retired airport_search key opens nothing
ok(!clientMayReach("/client/airports", "GET", few).ok && !clientMayReach("/client/airports", "GET", old).ok && !clientMayReach("/client/airports", "GET", new Set([...all].filter((k) => k !== "airports"))).ok && clientMayReach("/client/airports", "GET", new Set(["flight_board", "airports"])).ok && !clientMayReach("/client/airports/x", "GET", all).ok,
  "Airports: reachable only with the Airport search switch; not with the required ones, every other switch, or the retired airport_search");
ok(["/dashboard", "/aip", "/admin/users", "/api/search", "/api/admin/clients", "/api/client/me/../../admin", "/api/client/me/x", "/client/airports/x", "/client/start/x", "/clientx", "/client-requests", "/api/client/other", "/api/client/prefs/x", "/developer/inbox", "/files/x"].every((p) => !clientMayReach(p, "GET", all).ok) && !clientMayReach("/api/client/me", "POST", all).ok && !clientMayReach("/api/client/prefs", "POST", all).ok && !clientMayReach("/api/client/prefs", "DELETE", all).ok, "everything else is not on the list — staff pages, their APIs, look-alike addresses, other methods");
const MENU = [{ path: "/client", label: "Timeline", icon: "chart-gantt" }, { path: "/client/flights", label: "Flights", icon: "plane" }, { path: "/client/account", label: "Account", icon: "circle-user" }, { path: "/client/settings", label: "Settings", icon: "sliders-horizontal" }];
const MENU_AP = [MENU[0], MENU[1], { path: "/client/airports", label: "Airports", icon: "map-pin" }, MENU[2], MENU[3]];
ok(JSON.stringify(clientMenu(few)) === JSON.stringify(MENU) && JSON.stringify(clientMenu(old)) === JSON.stringify(MENU) && JSON.stringify(clientMenu(new Set())) === JSON.stringify(MENU) && JSON.stringify(clientMenu(new Set([...all].filter((k) => k !== "airports")))) === JSON.stringify(MENU) && JSON.stringify(clientMenu(all)) === JSON.stringify(MENU_AP),
  "the menu: Timeline, Flights, Account, Settings for every client; Airports joins it only with the Airport search switch; the start page is not an item");
// the retired switches (2026-11-10)
ok(JSON.stringify(RETIRED_SWITCH_KEYS.slice().sort()) === JSON.stringify(RETIRED.slice().sort()) && SWITCHES.filter((w) => w.retired === true).length === 7 && ACTIVE_SWITCHES.every((w) => !w.retired && !RETIRED_SWITCH_KEYS.includes(w.key)) && JSON.stringify(ACTIVE_SWITCHES.map((w) => w.key)) === JSON.stringify(["flight_board", "weather", "notams", "radar", "services", "airports"]), "the switches: seven are marked retired (documents, airport search, limitations, important, CAA, service status, NOTAM check status); the five active ones are Flight board, Weather, NOTAMs, Radar and Service status", `active ${ACTIVE_SWITCHES.map((w) => w.key).join(",")} · retired ${RETIRED_SWITCH_KEYS.join(",")}`);
ok(JSON.stringify(normaliseSwitches(["flight_board", ...RETIRED, "weather"])) === JSON.stringify(["flight_board", "weather"]) && normaliseSwitches(RETIRED).length === 0, "normaliseSwitches drops every retired switch from an old row, and a row holding only retired ones holds nothing", normaliseSwitches(["flight_board", ...RETIRED, "weather"]).join(","));
// the wall's own list agrees: none of the five ops-only reads is a client read under any switch, and no read is behind a retired switch
const { CLIENT_READS, NOT_ON_ACCOUNT } = await import("../digital-wall/lib/client-scope.mjs");
const { CLIENT_NEVER_PATHS, isNeverPath, neverPathsIn } = await import("./lib/bundle-sweep.mjs");
ok(Object.keys(CLIENT_READS).every((p) => !isNeverPath(p)) && Object.values(CLIENT_READS).every((sw) => !RETIRED_SWITCH_KEYS.includes(sw)), "the wall's list of client reads holds none of the five ops-only reads (limitations ×2, important, CAA, NOTAM check), and no read is behind a retired switch", Object.entries(CLIENT_READS).filter(([p, sw]) => isNeverPath(p) || RETIRED_SWITCH_KEYS.includes(sw)).map(([p]) => p).join(" "));

// Airport search (2026-12-26): exactly three wall reads are behind the switch, and nothing of the portal's own airport,
// NOTAM or AIP addresses is on a client's list
{ const behind = Object.entries(CLIENT_READS).filter(([, sw]) => sw === "airports").map(([p]) => p).sort();
  ok(JSON.stringify(behind) === JSON.stringify(["/api/aip-pdf", "/api/airport-info", "/api/airport-lookup"]), "the wall's reads behind the Airport search switch are exactly three: the search, one airport's weather and NOTAMs, and its AD 2 PDF", behind.join(", "));
  ok(["/api/aip/resolve", "/api/notams", "/api/airports/search", "/api/search", "/aip", "/aip/library", "/api/aip/pdf"].every((p) => !clientMayReach(p, "GET", all).ok), "…and none of the portal's own airport, NOTAM or AIP addresses opens with it"); }

// ── 2. the portal's addresses, from app/ ──
const routes = [];
(function walk(dir, url) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { const seg = e.name.startsWith("(") ? "" : `/${e.name.replace(/^\[\.\.\.(.+)\]$/, ":$1*").replace(/^\[(.+)\]$/, ":$1")}`; walk(path.join(dir, e.name), url + seg); }
    else if (/^(page|route)\.(tsx|ts|js)$/.test(e.name)) routes.push({ url: url || "/", kind: e.name.startsWith("page") ? "page" : "api" });
  }
})("app", "");
const listed = [...CLIENT_PAGES.map((e) => e.path), ...CLIENT_APIS.filter((e) => !e.prefix).map((e) => e.path)];
ok(listed.every((p) => routes.some((r) => r.url === p)), "every address on the list exists in the portal (no dead entries)", listed.filter((p) => !routes.some((r) => r.url === p)).join(", "));
const reachable = routes.filter((r) => clientMayReach(r.url.replace(/:[^/]+\*?/g, "x"), "GET", all).ok || clientMayReach(r.url.replace(/:[^/]+\*?/g, "x"), "POST", all).ok);
console.log(`      the portal has ${routes.length} pages and APIs (${routes.filter((r) => r.kind === "page").length} pages, ${routes.filter((r) => r.kind === "api").length} APIs); a client with every switch reaches ${reachable.length}: ${reachable.map((r) => r.url).join(", ")}`);

// ── the stack: this build's portal with sign-in on, behind its own proxy ──
const kids = [];
const run = (args, env, label) => { const c = spawn(args[0], args.slice(1), { env, stdio: ["ignore", "pipe", "pipe"] }); let out = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; }); kids.push({ c, label, out: () => out }); return c; };
const waitFor = async (url, label) => { for (let i = 0; i < 120; i += 1) { try { const r = await fetch(url, { redirect: "manual" }); if (r.status < 500) return; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); } throw new Error(`${label} did not start: ${kids.find((k) => k.label === label)?.out().slice(-300)}`); };
const cookieOf = (s) => `sb-${new URL(SB).hostname.split(".")[0]}-auth-token=base64-${Buffer.from(JSON.stringify(s)).toString("base64")}`;
const PASSWORD = "rig-access-check-only-client-allow";   // an invented rig-only password (the rig marker the secrets scan knows)
const EMAIL = "rig-client-allow@rig.invalid";
let uid = null, rowId = null;
try {
  fs.rmSync(".next/standalone/.next/static", { recursive: true, force: true }); fs.cpSync(".next/static", ".next/standalone/.next/static", { recursive: true });
  fs.rmSync(".next/standalone/public", { recursive: true, force: true }); fs.cpSync("public", ".next/standalone/public", { recursive: true });
  run(["node", "--env-file=.env.rig", ".next/standalone/server.js"], { PATH: process.env.PATH, HOME: process.env.HOME, PORT: "3982", HOSTNAME: "127.0.0.1", DISABLE_AUTH_FOR_TESTING: "false", ADMIN_EMAILS: "", DEVELOPER_EMAILS: "" }, "portal");
  run(["node", "rig/proxy.mjs"], { ...process.env, RIG_PROXY_PORT: "3979", RIG_PORTAL_PORT: "3982", RIG_AGENT_PORT: "5176", RIG_WALL_PORT: "5198" }, "proxy");
  await waitFor("http://127.0.0.1:3982/login", "portal"); await waitFor(`${B}/login`, "proxy");

  // an approved client on the sign-in rig's mock operator, with only the required switches
  let r = await svc("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASSWORD, email_confirm: true, user_metadata: { full_name: "Rig Allow Check" }, app_metadata: { role: "client", is_approved: true, client_status: "approved" } }) });
  let body = await r.json();
  if (!r.ok) { const list = await (await svc("/auth/v1/admin/users?page=1&per_page=200")).json(); body = (list.users ?? []).find((u) => u.email === EMAIL); await svc(`/auth/v1/admin/users/${body.id}`, { method: "PUT", body: JSON.stringify({ password: PASSWORD, app_metadata: { role: "client", is_approved: true, client_status: "approved" } }) }); }
  uid = body.id;
  await svc(`/rest/v1/clients?user_id=eq.${uid}`, { method: "DELETE" }).catch(() => {});
  const row = await (await svc("/rest/v1/clients", { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify({ user_id: uid, email: EMAIL, person_name: "Rig Allow Check", company: "Rig Allow Co", kind: "operator", status: "approved", scope: [{ kind: "operator", value: "cwy-cwy" }], switches: ["flight_board", "weather"], passenger_level: "off", consent: false, decided_at: new Date().toISOString() }) })).json();
  rowId = row[0]?.id;
  const s = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
  const get = async (p, init = {}) => { const res = await fetch(`${B}${p}`, { ...init, headers: { ...(init.headers ?? {}), cookie: cookieOf(s) }, redirect: "manual" }); return { status: res.status, text: await res.text() }; };

  // ── 3. only the required switches ──
  const home = await get("/client");
  ok(home.status === 200 && /data-client-shell/.test(home.text) && /data-menu="\/client \/client\/flights \/client\/account \/client\/settings"/.test(home.text) && /data-client-frame/.test(home.text), "Timeline: open, inside the client shell, with the four-item menu and the frame", home.status);
  const fl = await get("/client/flights");
  ok(fl.status === 200 && /data-client-shell/.test(fl.text) && /data-client-frame/.test(fl.text), "Flights: open, the same shell and frame", fl.status);
  ok((await get("/api/client/me")).status === 200, "their own standing: 200");
  // their view preferences (2026-11-10): read and written by every approved client; an empty write changes nothing
  const pg = await get("/api/client/prefs"); let pj = null; try { pj = JSON.parse(pg.text); } catch { /* not JSON */ }
  ok(pg.status === 200 && pj?.ok === true && "start" in (pj.prefs ?? {}) && Array.isArray(pj.prefs?.hidden?.operators) && Array.isArray(pj.prefs?.hidden?.registrations), "their preferences: GET 200 with start and hidden lists", pg.text.slice(0, 120));
  const pp = await get("/api/client/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" });
  ok(pp.status === 200 && /"ok":true/.test(pp.text), "their preferences: PUT {} answers 200 (nothing to change)", pp.status);
  ok((await get("/api/client/prefs", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status === 404 && (await get("/api/client/prefs/x")).status === 404, "…and only GET and PUT, at that exact address: POST and a child are 404");
  // the start page (2026-11-10): reachable, not a menu item
  const st = await get("/client/start");
  ok(st.status === 200 && /data-client-start/.test(st.text) && !/data-menu="[^"]*\/client\/start/.test(st.text), "the start page: open, and not in the menu", st.status);
  // the account page (2026-11-09): every approved client has it, in the menu since 2026-11-10; its password route is theirs too
  const acct = await get("/client/account");
  ok(acct.status === 200 && /data-tab="account"/.test(acct.text) && /data-card="start-page"/.test(acct.text), "Account: open to a client with only the required switches, with the start page choice on it", acct.status);
  const pwEmpty = await get("/api/client/account/password", { method: "POST", headers: { "content-type": "application/json", "x-rig-visitor": "10.254.0.7" }, body: "{}" });
  ok(pwEmpty.status === 400 && /current password/.test(pwEmpty.text), "the password route answers a client (400 for an empty form: nothing changed)", pwEmpty.status);
  ok((await get("/api/client/account/password")).status === 404 && (await get("/api/client/account")).status === 404 && (await get("/client/account/x")).status === 404, "…and only that: GET on it, its parent and a page under Account are 404");
  // a production check account is read-only, a check client too (2026-11-09: the production walk found the password
  // route answering one, because the client's list is decided before the read-only gate): marked as one, the same
  // client's write is refused 403 before the route, right password or not, and the password stays
  {
    const mark = (on) => svc(`/auth/v1/admin/users/${uid}`, { method: "PUT", body: JSON.stringify({ app_metadata: { role: "client", is_approved: true, client_status: "approved", check_account: on } }) });
    await mark(true);
    const sc = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
    const tried = await fetch(`${B}/api/client/account/password`, { method: "POST", redirect: "manual", headers: { cookie: cookieOf(sc), "content-type": "application/json", "x-rig-visitor": "10.254.0.8" }, body: JSON.stringify({ current: PASSWORD, next: `${PASSWORD}-never-set` }) });
    const still = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
    ok(tried.status === 403 && /read-only/.test(await tried.text()) && Boolean(still.access_token), "a check account that is a client cannot change its password: 403, read-only, and the password stays", tried.status);
    const triedPrefs = await fetch(`${B}/api/client/prefs`, { method: "PUT", redirect: "manual", headers: { cookie: cookieOf(sc), "content-type": "application/json", "x-rig-visitor": "10.254.0.8" }, body: JSON.stringify({ start: "flights" }) });
    const prefsNow = await (await fetch(`${B}/api/client/prefs`, { headers: { cookie: cookieOf(sc) }, redirect: "manual" })).json().catch(() => ({}));
    ok(triedPrefs.status === 403 && /read-only/.test(await triedPrefs.text()) && prefsNow?.prefs?.start !== "flights", "…nor write its preferences: PUT /api/client/prefs is 403 and the start page stays", triedPrefs.status);
    ok((await fetch(`${B}/client/account`, { headers: { cookie: cookieOf(sc) }, redirect: "manual" })).status === 200 && (await fetch(`${B}/api/client/prefs`, { headers: { cookie: cookieOf(sc) }, redirect: "manual" })).status === 200, "…and it still reads its pages and its preferences");
    await mark(false);
  }
  const closed = ["/client/airports", "/client/documents", "/dashboard", "/aip", "/admin/users", "/admin/clients", "/agent", "/developer/inbox", "/account/profile", "/docs"];
  const closedRes = await Promise.all(closed.map(async (p) => [p, (await get(p)).status]));
  ok(closedRes.every(([, st]) => st === 404), "the retired Airports and Documents pages, and the staff pages: all 404", closedRes.map(([p, st]) => `${p} ${st}`).join(" · "));
  const apis = ["/api/search?q=EVRA", "/api/admin/clients", "/api/admin/users", "/api/help/inbox", "/api/aip/resolve?icao=EVRA", "/api/notams?icao=EVRA", "/api/dashboard", "/api/airports/search?q=EVRA"];
  const apiRes = await Promise.all(apis.map(async (p) => [p, (await get(p)).status]));
  ok(apiRes.every(([, st]) => st === 404), "staff and reference APIs: all 404 to a client", apiRes.map(([p, st]) => `${p} ${st}`).join(" · "));

  // ── 5. the page source and every script it loads carry none of the staff menu ──
  const STAFF = ["Flight intake", "Hidden airports", "Knowledge base", "Activity log", "Agent sites", "Saved replies", "Agent access", "Service status editor", "Webhooks", "Mailbox", "Maintenance", "Ops Agent", "Digital Wall", "/admin/users", "/developer/inbox", "/agent/intake"];
  const inSource = STAFF.filter((w) => home.text.includes(w));
  ok(inSource.length === 0, "the page source of a client's page names none of the staff menu", inSource.join(", "));
  // in a script, the staff menu is its DEFINITION — components/portal/nav.ts's entries as the build writes them
  // (label:"Flight intake", href:"/admin/users"). Bare words would catch a colour token's description or the Supabase
  // library's own "/admin/users" URL, which are not the menu (the first run of this check, 2026-11-04).
  const navSrc = fs.readFileSync("components/portal/nav.ts", "utf8");
  const DEFS = [...navSrc.matchAll(/label: "([^"]+)"/g)].map((m) => `label:"${m[1]}"`).filter((d) => !/label:"(Flights|Airports|Documents|Settings|Limitations|Important|CAA details|Aircraft|Reports|Chat|History|Profile|Inbox)"/.test(d))
    .concat([...navSrc.matchAll(/href: "(\/(?:admin|developer|agent|aip|dashboard|account)[^"]*)"/g)].map((m) => `href:"${m[1]}"`));
  // EVERY script the browser downloads, the ones loaded at run time included — not only the page's <script> tags
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const scriptsOf = async (cookie, url) => {
    const ctx = await browser.newContext(); await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: B }]);
    const page = await ctx.newPage(); const bodies = new Map();
    page.on("response", async (res) => { if (/\.js(\?|$)/.test(res.url())) { try { bodies.set(res.url(), await res.text()); } catch { /* gone */ } } });
    await page.goto(`${B}${url}`, { waitUntil: "load" }); await page.waitForTimeout(3000);
    await ctx.close(); return bodies;
  };
  const clientScripts = await scriptsOf(cookieOf(s), "/client");
  const leaks = []; for (const [u, js] of clientScripts) for (const w of DEFS) if (js.includes(w)) leaks.push(`${u.split("/").pop()}: ${w}`);
  ok(clientScripts.size > 0 && leaks.length === 0, `none of the ${clientScripts.size} scripts a client's browser downloads carries the staff menu (${DEFS.length} definitions looked for)`, leaks.slice(0, 6).join(" · "));
  // the control: a staff member's browser on a staff page downloads the menu, and the probe must see it there
  const staffPw = JSON.parse(fs.readFileSync("rig/dark-audit.mjs", "utf8").match(/token\?grant_type=password[^\n]*?password: ("[^"]+")/)[1]);
  const staff = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: "rig-access-user@rig.invalid", password: staffPw }) })).json();
  const staffScripts = await scriptsOf(cookieOf(staff), "/dashboard");
  let found = 0; for (const [, js] of staffScripts) found += DEFS.filter((w) => js.includes(w)).length;
  ok(found > 10, "the control: the same probe finds the staff menu in a staff member's scripts, so the clean result means something", `${found} definitions in ${staffScripts.size} scripts`);
  await browser.close();

  // ── 6. the whole bundle, not only the menu (2026-11-04, rig/lib/bundle-sweep.mjs): source maps, our routes, internal
  //    hosts, permission names, server setting names, operators, registrations, airport lists, hashes, local paths,
  //    people, emails, privileged keys, comments — for a client and for a signed-out visitor. Only the anon key is allowed.
  {
    const { sweepAssets, downloadedAssets, permissionNamesFrom, ourRoutesFrom, readCatalogue } = await import("./lib/bundle-sweep.mjs");
    const permissionNames = permissionNamesFrom(readCatalogue()), ourRoutes = ourRoutesFrom("app");
    const publicHosts = [String(SB).replace(/\/+$/, "")];
    const operators = (await (await svc("/rest/v1/leon_operators?select=opr_id,name")).json()).flatMap((o) => [o.opr_id, o.name]).filter(Boolean);
    // a .map that answers 200 counts only when it IS a source map (JSON): the wall's single-page app answers its index page
    // for any missing file, as production's gateway does (try_files … /index.html), and that is not a leaked source
    const fetchMap = async (u) => { try { const r = await fetch(u); if (r.status !== 200) return r.status; const head = (await r.text()).trimStart().slice(0, 1); return head === "{" ? 200 : 404; } catch { return 0; } };
    const common = { permissionNames, operators, fetchMap, ourRoutes, publicHosts };
    // neverPathsShared is counted apart and reported below: it is the wall app's entry chunk, which every visitor downloads
    const bad = (t) => Object.entries(t).filter(([k]) => k !== "jwtAnon" && k !== "neverPathsShared").map(([k, n]) => `${k} ${n}`);
    // The wall app is built with ONE entry chunk (assets/index-<hash>.js) that staff and clients both download, and
    // services/timelineApi.js — every wall read, the limitations one behind its `limitations` option — is in it. So
    // "no chunk a client downloads names the ops-only reads" cannot hold for that chunk until the build gives the
    // client surface its own entry or moves the staff reads out of the shared module. What CAN be held, and is: no
    // OTHER asset a client downloads (the portal's client pages, the client surface's own chunks) names one, and at
    // run time the client's pages never ask for one (part 7 below).
    const WALL_ENTRY = /\/digital-wall\/timeline\/assets\/index-[\w-]+\.js(\?|$)/;
    // (/api/auth/keep, 2026-12-13: a public auth address like the sign-in ones, for keeping one's own session alive)
    const cl = await sweepAssets(await downloadedAssets({ base: B, pages: ["/client", "/client/flights", "/client/account", "/client/settings"], cookie: cookieOf(s), waitMs: 6000 }), { ...common, neverPaths: CLIENT_NEVER_PATHS, sharedAssets: WALL_ENTRY, allowedRoutes: /^\/(client(\/|$)|api\/client\/(me|account\/password|prefs)$|api\/auth\/keep$|digital-wall\/api(\/|$)|agent\/api\/flights(\/|$))/ });
    ok(bad(cl.total).length === 0, `a client's bundle (${cl.rows.length} assets): nothing but the public anon key`, bad(cl.total).join(", ") || `jwtAnon ${cl.total.jwtAnon ?? 0}`);
    const ownChunks = cl.rows.filter((r) => /\/digital-wall\/timeline\/assets\/.*\.js/.test(r.url) && !WALL_ENTRY.test(r.url)), namers = cl.rows.filter((r) => r.counts.neverPaths);
    ok(ownChunks.length >= 1 && namers.length === 0, `no asset of the client's own names an ops-only read (limitations ×2, important, CAA, NOTAM check): the portal's client pages and the ${ownChunks.length} chunks of the client surface`, namers.map((r) => `${r.url.split("/").pop().replace(/\?.*$/, "")} ${r.counts.neverPaths}`).join(" · "));
    console.log(`      note: the wall app's shared entry chunk names ${cl.total.neverPathsShared ?? 0} of the ${CLIENT_NEVER_PATHS.length} paths (services/timelineApi.js is in it; staff use them) — the request itself is checked in part 7`);
    const so = await sweepAssets(await downloadedAssets({ base: B, pages: ["/login", "/request-access", "/welcome"] }), { ...common, allowedRoutes: /^\/(api\/(auth|client-requests|client-invite)\b)/ });
    ok(bad(so.total).length === 0, `a signed-out visitor's bundle (${so.rows.length} assets): nothing but the public anon key`, bad(so.total).join(", ") || `jwtAnon ${so.total.jwtAnon ?? 0}`);
    // controls: every detector fires on a planted asset, and a staff page swept as staff shows our routes
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const planted = ["//# sourceMappingURL=x.js.map", 'fetch("/admin/users")', "http://agent-service:5175", '"clients.manage"', "SUPABASE_SERVICE_ROLE_KEY", " LY-ABC ", "0123456789abcdef0123456789abcdef01234567", "/Users/someone/x", "dev@clearway.aero", `eyJ${b64({ alg: "HS256" }).slice(3)}.${b64({ role: "service_role", iss: "rig-planted" })}.plantedsignatureplanted`, "/* a block comment left in the shipped code, long enough */", "NEXT_PUBLIC_RIG_FLAG", "GIT_COMMIT", 'get("/api/timeline/limitations?includeInactive=false")', "`/api/notam-check/today`"].join("\n");
    const pc = (await sweepAssets(new Map([["http://x/planted.js", planted]]), { permissionNames: ["clients.manage"], ourRoutes: ["/admin/users"], neverPaths: CLIENT_NEVER_PATHS, sharedAssets: WALL_ENTRY })).total;
    ok(["sourceMapRef", "staffRoutes", "internalHosts", "permissionNames", "serverEnvNames", "registrations", "hashes", "localPaths", "people", "jwtPrivileged", "comments", "featureFlags", "buildMeta"].every((k) => pc[k] >= 1) && pc.neverPaths === 2 && !pc.neverPathsShared, "control: every detector fires on a planted asset (two ops-only reads named in it are counted as two)", JSON.stringify(pc));
    // control for the path matcher: each of the five is found as written, a look-alike is not, and the same text in the shared entry chunk is counted apart
    const five = neverPathsIn(CLIENT_NEVER_PATHS.map((p) => `fetch("/digital-wall${p}")`).join(";")), alike = neverPathsIn('"/api/caa-contacts" "/api/importantly" "/api/timeline/limitationsX" "/api/notam-checks"');
    const apart = (await sweepAssets(new Map([["http://x/digital-wall/timeline/assets/index-AbCd1234.js", 'q("/api/caa")']]), { neverPaths: CLIENT_NEVER_PATHS, sharedAssets: WALL_ENTRY, people: [] })).total;
    ok(five.length === 5 && alike.length === 0 && apart.neverPathsShared === 1 && !apart.neverPaths, "control: the matcher finds each of the five paths, not a look-alike, and counts the shared entry chunk apart", `${five.length} found · look-alikes ${alike.length} · ${JSON.stringify(apart)}`);
    const staffPw2 = JSON.parse(fs.readFileSync("rig/dark-audit.mjs", "utf8").match(/token\?grant_type=password[^\n]*?password: ("[^"]+")/)[1]);
    const st2 = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: "rig-access-user@rig.invalid", password: staffPw2 }) })).json();
    const sf = await sweepAssets(await downloadedAssets({ base: B, pages: ["/dashboard"], cookie: cookieOf(st2) }), common);
    ok((sf.total.staffRoutes ?? 0) > 20, "control: the same sweep finds our routes in a staff member's bundle", `staffRoutes ${sf.total.staffRoutes ?? 0}`);
  }

  // ── 7. step 3, Timeline, Flights and Account (the frame inside the client shell): what they may ask for ──
  {
    const { STARTING_SWITCHES } = await import("../lib/clients/switches.mjs");
    ok(!STARTING_SWITCHES.some((k) => RETIRED_SWITCH_KEYS.includes(k)), "no retired switch is among the switches a new client starts with", STARTING_SWITCHES.join(","));
    ok(!SWITCHES.some((w) => /passport|scan|raw|e-?mail|\.eml|attachment/i.test(`${w.key} ${w.label}`)), "no switch exists for passport scans or raw email downloads — they are not a client's at any setting");
    // every request the client's pages make, a flight opened in the frame: the frame itself and its chunks, the wall's
    // scoped reads, their standing and preferences, their passengers (the wall's names read, since 2026-11-10)
    const { chromium } = await import("playwright");
    const br = await chromium.launch(); const ctx = await br.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies([{ name: cookieOf(s).split("=")[0], value: cookieOf(s).slice(cookieOf(s).indexOf("=") + 1), url: B }]);
    const pg = await ctx.newPage(); const asked = new Set();
    pg.on("request", (rq) => { const u = new URL(rq.url()); if (u.origin === B) asked.add(`${rq.method()} ${u.pathname}`); });
    for (const p of ["/client", "/client/flights", "/client/account", "/client/settings"]) {
      await pg.goto(`${B}${p}`, { waitUntil: "load" }); await pg.waitForTimeout(1500);
      if (p === "/client/flights") { const fr = pg.frameLocator("iframe[data-client-frame]"); const f = fr.locator("[data-flight-row]:not(.is-cnl)").first(); await f.waitFor({ timeout: 20000 }).catch(() => {}); if (await f.count()) { await f.click(); await pg.waitForTimeout(3000); } }
    }
    await br.close();
    const ALLOWED = /^(GET|HEAD) \/(client(\/(flights|account|settings))?$|_next\/|api\/client\/(me|prefs)$|digital-wall\/timeline(\/|$)|digital-wall\/api\/(user|users\/me|client\/view|display\/clocks|timeline\/flights|timeline\/aircraft|flights\/normalized|timeline\/sync-status|flight-info|flight-passengers|geo\/coords|stream|weather)\b|favicon|PFP\.png$|icons\/)/;
    const other = [...asked].filter((a) => !ALLOWED.test(a) && !/^(GET|HEAD) \/[^/]+\.(png|svg|ico|woff2?)$/.test(a));
    ok(asked.size > 3 && other.length === 0, `the client's pages ask only for their own pages, the frame, their standing, preferences and view, the wall's scoped reads and their passengers (${asked.size} distinct requests)`, other.join(" · "));
    ok([...asked].some((a) => /^GET \/digital-wall\/timeline\//.test(a)) && [...asked].some((a) => /^GET \/digital-wall\/api\/timeline\/flights$/.test(a)), "…the frame was loaded and read the wall's flights (so the list above means something)");
    // the ops-only reads (2026-11-15): never asked for at all, by any method — not "asked and refused". Until then the
    // client's pages read the limitations list and the NOTAM check state on every load, and with the switch off each
    // load left a 404 in the server's log.
    const never = [...asked].filter((a) => isNeverPath(a.slice(a.indexOf(" ") + 1)));
    ok(never.length === 0, "the client's pages never ask for Limitations, Important notices, CAA details or the NOTAM check (Timeline, Flights with a flight open, Account, Settings)", never.join(" · "));
    ok(isNeverPath("/digital-wall/api/notam-check/today") && isNeverPath("/api/timeline/limitations") && !isNeverPath("/digital-wall/api/timeline/flights") && !isNeverPath("/digital-wall/api/timeline/sync-status"), "control: the same test names the old limitations and NOTAM check reads, and not the flights or the live-data read");
    // passport scans and raw email: unreachable to a client, through the same path Cloudflare sends them (straight to the agent)
    const id = "00000000-0000-4000-8000-000000000001";
    const scan = await get(`/agent/api/intake/attachments/${id}`), raw = await get(`/agent/api/mailbox/messages/${id}/raw`);
    ok(scan.status === 404 && raw.status === 404, "a passport scan (intake attachment) and a raw email (.eml) answer 404 to a client at the agent", `${scan.status} ${raw.status}`);
  }

  // ── 4. the retired switches written on the row (an old row may still hold them): they grant nothing ──
  await svc(`/rest/v1/clients?id=eq.${rowId}`, { method: "PATCH", body: JSON.stringify({ switches: ["flight_board", "weather", ...RETIRED] }) });   // written with the service key, as a row from before the retirement holds them
  await new Promise((r2) => setTimeout(r2, 11_000));   // the scope is cached ten seconds
  const home2 = await get("/client");
  ok(home2.status === 200 && /data-menu="\/client \/client\/flights \/client\/account \/client\/settings"/.test(home2.text) && !/>Airports</.test(home2.text) && !/>Documents</.test(home2.text), "the menu is still Timeline, Flights, Account, Settings", /data-menu="([^"]*)"/.exec(home2.text)?.[1]);
  const a = await get("/client/airports"), d = await get("/client/documents");
  ok(a.status === 404 && d.status === 404, "Airports and Documents stay 404 with the retired switches on the row", `${a.status} ${d.status}`);
  const me2 = JSON.parse((await get("/api/client/me")).text);
  ok(Array.isArray(me2.switches) && !me2.switches.some((k) => RETIRED_SWITCH_KEYS.includes(k)) && me2.switches.includes("weather"), "their own standing drops the retired switches and keeps the live ones", me2.switches.join(","));
  ok((await get("/dashboard")).status === 404 && (await get("/api/search?q=EVRA")).status === 404 && (await get("/api/airports/search?q=EVRA")).status === 404, "…and nothing else opened with them");
  // the wall's five ops-only reads, with their old switches on the row: 404 with the one sentence, like any path that is not theirs
  const wallNever = ["/api/timeline/limitations", "/api/limitations", "/api/important", "/api/caa", "/api/notam-check/today"];
  const wallRes = await Promise.all(wallNever.map(async (p) => { const r5 = await get(`/digital-wall${p}`); let j5 = null; try { j5 = JSON.parse(r5.text); } catch { /* not JSON */ } return [p, r5.status, j5?.error === NOT_ON_ACCOUNT.error && Object.keys(j5 ?? {}).sort().join() === "error,ok"]; }));
  ok(wallRes.every(([, st5, said]) => st5 === 404 && said), `the wall's Limitations, Important, CAA and NOTAM check reads stay 404 "${NOT_ON_ACCOUNT.error}" with the retired switches on the row`, wallRes.map(([p, st5, said]) => `${p} ${st5}${said ? "" : " (other words)"}`).join(" · "));
  const flightsStill = await get("/digital-wall/api/timeline/flights?allOperators=true");
  ok(flightsStill.status === 200, "control: the same client, the same way, still reads their flights", flightsStill.status);

  // ── 8. Airport search (2026-12-26): off, none of it exists; on, the search, the airport and its PDF, and nothing more ──
  {
    const wall = async (p2, init) => { const r8 = await get(`/digital-wall${p2}`, init); let j8 = null; try { j8 = JSON.parse(r8.text); } catch { /* not JSON */ } return { status: r8.status, j: j8, text: r8.text }; };
    const notTheirs = (r8) => r8.status === 404 && r8.j?.error === NOT_ON_ACCOUNT.error && Object.keys(r8.j ?? {}).sort().join() === "error,ok";
    const READS = ["/api/airport-lookup?q=EVRA", "/api/airport-lookup?codes=EVRA", "/api/airport-info?icao=EVRA", "/api/aip-pdf?icao=EVRA"];
    const off = await Promise.all(READS.map(wall));
    ok(off.every(notTheirs) && (await get("/client/airports")).status === 404, `switch off: the search, the airport, its PDF and the Airports page all answer 404 "${NOT_ON_ACCOUNT.error}"`, off.map((r8, i) => `${READS[i]} ${r8.status}`).join(" · "));
    await svc(`/rest/v1/clients?id=eq.${rowId}`, { method: "PATCH", body: JSON.stringify({ switches: ["flight_board", "weather", "airports"] }) });
    await new Promise((r2) => setTimeout(r2, 11_000));   // the scope is cached ten seconds
    const pageOn = await get("/client/airports");
    ok(pageOn.status === 200 && /data-menu="\/client \/client\/flights \/client\/airports \/client\/account \/client\/settings"/.test(pageOn.text) && /data-client-frame/.test(pageOn.text), "switch on: the Airports page opens, in the menu between Flights and Account", `${pageOn.status} ${/data-menu="([^"]*)"/.exec(pageOn.text)?.[1]}`);
    const look = await wall("/api/airport-lookup?q=EVRA");
    ok(look.status === 200 && look.j?.ok === true && look.j.airports.some((a8) => a8.icao === "EVRA") && Object.keys(look.j).sort().join() === "airports,ok,q" && look.j.airports.every((a8) => Object.keys(a8).sort().join() === "country,iata,icao,name"), "the search answers with airports of four fields each (code, IATA, name, country)", look.text.slice(0, 160));
    const { CLIENT_WEATHER_FIELDS } = await import("../digital-wall/lib/client-scope.mjs");
    const info = await wall("/api/airport-info?icao=EVRA");
    const wx = info.j?.weather && typeof info.j.weather === "object" ? Object.keys(info.j.weather) : [];
    ok(info.status === 200 && Object.keys(info.j ?? {}).sort().join() === "aip,country,iata,icao,name,notams,ok,readAt,weather" && Object.keys(info.j.aip).sort().join() === "available,cached" && wx.every((k) => CLIENT_WEATHER_FIELDS.includes(k)),
      "one airport answers with nine fields: the weather as a flight's, the NOTAM answer, and two flags about the AD 2 PDF (no path, no source)", `${info.status} ${Object.keys(info.j ?? {}).join(",")} · aip ${Object.keys(info.j?.aip ?? {}).join(",")} · wx beyond ${wx.filter((k) => !CLIENT_WEATHER_FIELDS.includes(k)).join(",")}`);
    ok(!/checkedBy|checked_by|reviewedBy|limitations|important|"caa"|filesPath|pdfPath|"source"/.test(JSON.stringify({ ...info.j, notams: { ...(info.j?.notams ?? {}), data: undefined } })) && !/checkedBy|checked_by|reviewedBy/.test(info.text), "…with nothing of ops in it: no check marks, no limitations, no file paths");
    const pdf = await fetch(`${B}/digital-wall/api/aip-pdf?icao=EVRA`, { headers: { cookie: cookieOf(s) }, redirect: "manual" }); const head = Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString("latin1");
    const held = info.j?.aip?.available === true && info.j?.aip?.cached === true;
    ok(held ? pdf.status === 200 && head === "%PDF-" : pdf.status === 404, held ? "the airport's own AD 2 PDF opens (we hold a copy)" : "we hold no AD 2 copy for it: the PDF answers 404 and no download is started", `${pdf.status} ${held ? head : ""}`);
    const none = await wall("/api/aip-pdf?icao=ZZZZ"), bad8 = await wall("/api/airport-info?icao=EVRA%2F..");
    ok(none.status === 404 && bad8.status === 400, "an airport we hold no PDF for answers 404; a code that is not one answers 400", `${none.status} ${bad8.status}`);
    // nothing beyond them, with the switch on: writes, ops data, staff tools, the AIP library, the agent
    const beyondWall = ["/api/timeline/limitations", "/api/limitations", "/api/important", "/api/caa", "/api/notam-check/today", "/api/fleet", "/api/operators", "/api/aircraft", "/api/alerts/rules", "/api/airports/search?q=EVRA", "/api/geo/airports", "/api/flight-services?flightNid=1", "/api/airport-info/EVRA", "/api/airport-lookup/x", "/api/aip-pdf/x"];
    const bw = await Promise.all(beyondWall.map(wall));
    ok(bw.every(notTheirs), "switch on: Limitations, Important, CAA, the NOTAM check, the fleet, operators, alert rules, the old airport search and a child of each new read stay 404", bw.map((r8, i) => `${beyondWall[i]} ${r8.status}`).filter((x) => !/ 404$/.test(x)).join(" · "));
    const writes = await Promise.all([["POST", "/api/aip/send"], ["POST", "/api/airport-info?icao=EVRA"], ["PUT", "/api/airport-lookup?q=EVRA"], ["POST", "/api/notam-check/resync"], ["POST", "/api/aip-pdf?icao=EVRA"]].map(([m8, p8]) => wall(p8, { method: m8, headers: { "content-type": "application/json" }, body: "{}" })));
    ok(writes.every(notTheirs), "…and no write opened with it: sending an AIP, a NOTAM resync, a POST to any of the three", writes.map((r8) => r8.status).join(" "));
    const beyondPortal = ["/aip", "/aip/library", "/dashboard", "/agent", "/api/aip/resolve?icao=EVRA", "/api/notams?icao=EVRA", "/api/airports/search?q=EVRA", "/api/search?q=EVRA", "/client/airports/EVRA"];
    const bp = await Promise.all(beyondPortal.map(async (p8) => [p8, (await get(p8)).status]));
    const agent8 = await get("/agent/api/chat");
    ok(bp.every(([, st8]) => st8 === 404) && agent8.status === 404, "…nor the portal's AIP library, airport page, NOTAM or search addresses, nor the agent", bp.filter(([, st8]) => st8 !== 404).map(([p8, st8]) => `${p8} ${st8}`).concat(agent8.status === 404 ? [] : [`agent ${agent8.status}`]).join(" · "));
    // what the Airports page itself asks for, an airport opened
    const { chromium } = await import("playwright");
    const br8 = await chromium.launch(); const ctx8 = await br8.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx8.addCookies([{ name: cookieOf(s).split("=")[0], value: cookieOf(s).slice(cookieOf(s).indexOf("=") + 1), url: B }]);
    const pg8 = await ctx8.newPage(); const asked8 = new Set(); const js8 = new Map();
    pg8.on("response", async (res) => { if (/\.js(\?|$)/.test(res.url())) { try { js8.set(res.url(), await res.text()); } catch { /* gone */ } } }); pg8.on("request", (rq) => { const u8 = new URL(rq.url()); if (u8.origin === B) asked8.add(`${rq.method()} ${u8.pathname}`); });
    await pg8.goto(`${B}/client/airports`, { waitUntil: "load" }); const fr8 = pg8.frameLocator("iframe[data-client-frame]");
    await fr8.locator("[data-airport-search]").fill("EVRA", { timeout: 20000 }).catch(() => {}); await fr8.locator('[data-airport-row="EVRA"]').click({ timeout: 15000 }).catch(() => {});
    await fr8.locator('[data-airport-view="EVRA"][data-state="ok"]').waitFor({ timeout: 30000 }).catch(() => {}); await pg8.waitForTimeout(800);
    const seen8 = await fr8.locator('[data-airport-view="EVRA"]').innerText().catch(() => "");
    ok(/EVRA/.test(seen8) && /Weather/i.test(seen8) && /NOTAMs in force/i.test(seen8) && await fr8.locator("[data-aip-open], [data-aip-none]").count() === 1, "the Airports page: EVRA searched and opened, with its weather, its NOTAMs and the AIP button", seen8.replace(/\s+/g, " ").slice(0, 120));
    await br8.close();
    const ALLOWED8 = /^(GET|HEAD) \/(client(\/(flights|account|settings|airports))?$|_next\/|api\/client\/(me|prefs)$|api\/auth\/keep$|digital-wall\/timeline(\/|$)|digital-wall\/api\/(user|users\/me|client\/view|display\/clocks|timeline\/flights|timeline\/aircraft|timeline\/sync-status|stream|phone\/prefs|airport-lookup|airport-info|aip-pdf)$)|^PUT \/digital-wall\/api\/phone\/prefs$|^POST \/digital-wall\/api\/ui-error$/;
    const other8 = [...asked8].filter((a8) => !ALLOWED8.test(a8) && !/^(GET|HEAD) \/[^/]+\.(png|svg|ico|woff2?)$/.test(a8) && !/^(GET|HEAD) \/(icons|fonts)\//.test(a8));
    ok([...asked8].some((a8) => a8 === "GET /digital-wall/api/airport-info") && other8.length === 0 && ![...asked8].some((a8) => isNeverPath(a8.slice(a8.indexOf(" ") + 1))), "…and it asked only for the frame, the client's own standing, and the three airport reads: no ops read, no portal airport or AIP address", other8.join(" · "));
    // the bundle with the switch on: the Airports page's own chunks name no ops-only read and carry none of the staff menu
    const own8 = [...js8].filter(([u8]) => !/\/digital-wall\/timeline\/assets\/index-[\w-]+\.js(\?|$)/.test(u8));
    const bad8b = own8.flatMap(([u8, body8]) => [...neverPathsIn(body8), ...DEFS.filter((w) => body8.includes(w)), ...["/api/aip/send", "/api/notam-check", "/api/alerts", "/api/fleet", "/aip/library", "Mark checked"].filter((w) => body8.includes(w))].map((w) => `${u8.split("/").pop().replace(/\?.*$/, "")}: ${w}`));
    ok(own8.length >= 3 && own8.some(([, body8]) => body8.includes("/api/airport-info")) && bad8b.length === 0, `the ${own8.length} scripts of the Airports page (the shared wall entry apart) name no ops-only read, no staff tool and none of the staff menu`, bad8b.slice(0, 6).join(" · "));
    // off again: gone at once (after the scope's ten seconds)
    await svc(`/rest/v1/clients?id=eq.${rowId}`, { method: "PATCH", body: JSON.stringify({ switches: ["flight_board", "weather"] }) });
    await new Promise((r2) => setTimeout(r2, 11_000));
    const offAgain = await Promise.all(READS.map(wall));
    ok(offAgain.every(notTheirs) && (await get("/client/airports")).status === 404, "switched off again: all of it is 404 again", offAgain.map((r8) => r8.status).join(" "));
  }
} finally {
  if (rowId) await svc(`/rest/v1/clients?id=eq.${rowId}`, { method: "PATCH", body: JSON.stringify({ status: "removed", scope: [], switches: [], passenger_level: "off" }) }).catch(() => {});
  if (uid) await svc(`/auth/v1/admin/users/${uid}`, { method: "PUT", body: JSON.stringify({ app_metadata: { role: "client", is_approved: false, client_status: "removed" } }) }).catch(() => {});
  for (const k of kids) k.c.kill();
}
console.log(failures ? `${failures} FAILED` : "ALL PASSED"); process.exit(failures ? 1 : 0);
