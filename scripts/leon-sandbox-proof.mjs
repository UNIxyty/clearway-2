// The sandbox proof for Flight Intake v2's Leon writes (docs/intake-v2-leon-plan.md, docs/intake-v2-api.md).
// It talks to Leon's SANDBOX only: https://<operator>.sandbox.leon.aero — the address is built here from --operator and
// nothing (no variable, no option) can point it anywhere else; any other host is refused before a token is read.
// It uses the SAME write and read-back code as the agent (agent/lib/intake/v2/leon/leon-writes.mjs, person-match.mjs).
//
//   Dry run (no call that writes; reads the sandbox and prints what it would do):
//     LEON_SANDBOX_REFRESH_TOKEN=… node scripts/leon-sandbox-proof.mjs --operator cwy-cwy
//   Rehearsal (the same steps against an INVENTED Leon in memory: no network, no token; proves the script, not Leon):
//     node scripts/leon-sandbox-proof.mjs --operator cwy-cwy --rehearse
//   The proof (a PERSON types the phrase; the agent never does):
//     LEON_SANDBOX_PROOF_CONFIRM="write test flights to the cwy-cwy sandbox" LEON_SANDBOX_REFRESH_TOKEN=… \
//       node scripts/leon-sandbox-proof.mjs --operator cwy-cwy --write
//
// Options: --registration YL-XXX (default: the first active aircraft) --adep EVRA --ades EETN --ades2 EYVI
//          --landing-country Kazakhstan --overflight-country Latvia --services <nid,nid,nid,nid> (default: the first four
//          definitions Leon does not add by itself) --crew-role <role id> (default: the role of crew on recent flights) --keep (do not delete what was made; the sandbox is wiped at 03:00 UTC)
// The key is read from LEON_SANDBOX_REFRESH_TOKEN (a key made for the sandbox). --use-intake-token takes the intake's own key
// (LEON_INTAKE_REFRESH_TOKEN, else LEON_REFRESH_TOKEN) instead, for the case that Leon copies keys with the data: it
// is still sent ONLY to the sandbox address.
//
// What --write does, in order, each step printed with ids, states and counts (people are invented and masked):
//   1 create one invented flight                            6 read everything back
//   2 services with the request's words; one more item      7 UPDATE the same flight: time, destination, one service added,
//     and one permit stand for what OPS did by hand            one service and one permit the request dropped taken off,
//   3 a landing and an overflight permit with countries        the captain and the passenger replaced
//   4 two invented passengers, created once, found again    8 prove: same flight, no second one, OPS' item and permit stay
//   5 two invented crew members (no access to Leon, no      9 clean up (also after a failure, unless --keep): crew, permits,
//     e-mail), found again by the crew search, one assigned   flight, crew members, contacts
// Exit code 0 only when every check passed. Nothing here logs to a file.
import { createServices, createPermits, readServices, verifyLanded, remarkFor, flightUpdateInput, updateFlight, readFlight, deletePermit, removeServices } from "../agent/lib/intake/v2/leon/leon-writes.mjs";
import { searchCrew, crewPositions, positionFor, readPeople, assignCrew, unassignCrew, createCrewMember } from "../agent/lib/intake/v2/leon/crew.mjs";
import { planServices, planCrew, planPax, extraChanges } from "../agent/lib/intake/v2/leon/plan.mjs";
import { matchPerson } from "../agent/lib/intake/v2/person-match.mjs";
import { changeList } from "../agent/lib/intake/v2/leon-match.mjs";

const arg = (k, d = null) => { const i = process.argv.indexOf(`--${k}`); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const OPR = String(arg("operator", "")).trim().toLowerCase();
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(OPR)) { console.error("--operator <leon operator id, e.g. cwy-cwy> is required."); process.exit(2); }
const HOST = `${OPR}.sandbox.leon.aero`;
const BASE = `https://${HOST}`;
// fail closed: the one host this script may talk to
function sandboxOnly(url) { const u = new URL(url); if (u.protocol !== "https:" || u.hostname !== HOST || !u.hostname.endsWith(".sandbox.leon.aero")) throw new Error(`Refused: ${u.hostname} is not Leon's sandbox.`); return u.toString(); }
if (process.env.LEON_API_BASE) console.log("(LEON_API_BASE is set in this shell; this script ignores it and uses the sandbox address only)");

const REHEARSE = flag("rehearse"); // answers come from rig/intake/fake-leon-v2.mjs; the network code below is never reached
const fake = REHEARSE ? await import("../rig/intake/fake-leon-v2.mjs") : null;
if (fake) { fake.resetLeon(); fake.L.needRating = true; }
const WRITE = flag("write") || REHEARSE;
const PHRASE = `write test flights to the ${OPR} sandbox`;
if (WRITE && !REHEARSE && process.env.LEON_SANDBOX_PROOF_CONFIRM !== PHRASE) { console.error(`Refused. A person runs this with LEON_SANDBOX_PROOF_CONFIRM="${PHRASE}". Nothing was sent.`); process.exit(2); }
const refresh = String((flag("use-intake-token") ? process.env.LEON_INTAKE_REFRESH_TOKEN || process.env.LEON_REFRESH_TOKEN : process.env.LEON_SANDBOX_REFRESH_TOKEN) || "").trim();
if (!refresh && !REHEARSE) { console.error(flag("use-intake-token") ? "No intake Leon token in this shell (LEON_INTAKE_REFRESH_TOKEN / LEON_REFRESH_TOKEN)." : "LEON_SANDBOX_REFRESH_TOKEN is not set (or pass --use-intake-token)."); process.exit(2); }

let access = null;
async function token() {
  if (access) return access;
  const form = new URLSearchParams(); form.set("refresh_token", refresh);
  const r = await fetch(sandboxOnly(`${BASE}/access_token/refresh/`), { method: "POST", redirect: "error", body: form, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`The sandbox did not take the token (HTTP ${r.status}). A sandbox key may be needed.`);
  access = (await r.text()).trim(); if (!access) throw new Error("The sandbox answered the token refresh with nothing."); return access;
}
let writes = 0;
async function gql(query, variables = {}, { timeoutMs = 30000 } = {}) {
  if (/^\s*mutation/.test(query)) { if (!WRITE) throw new Error("dry run: a mutation was about to be sent"); writes++; }
  if (fake) { try { return { data: fake.leon(query, variables), errors: null, httpStatus: 200, ms: 0 }; } catch (e) { return { data: null, errors: [{ message: e.message }], httpStatus: 200, ms: 0 }; } }
  const t0 = Date.now();
  const r = await fetch(sandboxOnly(`${BASE}/api/graphql/`), { method: "POST", redirect: "error", headers: { "content-type": "application/json", authorization: `Bearer ${await token()}` }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(timeoutMs) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!json) return { data: null, errors: [{ message: `HTTP ${r.status}` }], httpStatus: r.status, ms: Date.now() - t0 };
  return { data: json.data ?? null, errors: json.errors ?? null, httpStatus: r.status, ms: Date.now() - t0 };
}

let cleanup = null;
let pass = 0, fail = 0;
const ok = (c, name, extra = "") => { if (c) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name}${extra ? `  · ${extra}` : ""}`); } return !!c; };
const step = (s) => console.log(`\n── ${s}`);
const errOf = (r) => String(r?.errors?.[0]?.message ?? r?.error ?? "").replace(/got invalid value "[^"]*"/g, "got an invalid value").slice(0, 200);
const maskName = (s) => `${String(s)[0]}${"•".repeat(Math.max(2, String(s).length - 1))}`;
const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(2, 12);
const MARK = `CWY-SANDBOX-PROOF ${stamp}`;

try {
  step(`0 · reading ${HOST} (no writes)`);
  const defsR = await gql(`query{ checklist{ getAvailableDefinitions(groupId: OPS){ nid label isAutoAddToLeg enableForUse defaultStatus{ checklistStatusId } } } }`);
  if (!ok(!defsR.errors && defsR.data, "the sandbox answers with this token (checklist definitions)", errOf(defsR))) throw new Error("stop");
  const defs = (defsR.data.checklist?.getAvailableDefinitions ?? []).filter((d) => d.enableForUse);
  const wanted = arg("services") ? arg("services").split(",").map(Number) : defs.filter((d) => !d.isAutoAddToLeg).slice(0, 4).map((d) => d.nid);
  const svcDefs = wanted.map((n) => defs.find((d) => Number(d.nid) === n)).filter(Boolean);
  ok(svcDefs.length === 4, "four services are in Leon's list", `${svcDefs.length} found of ${wanted.length}; pass --services nid,nid,nid,nid`);
  const acR = await gql(`query{ aircraftList(onlyActive:true){ acftNid registration mtow weightUnit acftType{ icao defaultMtowInKg } } }`);
  const want = String(arg("registration", "")).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const acft = (acR.data?.aircraftList ?? []).find((a) => !want || String(a.registration).toUpperCase().replace(/[^A-Z0-9]/g, "") === want) ?? null;
  ok(!!acft, "an aircraft of the operator", errOf(acR));
  { // 2.4: is Aircraft.mtow really in the aircraft's own weightUnit? Compared with the type's default weight in kg.
    const kg = (a) => (a.weightUnit === "LB" ? a.mtow * 0.45359237 : a.mtow); const list = (acR.data?.aircraftList ?? []).filter((a) => a.mtow > 0 && a.acftType?.defaultMtowInKg > 0);
    const near = list.filter((a) => Math.abs(kg(a) / a.acftType.defaultMtowInKg - 1) < 0.25);
    ok(list.length > 0 && near.length >= list.length * 0.8, "the fleet's MTOW reads as kilograms", `${near.length} of ${list.length} near their type's weight`);
    console.log(`      ${(acR.data?.aircraftList ?? []).length} aircraft, ${list.length} with a weight to compare, units: ${[...new Set(list.map((a) => a.weightUnit))].join(", ")}`);
    for (const a of list.filter((x) => !near.includes(x)).slice(0, 5)) console.log(`      not near: ${a.acftType.icao} ${a.mtow} ${a.weightUnit}, type default ${a.acftType.defaultMtowInKg} kg`); }
  const posR = await crewPositions(gql); ok(posR.ok && posR.positions.some((p) => p.type === "captain"), "the operator's crew positions are read", posR.error);
  if (posR.ok) console.log(`      positions: ${posR.positions.map((p) => `${p.name} (${p.type ?? "no type"})`).join(", ")}`);
  let roleNid = Number(arg("crew-role", 0)) || null;
  if (!roleNid) { const at = (d) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 19); const r = await gql(`query($f:FlightFilter!){ flightList(filter:$f){ crewMemberList{ login{ roleNid } } } }`, { f: { timeInterval: { start: at(14), end: at(0) }, isCnl: false } });
    const n = {}; for (const f of r.data?.flightList ?? []) for (const c of f.crewMemberList ?? []) if (c.login?.roleNid) n[c.login.roleNid] = (n[c.login.roleNid] ?? 0) + 1; roleNid = Number(Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0]) || null;
    ok(!!roleNid, "a Leon role for the invented crew (the role most crew on recent flights have)", `${errOf(r)} pass --crew-role <id>`); if (roleNid) console.log(`      crew role id ${roleNid}`); }
  const country = async (name) => { const r = await gql(`query($w:String){ countriesByWildcard(wildcard:$w){ code codeIso name } }`, { w: name }); return (r.data?.countriesByWildcard ?? []).find((c) => c.name.toUpperCase() === name.toUpperCase()) ?? null; };
  const cLand = await country(arg("landing-country", "Kazakhstan")), cOver = await country(arg("overflight-country", "Latvia"));
  ok(cLand && cOver, "the two permit countries are countries Leon knows", `${cLand?.code ?? "?"} ${cOver?.code ?? "?"}`);
  const sch = await gql(`query{ __type(name:"LegPermitInput"){ inputFields{ name type{ kind name ofType{ kind name } } } } }`);
  ok((sch.data?.__type?.inputFields ?? []).length > 0, "Leon's schema shows the permit input (the key has the permit scope)", errOf(sch));
  if (sch.data?.__type) console.log(`      permit input fields: ${sch.data.__type.inputFields.map((f) => `${f.name}${f.type.kind === "NON_NULL" ? "!" : ""}`).join(", ")}`);
  const adep = arg("adep", "EVRA"), ades = arg("ades", "EETN"), ades2 = arg("ades2", "EYVI");
  const t0 = Date.now() + 5 * 86400_000; const iso = (ms) => new Date(Math.floor(ms / 60000) * 60000).toISOString().replace(/\.000Z$/, "Z");
  const flightNo = `TST${stamp.slice(-4)}`;
  const mk = (given, n) => ({ given, surname: `Sandbox${stamp.slice(-6)}`, dateOfBirth: `198${n}-01-01`, nationality: cOver?.code ?? null, passport: { number: `TEST${n}${stamp.slice(-6)}`, expiry: "2031-01-01" } });
  const person2 = mk("Second", 2), capt = [mk("Captone", 3), mk("Capttwo", 4)];
  const person = { given: "Proof", surname: `Sandbox${stamp.slice(-6)}`, dateOfBirth: "1980-01-01", nationality: cOver?.code ?? null, passport: { number: `TEST${stamp.slice(-6)}`, expiry: "2031-01-01" } };
  console.log(`      would create: 2 invented crew members, 2 invented passengers, flight ${flightNo} ${adep}→${ades} ${iso(t0)}, aircraft ${acft?.registration ?? "?"}, services ${svcDefs.map((d) => d.label).join(" / ")}, landing permit ${cLand?.code}, overflight permit ${cOver?.code}`);
  if (fail) throw new Error("stop");
  if (!WRITE) { console.log(`\nDRY RUN: nothing was written. A person runs it again with --write and\n  LEON_SANDBOX_PROOF_CONFIRM="${PHRASE}"`); process.exit(0); }

  const left = { crew: [], contacts: [], flight: null }; cleanup = () => cleanUp(left);

  step("1 · create one invented flight");
  const cr = await gql(`mutation($t:TripCreate!){ createTrip(trip:$t){ tripNid tripNumber flightList{ flightNid tripNid } } }`, { t: { flights: [{ flightNo, startTimeUTC: iso(t0), endTimeUTC: iso(t0 + 2 * 3600_000), adepCode: adep, adesCode: ades, isEmptyLeg: false, aircraftNid: acft.acftNid, paxNumber: 1, opsNotes: MARK }], status: "CONFIRMED" } });
  const flightNid = cr.data?.createTrip?.flightList?.[0]?.flightNid ?? null;
  if (!ok(!!flightNid, "Leon created the flight", errOf(cr))) throw new Error("stop");
  left.flight = flightNid;
  console.log(`      trip ${cr.data.createTrip.tripNumber ?? "(number not returned)"} · flight id ${flightNid}`);

  step("2 · services, with the request's words as the remark");
  const services = svcDefs.map((d, i) => ({ key: `0:svc:${i}`, nid: d.nid, label: d.label, remark: remarkFor(`Invented request words ${i + 1} for ${d.label}`, MARK) }));
  const opsItem = { nid: svcDefs[3].nid, remark: "Typed by hand: ops, invented" }; // stands for a service a dispatcher added
  const o1 = await createServices(gql, flightNid, [opsItem]); ok(o1.ok, "an item that stands for ops' own work is on the flight", o1.error);
  const s1 = await createServices(gql, flightNid, services.slice(0, 2));
  ok(s1.ok, "Leon took two services in one call", s1.error);

  step("3 · permits, with countries");
  const permits = [{ key: "0:p:0", permitType: "landing", country: cLand.code, remark: remarkFor(`Landing permit ${cLand.name}`, MARK) }, { key: "0:p:1", permitType: "overflight", country: cOver.code, remark: remarkFor(`Overflight permit ${cOver.name}`, MARK) }];
  const p1 = await createPermits(gql, flightNid, permits);
  ok(p1.every((x) => x.ok), "Leon created a landing and an overflight permit", p1.filter((x) => !x.ok).map((x) => x.error).join(" | "));

  const opsPermit = (await createPermits(gql, flightNid, [{ key: "ops", permitType: "landing", country: cOver.code, remark: "Typed by hand: ops, invented" }]))[0];
  ok(opsPermit.ok, "a permit that stands for ops' own work is on the flight", opsPermit.error);

  step("4 · two invented passengers: created once, then found again, never doubled");
  const C_FIELDS = `contactNid name surname dateOfBirth isDeleted nationality{ code } passportList{ passportNid number countryCode expiresDate }`;
  const candidates = async (person) => { const sr = await gql(`query($f:ContactDuplicationFilter!){ contactByWildcardForDuplicationList(filter:$f){ contactNid } }`, { f: { wildcard: `${person.given} ${person.surname}`, limit: 50 } }); const nids = (sr.data?.contactByWildcardForDuplicationList ?? []).map((c) => Number(c.contactNid)); if (!nids.length) return [];
    const full = await gql(`query($l:[ContactNid!]!){ contact{ contactsByNids(contactsNids:$l){ ${C_FIELDS} } } }`, { l: nids }); return (full.data?.contact?.contactsByNids ?? []).filter((c) => c && !c.isDeleted).map((c) => ({ id: c.contactNid, given: c.name, surname: c.surname, dateOfBirth: c.dateOfBirth, nationality: c.nationality?.code ?? null, passports: (c.passportList ?? []).map((p) => ({ id: p.passportNid, number: p.number, expiry: p.expiresDate })) })); };
  const m0 = matchPerson({ kind: "pax", ...person }, await candidates(person));
  ok(m0.decision === "add_new", "before: no one in the sandbox has the invented name");
  const addContact = (person) => gql(`mutation($p:PhonebookPersonCreateInput!){ phonebook{ personCreate(person:$p){ ... on NonNullContactValue{ value{ ${C_FIELDS} } } ... on ErrorList{ errorList{ message } } } } }`, { p: { name: person.given, surname: person.surname, knownAs: `${person.given} ${person.surname}`, gender: "UNKNOWN", ...(person.nationality ? { nationality: person.nationality } : {}), dateOfBirth: person.dateOfBirth, documents: { passportList: [{ country: person.nationality, nationality: person.nationality, number: person.passport.number, name: person.given, middleName: "", surname: person.surname, dateOfExpiry: person.passport.expiry, isDefault: true, deleted: false }] } } });
  const pc = await addContact(person); const contact = pc.data?.phonebook?.personCreate?.value ?? null; if (contact?.contactNid) left.contacts.push(contact.contactNid);
  const pc2 = await addContact(person2); const contact2 = pc2.data?.phonebook?.personCreate?.value ?? null; if (contact2?.contactNid) left.contacts.push(contact2.contactNid);
  ok(!!contact2?.contactNid, "the second invented passenger was created", errOf(pc2));
  ok(!!contact?.contactNid, `the contact was created (${maskName(person.given)} ${maskName(person.surname)})`, errOf(pc) || String(pc.data?.phonebook?.personCreate?.errorList?.[0]?.message ?? "").slice(0, 120));
  const m1 = contact ? matchPerson({ kind: "pax", ...person }, await candidates(person)) : null;
  ok(m1?.decision === "same_person" && String(m1.selected) === String(contact?.contactNid), "after: matching finds that one person (name, date of birth and passport agree) and pre-selects them", m1 ? `${m1.decision}, ${m1.candidates.length} candidate(s)` : "");
  const addList = async (contact) => { const pp = contact.passportList?.[0]?.passportNid; return gql(`mutation($f:FlightNid!,$l:[PassengerContactInput!]){ passengerList{ addPassengersToList(flightNid:$f, passengerContactList:$l){ count passengerContactList{ contact{ contactNid } } } } }`, { f: Number(flightNid), l: [{ contactNid: Number(contact.contactNid), ...(pp ? { departurePassportNid: Number(pp), arrivalPassportNid: Number(pp) } : {}) }] }); };
  if (contact) { const al = await addList(contact); ok((al.data?.passengerList?.addPassengersToList?.passengerContactList ?? []).length === 1, "the passenger is on the flight's list", errOf(al)); }

  step("5 · crew: two invented members, found by the crew search, one assigned as captain");
  const crewNid = [];
  for (const [i, p] of capt.entries()) {
    const before = await searchCrew(gql, p); ok(before.ok && matchPerson({ kind: "crew", ...p }, before.candidates).decision === "add_new", `crew ${i + 1}: nobody has the invented name`, before.error);
    const externalId = `cwy-proof-${stamp}-${i + 1}`;
    const c = await createCrewMember(gql, { ...p, gender: "UNKNOWN", trigram: `${"QX"[i]}${stamp.slice(-2)}`, homebase: adep, roleNid, externalId, aircraftNids: [acft.acftNid] });
    if (c.ok || c.unknown) left.crew.push(externalId); if (!ok(c.ok, `crew ${i + 1}: created without access to Leon`, c.error)) continue;
    crewNid[i] = c.nid; const again = await searchCrew(gql, p); const m = again.ok ? matchPerson({ kind: "crew", ...p, passport: null }, again.candidates) : null;
    ok(m?.candidates.length === 1 && m.candidates[0].id === `m:${c.nid}` && m.candidates[0].agrees.dateOfBirth === "same", `crew ${i + 1}: the crew search finds that one member, with the date of birth`, again.error ?? `${m?.candidates.length} found`);
  }
  const captPos = posR.positions.find((p) => p.type === "captain"); const posNid = positionFor({ role: "Captain" }, posR.positions) ?? Number(captPos.posNid);
  if (crewNid[0] && crewNid[1]) {
    let a = await assignCrew(gql, flightNid, [{ nid: crewNid[0], posNid }]);
    if (a.ok) console.log("      Leon assigns a new crew member that has no rating");
    else { console.log(`      without a rating Leon answers: ${a.error}. (The agent never gives a rating; the proof does, to its invented members, to test the assignment.)`);
      for (const ext of left.crew) { const r = await gql(`mutation($e:CrewMemberExternalIdScalar!,$l:[CrewMemberMutationExperiencedRating!]!){ crewMember{ rating{ addUsingExternalId(externalId:$e, experiencedRatingList:$l){ ... on NonNullBooleanValue{ value } ... on ErrorList{ errorList{ message } } } } } }`, { e: ext, l: [{ position: captPos.name, aircraftRegistration: acft.registration }] }); const x = r.data?.crewMember?.rating?.addUsingExternalId; if (x?.value !== true) console.log(`      rating not added: ${errOf(r) || String(x?.errorList?.[0]?.message ?? "").slice(0, 160)}`); }
      a = await assignCrew(gql, flightNid, [{ nid: crewNid[0], posNid }]); }
    ok(a.ok, "the first captain is assigned to the flight", a.error);
  }

  step("6 · read back");
  const back1 = await readServices(gql, flightNid); const v1 = back1.ok ? verifyLanded({ services: services.slice(0, 2), permits }, back1) : null;
  ok(back1.ok && v1.notLanded.length === 0, "every service and permit sent is on the flight in Leon, with our words", back1.ok ? v1.notLanded.join(", ") : back1.error);
  if (v1) for (const p of v1.permits) console.log(`      ${p.permitType} permit ${p.country}: ${p.landed ? `in Leon, status ${p.status ?? "?"}` : p.error}`);
  const ppl1 = await readPeople(gql, flightNid);
  ok(ppl1.ok && ppl1.crew.length === 1 && ppl1.crew[0].nid === crewNid[0] && ppl1.pax.join() === String(contact?.contactNid), "the flight has our captain and our passenger", ppl1.error ?? `${ppl1.crew?.length} crew, ${ppl1.pax?.length} passengers`);
  if (!back1.ok || !ppl1.ok || !crewNid[1] || !contact2) throw new Error("stop");
  // what the agent keeps on the request as its own (service.mjs, review.v2.made); ops' item and permit are not in it
  const made = { services: services.slice(0, 2).map((s) => ({ nid: s.nid, label: s.label, remark: s.remark, statusId: back1.checklist.find((i) => Number(i.cdNid) === Number(s.nid))?.csId ?? null })), permits: p1.map((x, i) => ({ legPermitNid: x.legPermitNid, permitType: permits[i].permitType, country: permits[i].country, status: back1.permits?.find((y) => String(y.legPermitNid) === String(x.legPermitNid))?.status ?? null })), crew: [crewNid[0]] };
  const autoBefore = back1.checklist.filter((i) => ![...services, opsItem].some((s) => Number(s.nid) === Number(i.cdNid)));

  step("7 · UPDATE the same flight");
  const before = await readFlight(gql, flightNid);
  const request = { flightNo, departure: adep, arrival: ades2, std: iso(t0 + 3600_000), sta: iso(t0 + 3 * 3600_000), registration: acft.registration };
  const ch = before.ok ? changeList(before.flight, request) : { changes: [] };
  console.log(`      changes: ${ch.changes.map((c) => `${c.label} ${c.from} → ${c.to}`).join(" · ") || "none"}`);
  ok(ch.changes.some((c) => c.key === "std") && ch.changes.some((c) => c.key === "arrival"), "the change list shows the new time and destination");
  const up = await updateFlight(gql, flightUpdateInput(flightNid, ch.changes, { values: request }));
  ok(up.ok, "Leon took the update", up.error);
  // the corrected request keeps service 1 and the landing permit, asks for service 3, and no longer for service 2 and the overflight permit
  const asked = { services: [services[0], services[2]], permits: [permits[0]] };
  const sp = planServices(asked, back1, made), cp = planCrew([{ nid: crewNid[1], posNid }], ppl1.crew, made), pp = planPax([contact2.contactNid], ppl1.pax);
  for (const c of extraChanges({ services: sp, crew: cp, crewNow: ppl1.crew, pax: pp })) console.log(`      changes: ${c.label}: ${c.kind === "services" ? `add ${c.added.join(", ")}; take off ${c.removed.join(", ")}` : `${c.added} added, ${c.removed} removed`}`);
  ok(sp.removeServices.length === 1 && sp.removePermits.length === 1 && sp.newPermits.length === 0 && sp.write.length === 1, "the plan takes off exactly one service and one permit, and makes no second permit");
  const s2 = await createServices(gql, flightNid, sp.write); ok(s2.ok, "one more service was added", s2.error);
  const rs = await removeServices(gql, flightNid, sp.removeServices.map((x) => x.nid)); ok(rs.ok, "Leon took the removal of the dropped service", rs.error);
  for (const x of sp.removePermits) { const d = await deletePermit(gql, x.legPermitNid); ok(d.ok, "Leon took the removal of the dropped permit", d.error); }
  const un = await unassignCrew(gql, flightNid, cp.remove); ok(un.ok, "the first captain was taken off", un.error);
  const as = await assignCrew(gql, flightNid, cp.assign); ok(as.ok, "the second captain was assigned", as.error);
  { const m2 = matchPerson({ kind: "pax", ...person2 }, await candidates(person2)); ok(m2.decision === "same_person" && m2.candidates.length === 1, "the other passenger is found once in the address book"); const al = await addList(contact2); const on = (al.data?.passengerList?.addPassengersToList?.passengerContactList ?? []).map((x) => Number(x.contact?.contactNid));
    ok(on.includes(Number(contact2.contactNid)), "the corrected passenger is on the flight", errOf(al)); const extra = on.filter((n) => n !== Number(contact2.contactNid)); console.log(`      Leon ${extra.length ? "ADDED to" : "REPLACED"} the list`);
    if (extra.length) { const d = await gql(`mutation($f:FlightNid!,$c:[ContactNid]){ passengerList{ removePassengersFromList(flightNid:$f, passengerContactList:$c){ count passengerContactList{ contact{ contactNid } } } } }`, { f: Number(flightNid), c: extra }); ok((d.data?.passengerList?.removePassengersFromList?.passengerContactList ?? []).length === 1, "Leon took off the dropped passenger", errOf(d)); } }

  step("8 · the SAME flight changed, and there is no second one");
  const after = await readFlight(gql, flightNid);
  ok(after.ok && String(after.flight.nid) === String(flightNid) && after.flight.ades === ades2 && Date.parse(after.flight.std) === Date.parse(request.std), "the flight with the same id has the new time and destination", after.ok ? `${after.flight.ades} ${after.flight.std}` : after.error);
  ok(after.ok && before.ok && after.flight.tripNumber === before.flight.tripNumber, `it is still trip ${after.flight?.tripNumber ?? "?"}`);
  const fl = await gql(`query($f:FlightFilter!){ flightList(filter:$f){ flightNid flightNo isCnl notes{ ops } } }`, { f: { timeInterval: { start: iso(t0 - 86400_000).slice(0, 19), end: iso(t0 + 2 * 86400_000).slice(0, 19) }, isCnl: false } });
  const ours = (fl.data?.flightList ?? []).filter((f) => String(f.notes?.ops ?? "").includes(MARK) || f.flightNo === flightNo);
  ok(!fl.errors && ours.length === 1 && String(ours[0].flightNid) === String(flightNid), "Leon holds exactly one flight with our marker", fl.errors ? errOf(fl) : `${ours.length} found`);
  const back2 = await readServices(gql, flightNid); const v2 = back2.ok ? verifyLanded(asked, back2) : null; const onList = (nid) => back2.ok && back2.checklist.find((i) => Number(i.cdNid) === Number(nid));
  ok(back2.ok && v2.notLanded.length === 0, "the two services and the permit still asked for are on the flight", back2.ok ? v2.notLanded.join(", ") : back2.error);
  ok(back2.ok && !onList(services[1].nid) && !back2.permits?.some((p) => String(p.legPermitNid) === String(p1[1].legPermitNid)), "the dropped service and the dropped permit are gone");
  ok(onList(opsItem.nid)?.comment === opsItem.remark && back2.permits?.some((p) => String(p.legPermitNid) === String(opsPermit.legPermitNid)), "ops' own service and permit are still there, unchanged");
  ok(autoBefore.every((i) => onList(i.cdNid)), `Leon's own ${autoBefore.length} checklist items are still there`);
  const ppl2 = await readPeople(gql, flightNid);
  ok(ppl2.ok && ppl2.crew.length === 1 && ppl2.crew[0].nid === crewNid[1] && ppl2.crew[0].posNid === posNid, "the second captain replaced the first", ppl2.error ?? `${ppl2.crew?.length} crew`);
  ok(ppl2.ok && ppl2.pax.join() === String(contact2.contactNid), "the second passenger replaced the first", ppl2.error ?? `${ppl2.pax?.length} passengers`);
  console.log(`\n      NEW flights notice: look in the sandbox's notification history for trip ${after.flight?.tripNumber ?? "?"} — did Leon send its "NEW flights" mail for this API-made flight? (2.8: no API call for it is known)`);
} catch (e) { if (e.message !== "stop") { fail++; console.log(`STOPPED  ${String(e.message).slice(0, 200)}`); } }
if (cleanup) { if (flag("keep")) console.log("\n── 9 · --keep: left in the sandbox (it is wiped at 03:00 UTC)"); else await cleanup().catch((e) => { fail++; console.log(`FAIL  clean-up stopped  · ${String(e.message).slice(0, 160)}`); }); }
/** Takes away what this run made, each thing on its own so one refusal does not stop the rest. Only ids this run got from Leon. */
async function cleanUp(left) {
  step("9 · clean up");
  const say = (what, r, good) => { console.log(`      ${what}: ${good ? "removed" : `NOT removed (${errOf(r) || "no confirmation"})`}`); if (!good) fail++; };
  if (left.flight) {
    const on = await readPeople(gql, left.flight); if (on.ok && on.crew.length) { const u = await unassignCrew(gql, left.flight, on.crew.map((c) => c.nid)); say("crew on the flight", u, u.ok); }
    const b = await readServices(gql, left.flight); for (const p of b.ok ? b.permits ?? [] : []) { const d = await deletePermit(gql, p.legPermitNid); say(`permit ${p.permitType} ${p.country}`, d, d.ok); }
    const del = await gql(`mutation($n:FlightNid!){ flightDelete(flightNid:$n) }`, { n: Number(left.flight) }); say("flight", del, !!del.data?.flightDelete);
  }
  for (const ext of left.crew) { const d = await gql(`mutation($e:CrewMemberExternalIdScalar!){ crewMember{ deleteUsingExternalId(externalId:$e){ __typename } } }`, { e: ext }); say(`crew member ${ext}`, d, d.data?.crewMember?.deleteUsingExternalId?.__typename === "NonNullCrewMemberValue"); }
  for (const c of left.contacts) { const d = await gql(`mutation($c:ContactNid!){ phonebook{ deleteContact(contactNid:$c){ ... on NonNullBooleanValue{ value } ... on ErrorList{ errorList{ message } } } } }`, { c: Number(c) }); say(`contact ${c}`, d, d.data?.phonebook?.deleteContact?.value === true); }
}
console.log(`\n${fail ? `${fail} FAILED` : "ALL PASSED"} · ${pass} pass · ${writes} writes ${REHEARSE ? "REHEARSED against an invented Leon (nothing was sent anywhere)" : `sent to ${HOST}`}`);
process.exit(fail ? 1 : 0);
