// Flight Intake v2, the request page (2026-12-13/14): the design's page with the rules behind it, on a request this
// check makes itself. No model runs: a real email is delivered (mock Resend), and the reading a model would have made
// is written into the rig's database by hand (invented flight, people and files), so the page has something to show.
// Proves: the status button names the current stage and its popup lists the 12 stages from the request's history;
// each attachment is compared with the email ("Info matches" / "Discrepancy" with every field), "Use this file
// instead" re-fills the values and lists what changed, and going back restores them; leg tabs carry the callsign, or
// the registration when there is none; a missing aircraft type comes from Leon's fleet, a differing one is red and
// BLOCKS the send until a person confirms; the flight type is a person's to set; the original email opens in its own
// window, sanitised, images inlined or through our proxy, and opening it is recorded; before a send the page asks for
// the email first, then shows the final summary; after a send to the MOCK Leon the flights are named by trip number,
// never by the internal id. Screenshots in rig/.scratch/shots/intake-v2-*.png.
// Both ways of the flag INTAKE_V2_LEON_WRITES, as the agent it talks to says (GET v2/state):
//   on (the rig's normal state): the chosen services, the permit with its country, the remark and the flight type go out
//     to the MOCK; the person chosen among Leon's duplicates is used and nobody is created twice; a service the mock
//     refuses is red in the read-back; "Update existing flight" changes that flight and creates none.
//   off (production's state): the send is exactly today's, and the page says what is not sent yet.
//   node --env-file=.env.rig rig/intake/v2-page-check.mjs        rig/intake/v2-page-off.sh runs it with the flag off
import { chromium } from "playwright";
import { createHmac, randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { textOverlaps } from "../lib/overlap.mjs";
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(SB))) { console.error("Refused: the rig's local Supabase only."); process.exit(2); }
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(process.env.LEON_API_BASE ?? ""))) { console.error("Refused: this check sends to the rig's mock Leon only (LEON_API_BASE)."); process.exit(2); }
const BASE = process.env.RIG_URL || "http://127.0.0.1:3999", AGENT = process.env.RIG_AGENT_URL || "http://127.0.0.1:5175";
const OUT = "rig/.scratch/shots"; mkdirSync(OUT, { recursive: true }); mkdirSync("rig/.scratch/intake-v2", { recursive: true });
let failures = 0; const ok = (c, what, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${what}${d ? `  · ${String(d).slice(0, 220)}` : ""}`); if (!c) failures += 1; };
const H = { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json" };
const db = async (p, init = {}) => { const r = await fetch(`${SB}/rest/v1/${p}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the email: an invented broker, a schedule table, an inline image, a remote image, a script that must not survive ──
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const REF = `RIGV2-${Date.now().toString(36).toUpperCase()}`, REF_B = `${REF}-U`;
const FAULTS = "rig/.scratch/leon-mock-faults.json"; rmSync(FAULTS, { force: true });
const day = new Date(Date.now() + 6 * 86400_000); const iso = day.toISOString().slice(0, 10);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dateWords = `${String(day.getUTCDate()).padStart(2, "0")} ${MON[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
const B = "b-rig-v2", B2 = "b2-rig-v2";
const emlFor = (REF) => [
  `From: "Rig Brokers (invented)" <ops@rig-brokers.invalid>`, `To: handling@intake.rig.invalid`, `Subject: Handling request RIG101 LFPB-LEBL-LFPB ref ${REF}`,
  `Message-ID: <${randomUUID()}@rig-brokers.invalid>`, `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${B}"`, "",
  `--${B}`, `Content-Type: multipart/related; boundary="${B2}"`, "",
  `--${B2}`, "Content-Type: text/html; charset=utf-8", "",
  `<html><body><p>Dear team,</p><p>Please arrange handling for the flights below.</p><script>document.title="RIG-SCRIPT-RAN"</script>`,
  `<table id="sched"><tr><th>FLT</th><th>FROM</th><th>TO</th><th>STD</th></tr><tr><td>RIG101</td><td>LFPB</td><td>LEBL</td><td>0830Z</td></tr><tr><td>TBA</td><td>LEBL</td><td>LFPB</td><td>1600Z</td></tr></table>`,
  `<p><b>Aircraft:</b> EC-ZZL</p><ol><li>Handling at LEBL</li><li>Fuel uplift at LFPB</li><li>Landing permit Spain</li></ol>`,
  `<p><img src="cid:rig-logo@rig" alt="logo"><img src="http://tracker.rig-remote.invalid/pixel.png" alt="remote"></p><form action="http://x.invalid"><input name="a"></form></body></html>`, "",
  `--${B2}`, "Content-Type: image/png", "Content-Transfer-Encoding: base64", "Content-ID: <rig-logo@rig>", "Content-Disposition: inline; filename=logo.png", "", PNG, "",
  `--${B2}--`, "",
  `--${B}`, "Content-Type: text/plain; name=GENDEC_RIG101_LFPB-LEBL.txt", "Content-Disposition: attachment; filename=GENDEC_RIG101_LFPB-LEBL.txt", "", "GENERAL DECLARATION (invented) RIG101 LFPB LEBL 0830Z crew 2 pax 3", "",
  `--${B}`, "Content-Type: text/plain; name=GENDEC_LEBL-LFPB.txt", "Content-Disposition: attachment; filename=GENDEC_LEBL-LFPB.txt", "", "GENERAL DECLARATION (invented) LEBL LFPB 1700Z crew 2 pax 2", "",
  `--${B}--`, "",
].join("\r\n");

async function deliver(ref) {
  const file = path.resolve(`rig/.scratch/intake-v2/${ref}.eml`); writeFileSync(file, emlFor(ref));
  const id = randomUUID(); await fetch(`${process.env.RESEND_API_BASE}/_rig/register`, { method: "POST", body: JSON.stringify({ id, file }) });
  const body = JSON.stringify({ type: "email.received", created_at: new Date().toISOString(), data: { email_id: id, to: ["handling@intake.rig.invalid"], from: "ops@rig-brokers.invalid", subject: "x" } });
  const sid = `msg_${randomUUID()}`, ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", Buffer.from(process.env.RESEND_WEBHOOK_SECRET.replace(/^whsec_/, ""), "base64")).update(`${sid}.${ts}.${body}`).digest("base64");
  await fetch(`${AGENT}/api/intake/resend-webhook`, { method: "POST", headers: { "content-type": "application/json", "svix-id": sid, "svix-timestamp": ts, "svix-signature": `v1,${sig}` }, body });
  for (let i = 0; i < 80; i += 1) { const m = (await db(`intake_messages?select=id,status,request_id,fetch_status&provider_message_id=eq.${id}`))[0]; if (m && m.status !== "waiting" && m.fetch_status !== "pending") return m; await sleep(1500); }
  throw new Error("the delivered email is still waiting");
}
const msg = await deliver(REF);
ok(!!msg?.id, "setup: the email was delivered and stored", JSON.stringify(msg ?? null));

// ── the reading, written by hand (what the model would have made; every value invented) ──
let reqId = msg.request_id ?? (await db(`intake_requests?select=id&message_id=eq.${msg.id}`))[0]?.id ?? null;
if (!reqId) reqId = (await db("intake_requests", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([{ message_id: msg.id, request_type: "handling", status: "needs_review" }]) }))[0]?.id;
const atts = await db(`intake_attachments?select=id,declared_name,bytes,sniffed_type&message_id=eq.${msg.id}`);
const att = (n) => atts.find((a) => String(a.declared_name).startsWith(n));
const F = (key, label, kind, value, said, o = {}) => ({ key, label, kind, value, said, source: "body", state: value === "" ? "not_given" : "extracted", note: null, confidence: 0.95, required: ["flightNumber", "departure", "arrival", "date", "std", "sta"].includes(key), sent: ["flightNumber", "departure", "arrival", "date", "std", "sta", "registration", "paxTotal"].includes(key), ...o });
const T = (key, label, hm) => F(key, label, "time", hm, `${hm.replace(":", "")}Z`, { utc: `${iso}T${hm}:00Z`, date: iso });
const leg = (index, o) => ({ index, direction: index ? "outbound" : "inbound", removed: false, added: false, tzChoice: null,
  fields: [F("flightNumber", "Flight no.", "flightNo", o.no, o.no || "TBA", o.no ? {} : { state: "not_given", required: false, note: "Stated as TBA." }), F("departure", "From", "airport", o.dep, o.dep, { airport: { icao: o.dep, iata: null, city: null, tz: "Europe/Paris" } }), F("arrival", "To", "airport", o.arr, o.arr, { airport: { icao: o.arr, iata: null, city: null, tz: "Europe/Madrid" } }),
    F("date", "Date", "date", dateWords, dateWords), T("std", "STD", o.std), T("sta", "STA", o.sta), F("aircraftType", "Aircraft type", "type", o.type ?? "", o.type ?? null),
    F("registration", "Registration", "registration", "EC-ZZL", "EC-ZZL", { aircraft: { nid: 990001, type: "LJ60", mtowKg: 20200 } }), F("crewCount", "Crew", "count", "2", "2"), F("paxTotal", "Pax", "count", String(o.pax), String(o.pax))],
  extra: [{ key: "flightType", label: "Flight type", value: "private", said: "Flight: private", source: "body", state: "extra", note: "No Leon field for this" }],
  services: o.services.map((said, j) => ({ id: `s${index}-${j}`, no: String(j + 1), said, source: "body", name: said, detail: null, conditional: false, condition: null, isNote: false, requested: "provide", decision: "provide", agentDecision: "provide", kind: null, answer: "", checklistNid: null, checklistLabel: null, lowConfidence: false, added: false })) });
const review = { version: 1, notes: [], conflicts: [], requestSource: { attachment: null, attachmentId: null, why: "The email body is the request." },
  legs: [leg(0, { no: "RIG101", dep: "LFPB", arr: "LEBL", std: "08:30", sta: "10:20", pax: 3, services: ["Handling at LEBL", "Fuel uplift at LFPB", "Landing permit Spain"] }), leg(1, { no: "", dep: "LEBL", arr: "LFPB", std: "16:00", sta: "17:50", pax: 3, type: "C56X", services: ["Handling at LEBL"] })] };
// leg 2 has no callsign: Leon needs one to create a flight, so the person will type it (the tab shows the registration until then)
review.legs[1].fields[0] = { ...review.legs[1].fields[0], required: true };
const now = new Date().toISOString(); const at = (s) => new Date(Date.now() - s * 1000).toISOString();
const stages = ["Request received", "Reading request", "Data extracted", "Awaiting review", "Reviewed and confirmed", "Building Leon request", "Leon request built", "Sent to Leon", "Passengers and crew", "Services noted", "Checklist left to ops", "Notification sent"]
  .map((name, i) => (i < 3 ? { name, state: "done", at: at(600 - i * 20), doneAt: at(590 - i * 20), ms: 9000, note: ["Email from the invented broker with 2 attachments", "Email body and 2 files read", "2 legs, 4 services, 2 crew, 3 passengers"][i] } : i === 3 ? { name, state: "wait", at: at(500), ms: null, note: "Waiting on a person" } : { name, state: "none", at: null, ms: null, note: null }));
const facts = [
  { name: att("GENDEC_RIG101")?.declared_name, role: "supporting", kind: "gendec", why: "A general declaration for leg 1.", read: true, facts: [{ departure: "LFPB", arrival: "LEBL", date: iso, registration: "EC-ZZL", stdUtc: "0830Z", staUtc: null, crewTotal: 2, paxTotal: 3 }] },
  { name: att("GENDEC_LEBL")?.declared_name, role: "supporting", kind: "gendec", why: "A general declaration for leg 2.", read: true, facts: [{ departure: "LEBL", arrival: "LFPB", date: iso, registration: "EC-ZZL", stdUtc: "1700Z", staUtc: null, crewTotal: 2, paxTotal: 2 }] },
];
const people = [
  { list: "crew", leg: null, role: "PIC", name: "RIGTEST Anna", surname: "RIGTEST", given: "Anna", dob: "1980-01-01", nationality: "LVA", passport: "RT0000001", expiry: "2031-01-01", source: "body" },
  { list: "pax", leg: null, role: "PAX", name: "PAXONE Dan", surname: "PAXONE", given: "Dan", dob: "1960-01-01", nationality: "LVA", passport: "RT0000004", expiry: "2031-01-01", source: "body" },
];
const prevV = (await db(`intake_extractions?select=version&request_id=eq.${reqId}&order=version.desc&limit=1`))[0]?.version ?? 0;
const ex = (await db("intake_extractions", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([{ request_id: reqId, version: prevV + 1, model_id: "rig-by-hand", fields: { legs: [], attachments: facts, notes: [] }, personal: { people }, created_by: "rig-v2-page-check" }]) }))[0];
const roles = atts.filter((a) => /GENDEC/.test(a.declared_name)).map((a) => ({ id: a.id, name: a.declared_name, bytes: a.bytes, type: a.sniffed_type, pages: null, inline: false, role: "supporting", kind: "gendec", why: "A general declaration.", read: true, byCode: false, override: null, personal: false }));
const patched = await db(`intake_requests?id=eq.${reqId}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ request_type: "handling", status: "needs_review", status_reason: "Awaiting review", stages, review, attachment_roles: roles, current_extraction_id: ex?.id, reference: REF, reference_built: false, duplicate: null, duplicate_resolution: null, route: "LFPB → LEBL → LFPB", registration: "EC-ZZL", first_std: `${iso}T08:30:00Z`, legs_count: 2, sender_name: "Rig Brokers (invented)", closed_reason: null, updated_at: now }) });
ok(Array.isArray(patched) && patched[0]?.reference === REF && roles.length === 2 && !!ex?.id, "setup: the request holds the hand-written reading (2 legs, 2 files, 2 people)", JSON.stringify(patched?.[0]?.status ?? patched).slice(0, 120));

const api = async (p, init) => { const r = await fetch(`${BASE}/agent/api/intake${p}`, init); return { status: r.status, json: await r.json().catch(() => null) }; };
const d0 = (await api(`/requests/${reqId}`)).json;
ok(d0?.v2?.sources?.files?.length === 2 && d0.v2.sources.files[0].state === "matches" && d0.v2.sources.files[1].state === "discrepancy" && d0.v2.sources.files[1].differences === 2, "the service compares each file with the email: one matches, one differs in 2 fields", JSON.stringify(d0?.v2?.sources?.files?.map((f) => [f.state, f.differences])));
ok(d0?.v2?.aircraft?.["0"]?.type?.source === "leon_fleet" && d0.v2.aircraft["0"].remarks?.[0] === "RMK/TYPE FROM LEON, NOT GIVEN IN REQUEST" && d0.v2.aircraft["1"].blocking === true, "leg 1's type comes from Leon's fleet with the remark; leg 2's differing type blocks");
ok((d0?.blockers ?? []).some((b) => /Leg 2: aircraft type differs from Leon \(the request says C56X, Leon has LJ60\)/.test(b)), "the service refuses the send until the type is confirmed", (d0?.blockers ?? []).join(" | "));
const prep0 = await api(`/requests/${reqId}/prepare`, { method: "POST" });
ok(prep0.status === 409, "…and a prepare call is refused (409), whatever the page shows", String(prep0.status));

const LEON = process.env.LEON_API_BASE; const mock = async (p, body) => (await fetch(`${LEON}/_rig/${p}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined)).json();
await mock("forget-flights", { flightNo: ["RIG101"], aircraftNid: 990001 });   // an earlier run's flights would rightly stop this one as a duplicate
const state = (await api("/v2/state")).json; const ON = state?.writes === true;
const want = process.env.RIG_V2_EXPECT; ok(!!state?.ok && (!want || want === (ON ? "on" : "off")), `the agent starts and answers v2/state: writes ${ON ? "ON (mock Leon)" : "OFF (as in production)"}`, JSON.stringify(state));
const surname = "PAXONE"; const ours = async () => (await mock("contacts")).filter((c) => c.surname === surname);
if (!(await ours()).length) for (const [number, dob] of [["RT0000004", "1960-01-01"], ["RT0000099", "1960-01-01"]]) await mock("seed-contact", { name: "Dan", surname, gender: "MALE", dateOfBirth: dob, nationality: "LVA", documents: { passportList: [{ number, country: "LVA", dateOfExpiry: "2031-01-01" }] } });
{ const pv = (await api(`/requests/${reqId}/v2/people`)).json; const c = pv?.legs?.[0]?.people?.find((x) => x.kind === "crew"); if (c && !c.candidates.length) { await mock("seed-crew", { given: "Anna", surname: "RIGTEST", dateOfBirth: "1980-01-01", nationality: "LVA", passport: "RT0000001", code: "ART" }); await mock("seed-crew", { given: "Boris", surname: "INVENTED", dateOfBirth: "1981-01-01", nationality: "LVA", passport: "RT0000002", code: "BIN" }); } }
const contactsBefore = (await ours()).length; const flightsBefore = (await mock("flights")).length;
const put = (id, legs) => api(`/requests/${id}/v2/services`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ legs }) });
const cat = (await api("/v2/catalogue")).json?.services ?? [];
const plain = cat.filter((c) => !c.permit); ok(plain.length >= 3, "Leon's service list is read", `${cat.length} services`);
/** Every service of a request settled: each needed choice gets a service from Leon's list; `force` gives a leg one of its own. */
async function settleServices(id, force = {}) {
  const v = (await api(`/requests/${id}/v2/services`)).json;
  await put(id, v.legs.map((l) => ({ legIndex: l.legIndex, items: l.items.filter((i) => force[l.legIndex] || (i.needsChoice && !i.choice)).map((i) => (i.suggestion?.kind === "permit" ? { key: i.key, choice: { kind: "permit", permitType: i.suggestion.permitType, country: i.suggestion.country?.code ?? "ESP" } } : { key: i.key, choice: { kind: "service", nid: force[l.legIndex] ?? i.alternatives?.[0]?.nid ?? plain[0].nid, where: "ades" } })) })));
  return (await api(`/requests/${id}/v2/services`)).json;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const page = await ctx.newPage(); page.setDefaultTimeout(15000); const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
const settled = async () => { await page.waitForLoadState("networkidle").catch(() => {}); await sleep(500); };
const q = (sel) => page.locator(sel);
const text = async (sel) => (await q(sel).first().innerText({ timeout: 4000 }).catch(() => "")).replace(/\s+/g, " ").trim();
await page.goto(`${BASE}/agent/intake?r=${reqId}`, { waitUntil: "load" });
await page.waitForSelector('[data-v2="request"]', { timeout: 40000 }).catch(() => {}); await settled();
ok(await q('[data-v2="request"]').count() === 1 && (await text('[data-v2="head"]')).includes(REF), "the request page opens with the reference in its top block");

// ── 2.1 the status button and the 12 stages ──
ok((await text('[data-v2="stage-now"]')) === "Awaiting review" && /Waiting on a person/.test(await text('[data-v2="status-button"]')), "the status button names the current stage only", await text('[data-v2="status-button"]'));
ok(await q('[data-v2="stages"]').count() === 0, "the pipeline is not on the page until the button is pressed");
await q('[data-v2="status-button"]').click(); await sleep(300);
const st = await q('[data-v2="stages"] li').evaluateAll((ls) => ls.map((l) => [l.getAttribute("data-stage-state"), l.innerText.replace(/\s+/g, " ").trim()]));
ok(st.length === 12 && st.slice(0, 3).every((s) => s[0] === "done" && /\d\d:\d\d:\d\dZ/.test(s[1])) && st[3][0] === "wait" && st.slice(4).every((s) => s[0] === "none"), "the popup lists all 12 stages: done with their times, the current one, the rest not started", st.map((s) => s[0]).join(","));
ok(/2 legs, 4 services/.test(st[2][1]) && /4 of 12/.test(await text('[role="dialog"][aria-label="Request status"]')), "each stage has its line from the request's history, and the count says 4 of 12");
await page.screenshot({ path: `${OUT}/intake-v2-pipeline.png` });
await page.keyboard.press("Escape"); await sleep(200);
ok(await q('[data-v2="stages"]').count() === 0 && await q('[data-v2="request"]').count() === 1, "Escape closes the popup, not the request");

// ── 2.3 leg tabs ──
const tabs = await q('[role="tab"][data-leg-tab] [data-leg-name]').allInnerTexts();
ok(tabs[0] === "RIG101" && tabs[1] === "EC-ZZL", "leg tabs: the callsign, and the registration where there is no callsign", tabs.join(" | "));

// ── 2.2 attachments against the email ──
ok(await q('[data-v2="info-matches"]').count() === 1 && /Discrepancy\s*2/.test(await text('[data-v2="discrepancy"]')), "one file says Info matches, the other Discrepancy with its count");
await q('[data-v2="discrepancy"]').click(); await sleep(200);
const dr = await q('[data-v2="discrepancy-row"]').allInnerTexts();
ok(dr.length === 2 && /Leg 2\s+STD\s+16:00\s+17:00/.test(dr[0].replace(/\s+/g, " ")) && /Leg 2\s+Passengers\s+3\s+2/.test(dr[1].replace(/\s+/g, " ")), "the discrepancy lists every differing field: the email's value, then the file's", dr.map((x) => x.replace(/\s+/g, " ")).join(" | "));
await page.screenshot({ path: `${OUT}/intake-v2-discrepancy.png` });
await q('[data-v2="source-row"][data-state="discrepancy"] [data-v2="use-file"]').click(); await page.waitForSelector('[data-v2="source-changed"]', { timeout: 15000 }).catch(() => {}); await settled();
const ch = await q('[data-v2="source-change"]').allInnerTexts();
ok(ch.length === 2 && /STD.*16:00.*17:00/.test(ch.join(" ").replace(/\s+/g, " ")) && /Pax|Passengers/.test(ch.join(" ")), "Use this file instead: the file is the main source, and what changed is listed", ch.map((x) => x.replace(/\s+/g, " ")).join(" | "));
ok(await q('[data-v2="source-row"][data-state="main"]').count() === 1 && /No longer the main source/.test(await text('[data-v2="source-row"][data-source="email"]')), "the file's row says Main source; the email's says it no longer is");
await q('[role="tab"][data-leg-tab="2"]').click(); await sleep(300);
ok((await q('input[aria-label="Leg 2 STD"]').inputValue()) === "17:00" && (await q('[data-field="std"]').getAttribute("data-state")) === "edited" && /Taken from the file/.test(await text('[data-field="std"] [data-v2="value-source"]')), "the leg's STD now holds the file's value, marked EDITED with where it came from");
const d1 = (await api(`/requests/${reqId}`)).json;
ok(d1.review.legs[1].fields.find((f) => f.key === "std").utc === `${iso}T17:00:00Z`, "…and the time Leon would get moved with it", d1.review.legs[1].fields.find((f) => f.key === "std").utc);
await q('[data-v2="source-row"][data-source="email"] button:has-text("Use the email instead")').click(); await sleep(400); await settled();
ok((await q('input[aria-label="Leg 2 STD"]').inputValue()) === "16:00" && await q('[data-v2="source-changed"]').count() === 0 && /Discrepancy\s*2/.test(await text('[data-v2="discrepancy"]')), "back to the email: the values are the email's again, and the file differs again");

// ── 2.4 aircraft type against Leon, and the flight type ──
await q('[role="tab"][data-leg-tab="1"]').click(); await sleep(300);
ok(await q('[data-v2="aircraft-type-row"][data-source="leon"]').count() === 1 && /FROM LEON/.test(await text('[data-v2="aircraft-type-row"]')) && (await q('input[aria-label="Leg 1 Aircraft type"]').inputValue()) === "LJ60", "leg 1: no type in the request, so Leon's fleet gives it, marked FROM LEON, not an error");
ok(await q('[data-v2="mtow-row"]').count() === 1, "the MTOW row is there");
const ft = q('[data-v2="flight-type"]'); const ftValue = () => ft.getAttribute("data-value");
const ftPick = async (v) => { await ft.getByRole("button").click(); await ft.getByRole("option", { name: v, exact: true }).click(); };
ok((await ftValue()) === "Private · G" && /AGENT.S PICK/.test(await text('[data-v2="flight-type-row"]')), "the flight type is the agent's pick, in a dropdown", await ftValue());
await ftPick("Ferry / positioning · X"); await sleep(600); await settled();
ok((await ftValue()) === "Ferry / positioning · X" && /EDITED/.test(await text('[data-v2="flight-type-row"]')), "a person changes the flight type, and it is marked EDITED");
await ftPick("Private · G"); await sleep(600);
const mt = q('input[aria-label="Leg 1 MTOW"]'); ok((await mt.inputValue()) === "20,200 kg" && /FROM LEON/.test(await text('[data-v2="mtow-row"]')), "no weight in the request: Leon's, in kilograms, marked FROM LEON", await mt.inputValue());
await mt.fill("20,200 lb"); await mt.press("Enter"); await sleep(700); await settled();
const mw = await text('[data-v2="aircraft-mismatch"][data-field="mtow"]');
ok(/Request says 20,200 lb \(9163 kg\) · Leon has 20200 kg/.test(mw) && /pounds entered as kilograms in Leon/.test(mw) && await q('[data-v2="review"]').isDisabled(), "a weight that differs is red, with both values and their units, says when Leon's looks like pounds, and blocks the send", mw.slice(0, 220));
await page.screenshot({ path: `${OUT}/intake-v2-mtow.png` });
await q('[data-v2="aircraft-mismatch"][data-field="mtow"] [data-v2="aircraft-request"]').click(); await sleep(600); await settled();
ok(await q('[data-v2="aircraft-confirmed"][data-field="mtow"]').count() === 1 && /Leon.s fleet record is not changed/.test(await text('[data-v2="aircraft-confirmed"]')), "the person may say the request is right; the page says Leon's record is not changed");
await q('[role="tab"][data-leg-tab="2"]').click(); await sleep(300);
const mm = await text('[data-v2="aircraft-mismatch"]');
ok(/MISMATCH/.test(mm) && /Request says C56X · Leon has LJ60/.test(mm) && (await q('[data-v2="aircraft-type-row"]').getAttribute("data-open")) === "1", "leg 2: the request's type differs from Leon's, so the row is red and says both values", mm.slice(0, 120));
await page.screenshot({ path: `${OUT}/intake-v2-mismatch.png` });
// the callsign of leg 2 (the request said TBA): typed by the person, so only the aircraft check is left open
const cs = q('input[aria-label="Leg 2 Flight no."]'); await cs.fill("RIG102"); await cs.press("Enter"); await sleep(700); await settled();
ok((await q('[role="tab"][data-leg-tab="2"] [data-leg-name]').innerText()) === "RIG102", "once a callsign is typed, the tab shows it");
const bar = () => text('[data-v2="bottom-bar"]');
ok(/Still open:.*aircraft type differs from Leon/.test(await bar()) && await q('[data-v2="review"]').isDisabled(), "the bar says the type is still open, and Review and create is off", (await bar()).slice(0, 200));
await q('[data-v2="aircraft-leon"]').click(); await sleep(700); await settled();
ok(await q('[data-v2="aircraft-confirmed"]').count() === 1 && !/aircraft type differs/.test(await bar()) && (ON || !(await q('[data-v2="review"]').isDisabled())), "a person confirms Leon is right: the aircraft check is settled", (await bar()).slice(0, 160));
ok(/Creates 2 flights in Leon/.test(await bar()), "the bar says what will happen in Leon", (await bar()).slice(0, 120));

// ── the Leon side is on the page, and says the writes are not switched on ──
if (state?.ok) {
  ok(await q('[data-v2="services"]').count() === 1 && await q('[data-v2="service-row"]').count() >= 1 && await q('[data-v2="people"]').count() === 1 && await q('[data-v2="person-row"]').count() === 2, "Services and Crew and passengers are sections of the page, a row per service and per person");
  ok(state.writes === true || await q('[data-v2="flag-off"]').count() >= 1, "with the Leon writes switched off, the sections say so in words", `writes=${state.writes}`);
  ok(await q('[data-v2="add-service"]').count() === 1 && !/Add a service the agent missed/.test(await text('[data-v2="services"]')), "Add service picks from Leon's list; the free-text add is gone");
} else ok(false, "the agent service has no v2 Leon routes");
await q('[role="tab"][data-leg-tab="1"]').click(); await settled();
const permitRow = q('[data-v2="permit-row"]'); ok(await permitRow.count() === 1 && /Landing/.test(await text('[data-v2="permit-row"]')) && (await permitRow.first().getAttribute("data-country")) === "ESP", "“Landing permit Spain” is a permit with its type and country, not a free-text service", await text('[data-v2="permit-row"]'));
await q('[data-v2="add-service"]').click(); await sleep(300); const nAll = await q('[data-v2="add-options"] [role="option"]').count();
await page.locator('[role="dialog"][aria-label="Add service"] input').fill("zzzz-no-such-service"); await sleep(200);
ok(nAll >= 3 && await q('[data-v2="add-options"] [role="option"]').count() === 0 && /Only Leon.s own services/.test(await text('[role="dialog"][aria-label="Add service"]')), "Add service searches Leon's list and takes nothing else", `${nAll} offered`);
await page.screenshot({ path: `${OUT}/intake-v2-add-service.png` }); await page.keyboard.press("Escape"); await sleep(200);
const crewRow = q('[data-v2="person-row"][data-kind="crew"]');
ok((await crewRow.getAttribute("data-decision")) === "same_person" && await crewRow.locator('[data-v2="crew-position"]').count() === 1 && /CPT/.test(await crewRow.locator('[data-v2="crew-position"] button').innerText()), "the PIC is matched with Leon's crew member and has a position, which can be changed", await text('[data-v2="person-row"][data-kind="crew"] [data-v2="person-result"]'));
ok(await crewRow.locator('[data-v2="add-new"]').count() === 0 && /cannot be added from here/.test(await crewRow.locator('[data-v2="add-new-why"]').innerText().catch(() => "")), "new crew is not offered while Leon's role is not set up, and the page says why", await crewRow.locator('[data-v2="add-new-why"]').innerText().catch(() => "none"));
const pax = q('[data-v2="person-row"][data-kind="pax"]');
ok((await pax.getAttribute("data-decision")) === "choose" && await pax.locator('[data-v2="candidate"]').count() === contactsBefore && await pax.locator('[aria-checked="true"]').count() === 0, "Leon holds this passenger more than once: every record is listed and none is picked for the person", `${contactsBefore} records`);
if (ON) ok(/person to match with Leon|people to match with Leon/.test(await bar()) && await q('[data-v2="review"]').isDisabled(), "…and nothing can be sent until someone chooses", (await bar()).slice(0, 200));
await pax.locator('[data-v2="candidate"]').first().click(); await sleep(700);
ok(/Record chosen/.test(await text('[data-v2="person-row"][data-kind="pax"] [data-v2="person-result"]')), "the chosen record is kept");
const pv = (await api(`/requests/${reqId}/v2/people`)).json; ok(pv.legs.length === 2 && pv.legs.every((l) => l.people.filter((x) => x.kind === "pax").every((x) => x.choice?.use)), "the same person on the other leg takes the same choice, so nobody is asked twice", JSON.stringify(pv.legs.map((l) => l.toChoose)));
// leg 2 gets a service of its own, which the mock Leon will refuse: the read-back must say so
const legOneNids = new Set(); let sv = await settleServices(reqId); for (const i of sv.legs[0].items) { const n = i.choice?.nid ?? (i.suggestion?.kind === "service" ? i.suggestion.nid : null); if (n) legOneNids.add(n); }
const refused = plain.find((c) => !legOneNids.has(c.nid)); sv = await settleServices(reqId, { 1: refused.nid });
ok(sv.blocking === 0, "every service is settled", JSON.stringify(sv.legs.map((l) => l.items.length)));
await page.reload({ waitUntil: "load" }); await page.waitForSelector('[data-v2="services"]', { timeout: 40000 }).catch(() => {}); await settled();
ok(!(await q('[data-v2="review"]').isDisabled()), "with the choices made, Review and create is open", (await bar()).slice(0, 160));
await page.screenshot({ path: `${OUT}/intake-v2-services.png`, fullPage: true });
ok(!(await page.locator("body").innerText()).includes("RT0000004") && !(await page.locator("body").innerText()).includes("1960-01-01"), "passport numbers and birth dates are masked on the page");

// ── nothing overlaps, at three widths, light and dark ──
for (const [w, theme] of [[1440, "light"], [1280, "light"], [1920, "dark"], [1440, "dark"]]) {
  await page.setViewportSize({ width: w, height: 1000 }); await page.evaluate((t) => { document.documentElement.setAttribute("data-theme", t); }, theme); await sleep(400);
  const over = await textOverlaps(page, { root: '[data-v2="request"]' });
  ok(over.length === 0, `${w} ${theme}: no two texts of the request page overlap`, JSON.stringify(over.slice(0, 2)));
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(wide <= 1, `${w} ${theme}: no sideways scroll`, String(wide));
  await page.screenshot({ path: `${OUT}/intake-v2-page-${w}-${theme}.png`, fullPage: true });
}
await page.setViewportSize({ width: 1440, height: 1000 }); await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

// ── 2.10 before sending: the email first ──
await q('[data-v2="review"]').click(); await sleep(400);
ok(await q('[data-v2="check-email"]').count() === 1 && await q('[data-v2="check-open"]').count() === 1 && await q('[data-v2="check-said"]').count() === 1 && await q('[data-v2="summary"]').count() === 0, "Review and create asks for the original email first: Open original email / I've checked it");
await page.screenshot({ path: `${OUT}/intake-v2-check-email.png` });

// ── 2.9 the original email in its own window ──
const [pop] = await Promise.all([ctx.waitForEvent("page", { timeout: 20000 }), q('[data-v2="check-open"]').click()]);
await pop.waitForSelector('[data-v2="email-window"] iframe', { timeout: 30000 }).catch(() => {}); await sleep(2500);
ok(/\/agent\/intake\/email\//.test(pop.url()) && await pop.locator("aside, nav").count() === 0, "the email opens in a window of its own, without the portal's menu", pop.url());
const frame = pop.locator('[data-v2="email-window"] iframe');
const sandbox = await frame.getAttribute("sandbox"); const doc = (await frame.getAttribute("srcdoc")) ?? "";
ok(sandbox === "" && /Content-Security-Policy/.test(doc), "the body is in a frame with an empty sandbox and its own policy");
ok(/<table/i.test(doc) && /RIG101/.test(doc) && !/<script/i.test(doc) && !/RIG-SCRIPT-RAN/.test(doc) && !/<form/i.test(doc), "as received (the schedule table is there), sanitised: no script, no form");
ok(/src="data:image\/png;base64,/.test(doc), "the inline image is shown (from the message itself)");
ok(!/src="https?:\/\/tracker\.rig-remote\.invalid/.test(doc), "a remote image is never asked from the sender's server by the browser", (doc.match(/<img[^>]*>/g) ?? []).join(" ").slice(0, 200));
ok((await pop.locator('[data-v2="email-attachments"] a, [data-v2="email-attachments"] span[title]').count()) >= 2 && /GENDEC_RIG101/.test(await pop.locator('[data-v2="email-attachments"]').innerText()), "the attachments are listed in the window");
ok((await pop.title()).includes(REF) && /ops@rig-brokers\.invalid/.test(await pop.locator('[data-v2="email-head"]').innerText()), "the window is named after the request and shows who sent it");
await pop.screenshot({ path: `${OUT}/intake-v2-email-window.png` });
const img = await api(`/requests/${reqId}/email/image?u=${encodeURIComponent("http://127.0.0.1:5175/api/health")}`);
ok(img.status === 404, "the image proxy fetches only an address that is in that email", String(img.status));
const d2 = (await api(`/requests/${reqId}`)).json;
ok((d2.v2?.emailRead ?? []).some((x) => x.how === "opened"), "opening the window is recorded on the request, with the person's name", JSON.stringify((d2.v2?.emailRead ?? []).map((x) => x.how)));
await page.bringToFront(); await sleep(800);
ok(await q('[data-v2="open-email"] [style*="check.svg"]').count() === 1, "the request page shows the email as opened, without a reload");
await pop.close();

// ── the final summary, then the send to the mock Leon ──
await q('[data-v2="review"]').click(); await page.waitForSelector('[data-v2="summary"]', { timeout: 20000 }).catch(() => {}); await sleep(300);
const groups = await q("[data-v2-group]").evaluateAll((g) => g.map((x) => x.getAttribute("data-v2-group")));
ok(await q('[data-v2="check-email"]').count() === 0 && ["FLIGHTS", "PEOPLE", "SERVICES", "EDITED BY YOU"].every((g) => groups.includes(g)), "with the email opened, Review and create goes to the final summary: flights, people, services, what you edited", groups.join(","));
ok(/Nothing is sent until you press Send to Leon/.test(await text('[data-v2="summary"]')) && await q('[data-v2="summary-send"]').count() === 1 && await q('[data-v2="summary-back"]').count() === 1, "nothing is sent until Send to Leon; Back is beside it");
ok(!/RT0000004|PAXONE/.test(await page.locator('[role="dialog"]').last().innerText()), "the summary shows no personal data");
await page.screenshot({ path: `${OUT}/intake-v2-summary.png` });
const writesBefore = (await db(`intake_leon_writes?select=id&request_id=eq.${reqId}`)).length;
ok(writesBefore === 0, "up to here nothing was sent to Leon", String(writesBefore));
if (ON) writeFileSync(FAULTS, JSON.stringify({ refuseChecklistDef: [refused.nid] }));
const said = []; page.on("response", async (r) => { if (r.request().method() === "POST" && /\/api\/intake\//.test(r.url())) said.push(`${r.status()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{20,}/g, "…")} ${r.ok() ? "" : (await r.text().catch(() => "")).slice(0, 200)}`); });
await q('[data-v2="summary-send"]').click();
await sleep(4000); const shown = (await page.locator('[role="dialog"]').last().innerText().catch(() => "(no dialog)")).replace(/\s+/g, " ").slice(0, 400);
for (let i = 0; i < 40; i += 1) { await sleep(2000); const r = (await db(`intake_requests?select=status&id=eq.${reqId}`))[0]; if (r && r.status !== "in_progress" && (await db(`intake_leon_writes?select=state&request_id=eq.${reqId}&action=eq.create`)).length >= 2) break; }
await page.reload({ waitUntil: "load" }); await page.waitForSelector('[data-v2="request"]', { timeout: 40000 }).catch(() => {}); await settled();
const w = await db(`intake_leon_writes?select=leg_index,state,leon_flight_nid&request_id=eq.${reqId}&action=eq.create&order=leg_index.asc`);
ok(w.length === 2 && w.every((x) => x.state === "in_leon"), "the mock Leon has both flights", `${JSON.stringify(w.map((x) => x.state))} · ${said.join(" | ")} · ${shown}`);
rmSync(FAULTS, { force: true });
const pay = Object.fromEntries((await db(`intake_leon_writes?select=leg_index,payload&request_id=eq.${reqId}&action=eq.create`)).map((x) => [x.leg_index, x.payload ?? {}]));
const inMock = (await mock("flights")).filter((f) => w.some((x) => String(x.leon_flight_nid) === String(f.flightNid)));
const RMK = "RMK/TYPE FROM LEON, NOT GIVEN IN REQUEST";
ok((await mock("flights")).length === flightsBefore + 2 && inMock.length === 2, "exactly two flights were created");
ok((await ours()).length === contactsBefore, "nobody was created twice: Leon holds as many records of the passenger as before", `${contactsBefore}`);
const res = (await api(`/requests/${reqId}/v2/result`)).json?.legs ?? [];
if (ON) {
  ok(String(pay[0].opsNotes ?? inMock.find((f) => f.flightNo === "RIG101")?.notes?.ops).includes(RMK) && !String(pay[1].opsNotes ?? "").includes(RMK), "the remark is on leg 1's flight (type from Leon), not on leg 2's (the request gave one)");
  ok(pay[0].icaoType === "G" && pay[1].icaoType === "G", "Leon gets the flight type as its own code", JSON.stringify([pay[0].icaoType, pay[1].icaoType]));
  const r0 = res.find((x) => x.legIndex === 0), r1 = res.find((x) => x.legIndex === 1);
  ok(r0?.services.length >= 2 && r0.services.every((x) => x.landed) && r0.permits.length === 1 && r0.permits[0].landed && r0.permits[0].country === "ESP", "leg 1: every chosen service and the permit for Spain are in Leon, read back", JSON.stringify({ s: r0?.services.map((x) => x.landed), p: r0?.permits.map((x) => [x.country, x.landed]) }));
  ok(r0?.people?.crew?.assigned === 1 && !r0.people.crew.error, "the matched crew member is on leg 1's flight", JSON.stringify(r0?.people?.crew ?? null));
  ok(r1 && r1.services.some((x) => !x.landed) && r1.notLanded.length >= 1, "leg 2: the service Leon refused is reported as not landed", JSON.stringify(r1?.notLanded));
  ok(await q('[data-v2="read-back"] [data-landed="1"]').count() >= 3 && await q('[data-v2="read-back"] [data-landed="0"]').count() >= 1 && /NOT in Leon/.test(await text('[data-v2="read-back"] [data-landed="0"]')), "the page shows the read-back, with what did not land in red");
  ok((await q('[data-v2="banner"]').getAttribute("data-tone")) === "red" && /did not land/.test(await text('[data-v2="banner"]')), "the top of the page does not claim success: it says a chosen service did not land", await text('[data-v2="banner"]'));
} else {
  ok(!JSON.stringify(pay).includes(RMK) && !("icaoType" in pay[0]) && !("icaoType" in pay[1]), "flag off: no remark and no flight type in what was sent: today's send");
  ok(res.length === 0 && await q('[data-v2="read-back"]').count() === 0, "flag off: no service or permit was written, and the page claims none");
  ok(/OPS notes/.test(await text('[data-v2="banner"]')) && await q('[data-v2="flag-off"]').count() >= 1, "flag off: the page says the request is in the OPS notes and what is not sent yet", await text('[data-v2="banner"]'));
}
const tripNo = inMock[0]?.trip?.tripNumber ?? null; ok(!!tripNo && inMock.every((f) => f.trip?.tripNumber === tripNo), "both legs are one trip in Leon", String(tripNo));
const trips = await q("[data-leon-trip]").allInnerTexts();
ok(trips.length >= 2 && tripNo && trips.every((t) => t.includes(tripNo)), "every flight in Leon is named by its trip number", trips.slice(0, 3).join(" | "));
const body = await page.locator('[data-v2="request"]').innerText();
ok(w.every((x) => !body.includes(String(x.leon_flight_nid))), "the internal flight id is nowhere on the page");
const d3 = (await api(`/requests/${reqId}`)).json;
ok(d3.review.legs.every((l) => l.leon?.tripNumber === tripNo) && d3.sent.writes.every((x) => x.tripNumber === tripNo), "the service gives the page each leg's trip number");
const mail = (await db(`intake_messages?select=subject,sent_html&request_id=eq.${reqId}&direction=eq.outbound&order=received_at.desc&limit=1`))[0];
ok(!mail || ((mail.sent_html ?? "").includes(`trip ${tripNo}`) && w.every((x) => !(mail.sent_html ?? "").includes(String(x.leon_flight_nid)))), "the outcome email names the trip, not the id", mail ? "sent" : "no outcome mail on this rig");
await page.screenshot({ path: `${OUT}/intake-v2-loaded.png`, fullPage: true });
// ── 2.7 the same flight again, an hour later: update instead of a duplicate ──
const legA = w.find((x) => x.leg_index === 0); const before = (await mock("flights")).find((f) => String(f.flightNid) === String(legA.leon_flight_nid));
const msgB = await deliver(REF_B);
let idB = msgB.request_id ?? (await db(`intake_requests?select=id&message_id=eq.${msgB.id}`))[0]?.id ?? null;
if (!idB) idB = (await db("intake_requests", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([{ message_id: msgB.id, request_type: "handling", status: "needs_you" }]) }))[0]?.id;
const reviewB = { ...review, legs: [leg(0, { no: "RIG101", dep: "LFPB", arr: "LEBL", std: "09:30", sta: "11:20", pax: 3, services: ["Handling at LEBL"] })] };
const exB = (await db("intake_extractions", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([{ request_id: idB, version: ((await db(`intake_extractions?select=version&request_id=eq.${idB}&order=version.desc&limit=1`))[0]?.version ?? 0) + 1, model_id: "rig-by-hand", fields: { legs: [], attachments: [], notes: [] }, personal: { people: [{ list: "crew", leg: null, role: "SIC", name: "INVENTED Boris", surname: "INVENTED", given: "Boris", dob: "1981-01-01", nationality: "LVA", passport: "RT0000002", expiry: "2031-01-01", source: "body" }] }, created_by: "rig-v2-page-check" }]) }))[0];
const trip = before.trip.tripNumber; const dup = { matches: [{ leg: 0, sameRoute: true, why: "registration, flight number, route, STD within 3 h", leon: { nid: before.flightNid, tripNid: before.tripNid, flightNo: "RIG101", std: before.startTimeUTC, sta: before.endTimeUTC, adep: "LFPB", ades: "LEBL", registration: "EC-ZZL", created: now, tripNumber: trip } }], ours: [], leonIds: [before.flightNid], leonTrips: [trip], created: now, tripNumber: trip,
  rows: [{ field: "Leg", mine: "LEG 1", theirs: `Leon trip ${trip}`, differs: false }, { field: "STD", mine: `${iso} 09:30`, theirs: `${iso} 08:30`, differs: true }] };
await db(`intake_requests?id=eq.${idB}`, { method: "PATCH", body: JSON.stringify({ request_type: "handling", status: "needs_you", status_reason: "Awaiting review · stopped: possible duplicate", stages, review: reviewB, attachment_roles: [], current_extraction_id: exB?.id, reference: REF_B, duplicate: dup, duplicate_resolution: null, route: "LFPB → LEBL", registration: "EC-ZZL", first_std: `${iso}T09:30:00Z`, legs_count: 1, sender_name: "Rig Brokers (invented)", closed_reason: null }) });
await settleServices(idB);
await page.goto(`${BASE}/agent/intake?r=${idB}`, { waitUntil: "load" }); await page.waitForSelector('[data-v2="dup-found"]', { timeout: 40000 }).catch(() => {}); await settled();
ok((await text('[data-v2="dup-found"]')).includes(`trip ${trip}`) && !(await text('[data-v2="dup-found"]')).includes(String(before.flightNid)), "Already in Leon names the trip by its number, never the internal id", await text('[data-v2="dup-found"] [data-leon-trip]'));
ok(await q('[data-v2="not-duplicate"]').count() === 1 && await q('[data-v2="review"]').isDisabled(), "“Not a duplicate · create new” stays, and nothing can be sent before the decision");
await page.screenshot({ path: `${OUT}/intake-v2-duplicate.png`, fullPage: true });
const countNow = async () => (await mock("flights")).length; const n0 = await countNow();
if (!ON) {
  ok(await q('[data-v2="update-existing"]').isDisabled() && /not switched on yet/.test(await text('[data-v2="update-why-not"]')), "flag off: Update existing flight is off and the page says why");
  const direct = await api(`/requests/${idB}/v2/update/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ legs: [{ legIndex: 0, ref: "x" }] }) });
  ok(direct.status === 409 && await countNow() === n0, "…and the service refuses it too", String(direct.status));
} else {
  await q('[data-v2="update-existing"]').click(); await page.waitForSelector('[data-v2="dup-update"]').catch(() => {});
  const ur = (await q('[data-v2="update-row"]').allInnerTexts()).map((x) => x.replace(/\s+/g, " "));
  ok(ur.some((x) => /STD/.test(x) && /08:30/.test(x) && /09:30/.test(x)) && /No new flights will be created/.test(await text('[data-v2="dup-update"]')), "the update lists every change, Leon's value then the new one", ur.join(" | "));
  await page.screenshot({ path: `${OUT}/intake-v2-update.png` });
  const tick = q('[data-v2="remove-other-crew"] [role="checkbox"]'); ok(await tick.count() === 1 && (await tick.getAttribute("aria-checked")) === "false", "crew someone else put on the flight stay: taking them off is a tick of its own, off by default", `${await text('[data-v2="stays"]')} · rows ${ur.join(" | ").slice(-260)} · bar ${(await bar()).slice(0, 260)}`);
  await q('[data-v2="review"]').click(); await q('[data-v2="check-said"]').click(); await page.waitForSelector('[data-v2="update-summary"]').catch(() => {}); await sleep(800);
  ok(/Nothing is sent until you press Send update to Leon/.test(await text('[data-v2="update-summary"]')), "the update has its own final summary");
  const same = (await mock("flights")).find((f) => f.flightNid === before.flightNid); ok(same.startTimeUTC === before.startTimeUTC, "up to here the flight in Leon is unchanged");
  await q('[data-v2="send-update"]').click(); await page.waitForFunction(() => /Leon has the update|Only \d|did not go through/.test(document.querySelector('[data-v2="update-summary"]')?.innerText ?? ""), null, { timeout: 60000 }).catch(() => {});
  ok(/Leon has the update/.test(await text('[data-v2="update-summary"]')), "the dialog says Leon has the update only once it was read back", await text('[data-v2="update-summary"]'));
  const after = (await mock("flights")).find((f) => f.flightNid === before.flightNid);
  ok(await countNow() === n0 && after.startTimeUTC === `${iso}T09:30:00Z` && after.tripNid === before.tripNid, "the SAME flight changed its time; no new flight was created", `${before.startTimeUTC} → ${after.startTimeUTC}`);
  await page.locator('[role="dialog"] button:has-text("Close")').click(); await sleep(1200); await settled();
  const rb = (await db(`intake_requests?select=status,duplicate_resolution&id=eq.${idB}`))[0];
  ok(rb.status === "loaded" && rb.duplicate_resolution?.action === "updated" && await q('[data-v2="review"]').count() === 0 && /Updated in Leon/.test(await text('[data-v2="banner"]')), "the request is done and says the flight was updated; nothing is left to send", await text('[data-v2="banner"]'));
  const again = await api(`/requests/${idB}/prepare`, { method: "POST" }); ok(again.status === 409 && await countNow() === n0, "the updated flight cannot be created as well", String(again.status));
  const rB = (await api(`/requests/${idB}/v2/result`)).json?.legs?.[0]; ok(rB?.people?.crew?.assigned >= 1 && rB.people.crew.stays === 1 && !rB.people.crew.removed, "the update put the new crew member on and left the other one there", JSON.stringify(rB?.people?.crew ?? null));
  const hist = (await api(`/requests/${idB}`)).json.stages.find((x) => x.name === "Sent to Leon"); ok(/Updated 1 of 1 flights/.test(hist?.note ?? ""), "the write is in the request's history", hist?.note ?? "");
}
ok(errors.length === 0, "no script error on the page", errors.join(" · "));
await browser.close();
console.log(`\n${failures ? `${failures} FAILED` : "ALL PASSED"} · screenshots in ${OUT}/intake-v2-*.png`);
process.exit(failures ? 1 : 0);
