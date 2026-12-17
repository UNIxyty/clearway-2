// The NEW Leon writes of Flight Intake v2: services (checklist items with the request's words as the remark), permits
// (records with a country), the read-back that proves each landed, and the update of an existing flight.
// Every function takes the GraphQL caller (`gql`, leon-client.mjs leonGraphql) so the tests and the sandbox proof use
// the same code as the service. NOTHING here decides whether a write is allowed: the callers check the flag
// (flag.mjs) and hold the person's confirmation. Calls are from Leon's public reference (docs/intake-v2-leon-plan.md);
// the ones marked "to prove" have never run against Leon: the sandbox proof is what proves them.
//
// A refusal is returned, never thrown: { ok: false, refused: true, error }. A network error or timeout is
// { ok: false, unknown: true, error }: we do not know whether Leon acted, and nothing is retried.

import { carries } from "./plan.mjs";
const words = (e) => String(e ?? "").replace(/got invalid value "[^"]*"/g, "got an invalid value").slice(0, 200);
export async function call(gql, query, variables, opts) {
  let r;
  try { r = await gql(query, variables, opts); } catch (e) { return { ok: false, unknown: true, error: `Leon did not answer (${words(e?.message)})` }; }
  if (r?.errors?.length) return r.httpStatus >= 500 ? { ok: false, unknown: true, error: `Leon answered HTTP ${r.httpStatus}` } : { ok: false, refused: true, error: `Leon: ${words(r.errors[0]?.message)}`, httpStatus: r.httpStatus };
  if (!r?.data) return { ok: false, unknown: true, error: `Leon answered HTTP ${r?.httpStatus} with nothing` };
  return { ok: true, data: r.data, ms: r.ms ?? null };
}

// ── services ────────────────────────────────────────────────────────────────────────────────────────────────────
const M_ITEMS = `mutation($f:FlightNid!,$i:[ChecklistItemInput!]!){ checklist{ addOrUpdateOpsItems(flightNid:$f, checklistItems:$i) } }`;
const Q_CHECKLIST = `query($n:FlightNid!){ flight(flightNid:$n){ flightNid checklist{ allItems{ cdNid csId comment } } } }`;

/** The remark a created service carries: the request's own words, and where they came from. Never a status claim. */
export const remarkFor = (said, reference) => [String(said ?? "").replace(/\s+/g, " ").trim(), reference ? `(request ${reference}, added by the Clearway Ops Agent, not actioned)` : "(added by the Clearway Ops Agent, not actioned)"].filter(Boolean).join(" ");

/**
 * @param items [{ key, nid, label, remark, statusId? }]  statusId: the definition's own default when left out (the agent
 *              never sets a status that claims work: no CNF).
 * One call for the flight; Leon answers a plain Boolean, so the proof of each item is the read-back.
 */
export async function createServices(gql, flightNid, items, opts) {
  if (!items?.length) return { ok: true, sent: 0 };
  const bad = items.find((x) => /^(CNF|YES|COM|ACK|OKI)$/i.test(String(x.statusId ?? "")));
  if (bad) return { ok: false, refused: true, error: "A created service never carries a status that says it is done." };
  // an item that is on the flight already keeps its own status (keepStatusId) and any words that are not ours (note)
  const list = items.map((x) => ({ checklistDefinitionNid: Number(x.nid), ...(x.keepStatusId || x.statusId ? { checklistStatusId: x.keepStatusId || x.statusId } : {}), note: x.note ?? x.remark ?? "" }));
  const r = await call(gql, M_ITEMS, { f: Number(flightNid), i: list }, opts);
  if (!r.ok) return r;
  return r.data.checklist?.addOrUpdateOpsItems === true ? { ok: true, sent: list.length } : { ok: false, refused: true, error: "Leon answered that the services were not saved." };
}

const M_REMOVE = `mutation($f:FlightNid!,$i:[ChecklistDefinitionNid!]!){ checklist{ removeOpsItems(flightNid:$f, checklistItems:$i) } }`;
/** Takes items off the flight's checklist. The caller gives only items the agent made (plan.mjs). Leon's answer is a
 *  nullable Boolean, so the read-back is what proves it. Leon's reference asks GRAPHQL_CHECKLIST_SALES_EDIT for it. */
export async function removeServices(gql, flightNid, nids, opts) {
  if (!nids?.length) return { ok: true, sent: 0 };
  const r = await call(gql, M_REMOVE, { f: Number(flightNid), i: nids.map(Number) }, opts);
  return !r.ok ? r : r.data.checklist?.removeOpsItems === false ? { ok: false, refused: true, error: "Leon answered that the services were not removed." } : { ok: true, sent: nids.length };
}

// ── permits (to prove) ──────────────────────────────────────────────────────────────────────────────────────────
const Q_INPUT = `query{ __type(name:"LegPermitInput"){ inputFields{ name type{ kind name ofType{ kind name ofType{ kind name } } } } } }`;
const M_PERMIT = `mutation($f:FlightNid!,$t:LegPermitType!,$c:CountryCode!,$p:LegPermitInput!){ flightPermits{ createFlightPermit(flightNid:$f, permitType:$t, country:$c, permit:$p){ legPermitNid number permitStatus } } }`;
const Q_PERMITS = `query($n:FlightNid!){ flight(flightNid:$n){ flightNid landingPermits{ legPermitNid number permitStatus notes country{ code } } overflightPermits{ legPermitNid number permitStatus notes country{ code } } } }`;
const M_PERMIT_DELETE = `mutation($n:LegPermitNid!){ flightPermits{ deleteFlightPermit(legPermitNid:$n) } }`;

const base = (t) => (t?.ofType ? base(t.ofType) : t);
/** LegPermitInput from Leon's own schema: every field Leon requires gets an empty value of its type; ours on top. */
export function permitInput(inputFields, { notes = "", status = null } = {}) {
  const out = {};
  for (const f of inputFields ?? []) {
    const required = f.type?.kind === "NON_NULL"; const b = base(f.type); const n = b?.name;
    if (f.name === "notes") { out.notes = notes; continue; }
    if (f.name === "permitStatus") { if (status) out.permitStatus = status; else if (required) out.permitStatus = "RQS"; continue; }
    if (!required) continue;
    out[f.name] = b?.kind === "LIST" ? [] : n === "Boolean" ? false : n === "Int" || n === "Float" ? 0 : "";
  }
  return out;
}
let inputFieldsCache = null;
async function permitFields(gql, opts) {
  if (inputFieldsCache) return { ok: true, fields: inputFieldsCache };
  const r = await call(gql, Q_INPUT, {}, opts);
  const fields = r.ok ? r.data.__type?.inputFields ?? null : null;
  if (!fields?.length) return { ok: false, refused: true, error: r.error ?? "Leon's schema does not show the permit input (the API key may lack the permit scope)." };
  inputFieldsCache = fields; return { ok: true, fields };
}
export function _clearPermitSchema() { inputFieldsCache = null; }

/** @param permits [{ key, permitType: "landing"|"overflight", country: "KAZ", remark }] → [{ key, ok, legPermitNid?, error?, unknown? }] one call per permit; stops at an unknown. */
export async function createPermits(gql, flightNid, permits, opts) {
  const out = [];
  if (!permits?.length) return out;
  const sch = await permitFields(gql, opts);
  if (!sch.ok) return permits.map((p) => ({ key: p.key, ok: false, error: sch.error }));
  let stopped = false;
  for (const p of permits) {
    if (stopped) { out.push({ key: p.key, ok: false, error: "Not sent: an earlier permit's result is unknown." }); continue; }
    if (!["landing", "overflight"].includes(p.permitType) || !/^[A-Z]{2,3}$/.test(String(p.country ?? ""))) { out.push({ key: p.key, ok: false, error: "A permit needs its kind and its country." }); continue; }
    const r = await call(gql, M_PERMIT, { f: Number(flightNid), t: p.permitType, c: p.country, p: permitInput(sch.fields, { notes: p.remark ?? "" }) }, opts);
    const made = r.ok ? r.data.flightPermits?.createFlightPermit : null;
    if (made?.legPermitNid) out.push({ key: p.key, ok: true, legPermitNid: made.legPermitNid });
    else { out.push({ key: p.key, ok: false, error: r.error ?? "Leon answered without a permit.", unknown: !!r.unknown }); if (r.unknown) stopped = true; }
  }
  return out;
}
export const deletePermit = (gql, legPermitNid, opts) => call(gql, M_PERMIT_DELETE, { n: Number(legPermitNid) }, opts);

// ── the read-back ───────────────────────────────────────────────────────────────────────────────────────────────
/** What Leon holds for the flight now: { ok, checklist: [{ cdNid, csId, comment }], permits: [{ legPermitNid, permitType, country, number, status }] }.
 *  `permits: null` when the permit read is refused (the services read still counts). */
export async function readServices(gql, flightNid, opts) {
  const a = await call(gql, Q_CHECKLIST, { n: Number(flightNid) }, opts);
  if (!a.ok) return a;
  if (!a.data.flight) return { ok: false, refused: true, error: "Leon does not have this flight." };
  const b = await call(gql, Q_PERMITS, { n: Number(flightNid) }, opts);
  const shape = (list, permitType) => (list ?? []).map((p) => ({ legPermitNid: p.legPermitNid, permitType, country: p.country?.code ?? null, number: p.number || null, status: p.permitStatus ?? null }));
  return { ok: true, checklist: a.data.flight.checklist?.allItems ?? [], permits: b.ok && b.data.flight ? [...shape(b.data.flight.landingPermits, "landing"), ...shape(b.data.flight.overflightPermits, "overflight")] : null, permitsError: b.ok ? null : b.error };
}

/**
 * Did every chosen service and permit land? Pure.
 * @param chosen { services: [{ key, nid, label, remark }], permits: [{ key, permitType, country }] }
 * @param leon   readServices() answer
 * → { services: [{ key, label, landed, error }], permits: [{ key, permitType, country, landed, number, status, error }], notLanded: [label…] }
 * A service landed when its definition is on the flight's checklist AND its remark is the one we sent (an item Leon
 * auto-added without our words has not landed).
 */
export function verifyLanded(chosen, leon) {
  const items = leon?.checklist ?? [];
  const services = (chosen?.services ?? []).map((s) => {
    const hit = items.find((i) => Number(i.cdNid) === Number(s.nid));
    const landed = !!hit && (!s.remark || carries(hit.comment, s.remark));
    return { key: s.key, label: s.label, landed, error: landed ? null : hit ? "The service is on the flight, but without the request's words." : "Not on the flight's checklist in Leon." };
  });
  const pool = leon?.permits == null ? null : [...leon.permits];
  const permits = (chosen?.permits ?? []).map((p) => {
    if (pool == null) return { key: p.key, permitType: p.permitType, country: p.country, landed: false, number: null, status: null, error: leon?.permitsError ?? "The flight's permits could not be read back." };
    const i = pool.findIndex((x) => x.permitType === p.permitType && String(x.country ?? "").toUpperCase() === String(p.country).toUpperCase());
    if (i < 0) return { key: p.key, permitType: p.permitType, country: p.country, landed: false, number: null, status: null, error: "No such permit on the flight in Leon." };
    const [hit] = pool.splice(i, 1);
    return { key: p.key, permitType: p.permitType, country: p.country, landed: true, number: hit.number, status: hit.status, error: null };
  });
  const notLanded = [...services.filter((s) => !s.landed).map((s) => s.label), ...permits.filter((p) => !p.landed).map((p) => `${p.permitType === "landing" ? "Landing" : "Overflight"} permit ${p.country}`)];
  return { services, permits, notLanded };
}

// ── updating an existing flight ─────────────────────────────────────────────────────────────────────────────────
const M_UPDATE = `mutation($l:[FlightUpdateInput!]!){ flights{ flightListUpdate(flightList:$l){ flightNid tripNid flightNo startTimeUTC endTimeUTC startAirport{ code{ icao } } endAirport{ code{ icao } } acft{ registration } } } }`;
const Q_FLIGHT = `query($n:FlightNid!){ flight(flightNid:$n){ flightNid tripNid flightNo startTimeUTC endTimeUTC isCnl startAirport{ code{ icao } } endAirport{ code{ icao } } acft{ registration } trip{ tripNumber } } }`;
// the same form the create sends (leon-payload.mjs): 2026-12-20T09:00:00Z
const utc = (iso) => new Date(/Z$|[+-]\d\d:?\d\d$/.test(String(iso)) ? iso : `${iso}Z`).toISOString().replace(/\.000Z$/, "Z");

/** FlightUpdateInput from the change list (leon-match.mjs changeList): ONLY the fields that change. */
export function flightUpdateInput(flightNid, changes, { aircraftNid = null, values = {} } = {}) {
  const u = { flightNid: Number(flightNid) };
  for (const c of changes ?? []) {
    if (c.kind !== "value") continue;
    if (c.key === "flightNo") u.flightNo = values.flightNo;
    if (c.key === "departure") u.adepCode = values.departure;
    if (c.key === "arrival") u.adesCode = values.arrival;
    if (c.key === "std") u.startTimeUTC = utc(values.std);
    if (c.key === "sta") u.endTimeUTC = utc(values.sta);
    if (c.key === "registration") { if (aircraftNid == null) throw new Error("The new registration is not an aircraft Leon knows."); u.aircraftNid = Number(aircraftNid); }
  }
  return u;
}
export const flightFieldCount = (u) => Object.keys(u).length - 1;

export async function readFlight(gql, flightNid, opts) {
  const r = await call(gql, Q_FLIGHT, { n: Number(flightNid) }, opts);
  if (!r.ok) return r;
  const f = r.data.flight; if (!f) return { ok: false, refused: true, error: "Leon does not have this flight." };
  return { ok: true, flight: { nid: f.flightNid, tripNid: f.tripNid, tripNumber: f.trip?.tripNumber ?? null, flightNo: f.flightNo, std: f.startTimeUTC, sta: f.endTimeUTC, isCnl: !!f.isCnl, adep: f.startAirport?.code?.icao ?? null, ades: f.endAirport?.code?.icao ?? null, registration: f.acft?.registration ?? null } };
}
/** The flight's own values, in one call. → { ok, flightNid } — the SAME flight: an update never creates one. */
export async function updateFlight(gql, input, opts) {
  if (flightFieldCount(input) === 0) return { ok: true, flightNid: input.flightNid, nothing: true };
  const r = await call(gql, M_UPDATE, { l: [input] }, opts);
  if (!r.ok) return r;
  const f = r.data.flights?.flightListUpdate?.[0];
  return f && Number(f.flightNid) === Number(input.flightNid) ? { ok: true, flightNid: f.flightNid } : { ok: false, refused: true, error: "Leon answered without the updated flight." };
}
