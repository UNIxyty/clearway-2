// Flight Intake v2: updating a flight that is already in Leon, end to end through the REAL service code
// (agent/lib/intake/v2/leon/service.mjs and leon-pax.mjs). Stood in for: the database (in memory), npm packages the
// checkout may lack, and Leon (a stateful invented one, answering fetch). Invented people only. No network, no rig.
//   node rig/intake/test-v2-update.mjs
import { registerHooks } from "node:module";
const AGENT = new URL("../../agent/lib/", import.meta.url).href;
const STUB = { [`${AGENT}knowledge/retrieval.mjs`]: "export const rest = (...a) => globalThis.__db(...a); export default {};", [`${AGENT}store.mjs`]: "export const audit = async (e) => { globalThis.__audit.push(e); }; export const auditOrThrow = audit;" };
registerHooks({
  resolve(spec, ctx, next) { try { return next(spec, ctx); } catch (e) { if (/^[.\/]|^node:|^file:/.test(spec)) throw e; return { url: `stub:${spec}`, shortCircuit: true }; } },
  load(url, ctx, next) { if (STUB[url]) return { format: "module", source: STUB[url], shortCircuit: true }; if (url.startsWith("stub:")) return { format: "module", source: "export default {};", shortCircuit: true }; return next(url, ctx); },
});
process.env.LEON_API_BASE = "http://leon.invalid"; process.env.LEON_REFRESH_TOKEN = "invented"; process.env.INTAKE_ROOT = `/tmp/cwy-v2-test-${process.pid}`;
process.env.INTAKE_V2_LEON_WRITES = "true"; process.env.INTAKE_PEOPLE_KEY = "invented-map-key-invented-map-key-0000";
globalThis.__audit = [];

let pass = 0, fail = 0;
const ok = (c, name, extra = "") => { if (c) pass++; else { fail++; console.log(`FAIL  ${name}${extra ? `  · ${extra}` : ""}`); } };
const clone = (x) => JSON.parse(JSON.stringify(x));

// ── the database ──
const ID = "00000000-0000-4000-8000-000000000001", EX = "00000000-0000-4000-8000-000000000002";
const F = (key, value, more = {}) => ({ key, value, label: key, state: "extracted", ...more });
const db = { req: null, personal: null, people: [] };
globalThis.__db = async (path, opt = {}) => {
  const method = opt.method ?? "GET", body = opt.body ? JSON.parse(opt.body) : null;
  if (path.startsWith("intake_requests")) { if (method === "PATCH") { Object.assign(db.req, clone(body)); return [clone(db.req)]; } return [clone(db.req)]; }
  if (path.startsWith("intake_extractions")) return [{ personal: clone(db.personal) }];
  if (path.startsWith("intake_leon_people_writes")) {
    if (method === "POST") { const b = body[0]; if (db.people.some((x) => x.kind === b.kind && x.content_sha256 === b.content_sha256)) return []; const row = { id: db.people.length + 1, ...b }; db.people.push(row); return [clone(row)]; }
    const id = /id=eq\.(\d+)/.exec(path)?.[1]; if (method === "PATCH") { const x = db.people.find((y) => String(y.id) === id); if (x) Object.assign(x, body); return x ? [clone(x)] : []; }
    const sha = /content_sha256=eq\.([^&]+)/.exec(path)?.[1]; return clone(db.people.filter((x) => x.content_sha256 === sha)); }
  return [];
};

const { L, leon, resetLeon, POS } = await import("./fake-leon-v2.mjs");
globalThis.fetch = async (url, o) => { if (String(url).includes("access_token")) return new Response("invented-access"); const { query, variables } = JSON.parse(o.body); try { return Response.json({ data: leon(query, variables) }); } catch (e) { if (e.message === "no answer") throw e; return Response.json({ data: null, errors: [{ message: e.message }] }); } };

const S = await import(`${AGENT}intake/v2/leon/service.mjs`);
const plan = await import(`${AGENT}intake/v2/leon/plan.mjs`); const crewM = await import(`${AGENT}intake/v2/leon/crew.mjs`); const { fleetMtowKg } = await import(`${AGENT}intake/leon-lookup.mjs`);
const user = { userId: "u", email: "ops@rig.invalid", name: "Rig Ops" };
const P = { anna: { list: "pax", name: "Anna Invented", dob: "1980-01-01", passport: "AA111", nationality: "Latvia", expiry: "2031-01-01" }, bert: { list: "pax", name: "Bert Invented", dob: "1981-01-01", passport: "BB222", nationality: "Latvia", expiry: "2031-01-01" },
  carl: { list: "crew", role: "Captain", name: "Carl Pilotson", dob: "1970-02-02", passport: "C1", nationality: "Latvia" }, dora: { list: "crew", role: "FO", name: "Dora Pilotson", dob: "1971-02-02", passport: "D1", nationality: "Latvia" } };
const svc = (...said) => said.map((x) => ({ said: x, name: x, decision: "provide" }));
function request({ services = svc("Crew hotel", "Catering", "Landing permit Kazakhstan", "Overflight permit Uzbekistan"), people = [P.anna, P.carl, P.dora], std = "2026-12-20T10:00:00Z", ades = "EETN" } = {}) {
  const v2 = db.req?.review?.v2;
  db.req = { id: ID, reference: "CWY-1", status: "needs_you", current_extraction_id: EX, stages: [{ name: "Services noted", state: "done", note: null }], review: { v2, legs: [{ index: 0, leonFlightNid: "77", services, fields: [F("flightNumber", "TST101"), F("departure", "EVRA"), F("arrival", ades), F("std", std), F("sta", "2026-12-20T12:00:00Z"), F("registration", "YL-TST")] }] } };
  db.personal = { people, nameOrder: null };
}
async function update(opts = {}) {
  const m = (await S.leonMatchesView(ID)).legs[0].matches[0];
  const p = await S.prepareUpdate(ID, { legs: [{ legIndex: 0, ref: m.ref, ...opts }] }, user);
  await S.confirmUpdate(p.confirmation.token, user); let st; for (let i = 0; i < 100; i++) { st = S.progressOf(p.confirmation.token, user); if (st?.status !== "running") break; await new Promise((r) => setTimeout(r, 10)); }
  return { match: m, prepared: p, status: st?.status, result: st?.result?.legs?.[0] };
}
const ch = (x, key) => x.prepared.changes ?? x.prepared.legs[0].changes.find((c) => c.key === key);
const refusedWith = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message) && L.calls.length === 0; } };

// ── create: services, permits and crew ──
resetLeon(); request();
const made = await S.afterLegCreated({ requestId: ID, legIndex: 0, flightNid: 77, tripNumber: "12-2026/7", user });
ok(!made.error && made.notLanded.length === 0, "create: everything landed", JSON.stringify(made.error ?? made.notLanded));
ok(L.flight.checklist.has(5) && L.flight.checklist.has(7) && L.flight.permits.length === 2, "create: two services and two permits are in Leon");
ok(made.people.crew.assigned === 2 && L.flight.crew.some((c) => c.loginNid === 201 && c.posNid === 11) && L.flight.crew.some((c) => c.loginNid === 202 && c.posNid === 12), "create: the matched captain and first officer are on the flight, each on their position", JSON.stringify(L.flight.crew));
ok(!L.calls.some((c) => /crewMember\{ create|personCreate/.test(c.q)), "create: nobody was added to Leon");
ok(!("made" in made) && db.req.review.v2.made[0].services.length === 2 && db.req.review.v2.made[0].crew.length === 2, "what the agent made is kept on the request, not shown");

// ── nothing changed: nothing is sent ──
L.flight.pax = [301]; L.calls = [];
ok((await S.leonMatchesView(ID)).legs[0].matches[0].nothing === true, "the same request again: no change", JSON.stringify((await S.leonMatchesView(ID)).legs[0].matches[0].changes));
ok(await refusedWith(() => update(), /nothing to update/), "…and an update is refused with words");

// ── a correction that changes almost everything ──
L.flight.checklist.set(8, { csId: "CNF", comment: "ops: fuel ordered by phone" }); L.flight.permits.push({ legPermitNid: 5, type: "landing", country: "EST", number: "OPS-1", permitStatus: "CNF" }); // ops' own
request({ services: svc("Crew hotel", "Crew transport", "Landing permit Kazakhstan"), people: [P.bert, P.carl, { ...P.dora, name: "Egon Pilotson", dob: "1972-02-02", passport: "E1" }], std: "2026-12-20T09:00:00Z", ades: "EYVI" });
L.calls = []; let u = await update();
let c = u.prepared.legs[0].changes; const by = (k) => c.find((x) => x.key === k);
ok(by("std") && by("arrival") && by("services")?.removed.join("|") === "Catering|Overflight permit UZB" && by("services").added.join() === "Crew transport", "the change list names the services and permits that come and go", JSON.stringify(by("services")));
ok(by("crew")?.added === 1 && by("crew").removed === 1 && by("passengers")?.added === 1 && by("passengers").removed === 1 && !/Egon|Bert|Invented|Pilotson/.test(JSON.stringify(u.prepared)), "crew and passengers are counted, never named", JSON.stringify([by("crew"), by("passengers")]));
ok(u.status === "done" && u.result.notLanded.length === 0 && u.result.sameFlight === true, "the update is done on the same flight", JSON.stringify(u.result?.notLanded ?? u.status));
ok(!L.flight.checklist.has(7) && L.flight.checklist.has(6) && !L.flight.permits.some((p) => p.country === "UZB"), "the dropped service and permit are gone, the new service is there");
ok(L.flight.checklist.get(8).comment === "ops: fuel ordered by phone" && L.flight.checklist.has(1) && L.flight.permits.some((p) => p.number === "OPS-1"), "ops' own service, permit and Leon's auto-added item stay untouched");
ok(L.flight.permits.filter((p) => p.country === "KAZ").length === 1, "a permit that was there already is not made twice");
ok(L.flight.pax.join() === "302" && L.flight.crew.map((x) => x.loginNid).sort().join() === "201,203", "passenger and crew were replaced", `${L.flight.pax} / ${JSON.stringify(L.flight.crew)}`);
ok(!L.calls.some((x) => /createTrip|flightCreate|personCreate|crewMember\{ create/.test(x.q)), "no flight and no person was created");
ok(!/Anna|Bert|Invented|Pilotson|AA111|BB222/.test(JSON.stringify(globalThis.__audit)), "the audit holds no personal data");

// ── back to an earlier passenger list: it is written again, not taken for sent ──
request({ services: svc("Crew hotel", "Crew transport", "Landing permit Kazakhstan"), people: [P.anna], std: "2026-12-20T09:00:00Z", ades: "EYVI" });
u = await update(); ok(L.flight.pax.join() === "301", "passengers back to the first list"); request({ services: db.req.review.legs[0].services, people: [P.bert], std: "2026-12-20T09:00:00Z", ades: "EYVI" });
u = await update(); ok(L.flight.pax.join() === "302", "…and a list that was sent before is sent again", L.flight.pax.join());
ok(L.flight.crew.length === 2 && u.result.people.crew === null, "a request that names no crew leaves the crew as it is");

// ── ops worked on something the agent made: it stays ──
L.flight.checklist.get(6).csId = "CNF"; L.flight.permits.find((p) => p.country === "KAZ").number = "KZ-9"; L.flight.checklist.get(5).comment += " · booked, ops";
request({ services: svc("Catering"), people: [], std: "2026-12-20T09:00:00Z", ades: "EYVI" }); u = await update();
ok(L.flight.checklist.has(5) && L.flight.checklist.has(6) && L.flight.permits.some((p) => p.number === "KZ-9") && u.result.stays.length === 3, "items ops have worked on stay, and the page is told why", JSON.stringify(u.result.stays));

// ── ops' words on a service the request now also asks for ──
request({ services: svc("Catering", "Fuel"), people: [], std: "2026-12-20T09:00:00Z", ades: "EYVI" }); u = await update();
ok(L.flight.checklist.get(8).csId === "CNF" && L.flight.checklist.get(8).comment.startsWith("ops: fuel ordered by phone\nFuel"), "our words are added under ops' own, and the status is kept", JSON.stringify(L.flight.checklist.get(8)));
request({ services: svc("Catering"), people: [], std: "2026-12-20T08:30:00Z", ades: "EYVI" }); await update(); ok(L.flight.checklist.has(8), "…and that service is never taken off as ours");

// ── somebody changed the flight after the confirmation was shown ──
request({ services: svc("Catering"), people: [P.anna], std: "2026-12-20T08:30:00Z", ades: "EYVI" });
{ const m = (await S.leonMatchesView(ID)).legs[0].matches[0]; const p = await S.prepareUpdate(ID, { legs: [{ legIndex: 0, ref: m.ref }] }, user); L.flight.pax = [301, 302]; L.calls = []; await S.confirmUpdate(p.confirmation.token, user); await new Promise((r) => setTimeout(r, 80)); ok(L.calls.length === 0 && S.progressOf(p.confirmation.token, user).status !== "done", "the passenger list changed in Leon meanwhile: nothing is sent"); }

// ── people who need a choice ──
L.contacts.push({ ...clone(L.contacts[0]), contactNid: 303, dateOfBirth: "1999-09-09", passportList: [] }); L.calls = [];
ok(await refusedWith(() => update(), /still needs your choice/), "two people with one name: no update before the person chooses");
await S.putPeople(ID, { legs: [{ legIndex: 0, choices: [{ row: 1, kind: "pax", choice: { use: "c:303" } }] }] }, user);
await update(); ok(L.flight.pax.join() === "303", "the person chosen on the page is the one on the flight", L.flight.pax.join());

// ── crew: choices, ops' crew, a new member ──
resetLeon(); L.flight.crew = [{ loginNid: 203, posNid: 11 }]; db.req = null; request({ services: [], people: [P.dora] });
u = await update(); ok(L.flight.crew.length === 2 && u.prepared.legs[0].changes.find((x) => x.key === "crew").stays === 1, "crew somebody else assigned stays, and is counted as staying");
L.flight.crew = [{ loginNid: 203, posNid: 11 }]; db.req = null; request({ services: [], people: [P.dora] });
await update({ removeOtherCrew: true }); ok(L.flight.crew.map((x) => x.loginNid).join() === "202", "…and leaves only when the person says so", JSON.stringify(L.flight.crew));
request({ services: [], people: [{ ...P.carl, role: "Loadmaster" }] }); let v = (await S.peopleView(ID)).legs[0];
ok(v.people[0].needsPosition === true && v.positions.length === 4, "a role Leon has no position for: the person picks the position");
L.calls = []; ok(await refusedWith(() => update(), /nothing to update/) || L.calls.length === 0, "…and nobody is taken off the flight while that is open");
await S.putPeople(ID, { legs: [{ legIndex: 0, choices: [{ row: 1, kind: "crew", choice: { use: "m:201", posNid: 13 } }] }] }, user); await update();
ok(L.flight.crew.some((x) => x.loginNid === 201 && x.posNid === 13), "the position chosen on the page is used");
request({ services: [], people: [{ list: "crew", role: "Captain", name: "Frida Newcomer", dob: "1990-03-03" }] }); db.req.review.v2.people = {};
v = (await S.peopleView(ID)).legs[0].people[0]; ok(v.decision === "add_new" && v.addNew.allowed === false && /role/.test(v.addNew.why), "a new crew member is not possible until a role is set up, and the page is told why");
process.env.INTAKE_LEON_CREW_ROLE_NID = "42"; L.calls = [];
let bad = false; try { await S.putPeople(ID, { legs: [{ legIndex: 0, choices: [{ row: 1, kind: "crew", choice: { addNew: true } }] }] }, user); } catch (e) { bad = /home base/.test(e.message); } ok(bad && L.calls.length === 0, "a new crew member needs a code and a home base");
ok((await S.leonMatchesView(ID)).legs[0].matches[0].waiting.crew === 1, "an unknown crew member is never added by itself");
await S.putPeople(ID, { legs: [{ legIndex: 0, choices: [{ row: 1, kind: "crew", choice: { addNew: true, trigram: "fri", homebase: "evra" } }] }] }, user); u = await update();
const cc = L.calls.find((x) => /crewMember\{ create/.test(x.q))?.v.d; ok(cc?.canLogIntoLeon === false && !cc.email && cc.trigram === "FRI" && cc.roleNid === 42 && u.result.people.crew.created === 1 && u.result.people.crew.assigned === 1, "Add as new: one crew member without access to Leon, assigned", JSON.stringify(u.result?.people?.crew));

// ── no answer from Leon half way ──
resetLeon(); db.req = null; request({ services: svc("Catering", "Landing permit Kazakhstan"), people: [P.anna, P.carl] }); L.hang = "addOrUpdateOpsItems"; u = await update();
ok(L.flight.permits.length === 0 && L.flight.crew.length === 0 && L.flight.pax.length === 0 && u.result.notLanded.length === 4, "no answer for the services: nothing more is written, and all of it is reported", JSON.stringify(u.result?.notLanded)); L.hang = null;

// ── the flag ──
process.env.INTAKE_V2_LEON_WRITES = "false"; L.calls = []; ok(await refusedWith(() => S.prepareUpdate(ID, { legs: [] }, user), /not switched on/) && (await S.afterLegCreated({ requestId: ID, legIndex: 0, flightNid: 77, user })) === null && L.calls.length === 0, "flag off: no write of any kind");

// ── small pure rules ──
ok(fleetMtowKg({ mtow: 17962, weightUnit: "KG" }) === 17962 && fleetMtowKg({ mtow: 39600, weightUnit: "LB" }) === 17962 && fleetMtowKg({ mtow: 0, weightUnit: "KG" }) === null && fleetMtowKg({ mtow: 5 }) === null, "MTOW in kilograms; no weight and no unit are unknown");
ok(crewM.positionTypeOf("PIC") === "captain" && crewM.positionTypeOf("F/O") === "officer" && crewM.positionTypeOf("Cabin crew") === "fa" && crewM.positionTypeOf("Loadmaster") === null, "the request's role words");
ok(crewM.positionFor({ role: "FA" }, POS.map((p) => ({ ...p, type: p.positionType })), [13]) === 14, "a second cabin crew member takes the next cabin position");
ok(plan.planPax(null, [1, 2]).changed === false && plan.planPax([], []).changed === false, "no passengers in the request: no change");
console.log(`\n${fail ? `${fail} FAILED` : "ALL PASSED"} · ${pass} pass`); process.exit(fail ? 1 : 0);
