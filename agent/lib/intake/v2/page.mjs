// Flight Intake v2, the page's own logic on the server (2026-12-13): what the request page shows that is not a Leon
// call. Pure: the review, the attachment facts and the request row arrive as values.
//   - sourcesCheck   2.2  each attachment's own facts against the email, field by field; which one is the main source
//   - sourceSwitch   2.2  "Use this file instead": the values the file gives, per leg, and what changes
//   - aircraftChecks 2.4  aircraft type (and MTOW when both sides give one) against Leon's fleet, per leg
//   - legRemarks     2.4  the remark lines a leg's flight gets when sending (RMK/TYPE FROM LEON, NOT GIVEN IN REQUEST)
//   - flightTypeOf   2.4  the flight type as one of the page's options
// The Leon side (services, people, existing flights, the writes) is agent/lib/intake/v2 + docs/intake-v2-api.md.
import { compareAttachment, clock } from "./attachment-compare.mjs";
import { checkAircraft, mtowKg } from "./aircraft-check.mjs";

const up = (v) => String(v ?? "").toUpperCase().trim();
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const pad = (n) => String(n).padStart(2, "0");

/** A date as written ("14 Dec 2026", "14DEC26", "14DEC", "2026-12-14", "14.12.2026") → YYYY-MM-DD, or null.
 *  A date with no year takes `yearOf` (the leg's own date), as a GENDEC's "14DEC" means the flight's year. */
export function isoDay(v, yearOf = null) {
  const s = String(v ?? "").trim(); if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})$/); if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = s.match(/^(\d{1,2})\s*-?\s*([A-Za-z]{3})[a-z]*\s*-?\s*(\d{4}|\d{2})?$/);
  if (m) { const mo = MON.indexOf(m[2].toUpperCase()); if (mo < 0) return null; const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : (yearOf ? String(yearOf).slice(0, 4) : null); if (!y) return null; return `${y}-${pad(mo + 1)}-${pad(m[1])}`; }
  return null;
}
const fieldsOf = (leg) => Object.fromEntries((leg?.fields ?? []).map((f) => [f.key, f]));

/** What the review holds for a leg, as a comparison side. */
export function legSide(leg) {
  const f = fieldsOf(leg);
  const n = (x) => (x && x.value !== "" && x.value != null && x.state !== "unknown" ? Number(x.value) : null);
  return { flightNumber: f.flightNumber?.value || null, departure: f.departure?.value || null, arrival: f.arrival?.value || null, date: isoDay(f.date?.value), std: f.std?.value || null, sta: f.sta?.value || null, registration: f.registration?.value || null, crew: n(f.crewCount), passengers: n(f.paxTotal) };
}
/** One fact of an attachment (the extraction's own shape) as a comparison side. */
export function factSide(fact, leg) {
  const day = isoDay(fact?.date, legSide(leg).date);
  // an IATA code in the file is the same airport as the leg's ICAO one (Leon gave the pair): not a difference
  const f = fieldsOf(leg); const same = (code, fld) => (code && fld?.airport?.iata && up(code) === up(fld.airport.iata) ? fld.value : code || null);
  return { flightNumber: null, departure: same(fact?.departure, f.departure), arrival: same(fact?.arrival, f.arrival), date: day, std: fact?.stdUtc || null, sta: fact?.staUtc || null, registration: fact?.registration || null, crew: fact?.crewTotal ?? null, passengers: fact?.paxTotal ?? null };
}
/** The leg a fact speaks of: the same route (ICAO, or the IATA codes Leon gave for the airports), else the same day
 *  and one airport in common (a file that wrote the route differently is a discrepancy, not another flight). */
export function legForFact(fact, legs) {
  const live = (legs ?? []).filter((l) => !l.removed);
  const codes = (fld) => [up(fld?.value), up(fld?.airport?.iata)].filter(Boolean);
  const d = up(fact?.departure), a = up(fact?.arrival);
  const exact = live.find((l) => { const f = fieldsOf(l); return d && a && codes(f.departure).includes(d) && codes(f.arrival).includes(a); });
  if (exact) return exact;
  return live.find((l) => { const f = fieldsOf(l); const day = isoDay(fact?.date, isoDay(f.date?.value)); return day && day === isoDay(f.date?.value) && ((d && codes(f.departure).includes(d)) || (a && codes(f.arrival).includes(a))); }) ?? null;
}

/**
 * 2.2: every attachment against the email.
 * @param review       the request's review ({ legs, requestSource, v2src })
 * @param attachments  the page's attachment list ([{ id, name, role, kind, inline, read, … }])
 * @param factsByName  { [attachment name]: [fact…] } from the extraction
 * → { main: { kind: "email" | "attachment", id, name }, switched: v2src | null,
 *     files: [{ id, name, state: "main"|"matches"|"discrepancy"|"not_compared", differences, rows, canUse, why }] }
 *   A row: { leg: 1-based, key, label, email, file }. Only what differs is a row.
 */
export function sourcesCheck(review, attachments, factsByName) {
  const legs = review?.legs ?? []; const sw = review?.v2src ?? null;
  const mainId = sw?.attachmentId ?? null;
  const files = (attachments ?? []).filter((a) => !a.inline).map((a) => {
    const base = { id: a.id ?? null, name: a.name, kind: a.kind ?? null };
    if (mainId && a.id === mainId) return { ...base, state: "main", differences: 0, rows: [], canUse: false, why: null };
    const facts = factsByName?.[a.name] ?? [];
    if (a.role === "unreadable") return { ...base, state: "not_compared", differences: 0, rows: [], canUse: false, why: "The file could not be read." };
    if (!facts.length) return { ...base, state: "not_compared", differences: 0, rows: [], canUse: false, why: a.role === "noise" ? "Not a flight document." : "The file states no flight values to compare." };
    const rows = []; let compared = 0, unmatched = 0;
    for (const fact of facts) {
      const leg = legForFact(fact, legs);
      if (!leg) { unmatched += 1; continue; }
      // against what the EMAIL said: the values kept from before a switch, else the review's own
      const emailSide = sw?.emailValues?.[leg.index] ?? legSide(leg);
      const c = compareAttachment(emailSide, factSide(fact, leg));
      compared += c.rows.filter((r) => r.state === "same" || r.state === "differs").length;
      for (const r of c.discrepancies) rows.push({ leg: leg.index + 1, key: r.key, label: r.label, email: r.email, file: r.note && (r.key === "crew" || r.key === "passengers") ? r.file : r.file });
    }
    if (!compared && !rows.length) return { ...base, state: "not_compared", differences: 0, rows: [], canUse: false, why: unmatched ? "The file's flight is not one of this request's legs." : "The file states no flight values to compare." };
    return { ...base, state: rows.length ? "discrepancy" : "matches", differences: rows.length, rows, canUse: true, why: unmatched ? `${unmatched} flight${unmatched === 1 ? "" : "s"} in the file ${unmatched === 1 ? "is" : "are"} not in this request.` : null };
  });
  const mainFile = mainId ? files.find((f) => f.id === mainId) : null;
  return { main: mainFile ? { kind: "attachment", id: mainFile.id, name: mainFile.name } : { kind: "email", id: null, name: "Email body" }, switched: sw ? { name: sw.name, by: sw.by, at: sw.at, changed: sw.changed ?? [] } : null, files };
}

/**
 * 2.2 "Use this file instead": the values to write, per leg, from a file's facts. A value the file does not give is
 * kept. Returns field edits in the review's own keys and formats; the caller applies them as a person's edits.
 * → { edits: [{ legIndex, key, value }], changed: [{ leg, key, label, from, to }], emailValues: { [legIndex]: side } }
 */
export function sourceSwitch(review, facts) {
  const legs = review?.legs ?? []; const edits = []; const changed = []; const emailValues = {};
  const LABEL = { departure: "From", arrival: "To", date: "Date", std: "STD", sta: "STA", registration: "Registration", crewCount: "Crew", paxTotal: "Passengers" };
  const fmtDate = (iso) => { const [y, m, d] = iso.split("-"); return `${d} ${MON[Number(m) - 1][0]}${MON[Number(m) - 1].slice(1).toLowerCase()} ${y}`; };
  for (const fact of facts ?? []) {
    const leg = legForFact(fact, legs); if (!leg || leg.inLeon) continue;
    const f = fieldsOf(leg); const side = factSide(fact, leg);
    emailValues[leg.index] ??= legSide(leg);
    const want = {
      departure: side.departure && /^[A-Za-z]{4}$/.test(side.departure) ? up(side.departure) : null,   // an IATA code in the file is the same airport, not a new value
      arrival: side.arrival && /^[A-Za-z]{4}$/.test(side.arrival) ? up(side.arrival) : null,
      date: side.date ? fmtDate(side.date) : null, std: clock(side.std), sta: clock(side.sta),
      registration: side.registration ? up(side.registration) : null,
      crewCount: side.crew != null ? String(side.crew) : null, paxTotal: side.passengers != null ? String(side.passengers) : null,
    };
    for (const [key, value] of Object.entries(want)) {
      if (value == null || !f[key]) continue;
      const now = String(f[key].value ?? "");
      const same = key === "registration" ? now.replace(/[^A-Z0-9]/gi, "").toUpperCase() === value.replace(/[^A-Z0-9]/g, "") : now === value;
      if (same) continue;
      edits.push({ legIndex: leg.index, key, value });
      changed.push({ leg: leg.index + 1, key, label: LABEL[key], from: now || null, to: value });
    }
  }
  return { edits, changed, emailValues };
}

/** 2.4 per leg: the request's aircraft type against Leon's fleet record of the registration (the registration field
 *  carries Leon's own aircraft: { nid, type, mtowKg? }). */
export function aircraftCheck(leg) {
  const f = fieldsOf(leg);
  const ac = f.registration?.aircraft ?? null;
  const givenType = f.aircraftType && f.aircraftType.value !== "" && f.aircraftType.state !== "not_given" && f.aircraftType.state !== "from_leon" ? f.aircraftType.value : null;
  const mtow = (leg.extra ?? []).find((e) => e.key === "mtow")?.value ?? null;
  const confirmed = Object.fromEntries(Object.entries(leg.aircraftConfirm ?? {}).map(([k, v]) => [k, v?.choose]));
  const out = checkAircraft({ registration: f.registration?.value, type: givenType, mtow }, ac ? [{ registration: f.registration?.value, type: ac.type, mtowKg: ac.mtowKg ?? null }] : [], confirmed);
  const c = out.checks.find((x) => x.field === "mtow"); const mine = mtowKg(mtow);
  if (c) {
    if (!/^\s*[\d.,' ]+\s*(kgs?|kilograms?)?\s*$/i.test(String(mtow))) c.request = `${String(mtow).trim()} (${mine} kg)`;   // the request's own unit, then kilograms
    const ratio = ac.mtowKg / mine; const near = (x) => Math.abs(ratio / x - 1) < 0.02;
    // some weights in Leon's fleet are pounds entered as kilograms: say so, the person decides
    c.hint = near(2.20462) ? "Leon’s number is 2.2 times the request’s: it looks like pounds entered as kilograms in Leon." : near(1 / 2.20462) ? "The request’s number is 2.2 times Leon’s: it looks like pounds written as kilograms in the request." : null;
  }
  return out;
}
/** The one maximum take-off weight a text gives ("MTOW: 39,600 lb", "max take-off weight 17.9 t"), as written; null when
 *  it gives none, or different ones (they cannot be told apart by leg). By rule, not by the model. */
export function mtowFromText(...texts) {
  const re = /\b(?:M\.?T\.?O\.?W\.?|max(?:imum)?\.?\s*take[-\s]?off\s*(?:weight|mass))\b[^\d\n]{0,25}(\d[\d.,' ]*\d)\s*(kgs?|kilograms?|tonnes?|tons?|t|lbs?|pounds?)?(?![a-z])/gi;
  const found = new Map();
  for (const t of texts) for (const m of String(t ?? "").matchAll(re)) { const said = `${m[1].trim()}${m[2] ? ` ${m[2]}` : ""}`; const kg = mtowKg(said); if (kg && kg >= 300 && kg <= 700000 && ![...found.keys()].some((k) => Math.abs(k - kg) <= 100)) found.set(kg, said); }
  return found.size === 1 ? [...found.values()][0] : null;
}
export function aircraftChecks(review) {
  return Object.fromEntries((review?.legs ?? []).filter((l) => !l.removed).map((l) => { const c = aircraftCheck(l); return [l.index, { known: c.known, type: c.type, mtow: c.mtow, checks: c.checks, blocking: c.blocking, remarks: c.remarks, confirmed: l.aircraftConfirm ?? null }]; }));
}
/** The sentences that stop a send (review.mjs blockersFor adds them): one per open check. */
export function aircraftBlockers(review) {
  const out = [];
  for (const l of (review?.legs ?? []).filter((x) => !x.removed && !x.inLeon)) for (const c of aircraftCheck(l).checks) {
    if (c.state !== "open") continue;
    out.push(`Leg ${l.index + 1}: ${c.field === "type" ? "aircraft type" : "MTOW"} differs from Leon (the request says ${c.request}, Leon has ${c.leon}). Confirm which is right.`);
  }
  return out;
}
/** The remark lines for a leg's flight when sending. */
export const legRemarks = (leg) => aircraftCheck(leg).remarks;

// 2.4 the flight type: the page's options (the design's list). Each ends in Leon's own code: FlightCreate.icaoType is
// S / N / G / M / X (docs/leon-api-reference.md). The choice is kept on the request and decides the empty-leg flag
// (ferry / positioning); the code itself goes to Leon only with the v2 writes switched on (legSendExtras).
export const FLIGHT_TYPES = ["Private · G", "Non-scheduled commercial · N", "Scheduled · S", "Ferry / positioning · X", "Medical · M"];
export function flightTypeOf(value) {
  const v = String(value ?? "").trim(); if (!v) return null;
  if (FLIGHT_TYPES.includes(v)) return v;
  if (/ferry|position|empty/i.test(v)) return FLIGHT_TYPES[3];
  if (/medic|ambulance|medevac|hosp/i.test(v)) return FLIGHT_TYPES[4];
  if (/sched/i.test(v) && !/non/i.test(v)) return FLIGHT_TYPES[2];
  if (/commercial|charter|non.?sched|revenue/i.test(v)) return FLIGHT_TYPES[1];
  if (/private|general|owner/i.test(v)) return FLIGHT_TYPES[0];
  return null;
}

/** Leon's icaoType code for a leg's flight type ("Private · G" → "G"), or null when none is known. */
export function icaoTypeOf(leg) {
  const t = flightTypeOf((leg?.extra ?? []).find((e) => e.key === "flightType")?.value); return t ? t.slice(-1) : null;
}
/** What Flight Intake v2 adds to a leg's flight when it is created: the remark lines (a type taken from Leon) in front
 *  of the OPS note, and Leon's flight type. `on` = the v2 writes flag: off, the send is exactly what it was before. */
export function legSendExtras(leg, note, on) {
  if (!on) return { note, payload: {} };
  const icaoType = icaoTypeOf(leg);
  return { note: [...legRemarks(leg), note].filter(Boolean).join("\n\n") || note, payload: icaoType ? { icaoType } : {} };
}
