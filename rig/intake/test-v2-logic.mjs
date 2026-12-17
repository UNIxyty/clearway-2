// Flight Intake v2 logic (2026-12-13): the pure modules in agent/lib/intake/v2 and the trip-number words. No Leon, no
// database, no model. Every name, passport and flight here is invented.
//   node rig/intake/test-v2-logic.mjs
import { compareAttachment, useAttachment, clock } from "../../agent/lib/intake/v2/attachment-compare.mjs";
import { checkAircraft, mtowKg, TYPE_FROM_LEON_REMARK } from "../../agent/lib/intake/v2/aircraft-check.mjs";
import { matchPerson, matchPeople, sameName } from "../../agent/lib/intake/v2/person-match.mjs";
import { findLeonMatches, changeList } from "../../agent/lib/intake/v2/leon-match.mjs";
import { tripWord, tripWords, NOT_READ } from "../../agent/lib/intake/trip-number.mjs";
import { sourcesCheck, sourceSwitch, aircraftChecks, aircraftBlockers, legRemarks, isoDay, flightTypeOf, FLIGHT_TYPES, legSendExtras, icaoTypeOf, mtowFromText, aircraftCheck } from "../../agent/lib/intake/v2/page.mjs";
let failures = 0; const ok = (c, what, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${what}${d ? `  · ${d}` : ""}`); if (!c) failures += 1; };

// ── 2.2 attachments against the email ──
const email = { flightNumber: "RIG 101", departure: "EVRA", arrival: "LFPB", date: "2026-12-20", std: "08:40", sta: "11:15", registration: "YL-RIG", crew: ["Anna Rigtest", "Boris Invented"], passengers: 4 };
let c = compareAttachment(email, { flightNumber: "RIG101", departure: "evra", arrival: "LFPB", date: "2026-12-20", std: "0840Z", sta: "2026-12-20T11:15:00Z", registration: "YLRIG", crew: ["RIGTEST Anna", "INVENTED Boris"], passengers: 4 });
ok(c.verdict === "matches" && c.label === "Info matches" && c.rows.length === 8 && c.rows.every((r) => r.state === "same"), "a GENDEC that says the same in other spellings: Info matches, all eight fields", c.rows.filter((r) => r.state !== "same").map((r) => r.key).join(","));
c = compareAttachment(email, { flightNumber: "RIG102", departure: "EVRA", arrival: "LFPG", date: "2026-12-21", std: "09:40", sta: "11:15", registration: "YL-RIH", crew: ["Anna Rigtest", "Carl Other"], passengers: 5 });
ok(c.verdict === "discrepancy" && c.label === "Discrepancy" && c.discrepancies.map((r) => r.key).join() === "flightNumber,route,date,std,registration,crew,passengers", "every differing field is in the list, and the equal one (STA) is not", c.discrepancies.map((r) => r.key).join());
ok(/1 name differ/.test(c.rows.find((r) => r.key === "crew").note) && !/Carl|Boris/.test(JSON.stringify(c)), "a differing crew name is counted, never printed");
ok(c.rows.find((r) => r.key === "passengers").note === "4 in the email, 5 in the file", "a passenger count that differs says both counts");
c = compareAttachment(email, { departure: "EVRA", arrival: "LFPB", passengers: 4 });
ok(c.verdict === "matches" && c.rows.find((r) => r.key === "std").state === "only_email" && c.rows.find((r) => r.key === "route").state === "same", "a value only one side gives is not a discrepancy, and the row says which side");
ok(compareAttachment({}, {}).verdict === "nothing_to_compare", "two empty sides: nothing to compare, not a match");
ok(clock("0840") === "08:40" && clock("8:05") === "08:05" && clock("2575") === null && clock("soon") === null, "times are read as HH:MM, or not at all");
let u = useAttachment(email, { flightNumber: "RIG102", arrival: "LFPG", std: "0840Z", passengers: ["P One", "P Two", "P Three", "P Four", "P Five"] });
ok(u.values.flightNumber === "RIG102" && u.values.arrival === "LFPG" && u.values.departure === "EVRA" && u.values.registration === "YL-RIG", "Use this file instead: the file's values replace, what it does not give is kept");
ok(u.changed.map((x) => `${x.key}:${x.from}>${x.to}`).join() === "flightNumber:RIG 101>RIG102,arrival:LFPB>LFPG,passengers:4>5", "…and what changed is listed (an equal time in another spelling is not a change)", u.changed.map((x) => `${x.key}:${x.from}>${x.to}`).join());

// ── 2.4 aircraft type and MTOW against Leon ──
const fleet = [{ registration: "YL-RIG", type: "GLF5", mtowKg: 41277 }, { registration: "YL-RIH", type: "C56X", mtowKg: 9163 }];
let a = checkAircraft({ registration: "yl rig" }, fleet);
ok(a.known && a.type.value === "GLF5" && a.type.source === "leon_fleet" && a.type.label === "From Leon fleet" && a.remarks.join() === TYPE_FROM_LEON_REMARK && !a.blocking, "no type in the request: from Leon's fleet, marked, with the remark, nothing blocked");
ok(TYPE_FROM_LEON_REMARK === "RMK/TYPE FROM LEON, NOT GIVEN IN REQUEST", "the remark is the words ops gave");
a = checkAircraft({ registration: "YL-RIG", type: "GLF5", mtow: "41.3 t" }, fleet);
ok(!a.blocking && a.checks.length === 0 && a.type.source === "request" && a.remarks.length === 0, "type and a rounded MTOW that agree with Leon: no check, no remark");
a = checkAircraft({ registration: "YL-RIG", type: "GLF4", mtow: "33 200 kg" }, fleet);
ok(a.blocking && a.checks.length === 2 && a.checks[0].request === "GLF4" && a.checks[0].leon === "GLF5" && a.checks[1].request === "33200 kg" && a.checks[1].leon === "41277 kg", "a different type and MTOW: two red checks with both values, Create in Leon blocked", JSON.stringify(a.checks));
a = checkAircraft({ registration: "YL-RIG", type: "GLF4", mtow: "33 200 kg" }, fleet, { type: "leon" });
ok(a.blocking && a.type.value === "GLF5" && a.type.check.state === "confirmed", "confirming one of two still blocks");
a = checkAircraft({ registration: "YL-RIG", type: "GLF4", mtow: "33 200 kg" }, fleet, { type: "leon", mtow: "request" });
ok(!a.blocking && a.type.value === "GLF5" && a.mtow.value === 33200 && a.remarks.length === 0, "both confirmed: unblocked, each side as the person chose, and no 'type from Leon' remark (the request did give one)");
a = checkAircraft({ registration: "YL-NEW", type: "C56X" }, fleet);
ok(!a.known && a.type.source === "request" && !a.blocking, "a registration Leon's fleet does not have: nothing to compare with, the request's type stands");
ok(mtowKg("39,600 lb") === 17962 && mtowKg("17.9 t") === 17900 && mtowKg("17 962 kg") === 17962 && mtowKg(9163) === 9163 && mtowKg("heavy") === null, "weights are read in kg, tonnes and pounds", `${mtowKg("39,600 lb")}`);

// ── 2.6 crew and passengers: match before adding ──
const P = { kind: "pax", given: "Anna Maria", surname: "Rigtest", dateOfBirth: "1980-02-03", nationality: "LVA", passport: { number: "RT 000001", expiry: "2030-01-01" } };
const C1 = { id: 11, name: "Anna", surname: "RIGTEST", dateOfBirth: "1980-02-03", nationality: "LVA", passports: [{ id: 501, number: "RT000001", expiry: "2030-01-01" }] };
const C2 = { id: 12, name: "Anna", surname: "Rigtest", dateOfBirth: "1980-02-03", nationality: "LVA", passports: [{ id: 502, number: "RT000009", expiry: "2027-05-05" }] };
const C3 = { id: 13, name: "Anne", surname: "Rigtest", dateOfBirth: "1980-02-03", nationality: "LVA", passports: [] };
ok(sameName(P, C1) && !sameName(P, C3) && !sameName({ given: "Anna", surname: "" }, { name: "Anna", surname: "Other" }), "names match across order, case and a missing middle name; one shared word is not a match");
let m = matchPerson(P, [C1, C3]);
ok(m.decision === "same_person" && m.selected === 11 && m.candidates.length === 1 && m.candidates[0].passportId === 501, "one name match agreeing on date of birth and passport: pre-selected as the same person");
m = matchPerson(P, [C1, C2]);
ok(m.decision === "choose" && m.selected === null && m.candidates.length === 2 && m.candidates[0].id === 11 && m.candidates[0].strong && !m.candidates[1].strong, "Leon holds the person twice: both are candidates, nothing is pre-selected, the person picks");
m = matchPerson(P, [C2]);
ok(m.decision === "choose" && m.selected === null && m.candidates[0].conflicts.join() === "passportNumber" && m.addNew.allowed && !m.addNew.optional, "one match whose passport differs: the person picks it or Add as new");
m = matchPerson({ ...P, passport: null }, [C1]);
ok(m.decision === "choose" && m.candidates[0].agrees.passportNumber === "unknown", "no passport in the request: never pre-selected on the name and birth date alone");
m = matchPerson(P, []);
ok(m.decision === "add_new" && m.candidates.length === 0, "no match: added as new");
m = matchPerson({ ...P, kind: "crew" }, []);
ok(m.decision === "add_new" && m.addNew.optional === true, "crew with no match: adding new is allowed but optional");
const all = matchPeople([P, { ...P, kind: "crew", surname: "Crewtest" }, { ...P, surname: "Twotest" }], (p) => (p.surname === "Rigtest" ? [C1] : p.surname === "Twotest" ? [{ ...C1, id: 21, surname: "Twotest" }, { ...C2, id: 22, surname: "Twotest" }] : []));
ok(all.people.map((x) => x.decision).join() === "same_person,add_new,choose" && all.toChoose === 1 && all.blocking, "a leg: one same, one new, one to choose; the choice blocks");
ok(!JSON.stringify(matchPerson(P, [C1, C2])).match(/RT ?0000|1980|Rigtest|Anna/i), "the answer carries ids and agree/differ marks only: no name, birth date or passport number");

// ── 2.7 already in Leon ──
const leon = [
  { nid: 9001, tripNid: 70, tripNumber: "12-2026/43", flightNo: "RIG101", std: "2026-12-20T08:40:00Z", sta: "2026-12-20T11:15:00Z", registration: "YL-RIG", adep: "EVRA", ades: "LFPB" },
  { nid: 9002, tripNid: 70, tripNumber: "12-2026/43", flightNo: "RIG102", std: "2026-12-20T15:00:00Z", sta: "2026-12-20T17:30:00Z", registration: "YL-RIG", adep: "LFPB", ades: "EVRA" },
  { nid: 9003, tripNid: 71, tripNumber: "12-2026/51", flightNo: "RIG101", std: "2026-12-22T08:40:00Z", sta: "2026-12-22T11:15:00Z", registration: "YL-RIG", adep: "EVRA", ades: "LFPB" },
  { nid: 9004, tripNid: 72, tripNumber: null, flightNo: "RIG201", std: "2026-12-20T10:00:00Z", sta: "2026-12-20T12:00:00Z", registration: "YL-RIG", adep: "EVRA", ades: "LFPB", isCnl: true },
];
let f = findLeonMatches({ registration: "YLRIG", departure: "EVRA", arrival: "LFPB", std: "2026-12-20T10:10:00Z" }, leon);
ok(f.length === 1 && f[0].flight.nid === 9001 && f[0].by === "registration_route_time" && f[0].name === "trip 12-2026/43", "registration + route + time window finds the flight whose time moved, named by trip number; another day's and a cancelled one are not matches", f.map((x) => x.name).join());
f = findLeonMatches({ leonFlightId: 9003, registration: "YL-RIG", departure: "EVRA", arrival: "LFPB", std: "2026-12-20T08:40:00Z" }, leon);
ok(f.length === 2 && f[0].by === "leon_id" && f[0].tripNumber === "12-2026/51" && f[1].flight.nid === 9001, "a Leon ID match comes first, whatever its time");
ok(!f.some((x) => /900\d/.test(x.name)), "a match's name never holds the internal id");
ok(findLeonMatches({ registration: "YL-RIG", departure: "EVRA", arrival: "LFPB", std: "2026-12-20T08:40:00Z" }, [{ ...leon[0], tripNumber: null }])[0].name === "trip number not read", "a flight whose trip number was not read says so, without its id");
let ch = changeList({ ...leon[0], crew: ["c1", "c2"], passengers: ["p1"], services: ["Handling ADES", "Crew hotel"] }, { flightNo: "RIG 101", departure: "EVRA", arrival: "LFPG", std: "2026-12-20T09:40:00Z", sta: "2026-12-20T12:15:00Z", registration: "YL-RIH", crew: ["c1", "c3"], passengers: ["p1", "p2"], services: ["Handling ADES", "VIP lounge"] });
ok(ch.changes.map((x) => x.key).join() === "arrival,std,sta,registration,crew,passengers,services" && !ch.nothing, "a correction's change list: route, times, aircraft, crew, passengers, services; the equal flight number is not in it", ch.changes.map((x) => x.key).join());
ok(ch.changes.find((x) => x.key === "std").from === "2026-12-20 08:40Z" && ch.changes.find((x) => x.key === "std").to === "2026-12-20 09:40Z" && ch.changes.find((x) => x.key === "passengers").added === 1 && ch.changes.find((x) => x.key === "services").added.join() === "VIP LOUNGE", "each change says from and to; people as counts, services by name");
ch = changeList(leon[0], { flightNo: "RIG101", departure: "EVRA", arrival: "LFPB", std: "2026-12-20T08:40:00Z" });
ok(ch.nothing, "nothing changed, and a field the request does not give (STA, crew) is not a change");

// ── the page's own logic (v2/page.mjs) ──
{
  const fld = (key, value, o = {}) => ({ key, value, label: key, kind: "x", state: "extracted", ...o });
  const mk = (index, o) => ({ index, removed: false, extra: o.extra ?? [], aircraftConfirm: o.confirm, fields: [fld("flightNumber", o.no ?? ""), fld("departure", o.dep, { airport: { iata: o.depIata ?? null } }), fld("arrival", o.arr, { airport: { iata: o.arrIata ?? null } }), fld("date", "20 Dec 2026"), fld("std", o.std), fld("sta", "11:15"), fld("aircraftType", o.type ?? "", o.type ? {} : { state: "not_given" }), fld("registration", "YL-RIG", { aircraft: o.leon === null ? undefined : { nid: 1, type: o.leon ?? "GLF5" } }), fld("crewCount", "2"), fld("paxTotal", String(o.pax ?? 4))] });
  const review = { legs: [mk(0, { no: "RIG101", dep: "EVRA", arr: "LFPB", depIata: "RIX", std: "08:40" }), mk(1, { dep: "LFPB", arr: "EVRA", arrIata: "RIX", std: "16:00", type: "GLF4" })] };
  const roles = [{ id: "a1", name: "g1.pdf", role: "supporting", inline: false }, { id: "a2", name: "g2.pdf", role: "supporting", inline: false }, { id: "a3", name: "logo.png", role: "noise", inline: false }, { id: "a4", name: "scan.pdf", role: "unreadable", inline: false }];
  const facts = { "g1.pdf": [{ departure: "RIX", arrival: "LFPB", date: "20DEC", registration: "YLRIG", stdUtc: "0840Z", staUtc: null, crewTotal: 2, paxTotal: 4 }], "g2.pdf": [{ departure: "LFPB", arrival: "EVRA", date: "2026-12-20", registration: "YL-RIG", stdUtc: "1700Z", staUtc: null, crewTotal: 2, paxTotal: 3 }] };
  let sc = sourcesCheck(review, roles, facts);
  ok(sc.main.kind === "email" && sc.files.map((f) => f.state).join() === "matches,discrepancy,not_compared,not_compared" && sc.files[1].differences === 2 && sc.files[1].rows.map((r) => `${r.leg}:${r.key}`).join() === "2:std,2:passengers", "sources: a GENDEC written with IATA codes and no year matches; the other differs in STD and passengers; a logo and an unreadable scan are not compared", JSON.stringify(sc.files.map((f) => [f.state, f.differences])));
  ok(sc.files[1].rows[0].email === "16:00" && sc.files[1].rows[0].file === "17:00" && sc.files[0].canUse && !sc.files[2].canUse, "…each difference gives the email's value and the file's; only a compared file can be used instead");
  const sw = sourceSwitch(review, facts["g2.pdf"]);
  ok(sw.edits.map((e) => `${e.legIndex}:${e.key}=${e.value}`).join() === "1:std=17:00,1:paxTotal=3" && sw.changed.length === 2 && sw.emailValues[1].std === "16:00", "Use this file instead: only what the file says differently is written, and the email's values are kept for the way back", sw.edits.map((e) => `${e.key}=${e.value}`).join());
  ok(sourceSwitch(review, facts["g1.pdf"]).edits.length === 0, "a file that agrees changes nothing (its IATA code is the same airport, not a new value)");
  const after = { ...review, v2src: { attachmentId: "a2", name: "g2.pdf", by: "x", at: "t", emailValues: sw.emailValues, changed: sw.changed } };
  sc = sourcesCheck(after, roles, facts);
  ok(sc.main.kind === "attachment" && sc.files[1].state === "main" && sc.switched.changed.length === 2, "after the switch the file is the main source and what changed is kept");
  ok(isoDay("14DEC", "2026-12-20") === "2026-12-14" && isoDay("14 Dec 2026") === "2026-12-14" && isoDay("14.12.2026") === "2026-12-14" && isoDay("14DEC") === null && isoDay("soon") === null, "a date as written is read, with the leg's year when it gives none");
  const ac = aircraftChecks(review);
  ok(ac[0].type.value === "GLF5" && ac[0].type.source === "leon_fleet" && ac[0].remarks.join() === TYPE_FROM_LEON_REMARK && !ac[0].blocking && ac[1].blocking && ac[1].checks[0].request === "GLF4", "aircraft: leg 1's missing type comes from Leon with the remark; leg 2's GLF4 against Leon's GLF5 blocks");
  ok(aircraftBlockers(review).join() === "Leg 2: aircraft type differs from Leon (the request says GLF4, Leon has GLF5). Confirm which is right." && legRemarks(review.legs[0]).length === 1, "the blocker is one sentence with both values");
  const done = { legs: [review.legs[0], { ...review.legs[1], aircraftConfirm: { type: { choose: "request" } } }] };
  ok(aircraftBlockers(done).length === 0 && aircraftChecks(done)[1].type.value === "GLF4", "a person's confirmation opens the send and keeps the value they chose");
  ok(aircraftBlockers({ legs: [{ ...review.legs[1], inLeon: true }] }).length === 0 && aircraftBlockers({ legs: [mk(0, { dep: "A", arr: "B", std: "1", type: "GLF4", leon: null })] }).length === 0, "a leg already in Leon, or a registration Leon's fleet does not have, blocks nothing");
  ok(flightTypeOf("private") === "Private · G" && flightTypeOf("Positioning flight") === "Ferry / positioning · X" && flightTypeOf("air ambulance") === "Medical · M" && flightTypeOf("charter") === "Non-scheduled commercial · N" && flightTypeOf("scheduled") === "Scheduled · S" && flightTypeOf("") === null && flightTypeOf("hmm") === null && FLIGHT_TYPES.length === 5, "the request's words for the flight type become one of the page's five options, or nothing");
}

{
  const L = (type, ft, leonType = "GLF5") => ({ index: 0, fields: [{ key: "aircraftType", value: type, state: type ? "extracted" : "not_given" }, { key: "registration", value: "YL-RIG", aircraft: { nid: 1, type: leonType } }], extra: ft ? [{ key: "flightType", value: ft }] : [] });
  const off = legSendExtras(L("", "private"), "NOTE", false), on = legSendExtras(L("", "private"), "NOTE", true);
  ok(off.note === "NOTE" && Object.keys(off.payload).length === 0, "v2 writes off: the flight is built exactly as before (no remark, no flight type)");
  ok(on.note === `${TYPE_FROM_LEON_REMARK}\n\nNOTE` && on.payload.icaoType === "G", "v2 writes on: the remark stands before the OPS note, and Leon gets its own flight-type code");
  ok(legSendExtras(L("GLF5", ""), "", true).note === "" && !("icaoType" in legSendExtras(L("GLF5", ""), "", true).payload), "a type the request gave adds no remark; an unknown flight type sends nothing");
  ok(["Private · G", "Non-scheduled commercial · N", "Scheduled · S", "Ferry / positioning · X", "Medical · M"].map((v) => icaoTypeOf(L("", v))).join("") === "GNSXM", "each option carries Leon's code");
}

{
  ok(mtowFromText("A/C EC-ZZL, MTOW: 39,600 lb, crew 2") === "39,600 lb" && mtowFromText("Max take-off weight 17.9 t") === "17.9 t" && mtowFromText("mtow 21863KG") === "21863 KG", "the request's MTOW is read by rule, with its own unit");
  ok(mtowFromText("fuel 3,000 kg") === null && mtowFromText("MTOW 9163 kg and MTOW 21863 kg") === null && mtowFromText("MTOW 21863 kg", "MTOW: 21,863 kg") === "21863 kg" && mtowFromText("MTOW: TBA") === null, "no MTOW, two different ones or TBA: nothing; the same one twice: that one");
  const W = (mtow, leonKg) => ({ index: 0, fields: [{ key: "registration", value: "YL-RIG", aircraft: { nid: 1, type: "C56X", mtowKg: leonKg } }, { key: "aircraftType", value: "C56X", state: "extracted" }], extra: mtow ? [{ key: "mtow", value: mtow }] : [] });
  let c = aircraftCheck(W("20,200 lb", 20200));
  ok(c.blocking && c.checks[0].request === "20,200 lb (9163 kg)" && c.checks[0].leon === "20200 kg" && /pounds entered as kilograms in Leon/.test(c.checks[0].hint), "a Leon weight that is pounds labelled kilograms blocks, shows both with units, and says what it looks like", JSON.stringify(c.checks[0]));
  ok(!aircraftCheck(W("20,200 lb", 9163)).blocking && !aircraftCheck(W(null, 9163)).blocking && !aircraftCheck(W("9163 kg", undefined)).blocking, "the same weight in pounds, no weight in the request, or none in Leon: nothing to confirm");
  c = aircraftCheck({ ...W("20,200 lb", 20200), aircraftConfirm: { mtow: { choose: "request" } } }); ok(!c.blocking && c.mtow.value === 9163, "the person may confirm either side");
  ok(aircraftCheck(W("12000 kg", 9163)).checks[0].hint === null, "an ordinary difference gets no guess about units");
}

{
  // the review keeps a clock value and the instant apart; the matcher needs the instant
  const { readFileSync } = await import("node:fs"); const src = readFileSync(new URL("../../agent/lib/intake/v2/leon/service.mjs", import.meta.url), "utf8");
  const instant = new Function(`${src.match(/const instant = [^\n]+/)[0]} return instant;`)();
  const L = { fields: [{ key: "std", value: "09:30", utc: "2026-12-20T09:30:00Z" }, { key: "sta", value: "11:20" }] };
  ok(instant(L, "std") === "2026-12-20T09:30:00Z" && instant(L, "sta") === undefined, "a leg's time goes to the Leon matcher as an instant, never as the clock on the page");
  ok(findLeonMatches({ registration: "YL-RIG", departure: "EVRA", arrival: "LFPB", std: instant(L, "std") }, leon).length === 1 && findLeonMatches({ registration: "YL-RIG", departure: "EVRA", arrival: "LFPB", std: "09:30" }, leon).length === 0, "…with it the flight is found; with the clock it never was");
}

// ── trip numbers ──
ok(tripWord("11-2026/43") === "trip 11-2026/43" && tripWord(null) === NOT_READ, "a flight is named by its trip number, or says the number was not read");
ok(tripWords(["11-2026/43", "11-2026/43"]) === "trip 11-2026/43" && tripWords(["11-2026/43", "11-2026/44", null]) === "trips 11-2026/43, 11-2026/44 and 1 more (trip number not read)" && tripWords([null, null]) === "2 flights (trip number not read)" && tripWords(undefined) === NOT_READ, "several flights: unique trip numbers, the unread ones counted");

console.log(`\n${failures ? `${failures} FAILED` : "ALL PASSED"}`);
process.exit(failures ? 1 : 0);
