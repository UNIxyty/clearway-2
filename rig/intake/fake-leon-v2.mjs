// An invented, stateful Leon for Flight Intake v2: one flight, its checklist, permits, crew and passengers, and an address
// book. Answers a GraphQL text with data or throws Leon's refusal. Used by rig/intake/test-v2-update.mjs and by
// scripts/leon-sandbox-proof.mjs --rehearse. Shapes follow Leon's public reference. No network; nobody in it is real.
const clone = (x) => JSON.parse(JSON.stringify(x));
const DEFS = [[1, "Handling ADEP"], [5, "Crew hotel"], [6, "Crew transport"], [7, "Catering"], [8, "Fuel"]].map(([nid, label]) => ({ nid, label, enableForUse: true, isAutoAddToLeg: nid === 1, defaultStatus: { checklistStatusId: "QSM" }, statuses: [] }));
export const POS = [{ posNid: 11, name: "CPT", positionType: "captain", occupation: "Pilot", order: 1 }, { posNid: 12, name: "FO", positionType: "officer", occupation: "Pilot", order: 2 }, { posNid: 13, name: "FA1", positionType: "fa", occupation: "Cabin", order: 3 }, { posNid: 14, name: "FA2", positionType: "fa", occupation: "Cabin", order: 4 }];
export const L = {};
export function resetLeon() {
  Object.assign(L, { hang: null, rated: new Set(), needRating: false, calls: [], next: 900, flight: { flightNid: 77, tripNid: 7, flightNo: "TST101", startTimeUTC: "2026-12-20T10:00:00Z", endTimeUTC: "2026-12-20T12:00:00Z", adep: "EVRA", ades: "EETN", checklist: new Map([[1, { csId: "QSM", comment: null }]]), permits: [], crew: [], pax: [] },
    contacts: [{ contactNid: 301, name: "Anna", surname: "Invented", dateOfBirth: "1980-01-01", genderEnum: "FEMALE", nationality: { code: "LVA" }, passportList: [{ passportNid: 401, number: "AA111", countryCode: "LVA", expiresDate: "2031-01-01" }] }, { contactNid: 302, name: "Bert", surname: "Invented", dateOfBirth: "1981-01-01", genderEnum: "MALE", nationality: { code: "LVA" }, passportList: [{ passportNid: 402, number: "BB222", countryCode: "LVA", expiresDate: "2031-01-01" }] }],
    crew: [[201, "Carl", "Pilotson", "1970-02-02", "C1"], [202, "Dora", "Pilotson", "1971-02-02", "D1"], [203, "Egon", "Pilotson", "1972-02-02", "E1"]].map(([crewMemberNid, name, surname, dateOfBirth, number]) => ({ crewMemberNid, code: name.slice(0, 3).toUpperCase(), deleted: false, contact: { name, surname, dateOfBirth, nationality: { code: "LVA" } }, passportList: [{ passportNid: crewMemberNid + 300, number, expiresDate: "2030-01-01", isDeleted: false }], ratingList: [] })) });
}
export const leon = (q, v) => {
  const f = L.flight; const has = (s) => q.includes(s);
  if (L.hang && has(L.hang)) throw new Error("no answer");
  if (has("mutation")) L.calls.push({ q: q.replace(/\s+/g, " "), v: clone(v) });
  if (has("createTrip(")) { const x = v.t.flights[0]; Object.assign(f, { gone: false, flightNo: x.flightNo, startTimeUTC: x.startTimeUTC, endTimeUTC: x.endTimeUTC, adep: x.adepCode, ades: x.adesCode, ops: x.opsNotes }); return { createTrip: { tripNid: 7, tripNumber: "12-2026/7", flightList: [{ flightNid: 77, tripNid: 7 }] } }; }
  if (has("flightDelete(")) { f.gone = true; return { flightDelete: true }; }
  if (has("deleteContact(")) { L.contacts = L.contacts.filter((c) => c.contactNid !== v.c); return { phonebook: { deleteContact: { value: true } } }; }
  if (has("aircraftList(")) return { aircraftList: [{ acftNid: 1, registration: "YL-TST", mtow: 17962, weightUnit: "KG", acftType: { icao: "C56X", defaultMtowInKg: 9163 * 2 } }, { acftNid: 2, registration: "YL-TSU", mtow: 39600, weightUnit: "LB", acftType: { icao: "C68A", defaultMtowInKg: 17962 } }] };
  if (has("login{ roleNid }")) return { flightList: [{ crewMemberList: [{ login: { roleNid: 42 } }] }] };
  if (has("addUsingExternalId(")) { L.rated.add(v.e); return { crewMember: { rating: { addUsingExternalId: { value: true } } } }; }
  if (has("deleteUsingExternalId(")) { const n = L.crew.length; L.crew = L.crew.filter((c) => c.externalId !== v.e); return { crewMember: { deleteUsingExternalId: { __typename: n > L.crew.length ? "NonNullCrewMemberValue" : "CrewMemberDeleteUsingExternalIdErrorList" } } }; }
  if (has("countriesByWildcard")) return { countriesByWildcard: [["LVA", "LV", "Latvia"], ["KAZ", "KZ", "Kazakhstan"], ["UZB", "UZ", "Uzbekistan"]].filter((c) => c.some((x) => x.toUpperCase() === String(v.w).toUpperCase())).map(([code, codeIso, name]) => ({ code, codeIso, name })) };
  if (has("getAvailableDefinitions")) return { checklist: { getAvailableDefinitions: DEFS } };
  if (has("LegPermitInput\")")) return { __type: { inputFields: [{ name: "notes", type: { kind: "SCALAR", name: "String" } }, { name: "permitStatus", type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "String" } } }] } };
  if (has("addOrUpdateOpsItems")) { for (const x of v.i) f.checklist.set(x.checklistDefinitionNid, { csId: x.checklistStatusId ?? "QSM", comment: x.note }); return { checklist: { addOrUpdateOpsItems: true } }; }
  if (has("removeOpsItems")) { for (const n of v.i) f.checklist.delete(n); return { checklist: { removeOpsItems: null } }; }
  if (has("createFlightPermit")) { const p = { legPermitNid: L.next++, type: v.t, country: v.c, number: "", permitStatus: "RQS" }; f.permits.push(p); return { flightPermits: { createFlightPermit: p } }; }
  if (has("deleteFlightPermit")) { f.permits = f.permits.filter((p) => p.legPermitNid !== v.n); return { flightPermits: { deleteFlightPermit: true } }; }
  if (has("landingPermits")) { const o = (t) => f.permits.filter((p) => p.type === t).map((p) => ({ legPermitNid: p.legPermitNid, number: p.number, permitStatus: p.permitStatus, country: { code: p.country } })); return { flight: { flightNid: 77, landingPermits: o("landing"), overflightPermits: o("overflight") } }; }
  if (has("allItems")) return { flight: { flightNid: 77, checklist: { allItems: [...f.checklist].map(([cdNid, x]) => ({ cdNid, ...x })) } } };
  if (has("crewMemberListByWildcard")) return { crewList: { crewMemberListByWildcard: L.crew.filter((c) => `${c.contact.name} ${c.contact.surname}`.toLowerCase().includes(String(v.w).toLowerCase())) } };
  if (has("usedPositionList")) return { operator: { usedPositionList: POS } };
  if (has("assign(")) { if (L.needRating && v.l.some((x) => { const c = L.crew.find((y) => y.crewMemberNid === x.loginNid); return c?.externalId && !L.rated.has(c.externalId); })) return { crewPanel: { crew: { assign: { errorList: [{ message: "Crew member has no rating for this aircraft", category: "businessLogic" }] } } } }; for (const x of v.l) { f.crew = f.crew.filter((c) => c.loginNid !== x.loginNid && c.posNid !== x.positionNid); f.crew.push({ loginNid: x.loginNid, posNid: x.positionNid }); } return { crewPanel: { crew: { assign: { value: true } } } }; }
  if (has("deleteFromFlight")) { f.crew = f.crew.filter((c) => !v.l.some((x) => x.loginNid === c.loginNid)); return { crewPanel: { crew: { deleteFromFlight: true } } }; }
  if (has("crewMember{ create")) { const n = L.next++; L.crew.push({ crewMemberNid: n, externalId: v.d.externalId, code: v.d.trigram, deleted: false, contact: { name: v.d.firstName, surname: v.d.lastName, dateOfBirth: v.d.dateOfBirth ?? null, nationality: null }, passportList: [], ratingList: [] }); return { crewMember: { create: { __typename: "NonNullCrewMemberValue", value: { crewMemberNid: n } } } }; }
  if (has("crewMemberList{")) return { flight: { flightNid: 77, crewMemberList: f.crew.map((c) => ({ ...c, position: { name: POS.find((p) => p.posNid === c.posNid)?.name } })), passengerList: { count: f.pax.length, passengerContactList: f.pax.map((n) => ({ contact: { contactNid: n } })) } } };
  if (has("contactByWildcardForDuplicationList")) { const w = v.f.wildcard.toLowerCase().split(/\s+/); return { contactByWildcardForDuplicationList: L.contacts.filter((c) => w.every((x) => `${c.name} ${c.surname}`.toLowerCase().includes(x))) }; }
  if (has("contactsByNids")) return { contact: { contactsByNids: L.contacts.filter((c) => v.l.includes(c.contactNid)) } };
  if (has("personCreate")) { const c = { contactNid: L.next++, name: v.p.name, surname: v.p.surname, dateOfBirth: v.p.dateOfBirth ?? null, genderEnum: "UNKNOWN", nationality: v.p.nationality ? { code: v.p.nationality } : null, passportList: (v.p.documents?.passportList ?? []).map((d) => ({ passportNid: L.next++, number: d.number, countryCode: d.country, expiresDate: d.dateOfExpiry ?? null })) }; L.contacts.push(c); return { phonebook: { personCreate: { value: c } } }; }
  if (has("removePassengersFromList")) { const off = new Set((v.c ?? []).map(Number)); f.pax = (f.pax ?? []).filter((n) => !off.has(Number(n))); return { passengerList: { removePassengersFromList: { count: f.pax.length, passengerContactList: f.pax.map((n) => ({ contact: { contactNid: n } })) } } }; }
  // Leon ADDS to the list (its sandbox, 2026-12-16); someone already on it stays once
  if (has("addPassengersToList")) { f.pax = [...new Set([...(f.pax ?? []), ...v.l.map((x) => x.contactNid)])]; return { passengerList: { addPassengersToList: { count: f.pax.length, realCount: f.pax.length, isDataSourceContact: true, passengerContactList: f.pax.map((n) => ({ contact: { contactNid: n } })) } } }; }
  const out = { flightNid: 77, tripNid: 7, flightNo: f.flightNo, startTimeUTC: f.startTimeUTC, endTimeUTC: f.endTimeUTC, isCnl: false, acft: { registration: "YL-TST" }, startAirport: { code: { icao: f.adep } }, endAirport: { code: { icao: f.ades } }, notes: { ops: f.ops ?? "" }, trip: { tripNumber: "12-2026/7" } };
  if (has("flightListUpdate")) { const u = v.l[0]; for (const [a, b] of [["startTimeUTC", "startTimeUTC"], ["endTimeUTC", "endTimeUTC"], ["adesCode", "ades"], ["adepCode", "adep"], ["flightNo", "flightNo"]]) if (u[a] !== undefined) f[b] = u[a]; return { flights: { flightListUpdate: [{ flightNid: 77, tripNid: 7 }] } }; }
  if (has("flightList(")) return { flightList: [out] };
  if (has("flight(flightNid")) return { flight: out };
  throw new Error(`the stand-in does not know ${q.slice(0, 80)}`);
};
