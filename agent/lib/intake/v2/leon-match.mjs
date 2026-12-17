// 2.7 Already in Leon: update instead of duplicate (Flight Intake v2). Pure: Leon's flights arrive as a list
// (leon-lookup.mjs flightsBetween: { nid, tripNid, tripNumber, flightNo, std, sta, registration, adep, ades }).
// Matching flights are found by Leon ID, or by registration plus route plus a time window; they are NAMED by Leon trip
// number (e.g. 11-2026/43), never by the internal id. `changeList` is the field-by-field change an update would make;
// the update itself is a Leon write and is not here.

const alnum = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const up = (v) => String(v ?? "").toUpperCase().trim();
const ms = (iso) => (iso ? Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`) : NaN);
export const DEFAULT_WINDOW_H = 12;

/**
 * @param leg   { leonFlightId?, registration, departure, arrival, std (ISO UTC) }
 * @param leonFlights the operator's flights around that time
 * → [{ flight, by: "leon_id" | "registration_route_time", tripNumber, name, hoursApart }]   nearest first; a Leon-ID
 *   match is always first. A correction may move the time, so the window is wide (±12 h) and the nearest wins the order;
 *   the person still chooses.
 */
export function findLeonMatches(leg, leonFlights, { windowHours = DEFAULT_WINDOW_H } = {}) {
  const t = ms(leg?.std); const out = [];
  for (const f of leonFlights ?? []) {
    if (f.isCnl) continue;
    const apart = Number.isFinite(t) && Number.isFinite(ms(f.std)) ? Math.abs(ms(f.std) - t) / 3600_000 : null;
    const name = f.tripNumber ? `trip ${f.tripNumber}` : "trip number not read";
    if (leg?.leonFlightId != null && String(f.nid) === String(leg.leonFlightId)) { out.push({ flight: f, by: "leon_id", tripNumber: f.tripNumber ?? null, name, hoursApart: apart }); continue; }
    const sameReg = alnum(leg?.registration) && alnum(f.registration) === alnum(leg.registration);
    const sameRoute = up(f.adep) === up(leg?.departure) && up(f.ades) === up(leg?.arrival) && !!up(leg?.departure) && !!up(leg?.arrival);
    if (sameReg && sameRoute && apart != null && apart <= windowHours) out.push({ flight: f, by: "registration_route_time", tripNumber: f.tripNumber ?? null, name, hoursApart: apart });
  }
  return out.sort((a, b) => Number(b.by === "leon_id") - Number(a.by === "leon_id") || (a.hoursApart ?? 1e9) - (b.hoursApart ?? 1e9));
}

const hm = (iso) => (iso ? `${String(iso).slice(0, 10)} ${String(iso).slice(11, 16)}Z` : null);
const listKey = (xs) => (xs ?? []).map((x) => String(x).toUpperCase().trim()).filter(Boolean).sort();

/**
 * What an update would change, field by field.
 * @param leon     the Leon flight now: { flightNo, std, sta, adep, ades, registration, crew: [key…], passengers: [key…], services: [key…] }
 * @param request  the corrected request, the same shape (departure/arrival for the airports). A field the request does
 *                 not give (undefined) is NOT a change: an update never erases what the request is silent about.
 *                 crew / passengers / services are compared as sets of keys the caller chose (ids or labels, never
 *                 printed here beyond a count for people).
 * → { changes: [{ key, label, from, to, kind: "value" | "people" | "services" }], nothing: boolean }
 */
export function changeList(leon, request) {
  const changes = [];
  const value = (key, label, from, to, same) => { if (to === undefined || to === null || to === "") return; if (!same) changes.push({ key, label, from: from ?? null, to, kind: "value" }); };
  value("flightNo", "Flight number", leon?.flightNo ?? null, request?.flightNo, alnum(leon?.flightNo) === alnum(request?.flightNo));
  value("departure", "From", leon?.adep ?? null, request?.departure && up(request.departure), up(leon?.adep) === up(request?.departure));
  value("arrival", "To", leon?.ades ?? null, request?.arrival && up(request.arrival), up(leon?.ades) === up(request?.arrival));
  value("std", "STD", hm(leon?.std), request?.std && hm(request.std), ms(leon?.std) === ms(request?.std));
  value("sta", "STA", hm(leon?.sta), request?.sta && hm(request.sta), ms(leon?.sta) === ms(request?.sta));
  value("registration", "Registration", leon?.registration ?? null, request?.registration, alnum(leon?.registration) === alnum(request?.registration));
  for (const [key, label, kind] of [["crew", "Crew", "people"], ["passengers", "Passengers", "people"], ["services", "Services", "services"]]) {
    if (request?.[key] === undefined) continue;
    const a = listKey(leon?.[key]), b = listKey(request[key]);
    const added = b.filter((x) => !a.includes(x)), removed = a.filter((x) => !b.includes(x));
    if (!added.length && !removed.length) continue;
    // people: counts only (their keys may be personal data); services: the labels
    changes.push(kind === "people"
      ? { key, label, kind, from: `${a.length}`, to: `${b.length}`, added: added.length, removed: removed.length }
      : { key, label, kind, from: a.join(", ") || null, to: b.join(", ") || null, added, removed });
  }
  return { changes, nothing: changes.length === 0 };
}
