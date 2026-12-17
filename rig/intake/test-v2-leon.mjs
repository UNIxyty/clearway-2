// Flight Intake v2, the Leon side (agent/lib/intake/v2/leon): the suggestion matcher, the catalogue's shape, and the
// write + read-back code against an in-memory stand-in for Leon's GraphQL. Invented data only. No network, no rig.
//   node rig/intake/test-v2-leon.mjs
import { suggestService, classify, permitIn, tokens } from "../../agent/lib/intake/v2/leon/service-suggest.mjs";
import { shapeDefinitions } from "../../agent/lib/intake/v2/leon/catalogue.mjs";
import { createServices, createPermits, readServices, verifyLanded, remarkFor, permitInput, flightUpdateInput, flightFieldCount, updateFlight, readFlight, _clearPermitSchema } from "../../agent/lib/intake/v2/leon/leon-writes.mjs";
import { v2Writes, V2_FLAG } from "../../agent/lib/intake/v2/leon/flag.mjs";
import { changeList } from "../../agent/lib/intake/v2/leon-match.mjs";

let pass = 0, fail = 0;
const ok = (c, name, extra = "") => { if (c) pass++; else { fail++; console.log(`FAIL  ${name}${extra ? `  · ${extra}` : ""}`); } };

// ── the flag ──
delete process.env[V2_FLAG]; ok(v2Writes() === false, "the flag is off when unset");
process.env[V2_FLAG] = "1"; ok(v2Writes() === false, 'the flag is off for anything but "true"');
process.env[V2_FLAG] = "true"; ok(v2Writes() === true, "the flag is on for true"); delete process.env[V2_FLAG];

// ── catalogue + classify ──
const defs = shapeDefinitions([
  { nid: 1, label: "Handling ADEP", section: "Handling", enableForUse: true, statuses: [{ checklistStatusId: "RQS", caption: " Requested " }], defaultStatus: { checklistStatusId: "QSM" } },
  { nid: 2, label: "Handling ADES", section: "Handling", enableForUse: true },
  { nid: 3, label: "VIP lounge ADEP", enableForUse: true }, { nid: 4, label: "VIP lounge ADES", enableForUse: true },
  { nid: 5, label: "Crew hotel", enableForUse: true }, { nid: 6, label: "Crew transport", enableForUse: true },
  { nid: 7, label: "Catering", enableForUse: true }, { nid: 8, label: "Fuel", enableForUse: true },
  { nid: 9, label: "Landing permit", enableForUse: true }, { nid: 10, label: "Overflight permits", enableForUse: true },
  { nid: 11, label: "Retired item", enableForUse: false },
]);
ok(defs.length === 10 && !defs.some((d) => d.nid === 11), "a definition switched off in Leon is not offered");
ok(defs[0].where === "adep" && defs[1].where === "ades" && defs[4].where === null, "ADEP / ADES read from the label");
ok(defs.find((d) => d.nid === 9).permit === "landing" && defs.find((d) => d.nid === 10).permit === "overflight", "permit lines are marked");
ok(defs[0].statuses[0].caption === "Requested" && defs[0].defaultStatus === "QSM", "statuses and the default are kept");
ok(classify({ label: "Slot DEP/ARR" }).where === null, "a label naming both airports is not airport-specific");

// ── suggestions (the report's four that never landed) ──
const C = [{ code: "KAZ", name: "Kazakhstan" }, { code: "ARE", name: "United Arab Emirates" }];
let s = suggestService("Landing permit Kazakhstan", defs, { countries: C });
ok(s.suggestion?.kind === "permit" && s.suggestion.permitType === "landing" && s.suggestion.country?.code === "KAZ" && !s.needsChoice, "a landing permit with its country", JSON.stringify(s.suggestion));
s = suggestService("OVF permission required", defs, { countries: C });
ok(s.suggestion?.kind === "permit" && s.suggestion.permitType === "overflight" && s.needsChoice && /country/.test(s.why), "an overflight permit without a country must be chosen");
s = suggestService("Overflight permit for United Arab Emirates", defs, { countries: C });
ok(s.suggestion?.country?.code === "ARE", "a country of several words");
s = suggestService("VIP lounge for 3 pax", defs);
ok(s.suggestion?.kind === "service" && [3, 4].includes(s.suggestion.nid) && s.needsChoice && /which airport/.test(s.why) && s.alternatives.some((a) => [3, 4].includes(a.nid)), "an airport service that does not say which airport must be chosen", JSON.stringify(s));
s = suggestService("VIP lounge on arrival", defs);
ok(s.suggestion?.nid === 4 && !s.needsChoice, "…and is settled when the request says arrival");
s = suggestService("VIP lounge", defs, { airportHint: "adep" });
ok(s.suggestion?.nid === 3 && !s.needsChoice, "…or when the caller knows the airport");
s = suggestService("HOTAC for crew 2 nights", defs);
ok(s.suggestion?.nid === 5 && s.suggestion.level !== "low" && !s.needsChoice, "crew hotel from HOTAC", JSON.stringify(s.suggestion));
s = suggestService("Crew transfer to the hotel", defs);
ok([5, 6].includes(s.suggestion?.nid), "crew transport or hotel is close", JSON.stringify(s.suggestion));
s = suggestService("Transport for crew", defs);
ok(s.suggestion?.nid === 6, "crew transport", JSON.stringify(s.suggestion));
s = suggestService("Flowers for the cabin", defs);
ok(s.suggestion === null && s.needsChoice, "nothing close: the person chooses");
ok(!suggestService("permit", defs).alternatives.some((a) => [9, 10].includes(a.nid)) , "permit checklist lines are never offered as a service");
ok(tokens("Please arrange 2 x catering").join() === "CATERING", "request filler words and numbers are dropped");
ok(permitIn("crew hotel", C) === null, "a service that is not a permit");
ok(remarkFor("  VIP   lounge for 3 pax ", "CWY-1").startsWith("VIP lounge for 3 pax (request CWY-1") && /not actioned/.test(remarkFor("x", null)), "the remark is the request's words, marked not actioned");

// ── a stand-in Leon ──
function fakeLeon({ refuseDef = null, dropDef = null, noPermitScope = false, hang = false } = {}) {
  const flight = { flightNid: 77, tripNid: 7, flightNo: "TST101", startTimeUTC: "2026-12-20T10:00:00Z", endTimeUTC: "2026-12-20T12:00:00Z", adep: "EVRA", ades: "UAAA", reg: "YL-TST", checklist: new Map([[1, { csId: "QSM", comment: null }]]), permits: [] };
  const calls = []; let nextPermit = 500;
  const gql = async (q, v) => {
    calls.push(q.replace(/\s+/g, " ").slice(0, 60));
    if (hang) throw new Error("timeout");
    const R = (data) => ({ data, errors: null, httpStatus: 200, ms: 1 });
    if (q.includes("__type")) return noPermitScope ? { data: null, errors: [{ message: "Access denied" }], httpStatus: 200 } : R({ __type: { inputFields: [
      ...["number", "validity", "entryPoint", "exitPoint", "supplier", "notes", "permitStatus"].map((name) => ({ name, type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "String" } } })),
      { name: "revalidation", type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "Boolean" } } }, { name: "shortNotice72h", type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "Boolean" } } }, { name: "extra", type: { kind: "SCALAR", name: "String" } }] } });
    if (q.includes("addOrUpdateOpsItems")) { if (Number(v.f) !== 77) return { data: null, errors: [{ message: "Flight not found" }], httpStatus: 200 };
      if (v.i.some((x) => x.checklistDefinitionNid === refuseDef)) return { data: null, errors: [{ message: 'Checklist is locked, got invalid value "secret words"' }], httpStatus: 200 };
      for (const x of v.i) if (x.checklistDefinitionNid !== dropDef) flight.checklist.set(x.checklistDefinitionNid, { csId: x.checklistStatusId ?? "QSM", comment: x.note }); return R({ checklist: { addOrUpdateOpsItems: true } }); }
    if (q.includes("createFlightPermit")) { const p = { legPermitNid: nextPermit++, type: v.t, country: v.c, number: v.p.number, permitStatus: v.p.permitStatus, notes: v.p.notes, input: v.p }; flight.permits.push(p); return R({ flightPermits: { createFlightPermit: { legPermitNid: p.legPermitNid, number: "", permitStatus: p.permitStatus } } }); }
    if (q.includes("landingPermits")) { const out = (t) => flight.permits.filter((p) => p.type === t).map((p) => ({ legPermitNid: p.legPermitNid, number: p.number, permitStatus: p.permitStatus, notes: p.notes, country: { code: p.country } })); return R({ flight: { flightNid: 77, landingPermits: out("landing"), overflightPermits: out("overflight") } }); }
    if (q.includes("allItems")) return R({ flight: Number(v.n) === 77 ? { flightNid: 77, checklist: { allItems: [...flight.checklist].map(([cdNid, x]) => ({ cdNid, ...x })) } } : null });
    if (q.includes("flightListUpdate")) { const u = v.l[0]; if (Number(u.flightNid) !== 77) return { data: null, errors: [{ message: "Flight not found" }], httpStatus: 200 };
      if (u.startTimeUTC) flight.startTimeUTC = u.startTimeUTC; if (u.endTimeUTC) flight.endTimeUTC = u.endTimeUTC; if (u.adesCode) flight.ades = u.adesCode; if (u.adepCode) flight.adep = u.adepCode; if (u.flightNo) flight.flightNo = u.flightNo;
      return R({ flights: { flightListUpdate: [{ flightNid: 77, tripNid: 7 }] } }); }
    if (q.includes("flight(flightNid")) return R({ flight: Number(v.n) === 77 ? { flightNid: 77, tripNid: 7, flightNo: flight.flightNo, startTimeUTC: flight.startTimeUTC, endTimeUTC: flight.endTimeUTC, isCnl: false, startAirport: { code: { icao: flight.adep } }, endAirport: { code: { icao: flight.ades } }, acft: { registration: flight.reg }, trip: { tripNumber: "12-2026/7" } } : null });
    return { data: null, errors: [{ message: "unknown" }], httpStatus: 400 };
  };
  return { gql, flight, calls };
}
const chosen = { services: [{ key: "0:svc:0", nid: 3, label: "VIP lounge ADEP", remark: remarkFor("VIP lounge for 3 pax", "CWY-1") }, { key: "0:svc:1", nid: 5, label: "Crew hotel", remark: remarkFor("HOTAC for crew", "CWY-1") }, { key: "0:svc:2", nid: 6, label: "Crew transport", remark: remarkFor("Crew transfer", "CWY-1") }],
  permits: [{ key: "0:svc:3", permitType: "landing", country: "KAZ", remark: remarkFor("Landing permit Kazakhstan", "CWY-1") }, { key: "0:svc:4", permitType: "overflight", country: "ARE", remark: "x" }] };

{ _clearPermitSchema(); const L = fakeLeon();
  const a = await createServices(L.gql, 77, chosen.services); ok(a.ok && a.sent === 3, "services are created in one call");
  const b = await createPermits(L.gql, 77, chosen.permits); ok(b.length === 2 && b.every((x) => x.ok && x.legPermitNid), "two permits, each with a country, are created");
  ok(L.flight.permits[0].input.number === "" && L.flight.permits[0].input.revalidation === false && L.flight.permits[0].input.permitStatus === "RQS" && !("extra" in L.flight.permits[0].input) && /Kazakhstan/.test(L.flight.permits[0].notes), "the permit input fills what Leon requires, with the request's words as the notes");
  const back = await readServices(L.gql, 77); const v = verifyLanded(chosen, back);
  ok(back.ok && v.notLanded.length === 0 && v.services.every((x) => x.landed) && v.permits.every((x) => x.landed && x.status === "RQS"), "the read-back finds every service and permit", JSON.stringify(v.notLanded));
  ok(L.flight.checklist.get(3).comment.startsWith("VIP lounge for 3 pax"), "the request's own words are the Leon remark"); }
{ _clearPermitSchema(); const L = fakeLeon({ dropDef: 5 });
  await createServices(L.gql, 77, chosen.services); await createPermits(L.gql, 77, chosen.permits.slice(0, 1));
  const v = verifyLanded(chosen, await readServices(L.gql, 77));
  ok(v.notLanded.join("|") === "Crew hotel|Overflight permit ARE" && v.services.find((x) => x.key === "0:svc:1").landed === false && v.services.find((x) => x.key === "0:svc:0").landed === true, "a service Leon did not keep, and a permit never made, are reported", v.notLanded.join("|")); }
{ const L = fakeLeon(); const v = verifyLanded({ services: [{ key: "k", nid: 1, label: "Handling ADEP", remark: "our words" }], permits: [] }, await readServices(L.gql, 77));
  ok(v.services[0].landed === false && /without the request's words/.test(v.services[0].error), "an item Leon auto-added without our words has not landed"); }
{ const L = fakeLeon({ refuseDef: 5 }); const a = await createServices(L.gql, 77, chosen.services);
  ok(!a.ok && a.refused && /^Leon: Checklist is locked/.test(a.error) && !/secret words/.test(a.error), "a refusal is returned in Leon's words, without the value"); }
{ const L = fakeLeon({ hang: true }); const a = await createServices(L.gql, 77, chosen.services); ok(!a.ok && a.unknown === true, "no answer is unknown, never refused"); }
{ const L = fakeLeon(); const a = await createServices(L.gql, 77, [{ key: "k", nid: 3, label: "x", remark: "", statusId: "CNF" }]); ok(!a.ok && L.calls.length === 0, "a created service never carries a done status (nothing is sent)"); }
{ _clearPermitSchema(); const L = fakeLeon({ noPermitScope: true }); const b = await createPermits(L.gql, 77, chosen.permits); ok(b.every((x) => !x.ok && x.error) && !L.calls.some((c) => c.includes("createFlightPermit")), "without the permit scope no permit call is made, and it says why"); }
{ _clearPermitSchema(); const L = fakeLeon(); const b = await createPermits(L.gql, 77, [{ key: "k", permitType: "landing", country: "" }]); ok(!b[0].ok && /country/.test(b[0].error), "a permit without a country is not sent"); }
ok(JSON.stringify(permitInput([{ name: "n", type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "Int" } } }, { name: "notes", type: { kind: "SCALAR", name: "String" } }], { notes: "w" })) === '{"n":0,"notes":"w"}', "permit input: required numbers are 0, optional fields left out");

// ── update: the SAME flight ──
{ const L = fakeLeon(); const before = (await readFlight(L.gql, 77)).flight;
  const req = { flightNo: "TST101", departure: "EVRA", arrival: "UACC", std: "2026-12-20T09:00:00Z", sta: "2026-12-20T12:00:00Z", registration: "YL-TST" };
  const ch = changeList(before, req);
  ok(ch.changes.map((c) => c.key).join() === "arrival,std", "the change list names what changes", ch.changes.map((c) => c.key).join());
  const input = flightUpdateInput(77, ch.changes, { values: req });
  ok(flightFieldCount(input) === 2 && input.adesCode === "UACC" && input.startTimeUTC === "2026-12-20T09:00:00Z" && !("endTimeUTC" in input) && !("flightNo" in input), "only the changed fields are sent", JSON.stringify(input));
  const up = await updateFlight(L.gql, input); const after = (await readFlight(L.gql, 77)).flight;
  ok(up.ok && String(up.flightNid) === "77" && after.nid === before.nid && after.ades === "UACC" && after.std === "2026-12-20T09:00:00Z" && after.tripNumber === "12-2026/7", "the same flight is changed; no second flight");
  ok(!L.calls.some((c) => /createTrip|flightCreate/.test(c)), "an update never calls a create");
  const none = await updateFlight(L.gql, flightUpdateInput(77, [], { values: req })); ok(none.ok && none.nothing, "nothing to change sends nothing");
  let threw = false; try { flightUpdateInput(77, [{ key: "registration", kind: "value" }], { values: { registration: "YL-XXX" } }); } catch { threw = true; } ok(threw, "a new registration Leon does not know stops the update");
  const gone = await updateFlight(L.gql, { flightNid: 78, flightNo: "X" }); ok(!gone.ok && gone.refused, "a flight Leon does not have is a refusal"); }

console.log(`\n${fail ? `${fail} FAILED` : "ALL PASSED"} · ${pass} pass`);
process.exit(fail ? 1 : 0);
