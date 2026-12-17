// The shared service-status filter (shared/service-status.mjs), from the real examples in ops' report "Mobile View
// Service Status Filter" (2026-12). No network, no rig.   node rig/service-status-test.mjs
import { filterServiceItems, cleanServiceLine, HIDDEN_SERVICE_ITEMS, leonStateGroup, unfilteredLeaks, isHiddenServiceItem } from "../shared/service-status.mjs";
let pass = 0, fail = 0;
const ok = (c, name, detail = "") => { if (c) pass++; else { fail++; console.log(`FAIL  ${name}${detail ? `  · ${detail}` : ""}`); } };
const eq = (a, b, name) => ok(a === b, name, `got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

// ── the text filter
eq(cleanServiceLine("131744 / :notes: LOCAL SUPERVISOR MR. AHAD | TEL. +992985898989"), "LOCAL SUPERVISOR MR. AHAD | TEL. +992985898989", "Handling ADES: the request number, its slash and :notes: go; the phone stays");
eq(cleanServiceLine("131748"), "", "a line that is only a request number is empty");
eq(cleanServiceLine("131748 / 131749"), "", "two request numbers and their slash are empty");
eq(cleanServiceLine("131748; 131749; HOTEL BOOKED"), "HOTEL BOOKED", "semicolons around request numbers go");
eq(cleanServiceLine(":note: slot 1420Z"), "slot 1420Z", ":note: goes, a time stays");
eq(cleanServiceLine(":pax: 4 PAX, VIP LOUNGE"), "4 PAX, VIP LOUNGE", ":pax: goes");
eq(cleanServiceLine("PERMIT 136DCA6442/1026"), "PERMIT 136DCA6442/1026", "a permit number with six digits inside a longer token stays");
eq(cleanServiceLine("LP/CR/2026/04284"), "LP/CR/2026/04284", "a permit number stays whole");
eq(cleanServiceLine("NS-2610-1203"), "NS-2610-1203", "a dashed permit number stays");
eq(cleanServiceLine("TEL 1234567 EXT 12345"), "TEL 1234567 EXT 12345", "seven and five digit numbers stay");
eq(cleanServiceLine("call +371 29 123456"), "call +371 29", "a bare six-digit group goes even after a phone prefix (exactly six digits)");
eq(cleanServiceLine("ETA 14:30, 0930Z, 2026-12-13"), "ETA 14:30, 0930Z, 2026-12-13", "times and dates stay");
eq(cleanServiceLine("REF 131748/ CATERING ORDERED"), "REF CATERING ORDERED", "the slash after the number goes");

// ── the states
for (const [v, g] of [["CNF", "confirmed"], ["YES", "confirmed"], ["COM", "confirmed"], ["ACK", "confirmed"], ["OKI", "confirmed"], ["RQS", "pending"], ["PRS", "in_process"], ["QSM", "pending"], ["?", "pending"], ["UNT", "pending"], ["PND", "pending"], ["REJ", "pending"], ["NAP", "na"]]) eq(leonStateGroup(v), g, `Leon ${v} is ${g}`);
eq(leonStateGroup("X1", "Requested"), "pending", "an operator's own id is read by its caption: requested is pending (the design's buckets)");
eq(leonStateGroup("X4", "In progress"), "in_process", "a caption 'In progress' is in process");
eq(leonStateGroup("X2", "Not Applicable"), "na", "a caption 'Not Applicable' is not applicable");
eq(leonStateGroup("X3", "Confirmed"), "confirmed", "a caption 'Confirmed' is confirmed");
eq(leonStateGroup(null, null), "pending", "nothing set is pending");

// ── the hide list
ok(HIDDEN_SERVICE_ITEMS.length === 10, "ten hidden items");
for (const l of ["NOTAM", "Weather & NOTAMs", "Runway analysis", "Crew aware of flight", "Flight briefing sent", "Operation flight plan", "ATC flight plan", "Insurance special coverage", "Files sent to crew briefing", "GENDEC", "weather and notams", "ATC Flight Plan"]) ok(isHiddenServiceItem(l), `hidden: ${l}`);
ok(!isHiddenServiceItem("Handling ADES") && !isHiddenServiceItem("Landing permit") && !isHiddenServiceItem("Fuel"), "handling, permits and fuel are not hidden");

// ── a whole flight, as Leon holds it
const checklist = [
  { nid: "1", label: "NOTAM", section: "Ops", status: "CNF", caption: "Confirmed", comment: "checked by ops" },
  { nid: "2", label: "Weather & NOTAMs", section: "Ops", status: "QSM", caption: "?" },
  { nid: "3", label: "Handling ADEP", section: "Handling", status: "CNF", caption: "Confirmed", comment: "131743 / :notes: JETEX | VHF 131.800" },
  { nid: "4", label: "Handling ADES", section: "Handling", status: "RQS", caption: "Requested", comment: "131744 / :notes: LOCAL SUPERVISOR MR. AHAD | TEL. +992985898989" },
  { nid: "5", label: "Landing permit", section: "Ops", status: "CNF", caption: "Confirmed", comment: "131745 / UAE LP/CR/2026/04284 internal: chase agent" },
  { nid: "6", label: "Overflight permits", section: "Ops", status: "RQS", caption: "Requested", comment: "131746; KZ 136DCA6442/1026; PK NS-2610-1203; AFG rqstd :notes: do not tell client" },
  { nid: "7", label: "Crew hotel", section: "Crew", status: "NAP", caption: "Not Applicable" },
  { nid: "8", label: "GENDEC", section: "Customs", status: "CNF", caption: "Confirmed" },
  { nid: "9", label: "Catering", section: "Contract", status: "QSM", caption: "?", comment: "131750\n:pax: 4 hot meals" },
  { nid: "10", label: "ATC flight plan", section: "Ops", status: "CNF", caption: "Confirmed" },
];
const permits = {
  landing: [{ country: { name: "UAE" }, permitNumber: "LP/CR/2026/04284", status: { checklistStatusId: "CNF", caption: "Confirmed" } }],
  overflight: [
    { country: { name: "Kazakhstan" }, permitNumber: "136DCA6442/1026", status: { checklistStatusId: "CNF", caption: "Confirmed" } },
    { country: { name: "Pakistan" }, permitNumber: "NS-2610-1203", status: { checklistStatusId: "CNF", caption: "Confirmed" } },
    { country: { name: "Afghanistan" }, permitNumber: null, status: { checklistStatusId: "RQS", caption: "Requested" } },
  ],
};
const r = filterServiceItems(checklist, { permits });
const by = Object.fromEntries(r.items.map((i) => [i.label, i]));
eq(r.items.map((i) => i.label).join("|"), "Handling ADEP|Handling ADES|Landing permit|Overflight permits|Catering", "hidden items and the not-applicable one are not listed, Leon's order kept");
eq(r.notApplicable.join("|"), "Crew hotel", "not applicable is listed apart");
eq(JSON.stringify(r.counts), JSON.stringify({ confirmed: 2, pending: 3, inProcess: 0 }), "counts: 2 confirmed, 3 pending (requested counts as pending), 0 in process; not applicable and hidden do not count");
eq(by["Handling ADES"].lines.join("|"), "LOCAL SUPERVISOR MR. AHAD | TEL. +992985898989", "Handling ADES line as the report asks");
eq(by["Handling ADES"].where, "ADES", "Handling ADES says where"); eq(by["Handling ADEP"].where, "ADEP", "Handling ADEP says where");
eq(by["Handling ADEP"].lines.join("|"), "JETEX | VHF 131.800", "a frequency with six digits and a dot stays");
eq(by["Landing permit"].lines.join("|"), "UAE · LP/CR/2026/04284 · Confirmed", "landing permit: country, number, status from Leon's permit fields");
eq(by["Overflight permits"].lines.join("|"), "Kazakhstan · 136DCA6442/1026 · Confirmed|Pakistan · NS-2610-1203 · Confirmed|Afghanistan · No number yet · Requested", "overflight permits: three countries, Afghanistan requested with no number");
eq(by["Overflight permits"].state, "pending", "permits with one still requested are pending");
eq(by["Handling ADES"].word, "Requested", "the word beside a requested service is Requested"); eq(by["Handling ADEP"].word, "Confirmed", "and Confirmed beside a confirmed one");
eq(by["Overflight permits"].permits.map((p) => p.word).join("|"), "Confirmed|Confirmed|Requested", "each permit carries its own word");
ok(!JSON.stringify(r).includes("chase agent") && !JSON.stringify(r).includes("do not tell client"), "a permit's note text never comes through");
eq(by["Catering"].lines.join("|"), "4 hot meals", "a request-number line is dropped, :pax: goes");
ok(r.items.every((i) => !("section" in i) && !("comment" in i) && !("caption" in i)), "no Leon group label and no raw field on an item");
eq(unfilteredLeaks(r).join("; "), "", "the result has nothing unfiltered in it");
ok(unfilteredLeaks({ items: [{ key: "x", label: "Fuel", state: "pending", lines: ["131748 / fuel"] }], notApplicable: [], counts: {} }).length === 1, "the leak check finds a six-digit number");
ok(unfilteredLeaks({ items: [{ key: "x", label: "GENDEC", state: "pending", lines: [] }], notApplicable: [], counts: {} }).length === 1, "the leak check finds a hidden item");
ok(unfilteredLeaks({ items: [{ key: "x", label: "Fuel", state: "pending", lines: [], comment: "a" }], notApplicable: [], counts: {} }).length === 1, "the leak check finds a raw checklist key");

// permits Leon holds with no checklist item still show; a permit item with no Leon permit record shows no note text
const r2 = filterServiceItems([{ nid: "1", label: "Fuel", status: "CNF" }], { permits });
ok(r2.items.some((i) => i.label === "Landing permits") && r2.items.some((i) => i.label === "Overflight permits"), "permits without a checklist item are listed");
const r3 = filterServiceItems([{ nid: "5", label: "Landing permit", status: "RQS", caption: "Requested", comment: "131745 / secret note" }], {});
ok(r3.items[0].lines.length === 0 && r3.items[0].state === "pending", "a permit item with no Leon permit record shows its state and no note text");
// Leon's real permit record, as its sandbox answered on 2026-12-16: the state is in permitStatus
const real = (permitStatus) => filterServiceItems([{ nid: "6", label: "Landing permit", status: "RQS" }], { permits: { landing: [{ legPermitNid: 1, number: "136DCA6442/1026", permitStatus, country: { code: "KAZ", name: "Kazakhstan" } }], overflight: [] } }).items[0];
ok(real("CNF").state === "confirmed" && /Confirmed/.test(real("CNF").lines[0]), "a confirmed permitStatus reads as confirmed", JSON.stringify(real("CNF")));
ok(real("RQS").state === "pending" && /Requested/.test(real("RQS").lines[0]), "a requested permitStatus reads as requested", JSON.stringify(real("RQS")));
// a permit number that ends in six digits is the permit's own, not a request number (production, 2026-12-17)
const six = filterServiceItems([{ nid: "7", label: "Landing permit(s)", status: "CNF", comment: "131748 / x" }], { permits: { landing: [{ number: "ABC123/456789", permitStatus: "CNF", country: { name: "Rigland" } }], overflight: [] } });
ok(six.items[0].lines[0] === "Rigland · ABC123/456789 · Confirmed" && unfilteredLeaks(six).length === 0, "a permit number ending in six digits shows and is no leak", JSON.stringify(unfilteredLeaks(six)));
ok(unfilteredLeaks({ ...six, items: [{ ...six.items[0], lines: ["131748 agent"] }] }).length === 1, "a request number on a permit row is still a leak");
const viaClient = (await import("../digital-wall/lib/client-scope.mjs")).scopePayload;
const cl = viaClient({ pathname: "/api/flight-services", payload: { filtered: { ...six, items: [...six.items, { key: "x", label: "Fuel", state: "pending", lines: ["131744 / :notes: CALL +992985898989"] }] } }, scope: { switches: ["services"] }, timelineService: {} });
ok(cl.ok === true && cl.filtered.items[0].lines[0] === "Rigland · ABC123/456789 · Confirmed" && cl.filtered.items[1].lines[0] === "CALL +992985898989", "a client gets the permit number whole and the request number removed", JSON.stringify(cl).slice(0, 300));
eq(JSON.stringify(filterServiceItems(null)), JSON.stringify({ items: [], notApplicable: [], counts: { confirmed: 0, pending: 0, inProcess: 0 } }), "nothing in, nothing out");

console.log(`\n${fail ? `${fail} FAILED` : "ALL PASSED"} · ${pass} pass`);
process.exit(fail ? 1 : 0);
