import fs from "node:fs/promises";
import path from "node:path";

// 120s: the poll is a FALLBACK now — webhooks push landings/cancellations
// within seconds, so the background sync only needs to heal missed events.
// (Was 30s; with 8 operators that meant a 16-query burst twice a minute and
// tripped Leon's gateway rate protection — HTML 403s cycling on/off.)
const DEFAULT_POLL_MS = 120 * 1000;
const ACCESS_TOKEN_TTL_MS = 25 * 60 * 1000; // Leon tokens live 30 min (docs)
// Aircraft rosters change rarely — refresh each operator's list at most
// every 30 min instead of every sync cycle (was: 8 extra queries/cycle).
const AIRCRAFT_REFRESH_MS = 30 * 60 * 1000;
// Per-operator cool-off after Leon rejects us (403/429): exponential
// 2 -> 4 -> 8 -> 16 -> capped 32 minutes; reset on the first success.
const BACKOFF_BASE_MS = 2 * 60 * 1000;
const BACKOFF_MAX_MS = 32 * 60 * 1000;
// When EVERY operator is rate-limited the block is on our IP, not a tenant —
// individual retries (8 ops on staggered 2-4 min timers ~= one request every
// 20-30s) can keep a WAF block alive forever. Go fully silent instead:
// 10 -> 20 -> 40 -> 60 min cap, zero Leon traffic until it elapses.
const GLOBAL_BACKOFF_BASE_MS = 10 * 60 * 1000;
const GLOBAL_BACKOFF_MAX_MS = 60 * 60 * 1000;
const THREE_MONTHS_DAYS = 92;
const LOCAL_CACHE_FILE = path.resolve(process.cwd(), "data", "timeline-cache.json");
import { loadGeoAirports } from "./lib/geo-store.mjs";
import { errorDetail, PublicError, REASONS, shownReason } from "./lib/public-error.mjs";

const AIRPORT_DIRECTORY_CANDIDATES = [
  path.resolve(process.cwd(), "shared-data", "ead-airports-with-names.json"),
  path.resolve(process.cwd(), "shared-data", "airports.json"),
  path.resolve(process.cwd(), "..", "data", "ead-airports-with-names.json"),
  path.resolve(process.cwd(), "..", "data", "airports.json"),
];

function parseDate(value) {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) {
    return null;
  }
  return dt;
}

function toIsoOrNull(value) {
  const dt = parseDate(value);
  return dt ? dt.toISOString() : null;
}

function normalizeDateLike(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Leon can return unix seconds or unix milliseconds.
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    // Leon sometimes returns unix timestamps as strings.
    if (/^\d+$/.test(trimmed)) {
      const asNumber = Number(trimmed);
      if (Number.isFinite(asNumber)) {
        const ms = asNumber > 1e12 ? asNumber : asNumber * 1000;
        return new Date(ms).toISOString();
      }
    }
    const dt = parseDate(value);
    if (dt) return dt.toISOString();
    return null;
  }
  return null;
}

function diffMinutes(actual, planned) {
  const actualMs = parseDate(actual)?.getTime();
  const plannedMs = parseDate(planned)?.getTime();
  if (actualMs === undefined || plannedMs === undefined) return null;
  return Math.round((actualMs - plannedMs) / 60000);
}

function addMinutesIso(base, minutes) {
  if (base === null || base === undefined || minutes === null || minutes === undefined) return null;
  const baseMs = parseDate(base)?.getTime();
  if (baseMs === undefined) return null;
  return new Date(baseMs + Number(minutes) * 60000).toISOString();
}

function addDelayIso(base, delayMinutes) {
  if (delayMinutes === null || delayMinutes === undefined || Number(delayMinutes) <= 0) return null;
  return addMinutesIso(base, delayMinutes);
}

function normalizeIcao(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeCountry(value) {
  return String(value || "").trim();
}

function toUniqueSorted(values = []) {
  return [...new Set(values.filter(Boolean).map((v) => String(v).trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );
}

// Baseline selection — known-good on every tenant (this is what production
// synced with before the pill work). The richer movement/CTOT/checklist
// fields are added dynamically after schema introspection (see
// resolveFlightSelection): a GraphQL query naming a non-existent field fails
// whole, so we only request what the tenant's schema actually has.
const LEGACY_FLIGHTWATCH_FIELDS = ["atd", "ata", "toIso", "ldgIso"];
// Wanted flightWatch fields, superset across known Leon schemas
// (flight-support documents: tobt ctotIso etdIso offBlock toIso eetIso
// etaIso ldgIso blonIso; plain tenants often expose etd/eta/ctot variants).
// Self-healing cache stamp: bump whenever the GraphQL selection or the
// normalization/kind logic changes shape. A cache written by older code is
// DISCARDED at load (flights + sync checkpoints only — limitations still
// load), forcing one clean full re-sync so stale records — e.g. isCnl:false
// baked in before the field was ever requested — can't linger; Leon never
// re-delivers an untouched flight (see docs/leon-status-cancel-webhook-
// investigation.md).
// v2: isActive in the selection + "inactive" excluded kind (2026-07-18).
// v3: icaoType (ICAO flight-type letter) in the selection (2026-07-20).
// v4: takeOffUTC/landingUTC/ctotUTC on the mapped flight (2026-08-10).
// v5: isFerry in the selection (IMP/CAA load matching, 2026-08-10).
// v6: checklistAdepColor/checklistAdesColor (Upcoming Flight Table, 2026-08-23).
// (Bug report 7 added eet/eetIso, and its follow-up isConfirmed + trip.tripStatus, WITHOUT a bump: the rolling
// horizon pull runs on the first cycle after a restart and re-reads the next 30 days, and the window check re-reads
// the wall's window every cycle — no full −7/+30-day re-sync of every operator at deploy.)
const FLIGHT_CACHE_VERSION = 6;

// Flight-kind fields (Item 7): mark Cancelled / Crew-positioning /
// Simulator entries so ingestion can drop them. Confirmed on live Leon:
// isCnl (cancelled), iconType ("positioning" = crew positioning,
// "simulator"), isSimulator + flightType SIMULATOR (belt and braces).
// NOTE: isFerry is deliberately NOT here — ferry/empty legs are real
// aircraft movements and stay on the wall.
// icaoType is the ICAO flight-plan "type of flight" LETTER (Leon enum
// IcaoType: S scheduled air service / N non-scheduled / G general aviation /
// M military / X other) — the field behind the "ICAO type" input on Leon's
// Aircraft tab is the per-aircraft default (defaultFlightType); each flight
// carries its own icaoType which inherits that default. Confirmed by live
// introspection 2026-07-20. NOT the 4-char model designator (acftType.icao).
const WANTED_FLIGHT_KIND_FIELDS = ["isCnl", "isActive", "iconType", "isSimulator", "flightType", "isCommercial", "icaoType", "isFerry"];

// Window check (bug report 7 follow-up, item 2). EVERY cycle each operator gets one full flightList pull over the
// wall's window — [now − max(24 h, post-landing + 6 h), now + upcoming horizon + 12 h] — through the normal
// map/filter/upsert pipeline, and the result is COUNTED against what the wall shows. It replaces the old movement
// refresh (−24 h … +6 h every 2nd cycle) and the horizon top-up: flight-watch data, pax and crew counts (none of
// which mark a flight modified in Leon) and flights that never appear in the modified-list all reach the wall
// within one cycle. Measured 2026-10-06: the pull takes 0.4–0.9 s per operator, 4.8 s for all nine.
// The count pair (Leon vs wall) is recorded every cycle (data/window-check.jsonl); a disagreement that the same
// cycle could not repair is shown on the wall's status line and the console.
const WINDOW_CHECK_LOG = "window-check.jsonl";
const WINDOW_CHECK_LOG_KEEP_LINES = 10_000; // ~14 days at the 120 s poll
const WINDOW_CHECK_STALE_MS = 10 * 60 * 1000; // no completed check for this long = "not verified"

// Rolling horizon (same follow-up). The full −7 … +30-day sync used to run ONCE per cache; after that a flight
// only arrived when Leon marked it modified. A schedule nobody edits (KlasJet's LY51xx legs, created 13 Jan 2026)
// fell off the end: 30 days after the first sync every untouched flight beyond the edge was missing (276 klj +
// 4 cwy-cwy on 2026-10-06). Every ROLLING_HORIZON_EVERY_N_CYCLES-th cycle (~6 h, and on the first cycle after a
// start) each operator re-pulls [now, now + ROLLING_HORIZON_DAYS], UPSERT ONLY, so the horizon rolls with the clock.
// 60 since 2026-12-26: the phone's and the client's Flights lists show every future flight up to 60 days ahead ("All").
// Leon is asked in 10-day pieces, so this is 6 requests per operator every ~6 h instead of 3: about half a request
// more per operator and hour, in the slow pull, never in the fast loop.
const ROLLING_HORIZON_DAYS = 60;
const ROLLING_HORIZON_EVERY_N_CYCLES = 180;

// Hard cap for one whole sync cycle (all operators). 9 operators with
// stagger and a few requests each finish in well under 2 minutes; 5 min
// means "hung", not "slow".
const SYNC_CYCLE_WATCHDOG_MS = 5 * 60 * 1000;

const WANTED_FLIGHTWATCH_FIELDS = [
  "atd", "ata", "toIso", "ldgIso",
  "etd", "etdIso", "eta", "etaIso",
  // EET: Leon's FlightWatch.eet (seconds) / eetIso ("HH:MM", described by Leon as "EET"). Bug report 7 item 6.
  "eet", "eetIso",
  "ctot", "ctotIso", "tobt",
  "offBlock", "bloffIso", "blonIso",
];

function buildFlightSelection({ flightWatchFields, includeChecklist, checklistItemHasDefinition = true, flightKindFields = [], confirmationFields = [] }) {
  return `
  flightNid
  flightNo
  status
  ${confirmationFields.join("\n  ")}
  ${flightKindFields.join("\n  ")}
  startTimeUTC
  endTimeUTC
  startAirport {
    code { icao }
  }
  endAirport {
    code { icao }
  }
  acft {
    aircraftNid
    registration
  }
  ${flightWatchFields.length > 0 ? `flightWatch {\n    ${flightWatchFields.join("\n    ")}\n  }` : ""}
  ${includeChecklist ? `checklist {\n    allItems { cdNid csId${checklistItemHasDefinition ? " definition { groupId }" : ""} }\n  }` : ""}
  passengerList {
    count
  }
  crewMemberList {
    loginNid
  }
`;
}

/** How many flights absent from a window pull are read again one by one before any of them is evicted. */
const WINDOW_EVICT_REREAD_MAX = 12;

function addDays(baseDate, days) {
  const dt = new Date(baseDate.getTime());
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt;
}

function minDate(a, b) {
  return a.getTime() <= b.getTime() ? a : b;
}

function overlapsRange(flight, fromIso, toIso) {
  if (!fromIso && !toIso) {
    return true;
  }
  const start = parseDate(flight.startTimeUTC);
  const end = parseDate(flight.endTimeUTC);
  if (!start || !end) {
    return false;
  }
  const from = fromIso ? parseDate(fromIso) : null;
  const to = toIso ? parseDate(toIso) : null;
  if (from && end < from) {
    return false;
  }
  if (to && start > to) {
    return false;
  }
  return true;
}

/** Two mapped records of the same flight carry the same data (a changed field = a real update to persist). */
function sameFlightRecord(a, b) {
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function flightDedupKey(flight, registration) {
  const adep = flight.adep?.icao ?? "UNK";
  const ades = flight.ades?.icao ?? "UNK";
  const start = flight.startTimeUTC ?? "no-start";
  const end = flight.endTimeUTC ?? "no-end";
  const no = flight.flightNo ?? "UNKNOWN";
  return `${registration}|${no}|${adep}|${ades}|${start}|${end}`;
}

/**
 * Movement state for the wall pill fill (LEON-PILL-MAPPING.md):
 * arrived → airborne → ctot → delayed → scheduled.
 * NOTE: a flight that has both an active CTOT and a delay renders "ctot"
 * (CTOT wins) — flagged for ops confirmation; swap the two checks to change.
 */
export function movementStateOf({ hasArrived, isAirborne, ctot, departureDelayMin }) {
  if (hasArrived) return "arrived";
  if (isAirborne) return "airborne";
  if (ctot) return "ctot";
  if ((departureDelayMin ?? 0) > 0) return "delayed";
  return "scheduled";
}

/**
 * One color per flight from its OPS checklist items: the least-complete item
 * (earliest position in its definition's ordered status list) wins.
 *
 * OPS-only is enforced twice (Item 1): items carrying a definition.groupId
 * other than OPS are skipped outright, and the defs map itself only holds
 * definitions from getAvailableDefinitions(groupId: OPS) — so a SALES (or
 * any other group's) item can never drive the flight-ID colour even on a
 * tenant whose flight checklist mixes groups or whose defs query ignores
 * the group filter. (Live finding: on the reference tenant SALES items hang
 * on the TRIP checklist, and salesDotColor is uniformly #FF0000 — an OPS
 * item at a red status is visually identical to it, which is why the colour
 * source needed proving, not just eyeballing.)
 */
/**
 * How bad a checklist status colour is (bug report 8 item 2.2, 2026-11-10): the wall shows the same colour as Leon's
 * own OPS checklist dot, and the worst item wins — any red means red, then orange/yellow, then green. "Not Applicable"
 * (Leon's grey, #BBBBBC) does not count. Decided by the status's COLOUR, as Leon configures it per status (QSM/UNT/REJ
 * red, RQS/CNX orange, CNF green, NAP grey), never by the status's position in its list: that position put REJ (red,
 * late in its list) behind RQS (orange) and let N/A's place decide the flight (UPAV001, FLIGHT BRIEF SENT = No was red
 * in Leon and orange on the wall).
 */
export function colorSeverity(hex) {
  const h = normalizeHexColor(hex);
  if (!h) return null;
  const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const sat = max === 0 ? 0 : (max - min) / max;
  if (sat < 0.18) return null; // grey: Not Applicable, does not count
  const hue = max === min ? 0 : max === r ? ((g - b) / (max - min) + (g < b ? 6 : 0)) * 60 : max === g ? ((b - r) / (max - min) + 2) * 60 : ((r - g) / (max - min) + 4) * 60;
  if (hue < 20 || hue >= 330) return 3; // red
  if (hue < 70) return 2;              // orange / yellow
  if (hue < 170) return 1;             // green
  return 2;                            // any other hue (blue, violet): treated as "in progress", between green and red
}

function aggregateChecklistColor(rawChecklist, defs) {
  const items = rawChecklist?.allItems;
  if (!Array.isArray(items) || items.length === 0 || !defs) return null;
  let worst = null;
  for (const item of items) {
    const itemGroup = item?.definition?.groupId;
    if (itemGroup && String(itemGroup).toUpperCase() !== "OPS") continue;
    const def = defs.get(item?.cdNid);
    if (!def) continue;
    const color = def.colorByStatus[item.csId] ?? null;
    const severity = colorSeverity(color);
    if (severity == null) continue; // unknown status, or Not Applicable
    if (!worst || severity > worst.severity) worst = { severity, color };
  }
  return normalizeHexColor(worst?.color);
}

function aggregateAirportChecklistColors(rawChecklist, defs) {
  const items = rawChecklist?.allItems;
  if (!Array.isArray(items) || items.length === 0 || !defs) return { adep: null, ades: null };
  const worst = { adep: null, ades: null };
  for (const item of items) {
    const itemGroup = item?.definition?.groupId;
    if (itemGroup && String(itemGroup).toUpperCase() !== "OPS") continue;
    const def = defs.get(item?.cdNid);
    if (!def || !/slot|handling/i.test(String(def.label ?? ""))) continue;
    const index = def.order.indexOf(item.csId);
    if (index < 0) continue;
    const progress = def.order.length > 1 ? index / (def.order.length - 1) : 1;
    const sides = def.airport === "both" ? ["adep", "ades"] : def.airport === "ades" ? ["ades"] : ["adep"];
    for (const side of sides) {
      if (!worst[side] || progress < worst[side].progress) {
        worst[side] = { progress, color: def.colorByStatus[item.csId] ?? null };
      }
    }
  }
  return { adep: normalizeHexColor(worst.adep?.color), ades: normalizeHexColor(worst.ades?.color) };
}

/** Leon checklist colors come back as bare hex ("86BF53") — prefix them. */
function normalizeHexColor(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const hex = raw.startsWith("#") ? raw.slice(1) : raw;
  return /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex}` : null;
}

/**
 * Time-window visibility — PURELY timestamp-based (no flight-state reads).
 * The visible window is [now − behindHours, now + aheadHours] from the two
 * Settings controls; a flight shows only while it OVERLAPS that window:
 *   - its end timestamp   (ATA → ETA → STA) is after  now − behindHours, AND
 *   - its start timestamp (ATD → ETD → STD) is before now + aheadHours.
 * So a flight drops off `behindHours` after its (best-known) arrival time —
 * including flights whose flightWatch never produced an ATA, which the old
 * state-based "has it landed?" check kept forever and let rows accumulate —
 * and a future flight appears once its departure is within `aheadHours`.
 * This is the ONE source of truth (it replaced the state-based post-landing
 * check and the separate upcoming-horizon rule).
 *
 * Setting keys keep their historical names (upcomingHorizonHours = ahead,
 * postLandingHours = behind) so stored settings stay valid and the PUT stays
 * merge-safe. new Date(null) is the 1970 epoch, not invalid — empty values
 * are treated as "no data" explicitly, so a missing timestamp neither hides
 * a valid flight nor pins an invalid one forever.
 */
/**
 * Honest fallback for flights whose operator never writes flight watch
 * (live finding: klj's own scheduled LY#### ops carry no ATD/ATA/TO/LDG in
 * their tenant at all — 22 behind-now flights sat white). A CONFIRMED
 * flight past its (estimated) departure must not read as "not departed":
 * derive an ESTIMATED airborne/arrived from the schedule/estimates at
 * DECORATION time (display-only — the cached record keeps the truth that
 * no movement data exists; `movementStateEstimated` marks the difference).
 * Real movement data (atd/ata) always wins and disables the estimate.
 */
export function estimateMovementState(flight, nowMs) {
  if (flight?.atd || flight?.ata) return null; // real data drives the state
  // CONFIRMED trips only: guessing that an UNCONFIRMED (OPTION/OPPORTUNITY)
  // flight is airborne stacks two assumptions — those keep their real state
  // (scheduled/white) until Leon confirms the trip or delivers movement.
  if (flight?.isConfirmed === false) return null;
  const state = flight?.movementState;
  if (state === "airborne" || state === "arrived" || state === "cancelled") return null;
  const start = parseDate(flight?.etd ?? flight?.startTimeUTC)?.getTime();
  const end = parseDate(flight?.eta ?? flight?.endTimeUTC)?.getTime();
  if (!Number.isFinite(start)) return null;
  if (Number.isFinite(end) && nowMs >= end) return "arrived";
  if (nowMs >= start) return "airborne";
  return null;
}

export function flightVisibleInWindow(flight, nowMs, settings = {}) {
  const aheadHours = Number(settings.upcomingHorizonHours);
  const behindHours = Number(settings.postLandingHours);
  const aheadMs = (Number.isFinite(aheadHours) ? aheadHours : 17) * 3600_000;
  const behindMs = (Number.isFinite(behindHours) ? behindHours : 2) * 3600_000;

  // A flight must never vanish because a time MOVED (Bug Report 9, 2026-12-13). An estimate is not a fact: until
  // Leon holds the real arrival (ATA) the window's end is the LATER of ETA and STA, and until it holds the real
  // departure (ATD) the start is the EARLIER of ETD and STD. Before this, a not-departed flight whose ETD/ETA were
  // moved earlier left the wall postLandingHours after the early ETA (while the pill still stood at its STD), and one
  // whose ETD moved later than the horizon left it until the horizon caught up.
  const ms = (value) => { const d = value ? parseDate(value) : null; return d ? d.getTime() : null; };
  const pick = (fn, ...values) => { const known = values.filter((v) => v != null); return known.length ? fn(...known) : null; };
  const start = ms(flight?.atd) ?? pick(Math.min, ms(flight?.etd), ms(flight?.startTimeUTC));
  const end = ms(flight?.ata) ?? pick(Math.max, ms(flight?.eta), ms(flight?.endTimeUTC));

  if (end != null && end < nowMs - behindMs) return false;
  if (start != null && start > nowMs + aheadMs) return false;
  return true;
}

// Item 1: only flights with a REAL trip status reach the wall/console.
// Leon's FlightStatus enum is CONFIRMED | OPTION | OPPORTUNITY (confirmed vs
// unconfirmed — both stay); drafts/blanks/other non-trip records that slip
// through the flightList have no usable status and are dropped at ingestion,
// which also keeps them out of NOTAM/WX airport collection.
const VALID_TRIP_STATUSES = new Set(["CONFIRMED", "OPTION", "OPPORTUNITY"]);

/**
 * Item 7: flights that must never reach the wall/console/airport collection.
 * Returns the exclusion kind ("cancelled" | "positioning" | "simulator")
 * or null for a legitimate flight. Ferry/empty legs are NOT excluded.
 */
export function isExcludedFlightKind(flight) {
  if (flight?.isCnl === true) return "cancelled";
  // Replaced/superseded legs: status stays CONFIRMED and isCnl false, but
  // the leg no longer flies (live finding — 4 on jty in one 48h delta).
  if (flight?.isActive === false) return "inactive";
  const icon = String(flight?.iconType || "").toLowerCase();
  if (icon === "positioning") return "positioning";
  if (
    icon === "simulator" ||
    flight?.isSimulator === true ||
    String(flight?.flightType || "").toUpperCase() === "SIMULATOR"
  ) {
    return "simulator";
  }
  return null;
}

export function hasValidTripStatus(flight) {
  return VALID_TRIP_STATUSES.has(String(flight?.tripStatus ?? flight?.status ?? "").trim().toUpperCase());
}

export function mapLeonFlight(rawFlight, checklistDefs = null) {
  const fw = rawFlight.flightWatch ?? {};
  const jl = rawFlight.journeyLog ?? {};
  const plannedDeparture = normalizeDateLike(rawFlight.startTimeUTC ?? null);
  const plannedArrival = normalizeDateLike(rawFlight.endTimeUTC ?? null);
  const etd = normalizeDateLike(fw.etd ?? fw.etdIso ?? rawFlight.startTimeUTC ?? null);
  const eta = normalizeDateLike(fw.eta ?? fw.etaIso ?? rawFlight.endTimeUTC ?? null);
  // Movement chain: block-off → take-off → landing → block-on.
  const blockOff = normalizeDateLike(fw.offBlock ?? fw.bloffIso ?? jl.bloffUTC ?? null);
  const takeOff = normalizeDateLike(fw.toIso ?? jl.toTimeUTC ?? null);
  const landing = normalizeDateLike(fw.ldgIso ?? jl.ldgTimeUTC ?? null);
  const blockOn = normalizeDateLike(fw.blonIso ?? jl.blonUTC ?? null);
  const atd = normalizeDateLike(fw.atd ?? null) ?? takeOff ?? normalizeDateLike(jl.atd ?? null) ?? blockOff;
  const ata = normalizeDateLike(fw.ata ?? null) ?? landing ?? normalizeDateLike(jl.ata ?? null) ?? blockOn;
  const departureDelayMin = diffMinutes(atd ?? etd, plannedDeparture);
  const arrivalDelayMin = diffMinutes(ata ?? eta, plannedArrival);
  // The "delayed until" instant is the ACTUAL (or estimated) time itself —
  // never estimate+delay, which double-counts whenever the delay is measured
  // against ATD but drawn from ETD (real case: NUM221 ATD 11:49, ETD 11:30,
  // delay 49 min → old math said 12:19).
  const delayedDepartureUTC = (departureDelayMin ?? 0) > 0 ? (atd ?? etd) : null;
  const delayedArrivalUTC = (arrivalDelayMin ?? 0) > 0 ? (ata ?? eta) : null;
  const ctot = normalizeDateLike(fw.ctotIso ?? fw.ctot ?? fw.tobt ?? null);
  const hasArrived = Boolean(ata);
  const isAirborne = Boolean(atd) && !hasArrived;
  const tripStatus = rawFlight.status ?? null;
  // EET in minutes: flightWatch.eet is seconds; eetIso is "HH:MM[:SS]". null when Leon has none.
  const eetMin = (() => {
    const sec = Number(fw.eet);
    if (Number.isFinite(sec) && sec > 0) return Math.round(sec / 60);
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(fw.eetIso ?? "").trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) || null : null;
  })();

  return {
    eetMin,
    // ── Ops timing rules (bug report 7-9): the pill needs the raw chain ──
    // T/O and LDG are the ACTUAL schedule (display precedence: T/O beats
    // everything; CTOT vs ETD -> the LATER wins; BLOFF is never displayed —
    // it only participates in movement-STATE via atd/ata below).
    takeOffUTC: takeOff,
    landingUTC: landing,
    ctotUTC: ctot,
    // ── Leon-driven pill semantics (see LEON-PILL-MAPPING.md) ──
    blockOff,
    takeOff,
    landing,
    blockOn,
    hasArrived,
    isAirborne,
    ctot,
    tripStatus,
    // Not confirmed = ANY of Leon's three signals says so (bug report 7 follow-up item 1): Flight.status (enum
    // CONFIRMED | OPTION | OPPORTUNITY) is not CONFIRMED, Flight.isConfirmed is false, or the trip's free-text
    // tripStatus is present and is not "confirmed". On 11,083 flights (2026-06 … 2027-06) the three always agreed;
    // the OR keeps a state Leon adds later, or one signal moving without the others, from going unringed.
    // Unconfirmed on ANY signal Leon carries (bug report 8 item 2.1, 2026-11-10): Flight.status other than CONFIRMED
    // (OPTION, OPPORTUNITY), isConfirmed false, the trip's status not "confirmed", or times still to be confirmed.
    // A record with no status at all (a tenant whose schema hides it) counts as confirmed — nothing to go on.
    isConfirmed: tripStatus == null
      ? rawFlight.isConfirmed !== false && rawFlight.isTimesToBeConfirmed !== true
      : String(tripStatus).toUpperCase() === "CONFIRMED"
        && rawFlight.isConfirmed !== false
        && rawFlight.isTimesToBeConfirmed !== true
        && (rawFlight.trip?.tripStatus == null || String(rawFlight.trip.tripStatus).trim().toLowerCase() === "confirmed"),
    tripStatusText: rawFlight.trip?.tripStatus ?? null,
    timesToBeConfirmed: rawFlight.isTimesToBeConfirmed === true,
    checklistColor: aggregateChecklistColor(rawFlight.checklist, checklistDefs),
    ...(() => {
      const c = aggregateAirportChecklistColors(rawFlight.checklist, checklistDefs);
      return { checklistAdepColor: c.adep, checklistAdesColor: c.ades };
    })(),
    movementState: movementStateOf({
      hasArrived,
      isAirborne,
      ctot,
      departureDelayMin,
    }),
    flightNid: rawFlight.flightNid ?? rawFlight.id ?? null,
    flightNo: rawFlight.flightNo ?? rawFlight.flightNumber ?? "UNKNOWN",
    tripNo: rawFlight.trip?.tripNumber ?? rawFlight.tripNo ?? null,
    tripCode: rawFlight.trip?.flightOrderNoFull ?? rawFlight.trip?.tripNid ?? null,
    status: rawFlight.status ?? null,
    startTimeUTC: plannedDeparture,
    endTimeUTC: plannedArrival,
    etd,
    eta,
    atd,
    ata,
    departureDelayMin,
    arrivalDelayMin,
    delayMin: departureDelayMin ?? arrivalDelayMin,
    delayedDepartureUTC,
    delayedArrivalUTC,
    aircraftRegistration: rawFlight.acft?.registration ?? null,
    isCnl: Boolean(rawFlight.isCnl),
    iconType: rawFlight.iconType ?? null,
    // isActive=false marks a replaced leg; a missing field (legacy tenant
    // schema) must stay "unknown", never false.
    isActive: typeof rawFlight.isActive === "boolean" ? rawFlight.isActive : null,
    isSimulator: rawFlight.isSimulator === true,
    flightType: rawFlight.flightType ?? null,
    // ICAO type letter (S/N/G/M/X) for the pill's informational chip.
    icaoType: rawFlight.icaoType ?? null,
    // Item 4: commercial vs private, straight from Leon (drives the CAA
    // appliesTo flag). null = unknown (tenant without the field).
    isCommercial: typeof rawFlight.isCommercial === "boolean" ? rawFlight.isCommercial : null,
    // Load (bug report 10-11): Leon's isFerry marks empty/ferry legs —
    // true = FERRY, false = PAX, null = unknown (matches "any"/"all" only).
    isFerry: typeof rawFlight.isFerry === "boolean" ? rawFlight.isFerry : null,
    flightLastModificationTime: rawFlight.flightLastModificationTime ?? null,
    adep: rawFlight.startAirport
      ? {
          icao: rawFlight.startAirport.code?.icao ?? null,
          iata: rawFlight.startAirport.code?.iata ?? null,
          name: rawFlight.startAirport.name ?? null,
          city: rawFlight.startAirport.city ?? null,
          weather: null,
        }
      : null,
    ades: rawFlight.endAirport
      ? {
          icao: rawFlight.endAirport.code?.icao ?? null,
          iata: rawFlight.endAirport.code?.iata ?? null,
          name: rawFlight.endAirport.name ?? null,
          city: rawFlight.endAirport.city ?? null,
          weather: null,
        }
      : null,
    crewCount: Array.isArray(rawFlight.crewMemberList)
      ? rawFlight.crewMemberList.length
      : Array.isArray(rawFlight.crewList)
        ? rawFlight.crewList.length
        : 0,
    passengerCount: rawFlight.passengerList?.count ?? null,
  };
}

/**
 * Heal flights persisted by OLDER sync code. Leon's getModifiedFlightList
 * only re-delivers flights that change, so a cache entry written before the
 * pill-semantics fields existed keeps its stale shape forever: no
 * movementState (pill falls back to white even for long-arrived flights) and
 * absurd delay minutes from a since-fixed epoch-parsing bug (e.g.
 * -29645850). Run once per entry on cache load.
 */
const SANE_DELAY_LIMIT_MIN = 48 * 60;

function healCachedFlight(flight) {
  const healed = { ...flight };

  const saneDelay = (value, actual, planned) => {
    if (value !== null && value !== undefined && Math.abs(Number(value)) <= SANE_DELAY_LIMIT_MIN) {
      return Number(value);
    }
    const recomputed = diffMinutes(actual, planned);
    return recomputed !== null && Math.abs(recomputed) <= SANE_DELAY_LIMIT_MIN ? recomputed : null;
  };
  healed.departureDelayMin = saneDelay(flight.departureDelayMin, flight.atd ?? flight.etd, flight.startTimeUTC);
  healed.arrivalDelayMin = saneDelay(flight.arrivalDelayMin, flight.ata ?? flight.eta, flight.endTimeUTC);
  healed.delayMin = healed.departureDelayMin ?? healed.arrivalDelayMin;

  // The delayed-until instant is the actual/estimated time itself.
  healed.delayedDepartureUTC = (healed.departureDelayMin ?? 0) > 0 ? (flight.atd ?? flight.etd ?? null) : null;
  healed.delayedArrivalUTC = (healed.arrivalDelayMin ?? 0) > 0 ? (flight.ata ?? flight.eta ?? null) : null;

  if (!healed.movementState) {
    const hasArrived = Boolean(flight.ata);
    healed.hasArrived = hasArrived;
    healed.isAirborne = Boolean(flight.atd) && !hasArrived;
    healed.movementState = movementStateOf({
      hasArrived,
      isAirborne: healed.isAirborne,
      ctot: flight.ctot ?? null,
      departureDelayMin: healed.departureDelayMin,
    });
  }
  if (healed.isConfirmed === undefined) healed.isConfirmed = true;
  if (healed.checklistColor !== undefined) healed.checklistColor = normalizeHexColor(healed.checklistColor);
  return healed;
}

// ── Manual limitations, reworked model (Item 9) ─────────────────────────────
// { id, title, description, isPermanent, startDate|null, endDate|null,
//   match: { flights: [{nid,label}], airportIcaos: [], countries: [] },
//   isActive, createdAt, updatedAt }
// No more type taxonomy. Matching is OR across every selected target
// (flight OR airport OR country). The date window gates matching AND the
// sidebar; permanent entries ignore the window and cannot be deleted.

function migrateCustomLimitation(item) {
  if (!item) return item;
  if (item.match && typeof item.match === "object") {
    return {
      ...item,
      isPermanent: item.isPermanent === true,
      startDate: item.startDate ?? null,
      endDate: item.endDate ?? null,
      match: {
        flights: Array.isArray(item.match.flights) ? item.match.flights : [],
        airportIcaos: Array.isArray(item.match.airportIcaos) ? item.match.airportIcaos : [],
        countries: Array.isArray(item.match.countries) ? item.match.countries : [],
      },
    };
  }
  // Legacy shape: {type, airportIcaos, countries} -> Airport/Country match,
  // type dropped, non-permanent, no window.
  const { type: _droppedType, airportIcaos, countries, ...rest } = item;
  return {
    ...rest,
    isPermanent: false,
    startDate: null,
    endDate: null,
    match: {
      flights: [],
      airportIcaos: Array.isArray(airportIcaos) ? airportIcaos : [],
      countries: Array.isArray(countries) ? countries : [],
    },
  };
}

/** Inside the optional [startDate .. endDate] window (UTC calendar days;
 *  end is inclusive end-of-day). Permanent entries are always in-window. */
function limitationInWindow(item, nowMs = Date.now()) {
  if (item?.isPermanent) return true;
  if (item?.startDate) {
    const startMs = Date.parse(`${item.startDate}T00:00:00Z`);
    if (Number.isFinite(startMs) && nowMs < startMs) return false;
  }
  if (item?.endDate) {
    const endMs = Date.parse(`${item.endDate}T23:59:59.999Z`);
    if (Number.isFinite(endMs) && nowMs > endMs) return false;
  }
  return true;
}

function groupFlights(records) {
  const groups = new Map();
  for (const row of records) {
    const registration = row.registration || "UNKNOWN";
    const oprId = row.oprId || "unknown";
    const key = `${oprId}:${row.aircraftNid ?? "none"}:${registration}`;
    if (!groups.has(key)) {
      groups.set(key, {
        oprId,
        operatorName: row.operatorName ?? oprId,
        aircraftNid: row.aircraftNid ?? null,
        registration,
        flights: [],
      });
    }
    groups.get(key).flights.push(row.flight);
  }
  return [...groups.values()].map((group) => {
    group.flights.sort((a, b) => {
      const aTime = parseDate(a.startTimeUTC)?.getTime() ?? 0;
      const bTime = parseDate(b.startTimeUTC)?.getTime() ?? 0;
      return aTime - bTime;
    });
    return group;
  });
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function gqlString(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/**
 * What a person reads when one operator's sync fails. The raw text (HTTP status, Leon's body) stays in the log.
 * Rate limits are Leon's gateway answering 403/429; token-refresh failures mean the stored token was refused.
 */
function leonOperatorReason(oprId, message) {
  const text = String(message || "");
  if (/^rate-limited\b/.test(text) || /\b(403|429)\b/.test(text)) return REASONS.leonLimited({ opr: oprId });
  if (/token refresh|access token|refresh token|\b401\b/i.test(text)) return REASONS.leonSignIn({ opr: oprId });
  if (/abort|timeout|timed out|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|\b50[0234]\b/i.test(text)) return REASONS.leonNoAnswer({ opr: oprId });
  return REASONS.leonFailed({ opr: oprId });
}

/** The status line for the whole feed: null when every operator synced, one operator's reason, or a count. */
function leonSummaryReason(operatorErrors) {
  if (operatorErrors.length === 0) return null;
  if (operatorErrors.length === 1) return operatorErrors[0].reason;
  const list = operatorErrors.map((e) => e.oprId).join(", ");
  const noAnswer = operatorErrors.every((e) => e.reason === REASONS.leonNoAnswer({ opr: e.oprId }));
  return noAnswer
    ? REASONS.leonManyNoAnswer({ count: operatorErrors.length, list })
    : REASONS.leonMany({ count: operatorErrors.length, list });
}

export class LeonTimelineService {
  constructor({ operatorsStore = null, importantStore = null, alertsStore = null }) {
    this.operatorsStore = operatorsStore;
    // Optional extra decoration sources: Important entries (class IMP) and
    // NOTAM/weather alert findings (classes NTM/WX). Both plug into the same
    // limitation-chip pipeline the UI already renders.
    this.importantStore = importantStore;
    this.alertsStore = alertsStore;
    this.pollMs = Number(process.env.LEON_SYNC_POLL_MS || DEFAULT_POLL_MS);
    this.operatorId = process.env.LEON_OPR_ID || "";
    this.refreshToken = process.env.LEON_REFRESH_TOKEN || "";
    this.clientId = process.env.LEON_CLIENT_ID || "";
    this.clientSecret = process.env.LEON_CLIENT_SECRET || "";
    this.useOAuth = this.clientId && this.clientSecret && this.refreshToken;

    this.token = null;
    this.tokenExpiresAtMs = 0;
    this.interval = null;
    this.tokensByOperator = new Map();
    this.tokenExpiryByOperator = new Map();
    this.refreshTokensByOperator = new Map();

    this.flightsByNid = new Map();
    this.aircraftByFlightNid = new Map();
    this.aircraftCacheByOperator = new Map();
    this.flightSelectionByOperator = new Map(); // oprId -> GraphQL selection string
    this.checklistDefsByOperator = new Map(); // oprId -> Map(cdNid -> {order[], colorByStatus{}})
    this.aircraftFetchedAtByOperator = new Map(); // oprId -> ms of last roster fetch
    this.operatorBackoff = new Map(); // oprId -> { untilMs, level }
    this.syncCycleCount = 0; // gates the rolling-horizon pull
    this.windowCheckByOperator = new Map(); // oprId -> last window-check record (bug report 7 follow-up item 2)
    this.windowCheckSummary = null; // fleet-wide summary of the latest records (getStatus / wall status line)
    this.globalBackoff = null; // { untilMs, level } — fleet-wide silence
    this.syncCycleInFlight = null; // dedup: concurrent refresh=true callers share one cycle
    this.syncStateByOperator = new Map();
    this.limitations = [];
    this.rawLimitations = [];
    this.customLimitations = [];
    // Soft-deleted limitations. Kept in a SEPARATE array rather than flagged
    // in place, because customLimitations is read directly in several flight-
    // matching paths; a flag would have to be honoured in every one of them
    // and the one that got missed would put a deleted restriction back on the
    // wall. Moving the record cannot be forgotten.
    this.deletedLimitations = [];
    this.airportDirectoryByIcao = new Map();
    this.countryOptions = [];
    this.hasLiveLeonData = false;
    this.cacheFilePath = LOCAL_CACHE_FILE;

    this.state = {
      source: "empty", // nothing yet: the cache or the first Leon sync replaces this
      // null until a cycle finishes (2026-11-03: it started true, so the feed read healthy before Leon was ever asked)
      healthy: null,
      operatorsOk: null,
      operatorsTotal: null,
      lastSuccessAt: null,
      lastSyncTimestamp: null,
      lastRunAt: null,
      lastError: null,
      configured: Boolean(this.operatorId && this.refreshToken),
      mode: this.useOAuth ? "oauth-refresh-token" : "api-key-refresh-token",
      cacheStats: {
        updated: 0,
        skipped: 0,
        deleted: 0,
      },
    };
  }

  get isLeonConfigured() {
    return Boolean(this.operatorId && this.refreshToken);
  }

  flightCacheKey(oprId, flightNid) {
    return `${oprId}:${flightNid}`;
  }

  aircraftHideKey(oprId, registration) {
    return `${oprId}:${registration}`;
  }

  async listConfiguredOperators() {
    if (this.operatorsStore) {
      try {
        const fromStore = await this.operatorsStore.getOperatorCredentials();
        this.operatorListFailed = false;
        for (const operator of fromStore) {
          this.refreshTokensByOperator.set(operator.oprId, operator.refreshToken);
        }
        // When operators store is configured, operators must come from there only.
        return fromStore;
      } catch (error) {
        console.error(`[leon-sync] operator list could not be read: ${errorDetail(error)}`);
        this.state.lastError = REASONS.leonOperatorsUnreadable();
        this.operatorListFailed = true;
        return [];
      }
    }
    if (this.operatorId && this.refreshToken) {
      this.refreshTokensByOperator.set(this.operatorId, this.refreshToken);
      return [
        {
          id: "env-default",
          oprId: this.operatorId,
          name: this.operatorId,
          refreshToken: this.refreshToken,
        },
      ];
    }
    return [];
  }

  async isAnyOperatorConfigured() {
    const operators = await this.listConfiguredOperators();
    return operators.length > 0;
  }

  async resolveOperatorRefreshToken(oprId) {
    if (this.refreshTokensByOperator.has(oprId)) {
      return this.refreshTokensByOperator.get(oprId);
    }
    await this.listConfiguredOperators();
    if (this.refreshTokensByOperator.has(oprId)) {
      return this.refreshTokensByOperator.get(oprId);
    }
    if (oprId === this.operatorId && this.refreshToken) {
      return this.refreshToken;
    }
    throw new Error(`No refresh token configured for operator ${oprId}.`);
  }

  async listHiddenAircraftKeys() {
    if (!this.operatorsStore) return new Set();
    const hidden = await this.operatorsStore.listHiddenAircraftKeys();
    return new Set(hidden);
  }

  get baseUrl() {
    return this.getBaseUrl(this.operatorId);
  }

  getBaseUrl(oprId = this.operatorId) {
    // LEON_OPERATOR_API_BASE is set ONLY by the rig (its mock Leon; "{opr}" is replaced by the operator id), the same
    // setting the agent reads (agent/lib/leon-operators.mjs). Production leaves it unset.
    const rig = String(process.env.LEON_OPERATOR_API_BASE || "").trim();
    if (rig) return rig.replace("{opr}", oprId).replace(/\/+$/, "");
    const domain = process.env.LEON_SANDBOX === "true" ? "sandbox.leon.aero" : "leon.aero";
    return `https://${oprId}.${domain}`;
  }

  async bootstrap() {
    await this.loadAirportDirectory();
    // No cache: start empty and let Leon fill it (the old copied site's static seed is gone, portal foundations 4.2).
    await this.loadLocalCache();
    const configured = await this.isAnyOperatorConfigured();
    this.state.configured = configured;
    if (configured) {
      await this.runSyncCycle().catch((error) => {
        console.error(`[leon-sync] first sync failed: ${errorDetail(error)}`);
        this.state.healthy = false;
        this.state.lastError = REASONS.leonSyncFailed();
      });
      this.startPolling();
    }
  }

  async loadAirportDirectory() {
    this.airportDirectoryByIcao.clear();
    const countries = new Set();
    const addEntry = (entry, fallbackIcao = "") => {
      const icao = normalizeIcao(entry?.icao || fallbackIcao);
      if (!icao) return;
      const country = normalizeCountry(entry?.country);
      if (country) countries.add(country);
      this.airportDirectoryByIcao.set(icao, {
        icao,
        name: String(entry?.name || "").trim(),
        country,
      });
    };

    // Item 6: single source of truth — the Supabase `airports` table (with a
    // local snapshot fallback) feeds every picker AND the country used by
    // IMP/limitation/CAA matching. Legacy shared-data files only when
    // neither is available.
    const geo = await loadGeoAirports();
    if (geo?.rows?.length) {
      for (const row of geo.rows) addEntry(row);
      this.countryOptions = [...countries].sort((a, b) => a.localeCompare(b));
      console.log(`[leon-sync] airport directory: ${this.airportDirectoryByIcao.size} airports, ${this.countryOptions.length} countries (${geo.source})`);
      return;
    }

    let payload = null;
    for (const filePath of AIRPORT_DIRECTORY_CANDIDATES) {
      payload = await readJsonIfExists(filePath);
      if (payload) break;
    }
    if (!payload || typeof payload !== "object") {
      this.countryOptions = [];
      return;
    }
    if (Array.isArray(payload)) {
      for (const row of payload) addEntry(row);
    } else {
      for (const [icaoKey, row] of Object.entries(payload)) addEntry(row, icaoKey);
    }
    this.countryOptions = [...countries].sort((a, b) => a.localeCompare(b));
    console.log(`[leon-sync] airport directory: ${this.airportDirectoryByIcao.size} airports, ${this.countryOptions.length} countries (legacy file)`);
  }

  async loadLocalCache() {
    const payload = await readJsonIfExists(this.cacheFilePath);
    if (!payload || !Array.isArray(payload.flights)) return false;

    // Version stamp (self-healing cache): flights normalized by older code
    // are discarded — but limitations always load; they live in the same
    // file and are user data, not derived from Leon.
    if ((payload.version ?? 1) !== FLIGHT_CACHE_VERSION) {
      if (Array.isArray(payload.limitations)) this.limitations = payload.limitations;
      if (Array.isArray(payload.rawLimitations)) this.rawLimitations = payload.rawLimitations;
      if (Array.isArray(payload.customLimitations)) {
        this.customLimitations = payload.customLimitations.map(migrateCustomLimitation);
      }
      if (Array.isArray(payload.deletedLimitations)) {
        this.deletedLimitations = payload.deletedLimitations.map(migrateCustomLimitation);
      }
      console.log(
        `[leon-sync] cache version ${payload.version ?? 1} != ${FLIGHT_CACHE_VERSION} — discarding ${payload.flights.length} cached flight(s), forcing a full re-sync`
      );
      return false;
    }

    this.flightsByNid.clear();
    this.aircraftByFlightNid.clear();
    let droppedStatusless = 0;
    const droppedExcluded = {};
    for (const entry of payload.flights) {
      if (!entry?.key || !entry?.flight) continue;
      if (!hasValidTripStatus(entry.flight)) {
        droppedStatusless += 1;
        continue;
      }
      const excludedKind = isExcludedFlightKind(entry.flight);
      if (excludedKind) {
        droppedExcluded[excludedKind] = (droppedExcluded[excludedKind] ?? 0) + 1;
        continue;
      }
      this.flightsByNid.set(entry.key, healCachedFlight(entry.flight));
      if (entry.aircraft) {
        this.aircraftByFlightNid.set(entry.key, entry.aircraft);
      }
    }

    this.syncStateByOperator.clear();
    if (payload.syncStateByOperator && typeof payload.syncStateByOperator === "object") {
      for (const [oprId, syncState] of Object.entries(payload.syncStateByOperator)) {
        if (syncState?.lastSyncTimestamp) {
          this.syncStateByOperator.set(oprId, syncState);
        }
      }
    }

    this.aircraftCacheByOperator.clear();
    if (payload.aircraftCacheByOperator && typeof payload.aircraftCacheByOperator === "object") {
      for (const [oprId, list] of Object.entries(payload.aircraftCacheByOperator)) {
        if (Array.isArray(list)) this.aircraftCacheByOperator.set(oprId, list);
      }
    }

    if (Array.isArray(payload.limitations)) {
      this.limitations = payload.limitations;
    }
    if (Array.isArray(payload.rawLimitations)) {
      this.rawLimitations = payload.rawLimitations;
    }
    if (Array.isArray(payload.customLimitations)) {
      this.customLimitations = payload.customLimitations.map(migrateCustomLimitation);
    }
    if (Array.isArray(payload.deletedLimitations)) {
      this.deletedLimitations = payload.deletedLimitations.map(migrateCustomLimitation);
    }

    if (droppedStatusless > 0) {
      console.log(`[leon-sync] cache load: dropped ${droppedStatusless} flight(s) without a trip status`);
    }
    const droppedParts = Object.entries(droppedExcluded).map(([kind, count]) => `${count} ${kind}`);
    if (droppedParts.length > 0) {
      console.log(`[leon-sync] cache load: dropped ${droppedParts.join(", ")} flight(s) (Item 7)`);
    }
    if (this.flightsByNid.size > 0) {
      this.state.source = "local-cache";
      this.state.lastRunAt = payload.savedAt ?? null;
      return true;
    }
    return false;
  }

  async persistLocalCache() {
    const payload = {
      version: FLIGHT_CACHE_VERSION,
      savedAt: new Date().toISOString(),
      flights: [...this.flightsByNid.entries()].map(([key, flight]) => ({
        key,
        flight,
        aircraft: this.aircraftByFlightNid.get(key) ?? null,
      })),
      syncStateByOperator: Object.fromEntries(this.syncStateByOperator.entries()),
      aircraftCacheByOperator: Object.fromEntries(this.aircraftCacheByOperator.entries()),
      limitations: this.limitations,
      rawLimitations: this.rawLimitations,
      customLimitations: this.customLimitations,
      deletedLimitations: this.deletedLimitations,
    };
    await fs.mkdir(path.dirname(this.cacheFilePath), { recursive: true });
    await fs.writeFile(this.cacheFilePath, JSON.stringify(payload), "utf-8");
  }

  startPolling() {
    if (this.interval) {
      clearInterval(this.interval);
    }
    this.interval = setInterval(() => {
      this.runSyncCycle().catch((error) => {
        console.error(`[leon-sync] sync cycle failed: ${errorDetail(error)}`);
        this.state.healthy = false;
        this.state.lastError = REASONS.leonSyncFailed();
      });
    }, this.pollMs);
  }

  /**
   * One-shot flight-cache purge (Item 4): drops every cached flight and the
   * per-operator sync checkpoints so the NEXT sync is a full initialSync that
   * repopulates with the current normalization. FLIGHTS ONLY — limitations
   * (and every other store: clocks, important, notam-check) are untouched;
   * persistLocalCache keeps them in the cache file.
   */
  async clearFlightCache() {
    const cleared = this.flightsByNid.size;
    this.flightsByNid.clear();
    this.aircraftByFlightNid.clear();
    this.syncStateByOperator.clear();
    await this.persistLocalCache();
    console.log(`[leon-sync] flight cache cleared (${cleared} flight(s)) — next sync repopulates from scratch`);
    // Kick a sync right away so the wall recovers without waiting for the poll.
    this.runSyncCycle().catch((error) => {
      console.error("[leon-sync] post-clear sync failed:", error?.message || error);
    });
    return cleared;
  }

  /**
   * Drop every in-memory trace of one operator after it was deleted from the
   * store: its cached flights/aircraft, per-operator sync state, credential
   * caches and GraphQL/checklist caches. Persists the trimmed cache so the
   * operator's flights don't reappear on a reload.
   */
  /**
   * Drop cached credentials + backoff for one operator so an edited refresh
   * token takes effect on the next request instead of after the ≤25-min
   * access-token TTL. Flights/roster caches stay — only auth state resets.
   */
  invalidateOperatorCredentials(oprId) {
    const key = String(oprId || "").trim();
    if (!key) return;
    this.tokensByOperator.delete(key);
    this.tokenExpiryByOperator.delete(key);
    this.refreshTokensByOperator.delete(key);
    this.operatorBackoff.delete(key);
  }

  async purgeOperator(oprId) {
    const key = String(oprId || "").trim();
    if (!key) return 0;
    let removed = 0;
    const prefix = `${key}:`;
    for (const cacheKey of [...this.flightsByNid.keys()]) {
      if (cacheKey.startsWith(prefix)) {
        this.flightsByNid.delete(cacheKey);
        this.aircraftByFlightNid.delete(cacheKey);
        removed += 1;
      }
    }
    this.syncStateByOperator.delete(key);
    this.aircraftCacheByOperator.delete(key);
    this.flightSelectionByOperator.delete(key);
    this.checklistDefsByOperator.delete(key);
    this.tokensByOperator.delete(key);
    this.tokenExpiryByOperator.delete(key);
    this.refreshTokensByOperator.delete(key);
    await this.persistLocalCache();
    console.log(`[leon-sync] purged operator ${key} (${removed} cached flight(s))`);
    return removed;
  }

  /**
   * Remove one aircraft (tail) from the wall. Leon is the source of truth, so
   * a true delete isn't possible while the tail still has flights in Leon —
   * instead this purges its currently-cached flights (immediate lane/list
   * removal), marks those flights deleted in the shared cache so a reload
   * won't bring them back, and hides the tail persistently so any flights a
   * later sync re-adds stay off the wall. Returns the count purged.
   */
  async purgeAircraft(oprId, registration) {
    const opr = String(oprId || "").trim();
    const reg = String(registration || "").trim();
    if (!opr || !reg) throw new Error("oprId and registration are required.");

    const purgedNids = [];
    for (const [cacheKey, aircraft] of [...this.aircraftByFlightNid.entries()]) {
      if ((aircraft?.oprId ?? "") === opr && (aircraft?.registration ?? "") === reg) {
        const flight = this.flightsByNid.get(cacheKey);
        const nid = flight?.flightNid ?? cacheKey.split(":").pop();
        if (nid != null) purgedNids.push(String(nid));
        this.flightsByNid.delete(cacheKey);
        this.aircraftByFlightNid.delete(cacheKey);
      }
    }
    // Keep the tail off the wall even if a later sync re-adds its flights.
    if (this.operatorsStore) {
      await this.operatorsStore.setAircraftHidden({ oprId: opr, registration: reg, isHidden: true }).catch(() => {});
      if (purgedNids.length > 0) {
        await this.operatorsStore.markFlightsDeleted({ oprId: opr, flightNids: purgedNids }).catch(() => {});
      }
    }
    await this.persistLocalCache();
    console.log(`[leon-sync] purged aircraft ${opr}:${reg} (${purgedNids.length} cached flight(s)) — hidden persistently`);
    return purgedNids.length;
  }

  async runSyncCycle() {
    // Concurrent callers (backend timer + any refresh=true request) share
    // ONE in-flight cycle instead of stacking extra Leon bursts.
    if (this.syncCycleInFlight) return this.syncCycleInFlight;
    // Watchdog: a cycle may NEVER hold the latch forever — when one hangs
    // past the cap the latch clears, the failure is surfaced, and the next
    // timer tick starts fresh (per-fetch timeouts reap the zombie work).
    const inner = this.#runSyncCycleInner();
    let watchdogTimer;
    const guarded = Promise.race([
      inner,
      new Promise((_, reject) => {
        watchdogTimer = setTimeout(
          () => reject(new Error(`sync cycle exceeded ${SYNC_CYCLE_WATCHDOG_MS / 60000} min — abandoning hung cycle`)),
          SYNC_CYCLE_WATCHDOG_MS
        );
      }),
    ])
      .catch((error) => {
        const message = errorDetail(error);
        this.state.lastError = /abandoning hung cycle/.test(message) ? REASONS.leonTooLong() : REASONS.leonSyncFailed();
        this.state.healthy = false;   // a hung or failed cycle is not healthy (2026-11-03: it was left as it was)
        console.error(`[leon-sync] ${message}`);
      })
      .finally(() => {
        clearTimeout(watchdogTimer);
        if (this.syncCycleInFlight === guarded) this.syncCycleInFlight = null;
      });
    this.syncCycleInFlight = guarded;
    return guarded;
  }

  /** Rate-limit shaped failure? (Leon's gateway answers HTML 403/429.) */
  static isRateLimitError(message) {
    return /\b(403|429)\b/.test(String(message || ""));
  }

  applyBackoff(oprId, message) {
    if (!LeonTimelineService.isRateLimitError(message)) return null;
    const previous = this.operatorBackoff.get(oprId);
    const level = Math.min((previous?.level ?? 0) + 1, 5);
    const delayMs = Math.min(BACKOFF_BASE_MS * 2 ** (level - 1), BACKOFF_MAX_MS);
    const untilMs = Date.now() + delayMs;
    this.operatorBackoff.set(oprId, { untilMs, level });
    console.warn(`[leon-sync] ${oprId}: rate-limited by Leon — backing off ${Math.round(delayMs / 60000)} min (level ${level})`);
    return untilMs;
  }

  async #runSyncCycleInner() {
    this.syncCycleCount += 1;
    const cycleStats = { updated: 0, skipped: 0, deleted: 0, excluded: {} };
    // Fleet-wide silence window: NO Leon traffic at all until it elapses.
    if (this.globalBackoff && Date.now() < this.globalBackoff.untilMs) {
      const untilText = new Date(this.globalBackoff.untilMs).toISOString().slice(11, 16);
      this.state.healthy = false;
      this.state.lastError = REASONS.leonPaused({ time: `${untilText}Z` });
      this.state.lastRunAt = new Date().toISOString();
      return;
    }
    try {
      const operators = await this.listConfiguredOperators();
      if (operators.length === 0) {
        throw new Error("No Leon operators configured.");
      }

      // Per-operator isolation: one operator's bad token / API failure must
      // NEVER stop the others (a single invalid token on a newly-added
      // operator once aborted the whole cycle and paused the entire fleet —
      // 2026-07-18 incident). Failures are recorded per operator (the
      // Operators page shows them on the right row) and summarized.
      // Rate hygiene: operators run SEQUENTIALLY with a short gap (no 8-way
      // burst), skip while inside their 403/429 backoff window, and only
      // refresh their aircraft roster when the cached one is stale.
      const operatorErrors = [];
      let succeeded = 0;
      let index = 0;
      for (const operator of operators) {
        const backoff = this.operatorBackoff.get(operator.oprId);
        if (backoff && Date.now() < backoff.untilMs) {
          operatorErrors.push({
            oprId: operator.oprId,
            message: `rate-limited — retrying in ${Math.max(1, Math.round((backoff.untilMs - Date.now()) / 60000))} min`,
            reason: REASONS.leonLimited({ opr: operator.oprId }),
          });
          continue;
        }
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, 2000));
        index += 1;
        try {
          const rosterAge = Date.now() - (this.aircraftFetchedAtByOperator.get(operator.oprId) ?? 0);
          if (rosterAge > AIRCRAFT_REFRESH_MS || !this.aircraftCacheByOperator.has(operator.oprId)) {
            await this.fetchAircraftForOperator(operator.oprId);
            this.aircraftFetchedAtByOperator.set(operator.oprId, Date.now());
          }
          const hadCheckpoint = this.syncStateByOperator.has(operator.oprId);
          const stats = hadCheckpoint
            ? await this.incrementalSync(operator.oprId)
            : await this.initialSync(operator.oprId);
          cycleStats.updated += stats.updated ?? 0;
          cycleStats.skipped += stats.skipped ?? 0;
          cycleStats.deleted += stats.deleted ?? 0;
          for (const [kind, count] of Object.entries(stats.excluded ?? {})) {
            cycleStats.excluded[kind] = (cycleStats.excluded[kind] ?? 0) + count;
          }
          // Window check, EVERY cycle (also right after an initial sync — the count is the point): flight
          // watch, pax, crew and never-modified flights reach the wall; Leon vs wall is counted and recorded.
          const checked = await this.windowCheck(operator.oprId);
          cycleStats.updated += checked.stats.updated ?? 0;
          cycleStats.deleted += checked.stats.deleted ?? 0;
          for (const [kind, count] of Object.entries(checked.stats.excluded ?? {})) {
            cycleStats.excluded[kind] = (cycleStats.excluded[kind] ?? 0) + count;
          }
          this.windowCheckByOperator.set(operator.oprId, checked.record);
          if (hadCheckpoint && (this.syncCycleCount === 1 || this.syncCycleCount % ROLLING_HORIZON_EVERY_N_CYCLES === 0)) {
            const rolled = await this.rollingHorizonPull(operator.oprId);
            cycleStats.updated += rolled.updated ?? 0;
          }
          succeeded += 1;
          this.operatorBackoff.delete(operator.oprId);
          await this.operatorsStore?.recordSyncOutcome?.(operator.oprId, { status: "success" });
        } catch (error) {
          // The raw text (status, Leon's body) is for the log and the rate-limit check; the Operators page and the
          // status line get a sentence a person can act on (lib/public-error.mjs).
          const message = errorDetail(error);
          const reason = leonOperatorReason(operator.oprId, message);
          this.applyBackoff(operator.oprId, message);
          operatorErrors.push({ oprId: operator.oprId, message, reason });
          console.error(`[leon-sync] operator ${operator.oprId} sync failed (isolated): ${message}`);
          await this.operatorsStore?.recordSyncOutcome?.(operator.oprId, { status: "error", error: reason });
        }
      }

      await this.recordWindowCheck(operators.map((operator) => operator.oprId));

      // Every ATTEMPTED operator rate-limited (and none succeeded) => the
      // block is server-wide: escalate to the global silence window and
      // clear per-operator timers (the global gate covers them).
      const attempted = index;
      const rateLimitedNow = operatorErrors.filter((e) => LeonTimelineService.isRateLimitError(e.message)).length;
      if (succeeded === 0 && attempted > 0 && rateLimitedNow >= attempted) {
        const level = Math.min((this.globalBackoff?.level ?? 0) + 1, 4);
        const delayMs = Math.min(GLOBAL_BACKOFF_BASE_MS * 2 ** (level - 1), GLOBAL_BACKOFF_MAX_MS);
        this.globalBackoff = { untilMs: Date.now() + delayMs, level };
        this.operatorBackoff.clear();
        console.warn(`[leon-sync] fleet-wide rate limit — going SILENT for ${Math.round(delayMs / 60000)} min (level ${level})`);
      } else if (succeeded > 0) {
        this.globalBackoff = null;
      }

      this.state.source = operators.length > 1 ? "leon-multi" : "leon";
      // Healthy while at least one operator syncs; failing operators are
      // named so the error reads as THEIR problem, not a global outage.
      this.state.healthy = succeeded > 0;
      this.state.operatorsOk = succeeded;
      this.state.operatorsTotal = operators.length;
      if (succeeded > 0) this.state.lastSuccessAt = new Date().toISOString();
      this.state.lastError = leonSummaryReason(operatorErrors);
      if (operatorErrors.length > 0) {
        console.error(`[leon-sync] ${operatorErrors.length} operator(s) failing: ${operatorErrors.map((e) => `${e.oprId} (${e.message.slice(0, 200)})`).join("; ")}`);
      }
      this.state.lastRunAt = new Date().toISOString();
      this.state.cacheStats = cycleStats;
      if (cycleStats.skipped > 0) {
        console.log(`[leon-sync] sync cycle: filtered ${cycleStats.skipped} flight(s) without a trip status`);
      }
      // Bug report 8 item 2.1 (2026-11-10): the log says how many flights the wall holds as unconfirmed, and which, so a
      // report of a missing red ring can be checked against what the sync saw (flight numbers only).
      {
        const unconfirmed = [...this.flightsByNid.values()].filter((f) => f?.isConfirmed === false).map((f) => `${f.flightNo}${f.timesToBeConfirmed ? "(TBC)" : ""}`);
        console.log(`[leon-sync] sync cycle: ${unconfirmed.length} unconfirmed flight(s) of ${this.flightsByNid.size}${unconfirmed.length ? `: ${unconfirmed.slice(0, 20).join(", ")}` : ""}`);
      }
      const excludedParts = Object.entries(cycleStats.excluded).map(([kind, count]) => `${count} ${kind}`);
      if (excludedParts.length > 0) {
        console.log(`[leon-sync] sync cycle: excluded ${excludedParts.join(", ")} flight(s) (Item 7)`);
      }
      if (cycleStats.updated > 0 || cycleStats.deleted > 0 || this.flightsByNid.size === 0) {
        await this.persistLocalCache();
      }
      // Live wall repaint: any cycle that changed flights notifies the SSE
      // hub (wired in server.mjs) so walls re-read the cache in ~1-2s
      // instead of waiting out their poll interval.
      if (cycleStats.updated > 0 || cycleStats.deleted > 0) {
        this.onFlightsChanged?.({ updated: cycleStats.updated, deleted: cycleStats.deleted });
      }
    } catch (error) {
      const message = errorDetail(error);
      console.error(`[leon-sync] sync cycle failed: ${message}`);
      this.state.healthy = false;
      // An empty list because the store could not be read is not "no operators".
      this.state.lastError = !/No Leon operators configured/.test(message)
        ? REASONS.leonSyncFailed()
        : this.operatorListFailed ? REASONS.leonOperatorsUnreadable() : REASONS.leonNoOperators();
      this.state.lastRunAt = new Date().toISOString();
      this.state.cacheStats = cycleStats;
    }
  }

  async getAccessToken(oprId = this.operatorId) {
    const cached = this.tokensByOperator.get(oprId);
    const cachedExpiry = this.tokenExpiryByOperator.get(oprId) ?? 0;
    if (cached && Date.now() < cachedExpiry) {
      return cached;
    }

    const refreshToken = await this.resolveOperatorRefreshToken(oprId);

    if (this.useOAuth) {
      const form = new URLSearchParams();
      form.set("grant_type", "refresh_token");
      form.set("client_id", this.clientId);
      form.set("client_secret", this.clientSecret);
      form.set("refresh_token", refreshToken);

      const response = await fetch(`${this.getBaseUrl(oprId)}/oauth2/code/token/`, {
        method: "POST",
        body: form,
      });

      if (!response.ok) {
        throw new Error(`OAuth token refresh failed: ${response.status}`);
      }

      const payload = await response.json();
      const token = payload.access_token;
      const tokenExpiresAtMs = Date.now() + ACCESS_TOKEN_TTL_MS;
      this.tokensByOperator.set(oprId, token);
      this.tokenExpiryByOperator.set(oprId, tokenExpiresAtMs);
      return token;
    }

    const form = new URLSearchParams();
    form.set("refresh_token", refreshToken);
    const response = await fetch(`${this.getBaseUrl(oprId)}/access_token/refresh/`, {
      method: "POST",
      body: form,
      // Unbounded fetches froze the whole sync loop when a socket hung
      // (2026-07-23: all operators' stamps stopped for hours, no errors).
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`API key token refresh failed: ${response.status}`);
    }
    const tokenText = (await response.text()).trim();
    if (!tokenText) {
      throw new Error("Token refresh returned an empty access token.");
    }
    const tokenExpiresAtMs = Date.now() + ACCESS_TOKEN_TTL_MS;
    this.tokensByOperator.set(oprId, tokenText);
    this.tokenExpiryByOperator.set(oprId, tokenExpiresAtMs);
    return tokenText;
  }

  async graphqlRequest(query, variables, oprId = this.operatorId) {
    const token = await this.getAccessToken(oprId);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    let response;
    try {
      response = await fetch(`${this.getBaseUrl(oprId)}/api/graphql/`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });
      // Body reads stay under the same abort window — a stalled body
      // stream (headers arrived, body never finishes) must also time out.
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`GraphQL request failed: ${response.status} ${errorBody.slice(0, 400)}`);
      }
      var payload = await response.json();
    } finally {
      clearTimeout(timeout);
    }
    if (payload.errors?.length) {
      throw new Error(`GraphQL returned errors: ${payload.errors[0].message}`);
    }
    return payload.data;
  }

  async introspectTypeFields(typeName, oprId) {
    const data = await this.graphqlRequest(
      `query { __type(name: ${JSON.stringify(typeName)}) { fields { name } } }`,
      undefined,
      oprId
    );
    return new Set((data.__type?.fields ?? []).map((field) => field.name));
  }

  /**
   * Build the flightList selection for this tenant from what its schema
   * actually exposes (introspected once per operator per process). Falls
   * back to the legacy minimal selection when introspection fails, so a
   * schema quirk can never take the sync down.
   */
  async resolveFlightSelection(oprId) {
    if (this.flightSelectionByOperator.has(oprId)) {
      return this.flightSelectionByOperator.get(oprId);
    }
    let selection;
    try {
      const [fwFields, flightFields, checklistItemFields] = await Promise.all([
        this.introspectTypeFields("FlightWatch", oprId),
        this.introspectTypeFields("Flight", oprId),
        this.introspectTypeFields("ChecklistItem", oprId).catch(() => new Set()),
      ]);
      const flightWatchFields = flightFields.has("flightWatch")
        ? WANTED_FLIGHTWATCH_FIELDS.filter((name) => fwFields.has(name))
        : [];
      selection = buildFlightSelection({
        flightWatchFields: flightWatchFields.length > 0 ? flightWatchFields : LEGACY_FLIGHTWATCH_FIELDS,
        includeChecklist: flightFields.has("checklist"),
        // Item 1: per-item group is fetched so SALES items can be excluded
        // explicitly; omitted on tenants whose schema doesn't expose it
        // (the OPS defs map still guards those).
        checklistItemHasDefinition: checklistItemFields.has("definition"),
        flightKindFields: WANTED_FLIGHT_KIND_FIELDS.filter((name) => flightFields.has(name)),
        // Bug report 7 follow-up item 1: the two other confirmation signals Leon carries, beside Flight.status.
        confirmationFields: [
          ...(flightFields.has("isConfirmed") ? ["isConfirmed"] : []),
          ...(flightFields.has("trip") ? ["trip { tripStatus }"] : []),
          // Bug report 8 item 2.1 (2026-11-10): "times to be confirmed" is Leon's fourth unconfirmed signal (the TBC mark)
          ...(flightFields.has("isTimesToBeConfirmed") ? ["isTimesToBeConfirmed"] : []),
        ],
      });
    } catch {
      selection = buildFlightSelection({
        flightWatchFields: LEGACY_FLIGHTWATCH_FIELDS,
        includeChecklist: false,
      });
    }
    this.flightSelectionByOperator.set(oprId, selection);
    return selection;
  }

  /**
   * A flight's services as Leon holds them (the phone wall's Service status sheet, 2026-10-27): the OPS checklist
   * items on the flight, each with its definition's label and its status caption, and the item's comment. Read on
   * demand when a person opens the sheet — one flight query plus the operator's definitions (cached 10 min) — with
   * the same two queries the intake proved against Leon (agent/lib/intake/leon-lookup.mjs). Cached 60 s per flight.
   * → [{ nid, label, section, status, caption, comment }] in Leon's order, or throws with Leon's words for the log.
   */
  async getFlightServices(flightNid, oprId = this.operatorId) {
    const key = `${oprId}:${flightNid}`;
    this.servicesCache = this.servicesCache || new Map();
    const hit = this.servicesCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    this.serviceDefs = this.serviceDefs || new Map();
    let defs = this.serviceDefs.get(oprId);
    if (!defs || Date.now() - defs.at > 10 * 60_000) {
      const d = await this.graphqlRequest(`query{ checklist{ getAvailableDefinitions(groupId: OPS){ nid label section statuses{ checklistStatusId caption } } } }`, undefined, oprId);
      defs = { at: Date.now(), map: new Map((d?.checklist?.getAvailableDefinitions ?? []).map((x) => [String(x.nid), { label: x.label ?? null, section: x.section ?? null, captions: Object.fromEntries((x.statuses ?? []).map((st) => [st.checklistStatusId, String(st.caption ?? '').trim()])) }])) };
      this.serviceDefs.set(oprId, defs);
    }
    const f = await this.graphqlRequest(`query($n:FlightNid!){ flight(flightNid:$n){ checklist{ allItems{ cdNid csId comment } } } }`, { n: Number(flightNid) }, oprId);
    const items = f?.flight?.checklist?.allItems ?? [];
    const value = items.map((it) => {
      const def = defs.map.get(String(it.cdNid)) || {};
      return { nid: String(it.cdNid), label: def.label || `Service ${it.cdNid}`, section: def.section || null, status: it.csId ?? null, caption: def.captions?.[it.csId] || it.csId || null, comment: it.comment ?? null };
    });
    this.servicesCache.set(key, { at: Date.now(), value });
    return value;
  }

  /**
   * A flight's landing and overflight permits as Leon's own permit records hold them (2026-12-13): the country, the
   * permit number and the status come from these fields, never from a checklist note. The record's field names are
   * the tenant schema's, so they are introspected once per operator (Flight.landingPermits / overflightPermits → the
   * record type → its scalar fields, and name/code/caption fields of its country and status objects); a tenant
   * without the fields, or a failed read, gives no permits (logged), never an error for the sheet. Cached 60 s.
   * → { landing: [record], overflight: [record] } for shared/service-status.mjs normalisePermits.
   */
  async getFlightPermits(flightNid, oprId = this.operatorId) {
    const key = `${oprId}:${flightNid}`;
    this.permitsCache = this.permitsCache || new Map();
    const hit = this.permitsCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    this.permitSelection = this.permitSelection || new Map();
    let sel = this.permitSelection.get(oprId);
    if (!sel || (sel.failed && Date.now() - sel.at > 10 * 60_000)) {
      try {
        const named = (t) => { let x = t; while (x && !x.name && x.ofType) x = x.ofType; return x || {}; };
        const typeFields = async (name) => ((await this.graphqlRequest(`query { __type(name: ${JSON.stringify(name)}) { fields { name args { name } type { name kind ofType { name kind ofType { name kind ofType { name kind } } } } } } }`, undefined, oprId)).__type?.fields ?? []);
        const flight = await typeFields("Flight");
        const parts = {};
        const WANT = { country: ["name", "code", "countryName", "countryCode"], status: ["checklistStatusId", "status", "caption"], checklistStatus: ["checklistStatusId", "status", "caption"], airport: ["code", "icao", "name"], fir: ["name", "code"] };
        for (const field of ["landingPermits", "overflightPermits"]) {
          const f = flight.find((x) => x.name === field);
          if (!f) continue;
          const rec = named(f.type).name; if (!rec) continue;
          const fields = (await typeFields(rec)).filter((x) => !(x.args ?? []).length);
          const pieces = [];
          for (const x of fields) {
            const t = named(x.type);
            if (t.kind === "SCALAR" || t.kind === "ENUM") { if (!/file|document|note|comment|remark|price|cost|email|phone|contact/i.test(x.name)) pieces.push(x.name); continue; }
            if (t.kind === "OBJECT" && WANT[x.name]) {
              const sub = (await typeFields(t.name)).filter((y) => !(y.args ?? []).length && ["SCALAR", "ENUM"].includes(named(y.type).kind) && WANT[x.name].includes(y.name)).map((y) => y.name);
              if (sub.length) pieces.push(`${x.name} { ${sub.join(" ")} }`);
            }
          }
          if (pieces.length) parts[field] = pieces.join(" ");
        }
        sel = { at: Date.now(), parts, failed: false };
      } catch (error) {
        sel = { at: Date.now(), parts: {}, failed: true };
        console.error(`[leon-sync] permit fields for ${oprId} could not be read: ${errorDetail(error)}`);
      }
      this.permitSelection.set(oprId, sel);
    }
    const value = { landing: [], overflight: [] };
    const q = Object.entries(sel.parts).map(([field, pieces]) => `${field} { ${pieces} }`).join(" ");
    if (q) {
      try {
        const f = await this.graphqlRequest(`query($n:FlightNid!){ flight(flightNid:$n){ ${q} } }`, { n: Number(flightNid) }, oprId);
        value.landing = f?.flight?.landingPermits ?? []; value.overflight = f?.flight?.overflightPermits ?? [];
      } catch (error) { console.error(`[leon-sync] permits of flight ${flightNid} could not be read: ${errorDetail(error)}`); }
    }
    this.permitsCache.set(key, { at: Date.now(), value });
    return value;
  }

  /**
   * Every operator's whole fleet as Leon lists it (2026-12-13, Admin › Clients' aircraft picker: every aircraft, not
   * only the ones with flights in the wall's window). It is the list each sync already reads and keeps
   * (aircraftCacheByOperator); an operator not read yet in this process is read once. → [{ registration, oprId, type }]
   */
  async getFleet(oprIds = []) {
    const out = [];
    for (const oprId of oprIds) {
      let list = this.aircraftCacheByOperator.get(oprId);
      if (!list) { try { list = await this.fetchAircraftForOperator(oprId); } catch (error) { console.error(`[leon-sync] fleet of ${oprId} could not be read: ${errorDetail(error)}`); list = null; } }
      for (const a of list ?? []) if (a.registration && a.registration !== "UNKNOWN") out.push({ registration: a.registration, oprId, type: a.acftTypeShortName ?? a.acftTypeIcao ?? null, code: a.acftTypeIcao ?? null });
    }
    return out;
  }

  /**
   * The passenger NAMES of one flight (2026-11-10): for the client surface, which may no longer reach the agent
   * service (every /agent/api/* address is off a client's list). Names only — no document, no date of birth, no
   * place of birth — read with the operator's own Leon token, the way the agent's passenger viewer reads them
   * (agent/lib/passengers/api.mjs, LIST_QUERY + NAMES_QUERY). Leon may mask names on an operator account; then one
   * more read asks for the unmasked names only. Cached a minute. Nothing of a passenger reaches a log row.
   */
  async getFlightPassengerNames(flightNid, oprId = this.operatorId) {
    const key = `${oprId}:${flightNid}`;
    this.paxCache = this.paxCache || new Map();
    const hit = this.paxCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    const f = await this.graphqlRequest(`query($n:FlightNid!){ flight(flightNid:$n){ passengerList{ count realCount passengerContactList{ passengerContactNid contact{ name surname middleName maskingStatus{ isProfileDataMasked } } } } } }`, { n: Number(flightNid) }, oprId);
    const list = f?.flight?.passengerList;
    const rows = list?.passengerContactList ?? [];
    let names = rows.map((r) => ({ id: String(r.passengerContactNid ?? ""), name: [r.contact?.name, r.contact?.middleName, r.contact?.surname].filter(Boolean).join(" ").trim(), masked: r.contact?.maskingStatus?.isProfileDataMasked === true }));
    if (names.some((n) => n.masked || !n.name)) {
      const u = await this.graphqlRequest(`query($n:FlightNid!){ flight(flightNid:$n){ passengerList{ passengerContactList{ passengerContactNid contact{ unmaskedData{ name surname middleName } } } } } }`, { n: Number(flightNid) }, oprId).catch(() => null);
      const byId = new Map((u?.flight?.passengerList?.passengerContactList ?? []).map((r) => [String(r.passengerContactNid ?? ""), r.contact?.unmaskedData]));
      names = names.map((n) => { const d = byId.get(n.id); const full = d ? [d.name, d.middleName, d.surname].filter(Boolean).join(" ").trim() : ""; return { id: n.id, name: full || n.name || "Passenger" }; });
    } else names = names.map((n) => ({ id: n.id, name: n.name }));
    const value = { count: Number.isFinite(Number(list?.realCount ?? list?.count)) ? Number(list?.realCount ?? list?.count) : names.length, passengers: names };
    this.paxCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** Checklist status definitions (id -> ordered statuses + colors), cached. */
  async ensureChecklistDefs(oprId) {
    if (this.checklistDefsByOperator.has(oprId)) {
      const hit = this.checklistDefsByOperator.get(oprId);
      // a failed fetch (null) is tried again after ten minutes (2026-11-10): until then every flight number stayed
      // white until a restart
      if (hit !== null || Date.now() - (this.checklistDefsFailedAt?.get(oprId) ?? 0) < 10 * 60_000) return hit;
    }
    let defs = null;
    try {
      const data = await this.graphqlRequest(
        `query { checklist { getAvailableDefinitions(groupId: OPS) { nid label affectedAirport statuses { status color } } } }`,
        undefined,
        oprId
      );
      const definitions = data.checklist?.getAvailableDefinitions ?? [];
      defs = new Map(
        definitions.map((definition) => [
          definition.nid,
          {
            order: (definition.statuses ?? []).map((s) => s.status),
            colorByStatus: Object.fromEntries((definition.statuses ?? []).map((s) => [s.status, s.color])),
            // Upcoming Flight Table (bug report 3 item 10): which airport
            // cell this service colours (Leon AffectedAirport: adep/ades/
            // both) and its label (only Slot/Handling services count).
            label: definition.label ?? null,
            airport: definition.affectedAirport ?? null,
          },
        ])
      );
      if (defs.size === 0) defs = null;
    } catch (error) {
      defs = null; // tenant without OPS checklist definitions, or a failed read — IDs use default color until the next try
      console.error(`[leon-sync] checklist definitions for ${oprId} could not be read: ${errorDetail(error)}`);
    }
    if (defs === null) { this.checklistDefsFailedAt = this.checklistDefsFailedAt || new Map(); this.checklistDefsFailedAt.set(oprId, Date.now()); }
    this.checklistDefsByOperator.set(oprId, defs);
    return defs;
  }

  async fetchAircraftForOperator(oprId = this.operatorId) {
    if (!oprId) return [];
    const data = await this.graphqlRequest(
      `
        query {
          aircraftList {
            registration
            paxCapacity
            defaultFlightType
            acftType {
              acftTypeId
              icao
              shortName
              iata
            }
          }
        }
      `,
      undefined,
      oprId
    );

    const aircraft = (data.aircraftList ?? [])
      .map((row, index) => ({
        id: row.aircraftNid ?? `${oprId}-${row.registration ?? "UNKNOWN"}-${index}`,
        registration: row.registration ?? "UNKNOWN",
        paxCapacity: row.paxCapacity ?? null,
        defaultIcaoType: row.defaultFlightType ?? null,
        acftTypeId: row.acftType?.acftTypeId ?? null,
        acftTypeIcao: row.acftType?.icao ?? null,
        acftTypeShortName: row.acftType?.shortName ?? null,
        acftTypeIata: row.acftType?.iata ?? null,
      }))
      .sort((a, b) => a.registration.localeCompare(b.registration));

    this.aircraftCacheByOperator.set(oprId, aircraft);
    return aircraft;
  }

  async fetchFlightsForOperatorRange(oprId, fromDate, toDate) {
    const allRawFlights = [];
    const selection = await this.resolveFlightSelection(oprId);
    let chunkStart = new Date(fromDate);

    while (chunkStart <= toDate) {
      const chunkEnd = minDate(addDays(chunkStart, 9), toDate);
      const chunkStartText = chunkStart.toISOString().slice(0, 10);
      // Leon's timeInterval END DAY IS EXCLUSIVE (proven live 2026-07-23:
      // end "2026-07-23" returned ZERO flights starting that day; end
      // "2026-07-24" returned them all). Query one day PAST the requested
      // end so the range is fully covered — under-covering here once let
      // the movement refresh miss every flight starting "today" and mass-
      // evict airborne flights from the wall. This also closes the gap the
      // old code left at every 10-day chunk boundary (the boundary day
      // belonged to neither chunk).
      const requestedEnd = chunkEnd <= chunkStart ? addDays(chunkStart, 1) : chunkEnd;
      const chunkEndText = addDays(requestedEnd, 1).toISOString().slice(0, 10);
      const data = await this.graphqlRequest(
        `
          query {
            flightList(filter: { isCnl: false, timeInterval: { start: "${gqlString(chunkStartText)}", end: "${gqlString(chunkEndText)}" } }) {
              ${selection}
            }
          }
        `,
        undefined,
        oprId
      );
      allRawFlights.push(...(data.flightList ?? []));
      chunkStart = addDays(chunkEnd, 1);
    }

    return allRawFlights;
  }

  async initialSync(oprId = this.operatorId) {
    const now = new Date();
    const start = parseDate(process.env.LEON_SYNC_RANGE_START) ?? addDays(now, -7);
    const end = parseDate(process.env.LEON_SYNC_RANGE_END) ?? addDays(now, ROLLING_HORIZON_DAYS);
    const checkpointBeforeStart = new Date().toISOString();
    const selection = await this.resolveFlightSelection(oprId);
    const checklistDefs = await this.ensureChecklistDefs(oprId);

    const stats = { updated: 0, skipped: 0, deleted: 0, excluded: {} };
    let chunkStart = start;
    while (chunkStart <= end) {
      const chunkEnd = minDate(addDays(chunkStart, THREE_MONTHS_DAYS), end);
      const chunkStartText = chunkStart.toISOString().slice(0, 10);
      const chunkEndText = chunkEnd.toISOString().slice(0, 10);
      const data = await this.graphqlRequest(
        `
          query {
            flightList(filter: { isCnl: false, timeInterval: { start: "${gqlString(chunkStartText)}", end: "${gqlString(chunkEndText)}" } }) {
              ${selection}
            }
          }
        `,
        undefined,
        oprId
      );

      for (const rawFlight of data.flightList ?? []) {
        const mapped = mapLeonFlight(rawFlight, checklistDefs);
        if (!hasValidTripStatus(mapped)) {
          stats.skipped += 1;
          continue;
        }
        const excludedKind = isExcludedFlightKind(mapped);
        if (excludedKind) {
          stats.excluded[excludedKind] = (stats.excluded[excludedKind] ?? 0) + 1;
          continue;
        }
        mapped.oprId = oprId;
        const nid = this.flightCacheKey(oprId, mapped.flightNid);
        this.flightsByNid.set(nid, mapped);
        stats.updated += 1;
        this.aircraftByFlightNid.set(nid, {
          oprId,
          aircraftNid: rawFlight.acft?.aircraftNid ?? null,
          registration: rawFlight.acft?.registration ?? "UNKNOWN",
        });
      }

      chunkStart = addDays(chunkEnd, 1);
    }

    this.syncStateByOperator.set(oprId, { lastSyncTimestamp: checkpointBeforeStart });
    this.hasLiveLeonData = true;
    return stats;
  }

  /**
   * Window pull — the poll-side fix for everything Leon's modified-list does not carry.
   * Leon does NOT mark a flight modified when flight watch (ATD/ATA/TO/LDG/EET) is written (proven live: cwy-cwy
   * had 14 flights land in 24h with full movement data while the modified-list re-delivered only 2), nor when the
   * pax list or the crew changes (passengerListLastModificationTime / crewLastModificationTime move on their own;
   * 2 pax + 5 crew differences found 2026-10-06), and a flight nobody touches never appears in it at all. One
   * flightList request over [from, to] through the exact same map/filter/upsert pipeline repairs all of that.
   * Returns { stats, mapped } where mapped holds this pull's valid flights (key -> { flight, registration }).
   */
  async windowPull(oprId, from, to) {
    const rawFlights = await this.fetchFlightsForOperatorRange(oprId, from, to);
    const checklistDefs = await this.ensureChecklistDefs(oprId);
    const stats = { updated: 0, skipped: 0, deleted: 0, excluded: {} };
    const mapped = new Map();
    for (const rawFlight of rawFlights) {
      const flight = mapLeonFlight(rawFlight, checklistDefs);
      const nid = this.flightCacheKey(oprId, flight.flightNid);
      if (!hasValidTripStatus(flight)) {
        if (this.flightsByNid.delete(nid)) this.aircraftByFlightNid.delete(nid);
        stats.skipped += 1;
        continue;
      }
      const excludedKind = isExcludedFlightKind(flight);
      if (excludedKind) {
        if (this.flightsByNid.delete(nid)) this.aircraftByFlightNid.delete(nid);
        stats.excluded[excludedKind] = (stats.excluded[excludedKind] ?? 0) + 1;
        continue;
      }
      flight.oprId = oprId;
      const registration = rawFlight.acft?.registration ?? "UNKNOWN";
      if (!sameFlightRecord(this.flightsByNid.get(nid), flight)) stats.updated += 1;
      this.flightsByNid.set(nid, flight);
      this.aircraftByFlightNid.set(nid, { oprId, aircraftNid: rawFlight.acft?.aircraftNid ?? null, registration });
      mapped.set(nid, { flight, registration });
    }

    // The window pull is AUTHORITATIVE — but only a COMPLETED, PLAUSIBLE
    // pull may evict. Any fetch failure (HTTP error, timeout/abort, 403/
    // 429, GraphQL errors) THROWS above and never reaches this point, so
    // errors always leave the cache untouched. The remaining risk is a
    // response that LOOKS successful but is incomplete (gateway
    // truncation, or the day-exclusive end bug that caused the 2026-07-23
    // mass-vanish of airborne flights) — hence three more layers:
    //   1. non-empty guard (empty pull never evicts),
    //   2. sanity share guard: if the pull would evict an implausibly
    //      large share of this operator's in-window flights, treat the
    //      response as suspect and evict NOTHING,
    //   3. airborne flights (departed, not yet arrived) are NEVER evicted
    //      on the basis of absence — absence of the highest-risk rows is
    //      itself evidence the pull is incomplete.
    // Every eviction (or refusal) is logged with counts for diagnosis.
    if (rawFlights.length > 0) {
      const returned = new Set(rawFlights.map((raw) => this.flightCacheKey(oprId, raw.flightNid)));
      const prefix = `${oprId}:`;
      const candidates = [];
      let inWindow = 0;
      let airborneSpared = 0;
      for (const [key, flight] of [...this.flightsByNid.entries()]) {
        if (!key.startsWith(prefix)) continue;
        const start = parseDate(flight.startTimeUTC)?.getTime();
        const end = parseDate(flight.endTimeUTC)?.getTime();
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
        if (start < from.getTime() || end > to.getTime()) continue;
        inWindow += 1;
        if (returned.has(key)) continue;
        const isAirborne = Boolean(flight.atd && !flight.ata) || flight.movementState === "airborne";
        if (isAirborne) {
          airborneSpared += 1;
          console.warn(`[leon-sync] window pull ${oprId}: pull did NOT return AIRBORNE ${flight.flightNo} (nid ${flight.flightNid}, dep ${flight.startTimeUTC}) — keeping it (airborne flights are never absence-evicted)`);
          continue;
        }
        candidates.push({ key, flight });
      }
      const maxPlausible = Math.max(3, Math.ceil(inWindow * 0.3));
      if (candidates.length > maxPlausible || (airborneSpared > 0 && candidates.length > 0 && candidates.length >= inWindow * 0.2)) {
        console.error(`[leon-sync] window pull ${oprId}: REFUSING eviction — pull would remove ${candidates.length}/${inWindow} in-window flight(s) (limit ${maxPlausible}, airborne missing: ${airborneSpared}). Response treated as partial; cache left intact.`);
      } else {
        // Absence from the pull is a reason to ASK, not to delete (Bug Report 9, 2026-12-13: "one flight disappeared
        // after its time moved earlier"). Each absent flight is read again by its own id: Leon still holds it and it is
        // a valid flight (its time moved out of the pulled days, or the list left it out) → it is KEPT with Leon's new
        // times; Leon no longer holds it, or it became cancelled/positioning/statusless → it goes; the read failed →
        // it stays for the next cycle. At most WINDOW_EVICT_REREAD_MAX reads a pull; the rest wait a cycle, untouched.
        let kept = 0;
        for (const { key, flight } of candidates.slice(0, WINDOW_EVICT_REREAD_MAX)) {
          let outcome;
          try {
            ({ outcome } = await this.resyncFlightByNid(oprId, flight.flightNid, { persist: false }));
          } catch (error) {
            console.warn(`[leon-sync] window pull ${oprId}: ${flight.flightNo} (nid ${flight.flightNid}) is absent from the pull and its own read failed (${error instanceof Error ? error.message : error}) — keeping it`);
            continue;
          }
          if (outcome === "updated") {
            kept += 1;
            stats.updated += 1;
            const now = this.flightsByNid.get(key);
            console.log(`[leon-sync] window pull ${oprId}: kept ${flight.flightNo} (nid ${flight.flightNid}) — absent from the pull but Leon still holds it (${flight.startTimeUTC} -> ${now?.startTimeUTC ?? "?"})`);
            continue;
          }
          stats.deleted += 1;
          console.log(`[leon-sync] window pull ${oprId}: evicted ${flight.flightNo} (nid ${flight.flightNid}, ${flight.startTimeUTC} -> ${flight.endTimeUTC}) — absent from a complete window pull and from its own read (${outcome})`);
        }
        if (candidates.length > WINDOW_EVICT_REREAD_MAX) {
          console.warn(`[leon-sync] window pull ${oprId}: ${candidates.length - WINDOW_EVICT_REREAD_MAX} more absent flight(s) wait for the next cycle (at most ${WINDOW_EVICT_REREAD_MAX} re-reads a pull)`);
        }
        if (kept > 0) console.log(`[leon-sync] window pull ${oprId}: ${kept} absent flight(s) kept after their own read`);
        if (stats.deleted > 0) {
          console.log(`[leon-sync] window pull ${oprId}: evicted ${stats.deleted}/${inWindow} in-window flight(s)`);
        }
      }
    }
    return { stats, mapped };
  }

  /** The wall's window for the count check: the global visibility settings (one wall reality, see server.mjs). */
  async wallWindowSettings() {
    const vis = await (this.getVisibilitySettings?.() ?? Promise.resolve(null)).catch(() => null);
    const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    return { upcomingHorizonHours: num(vis?.upcomingHorizonHours, 24), postLandingHours: num(vis?.postLandingHours, 2.5) };
  }

  /** Keys of this operator's cached flights the wall shows right now (same tests as getFlights). */
  wallKeysFor(oprId, vis, hiddenKeys, nowMs) {
    const keys = new Set();
    const prefix = `${oprId}:`;
    for (const [key, flight] of this.flightsByNid.entries()) {
      if (!key.startsWith(prefix)) continue;
      const registration = this.aircraftByFlightNid.get(key)?.registration ?? flight.aircraftRegistration ?? "UNKNOWN";
      if (hiddenKeys.has(this.aircraftHideKey(oprId, registration))) continue;
      if (!flightVisibleInWindow(flight, nowMs, vis)) continue;
      keys.add(key);
    }
    return keys;
  }

  /**
   * Window check (bug report 7 follow-up item 2): pull the wall's window from Leon, COUNT Leon's flights in it
   * against the wall's, repair, count again. Returns the record for this operator:
   *   { oprId, at, leon, wall, before: { wall, missing, extra, stale }, missing: [flightNo…], extra: [flightNo…] }
   * "missing" = in Leon's window but not on the wall; "extra" = on the wall but not in Leon's window.
   * Extras left after the pull (e.g. eviction refused as implausible) are re-read one by one (≤ 10).
   */
  async windowCheck(oprId) {
    const nowMs = Date.now();
    const vis = await this.wallWindowSettings();
    const hiddenKeys = await this.listHiddenAircraftKeys();
    const from = new Date(nowMs - Math.max(24, vis.postLandingHours + 6) * 3600_000);
    const to = new Date(nowMs + (vis.upcomingHorizonHours + 12) * 3600_000);
    const before = this.wallKeysFor(oprId, vis, hiddenKeys, nowMs);
    const snapshot = new Map([...before].map((key) => [key, this.flightsByNid.get(key)]));
    const { stats, mapped } = await this.windowPull(oprId, from, to);
    const leonKeys = new Set();
    let hiddenInWindow = 0; // in Leon's window but on an aircraft hidden from the wall: not counted on either side
    for (const [key, { flight, registration }] of mapped) {
      if (!flightVisibleInWindow(flight, nowMs, vis)) continue;
      if (hiddenKeys.has(this.aircraftHideKey(oprId, registration))) hiddenInWindow += 1;
      else leonKeys.add(key);
    }
    const missingBefore = [...leonKeys].filter((key) => !before.has(key));
    const extraBefore = [...before].filter((key) => !leonKeys.has(key));
    const staleBefore = [...leonKeys].filter((key) => before.has(key) && !sameFlightRecord(snapshot.get(key), mapped.get(key).flight));
    let after = this.wallKeysFor(oprId, vis, hiddenKeys, nowMs);
    let extra = [...after].filter((key) => !leonKeys.has(key));
    if (extra.length > 0) {
      for (const key of extra.slice(0, 10)) {
        try {
          await this.resyncFlightByNid(oprId, key.slice(oprId.length + 1), { persist: false });
        } catch (error) {
          console.warn(`[leon-sync] window check ${oprId}: re-read of ${key} failed: ${error instanceof Error ? error.message : error}`);
        }
      }
      after = this.wallKeysFor(oprId, vis, hiddenKeys, nowMs);
      extra = [...after].filter((key) => !leonKeys.has(key));
      stats.updated += 1; // re-reads may have changed or evicted flights: persist + repaint
    }
    const missing = [...leonKeys].filter((key) => !after.has(key));
    const label = (key) => (this.flightsByNid.get(key) ?? mapped.get(key)?.flight ?? snapshot.get(key))?.flightNo ?? key;
    const record = {
      oprId,
      at: new Date(nowMs).toISOString(),
      leon: leonKeys.size,
      wall: after.size,
      hidden: hiddenInWindow,
      before: { wall: before.size, missing: missingBefore.length, extra: extraBefore.length, stale: staleBefore.length },
      missing: missing.slice(0, 12).map(label),
      extra: extra.slice(0, 12).map(label),
      missingBefore: missingBefore.slice(0, 12).map(label),
      extraBefore: extraBefore.slice(0, 12).map(label),
    };
    if (missingBefore.length || extraBefore.length) {
      console.warn(`[leon-sync] window check ${oprId}: Leon ${leonKeys.size} · wall ${before.size} BEFORE repair — ${missingBefore.length} missing (${record.missingBefore.join(", ")}), ${extraBefore.length} extra (${record.extraBefore.join(", ")}); after repair wall ${after.size}${missing.length || extra.length ? ` — STILL ${missing.length} missing, ${extra.length} extra` : " — agree"}`);
    }
    return { record, stats };
  }

  /** Rolling horizon: upsert-only pull of [now, now + 30 d] (see ROLLING_HORIZON_EVERY_N_CYCLES). Never evicts. */
  async rollingHorizonPull(oprId) {
    const from = new Date();
    const to = addDays(from, ROLLING_HORIZON_DAYS);
    const rawFlights = await this.fetchFlightsForOperatorRange(oprId, from, to);
    const checklistDefs = await this.ensureChecklistDefs(oprId);
    const stats = { updated: 0, added: 0 };
    for (const rawFlight of rawFlights) {
      const mapped = mapLeonFlight(rawFlight, checklistDefs);
      if (!hasValidTripStatus(mapped) || isExcludedFlightKind(mapped)) continue;
      mapped.oprId = oprId;
      const nid = this.flightCacheKey(oprId, mapped.flightNid);
      const previous = this.flightsByNid.get(nid);
      if (!previous) stats.added += 1;
      if (!sameFlightRecord(previous, mapped)) stats.updated += 1;
      this.flightsByNid.set(nid, mapped);
      this.aircraftByFlightNid.set(nid, { oprId, aircraftNid: rawFlight.acft?.aircraftNid ?? null, registration: rawFlight.acft?.registration ?? "UNKNOWN" });
    }
    console.log(`[leon-sync] rolling horizon ${oprId}: ${rawFlights.length} flight(s) over the next ${ROLLING_HORIZON_DAYS} d; ${stats.added} were missing from the cache, ${stats.updated} added or changed`);
    return stats;
  }

  async incrementalSync(oprId = this.operatorId) {
    const operatorState = this.syncStateByOperator.get(oprId);
    const dateTime = operatorState?.lastSyncTimestamp ?? new Date().toISOString();
    const selection = await this.resolveFlightSelection(oprId);
    const checklistDefs = await this.ensureChecklistDefs(oprId);
    const data = await this.graphqlRequest(
      `
        query {
          flights {
            getModifiedFlightList(dateTime: "${gqlString(dateTime)}") {
              timestamp
              created {
                ${selection}
              }
              changed {
                ${selection}
              }
              deleted
            }
          }
        }
      `,
      undefined,
      oprId
    );

    const stats = { updated: 0, skipped: 0, deleted: 0, excluded: {} };
    const delta = data.flights?.getModifiedFlightList;
    if (!delta) {
      return stats;
    }

    for (const row of [...(delta.created ?? []), ...(delta.changed ?? [])]) {
      const mapped = mapLeonFlight(row, checklistDefs);
      const nid = this.flightCacheKey(oprId, mapped.flightNid);
      if (!hasValidTripStatus(mapped)) {
        // A modified flight can LOSE its trip status — evict it too.
        if (this.flightsByNid.delete(nid)) this.aircraftByFlightNid.delete(nid);
        stats.skipped += 1;
        continue;
      }
      const excludedKind = isExcludedFlightKind(mapped);
      if (excludedKind) {
        // A flight can BECOME cancelled/positioning/simulator — evict it.
        if (this.flightsByNid.delete(nid)) this.aircraftByFlightNid.delete(nid);
        stats.excluded[excludedKind] = (stats.excluded[excludedKind] ?? 0) + 1;
        continue;
      }
      mapped.oprId = oprId;
      this.flightsByNid.set(nid, mapped);
      stats.updated += 1;
      this.aircraftByFlightNid.set(nid, {
        oprId,
        aircraftNid: row.acft?.aircraftNid ?? null,
        registration: row.acft?.registration ?? "UNKNOWN",
      });
    }

    for (const deletedNid of delta.deleted ?? []) {
      const key = this.flightCacheKey(oprId, deletedNid);
      this.flightsByNid.delete(key);
      this.aircraftByFlightNid.delete(key);
      stats.deleted += 1;
    }

    const nextTimestamp =
      typeof delta.timestamp === "number"
        ? new Date(delta.timestamp * 1000).toISOString()
        : toIsoOrNull(delta.timestamp) || dateTime;
    this.syncStateByOperator.set(oprId, { lastSyncTimestamp: nextTimestamp });
    return stats;
  }

  async refreshNow() {
    await this.runSyncCycle();
  }

  /**
   * Webhook trigger path: re-pull ONE flight through the normal query path
   * and the standard normalization/filter pipeline (the webhook payload is
   * never trusted as state). Uses Leon's query { flight(flightNid:) } —
   * verified live. Returns { outcome } for health reporting:
   *   updated | evicted:<reason> | not-found-evicted
   */
  async resyncFlightByNid(oprId, flightNid, { persist = true } = {}) {
    const nid = Number(flightNid);
    if (!Number.isFinite(nid)) throw new Error(`Invalid flightNid: ${flightNid}`);
    const selection = await this.resolveFlightSelection(oprId);
    const checklistDefs = await this.ensureChecklistDefs(oprId);
    const data = await this.graphqlRequest(
      `query { flight(flightNid: ${nid}) { ${selection} } }`,
      undefined,
      oprId
    );
    const key = this.flightCacheKey(oprId, nid);
    const evict = () => {
      if (this.flightsByNid.delete(key)) this.aircraftByFlightNid.delete(key);
    };
    const raw = data.flight;
    if (!raw) {
      evict();
      if (persist) await this.persistLocalCache();
      return { outcome: "not-found-evicted" };
    }
    const mapped = mapLeonFlight(raw, checklistDefs);
    if (!hasValidTripStatus(mapped)) {
      evict();
      if (persist) await this.persistLocalCache();
      return { outcome: "evicted:no-trip-status" };
    }
    const excludedKind = isExcludedFlightKind(mapped);
    if (excludedKind) {
      evict();
      if (persist) await this.persistLocalCache();
      return { outcome: `evicted:${excludedKind}` };
    }
    mapped.oprId = oprId;
    this.flightsByNid.set(key, mapped);
    this.aircraftByFlightNid.set(key, {
      oprId,
      aircraftNid: raw.acft?.aircraftNid ?? null,
      registration: raw.acft?.registration ?? "UNKNOWN",
    });
    if (persist) await this.persistLocalCache();
    return { outcome: "updated" };
  }

  // ICAO aircraft type (C56X, E55P…) comes from the operator roster, which is
  // aircraft-level data — joined onto each payload group by registration so
  // the wall can show a type chip without a per-flight Leon field.
  attachAircraftTypes(groups) {
    for (const group of groups) {
      const roster = this.aircraftCacheByOperator.get(group.oprId) || [];
      const row = roster.find((entry) => entry.registration === group.registration);
      group.acftTypeIcao = row?.acftTypeIcao ?? null;
      group.acftTypeShortName = row?.acftTypeShortName ?? null;
      group.defaultIcaoType = row?.defaultIcaoType ?? null;
    }
  }

  async getFlights({ from, to, oprId, refresh, allOperators, includeHidden, applyTimeWindow } = {}) {
    const forceLive = refresh === true || String(refresh) === "true";
    const targetOprId = String(oprId || "").trim();
    const useAllOperators = allOperators === true || (!targetOprId && forceLive);
    // The hidden-aircraft filter is a WALL concern. The console's aircraft
    // management view passes includeHidden so a disabled tail stays listed
    // (and re-enable-able) instead of vanishing until a manual DB edit.
    const hiddenKeys = includeHidden === true ? new Set() : await this.listHiddenAircraftKeys();
    // Item 9: upcoming-horizon / post-landing visibility. Settings come from
    // the display-settings store via a server-injected getter; the aircraft
    // management view opts out (its 7-day upcoming counts must see ahead).
    const visSettings = applyTimeWindow === false
      ? null
      : await (this.getVisibilitySettings?.() ?? Promise.resolve(null));
    const visNowMs = Date.now();
    const inTimeWindow = (flight) =>
      visSettings === null || flightVisibleInWindow(flight, visNowMs, visSettings);

    if (forceLive || useAllOperators || targetOprId) {
      const configured = await this.listConfiguredOperators();
      if (configured.length === 0) {
        throw new PublicError(REASONS.leonNoOperators());
      }

      const operators = useAllOperators
        ? configured
        : configured.filter((operator) => operator.oprId === targetOprId);
      if (operators.length === 0) {
        throw new PublicError(`Operator ${targetOprId} is not set up on the wall.`);
      }

      if (forceLive) {
        await this.runSyncCycle();
      }

      const operatorById = new Map(operators.map((operator) => [operator.oprId, operator]));
      const records = [];
      for (const [nid, flight] of this.flightsByNid.entries()) {
        const aircraft = this.aircraftByFlightNid.get(nid) ?? {
          oprId: flight.oprId ?? this.operatorId,
          aircraftNid: null,
          registration: flight.aircraftRegistration ?? "UNKNOWN",
        };
        const activeOprId = aircraft.oprId ?? flight.oprId;
        if (!operatorById.has(activeOprId)) continue;
        if (!overlapsRange(flight, from, to)) continue;
        const registration = aircraft.registration ?? flight.aircraftRegistration ?? "UNKNOWN";
        if (hiddenKeys.has(this.aircraftHideKey(activeOprId, registration))) continue;
        if (!inTimeWindow(flight)) continue;
        const operator = operatorById.get(activeOprId);
        const operatorName = flight.operatorName ?? operator.name ?? activeOprId;
        records.push({
          oprId: activeOprId,
          operatorName,
          aircraftNid: aircraft.aircraftNid ?? null,
          registration,
          flight: this.decorateFlightWithLimitations(flight, {
            oprId: activeOprId,
            operatorName,
            registration,
          }),
        });
      }

      const grouped = groupFlights(records);
      this.attachAircraftTypes(grouped);
      return {
        source: operators.length > 1 ? "leon-live-multi" : "leon-live",
        syncedAt: new Date().toISOString(),
        lastSyncTimestamp: null,
        totalFlights: records.length,
        totalAircraft: grouped.length,
        aircraft: grouped,
        oprId: useAllOperators ? null : targetOprId,
        operators: operators.map((operator) => operator.oprId),
        windowCheck: this.getWindowCheck(),
      };
    }

    const records = [];
    for (const [nid, flight] of this.flightsByNid.entries()) {
      if (!overlapsRange(flight, from, to)) {
        continue;
      }
      const aircraft = this.aircraftByFlightNid.get(nid) ?? {
        oprId: flight.oprId ?? this.operatorId,
        aircraftNid: null,
        registration: "UNKNOWN",
      };
      const hideKey = this.aircraftHideKey(aircraft.oprId ?? this.operatorId, aircraft.registration);
      if (hiddenKeys.has(hideKey)) continue;
      if (!inTimeWindow(flight)) continue;
      const fallbackOprId = aircraft.oprId ?? this.operatorId;
      records.push({
        oprId: fallbackOprId,
        operatorName: flight.operatorName ?? fallbackOprId,
        aircraftNid: aircraft.aircraftNid,
        registration: aircraft.registration,
        flight: this.decorateFlightWithLimitations(flight, {
          oprId: fallbackOprId,
          operatorName: flight.operatorName ?? fallbackOprId,
          registration: aircraft.registration,
        }),
      });
    }
    const grouped = groupFlights(records);
    this.attachAircraftTypes(grouped);
    return {
      source: this.state.source,
      syncedAt: this.state.lastRunAt,
      lastSyncTimestamp: null,
      totalFlights: records.length,
      totalAircraft: grouped.length,
      aircraft: grouped,
      oprId: this.operatorId,
      operators: [...new Set(records.map((row) => row.oprId).filter(Boolean))],
      windowCheck: this.getWindowCheck(),
    };
  }

  /**
   * One word for every reader of the feed's health (2026-11-03): the console dot, the Operators page, the wall's
   * /api/health and the portal's service checker. Green only for "working": the last cycle synced every operator and
   * ran within five cycles. "partial" names that some operators fail; "stale" that the cycles stopped; "unknown" that
   * none has finished yet — never green by default.
   */
  feedVerdict(now = Date.now()) {
    if (!this.state.configured) return "not_set_up";
    if (this.state.healthy === null || !this.state.lastRunAt) return "unknown";
    if (now - Date.parse(this.state.lastRunAt) > Math.max(10 * 60_000, 5 * this.pollMs)) return "stale";
    if (this.state.healthy === false) return "failing";
    if (this.state.operatorsTotal != null && this.state.operatorsOk < this.state.operatorsTotal) return "partial";
    return "working";
  }

  async getAircraftSchedule({ days = 7, refresh = true } = {}) {
    const now = new Date();
    const fromIso = now.toISOString();
    const toIso = addDays(now, Number(days) || 7).toISOString();
    const hiddenKeys = await this.listHiddenAircraftKeys();
    const result = await this.getFlights({
      from: fromIso,
      to: toIso,
      refresh,
      allOperators: true,
      includeHidden: true,
      applyTimeWindow: false,
    });

    const byKey = new Map();
    for (const aircraftGroup of result.aircraft) {
      const registration = aircraftGroup.registration || "UNKNOWN";
      const oprId = aircraftGroup.oprId ?? aircraftGroup.flights?.[0]?.oprId ?? "unknown";
      const key = this.aircraftHideKey(oprId, registration);
      byKey.set(key, {
        oprId,
        operatorName: aircraftGroup.flights?.[0]?.operatorName ?? oprId,
        registration,
        flightCount: aircraftGroup.flights?.length ?? 0,
        isHidden: hiddenKeys.has(key),
        nextFlightStart: aircraftGroup.flights?.[0]?.startTimeUTC ?? null,
      });
    }

    return {
      source: result.source,
      days: Number(days) || 7,
      from: fromIso,
      to: toIso,
      totalAircraft: byKey.size,
      aircraft: [...byKey.values()].sort((a, b) => a.registration.localeCompare(b.registration)),
    };
  }

  async getLegacyFlightsData({ from, to } = {}) {
    const hiddenKeys = await this.listHiddenAircraftKeys();
    const result = await this.getFlights({ from, to });
    const byKey = new Map();
    for (const aircraft of result.aircraft) {
      const hideKey = this.aircraftHideKey(aircraft.oprId ?? "unknown", aircraft.registration);
      if (hiddenKeys.has(hideKey)) continue;
      byKey.set(`${aircraft.oprId ?? "unknown"}:${aircraft.aircraftNid ?? "none"}:${aircraft.registration}`, aircraft);
    }

    const allAircraft = new Map();
    for (const aircraft of this.aircraftByFlightNid.values()) {
      const registration = aircraft.registration || "UNKNOWN";
      const oprId = aircraft.oprId ?? this.operatorId ?? "unknown";
      const hideKey = this.aircraftHideKey(oprId, registration);
      if (hiddenKeys.has(hideKey)) continue;
      const key = `${oprId}:${aircraft.aircraftNid ?? "none"}:${registration}`;
      if (!allAircraft.has(key)) {
        allAircraft.set(key, {
          oprId,
          aircraftNid: aircraft.aircraftNid ?? null,
          registration,
        });
      }
    }

    const sortedAircraft = [...allAircraft.values()].sort((a, b) =>
      a.registration.localeCompare(b.registration)
    );

    return sortedAircraft.map((aircraftEntry) => {
      const match = byKey.get(`${aircraftEntry.oprId}:${aircraftEntry.aircraftNid ?? "none"}:${aircraftEntry.registration}`);
      const dedupMap = new Map();
      for (const flight of match?.flights ?? []) {
        const key = flightDedupKey(flight, aircraftEntry.registration);
        const existing = dedupMap.get(key);
        if (!existing) {
          dedupMap.set(key, flight);
          continue;
        }

        // Prefer non-cancelled flights when duplicate flight blocks exist.
        if (existing.isCnl && !flight.isCnl) {
          dedupMap.set(key, flight);
          continue;
        }
        if (existing.isCnl === flight.isCnl) {
          const existingModified = parseDate(existing.flightLastModificationTime)?.getTime() ?? 0;
          const candidateModified = parseDate(flight.flightLastModificationTime)?.getTime() ?? 0;
          if (candidateModified > existingModified) {
            dedupMap.set(key, flight);
          }
        }
      }

      const mappedFlights = [...dedupMap.values()]
        .sort((a, b) => {
          const at = parseDate(a.startTimeUTC)?.getTime() ?? 0;
          const bt = parseDate(b.startTimeUTC)?.getTime() ?? 0;
          return at - bt;
        })
        .map((flight) => ({
          id: String(flight.flightNid),
          flightNid: flight.flightNid,
          flightNo: flight.flightNo,
          tripNo: flight.tripNo,
          tripStatus: flight.status ?? "confirmed",
          acft: aircraftEntry.registration,
          acftNid: aircraftEntry.aircraftNid,
          adep: {
            id: `${flight.adep?.icao ?? "UNK"}-ADEP`,
            code: flight.adep?.icao ?? "UNK",
            name: flight.adep?.name ?? "Unknown",
            city: flight.adep?.city ?? "",
            weather: flight.adep?.weather ?? "UNDEFINED",
            limitations: { limitations: [] },
            country: {
              id: "unknown-country",
              name: "UNKNOWN",
              limitations: { limitations: [] },
            },
          },
          ades: {
            id: `${flight.ades?.icao ?? "UNK"}-ADES`,
            code: flight.ades?.icao ?? "UNK",
            name: flight.ades?.name ?? "Unknown",
            city: flight.ades?.city ?? "",
            weather: flight.ades?.weather ?? "UNDEFINED",
            limitations: { limitations: [] },
            country: {
              id: "unknown-country",
              name: "UNKNOWN",
              limitations: { limitations: [] },
            },
          },
          startTimeUTC: flight.startTimeUTC,
          endTimeUTC: flight.endTimeUTC,
          flightWatch: {
            etd: flight.etd ?? flight.startTimeUTC ?? null,
            atd: flight.atd ?? flight.delayedDepartureUTC ?? null,
            eta: flight.eta ?? flight.endTimeUTC ?? null,
            ata: flight.ata ?? flight.delayedArrivalUTC ?? null,
            eet: null,
            ctot: null,
          },
          adep_services: "NEGATIVE",
          ades_services: "NEGATIVE",
          cwy_services: "NEGATIVE",
          wx_dep: flight.adep?.weather ?? "UNDEFINED",
          wx_arr: flight.ades?.weather ?? "UNDEFINED",
          limitations: { limitations: [] },
        }));

      return {
        acftNid: aircraftEntry.aircraftNid,
        flights: mappedFlights,
      };
    });
  }

  async getAircraft({ oprId, refresh, allOperators } = {}) {
    if (allOperators || !oprId) {
      const schedule = await this.getAircraftSchedule({ days: 7, refresh: refresh === true });
      return {
        source: schedule.source,
        oprId: null,
        totalAircraft: schedule.totalAircraft,
        aircraft: schedule.aircraft.map((row) => ({
          id: `${row.oprId}:${row.registration}`,
          oprId: row.oprId,
          operatorName: row.operatorName,
          registration: row.registration,
          flightCount: row.flightCount,
          isHidden: row.isHidden,
          paxCapacity: null,
          acftTypeId: null,
          acftTypeIcao: null,
          acftTypeShortName: null,
          acftTypeIata: null,
        })),
      };
    }

    const targetOprId = String(oprId || this.operatorId || "").trim();
    const cacheKey = targetOprId || "static-seed";
    const isSecondary = Boolean(targetOprId && targetOprId !== this.operatorId);

    if (isSecondary && !(await this.isAnyOperatorConfigured())) {
      throw new PublicError(REASONS.leonNoOperators());
    }

    if (refresh && targetOprId && (await this.isAnyOperatorConfigured())) {
      await this.fetchAircraftForOperator(targetOprId);
    }

    let aircraft = this.aircraftCacheByOperator.get(cacheKey) || [];
    if (aircraft.length === 0) {
      const grouped = groupFlights(
        [...this.flightsByNid.entries()].map(([nid, flight]) => {
          const ac = this.aircraftByFlightNid.get(nid) ?? { aircraftNid: null, registration: "UNKNOWN" };
          return { aircraftNid: ac.aircraftNid, registration: ac.registration, flight };
        })
      );
      aircraft = grouped.map((group, index) => ({
        id: group.aircraftNid ?? `${cacheKey}-${group.registration}-${index}`,
        registration: group.registration,
        paxCapacity: null,
        acftTypeId: null,
        acftTypeIcao: null,
        acftTypeShortName: null,
        acftTypeIata: null,
      }));
      this.aircraftCacheByOperator.set(cacheKey, aircraft);
    }

    return {
      source: isSecondary && this.isLeonConfigured ? "leon-live" : this.state.source,
      oprId: targetOprId || null,
      totalAircraft: aircraft.length,
      aircraft,
    };
  }

  getLimitations() {
    const nowMs = Date.now();
    const active = this.customLimitations.filter(
      (item) => item.isActive !== false && limitationInWindow(item, nowMs)
    );
    return {
      source: this.state.source,
      syncedAt: this.state.lastRunAt,
      count: active.length,
      limitations: active,
    };
  }

  getLegacyLimitationsPayload() {
    if (Array.isArray(this.rawLimitations) && this.rawLimitations.length > 0) {
      return { limitations: this.rawLimitations };
    }
    return {
      limitations: this.limitations.map((item, index) => ({
        id: item.id,
        index,
        title: item.title,
        description: item.description,
        isPermanent: item.isPermanent,
        startDate: item.startDate,
        endDate: item.endDate,
        type: item.type,
        airports: { airports: [] },
        countries: { countries: [] },
        flights: [],
      })),
    };
  }

  /**
   * Fleet-wide window-check summary from the latest per-operator records, appended to data/window-check.jsonl
   * (one line per cycle) so the Leon-vs-wall pair is on record. `agree` is false while any operator's latest
   * check still disagrees AFTER its repair; `stale` lists operators with no completed check for 10 min.
   */
  async recordWindowCheck(configuredOprIds) {
    const nowMs = Date.now();
    const records = configuredOprIds.map((oprId) => this.windowCheckByOperator.get(oprId)).filter(Boolean);
    const disagreeing = records.filter((r) => r.leon !== r.wall || r.missing.length || r.extra.length);
    const repaired = records.filter((r) => r.before.missing || r.before.extra);
    const stale = configuredOprIds.filter((oprId) => {
      const r = this.windowCheckByOperator.get(oprId);
      return !r || nowMs - Date.parse(r.at) > WINDOW_CHECK_STALE_MS;
    });
    const previous = this.windowCheckSummary;
    const summary = {
      at: new Date(nowMs).toISOString(),
      leon: records.reduce((n, r) => n + r.leon, 0),
      wall: records.reduce((n, r) => n + r.wall, 0),
      agree: disagreeing.length === 0,
      disagreeing: disagreeing.map((r) => ({ oprId: r.oprId, leon: r.leon, wall: r.wall, missing: r.missing, extra: r.extra, at: r.at })),
      disagreeSince: disagreeing.length === 0 ? null : previous?.disagreeSince ?? new Date(nowMs).toISOString(),
      stale,
      // The last cycle that FOUND a difference (and what it repaired) — kept for the console even after repair.
      lastRepair: repaired.length
        ? { at: new Date(nowMs).toISOString(), operators: repaired.map((r) => ({ oprId: r.oprId, missing: r.before.missing, extra: r.before.extra, stale: r.before.stale, examples: r.missingBefore.slice(0, 5) })) }
        : previous?.lastRepair ?? null,
    };
    this.windowCheckSummary = summary;
    const line = {
      at: summary.at,
      leon: summary.leon,
      wall: summary.wall,
      agree: summary.agree,
      // per operator: [Leon, wall, missing before repair, extra before repair, stale before repair, hidden-aircraft flights]
      ops: Object.fromEntries(records.map((r) => [r.oprId, [r.leon, r.wall, r.before.missing, r.before.extra, r.before.stale, r.hidden]])),
      ...(stale.length ? { stale } : {}),
    };
    try {
      const file = path.join(path.dirname(this.cacheFilePath), WINDOW_CHECK_LOG);
      await fs.appendFile(file, `${JSON.stringify(line)}\n`, "utf-8");
      if (this.syncCycleCount % 360 === 1) {
        const lines = (await fs.readFile(file, "utf-8")).split("\n").filter(Boolean);
        if (lines.length > WINDOW_CHECK_LOG_KEEP_LINES) await fs.writeFile(file, `${lines.slice(-WINDOW_CHECK_LOG_KEEP_LINES).join("\n")}\n`, "utf-8");
      }
    } catch (error) {
      console.warn(`[leon-sync] window check log not written: ${error instanceof Error ? error.message : error}`);
    }
    if (!summary.agree) {
      console.error(`[leon-sync] window check: Leon ${summary.leon} · wall ${summary.wall} — DISAGREE after repair: ${summary.disagreeing.map((d) => `${d.oprId} ${d.leon}/${d.wall}${d.missing.length ? ` missing ${d.missing.join(",")}` : ""}${d.extra.length ? ` extra ${d.extra.join(",")}` : ""}`).join("; ")}`);
    } else if (this.syncCycleCount % 30 === 1 || previous?.agree === false) {
      console.log(`[leon-sync] window check: Leon ${summary.leon} · wall ${summary.wall} — agree${stale.length ? ` (not checked: ${stale.join(", ")})` : ""}`);
    }
    return summary;
  }

  /** What the wall's status line and the console read. null until the first cycle has run. */
  getWindowCheck() {
    const s = this.windowCheckSummary;
    if (!s) return null;
    return { ...s, ageMs: Date.now() - Date.parse(s.at) };
  }

  getStatus() {
    return {
      ...this.state,
      // Always one of our sentences (lib/public-error.mjs): the console status line, the Operators page and the
      // portal service checker (/api/health) all show it.
      lastError: shownReason(this.state.lastError, REASONS.leonSyncFailed()),
      pollMs: this.pollMs,
      flightsCached: this.flightsByNid.size,
      limitationsCached: this.limitations.length,
      operatorsSynced: this.syncStateByOperator.size,
      storage: this.operatorsStore?.storageMode?.() ?? "unknown",
      cacheStats: this.state.cacheStats ?? { updated: 0, skipped: 0, deleted: 0 },
      windowCheck: this.getWindowCheck(),
      verdict: this.feedVerdict(),
    };
  }

  getFlightCountryByIcao(icao) {
    const key = normalizeIcao(icao);
    if (!key) return "";
    return this.airportDirectoryByIcao.get(key)?.country || "";
  }

  getMatchedLimitationIds(flight) {
    const nowMs = Date.now();
    const active = this.customLimitations.filter(
      (item) => item.isActive !== false && limitationInWindow(item, nowMs)
    );
    if (active.length === 0) return [];
    const depIcao = normalizeIcao(flight?.adep?.icao);
    const arrIcao = normalizeIcao(flight?.ades?.icao);
    const depCountry = this.getFlightCountryByIcao(depIcao);
    const arrCountry = this.getFlightCountryByIcao(arrIcao);
    const flightNid = String(flight?.flightNid ?? "");

    const matched = [];
    for (const item of active) {
      const match = item.match || {};
      // OR semantics across every selected target: a flight matches when it
      // IS one of the picked flights, or touches a picked airport, or
      // touches a picked country.
      const flightSet = new Set((match.flights || []).map((f) => String(f?.nid ?? f)).filter(Boolean));
      const airportSet = new Set((match.airportIcaos || []).map(normalizeIcao).filter(Boolean));
      const countrySet = new Set((match.countries || []).map(normalizeCountry).filter(Boolean));
      const flightMatch = flightSet.size > 0 && flightNid && flightSet.has(flightNid);
      const airportMatch =
        airportSet.size > 0 && (airportSet.has(depIcao) || airportSet.has(arrIcao));
      const countryMatch =
        countrySet.size > 0 && (countrySet.has(depCountry) || countrySet.has(arrCountry));
      if (flightMatch || airportMatch || countryMatch) {
        matched.push(item.id);
      }
    }
    return matched;
  }

  buildFlightMatchContext(flight, context = {}) {
    return {
      depIcao: flight?.adep?.icao ?? "",
      arrIcao: flight?.ades?.icao ?? "",
      depCountry: this.getFlightCountryByIcao(flight?.adep?.icao),
      arrCountry: this.getFlightCountryByIcao(flight?.ades?.icao),
      oprId: context.oprId ?? flight?.oprId ?? "",
      operatorName: context.operatorName ?? "",
      registration: context.registration ?? flight?.aircraftRegistration ?? "",
      startTimeUTC: flight?.startTimeUTC ?? null,
      flightNid: flight?.flightNid ?? null,
      isCommercial: typeof flight?.isCommercial === "boolean" ? flight.isCommercial : null,
      isFerry: typeof flight?.isFerry === "boolean" ? flight.isFerry : null,
    };
  }

  decorateFlightWithLimitations(flight, context = {}) {
    // Per-flight "Checked" acks (timeline info tab): an acked type's
    // content and indicator disappear FOR THIS FLIGHT for the rest of the
    // current check cycle. Filtering here propagates everywhere at once —
    // wall markers, console rows, overlay, the tab itself.
    const checkKey = `${context.oprId ?? flight?.oprId ?? ""}:${flight?.flightNid ?? ""}`;
    const flightChecks = this.flightChecksStore?.statusFor?.(checkKey) ?? {};
    // Bug report 3 item 3: a 'lim' ack must NOT hide the circles — ops
    // still need to see the flight HAS limitations. The ids stay; the pill
    // renders them muted/outlined via flight.checks.lim.
    const limitationIds = this.getMatchedLimitationIds(flight);
    const limitationMap = new Map(this.customLimitations.map((item) => [item.id, item]));
    const limitations = limitationIds
      .map((id) => limitationMap.get(id))
      .filter(Boolean)
      .map((item) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        type: "LIM", // the type taxonomy is gone (Item 9)
        source: "custom",
      }));

    const matchCtx = this.buildFlightMatchContext(flight, context);

    // CAA Details (Item 4): matched authorities ride as type "CAA" — the
    // pill shows the teal CAA marker, the overlay renders the contact block.
    if (this.caaStore?.loaded && !flightChecks.caa) {
      for (const entry of this.caaStore.matchFlight(matchCtx)) {
        limitations.push({
          id: entry.id,
          title: entry.authorityName || entry.country,
          description: entry.info,
          type: "CAA",
          source: "caa",
          caa: {
            country: entry.country,
            authorityName: entry.authorityName,
            validity: entry.validity,
            functionText: entry.functionText,
            functionKind: entry.functionKind,
            info: entry.info,
            contact: entry.contact,
            phones: entry.phones,
            mail: entry.mail,
            sita: entry.sita,
            aftn: entry.aftn,
            vfrAddresses: entry.vfrAddresses,
            appliesTo: entry.appliesTo,
            load: entry.load ?? "all",
          },
        });
      }
    }

    if (this.importantStore?.loaded && !flightChecks.imp) {
      for (const entry of this.importantStore.matchFlight(matchCtx)) {
        limitations.push({
          id: entry.id,
          title: entry.title,
          description: entry.body,
          // Item 8: attachment references ride along so the overlay can
          // offer the source document(s) for download.
          attachments: (entry.attachments ?? []).map((a) => ({ id: a.id, filename: a.filename, size: a.size })),
          type: "IMP",
          source: "important",
        });
      }
    }

    if (this.alertsStore) {
      for (const finding of this.alertsStore.matchFlight(matchCtx)) {
        // NTM/WX markers mean "UNREVIEWED NOTAM/weather item": once the
        // finding's airport has today's CHECKED ack on the NOTAM Check page,
        // its marker disappears (per-airport granularity — the flight keeps
        // markers from its other airport until that one is acked too).
        if (
          typeof this.notamCheckedLookup === "function" &&
          finding.icao &&
          this.notamCheckedLookup(finding.icao)
        ) {
          continue;
        }
        if (flightChecks.ntm && finding.badge === "NTM") continue;
        if (flightChecks.wx && finding.badge === "WX") continue;
        limitations.push({
          id: finding.id,
          title: finding.title,
          description: finding.description,
          type: finding.badge,
          source: "alert",
          icao: finding.icao ?? null,
        });
      }
    }

    // CheckWX flight categories for the pill's per-airport WX markers
    // (null = no data). Injected by server.mjs; attaches to flights of
    // today AND tomorrow (UTC) — the span the 00:01 daily pull covers.
    // A WX ack ("Checked"/"Check all") does NOT clear these: the ICAO
    // colours are weather DATA, not a review flag — only the WX alert
    // entries above disappear on ack (user call, 2026-08-24).
    const wxEligible = typeof this.weatherEligible === "function" ? this.weatherEligible(flight) : true;
    const wxDep = wxEligible && typeof this.weatherLookup === "function" ? this.weatherLookup(flight.adep?.icao) : null;
    const wxArr = wxEligible && typeof this.weatherLookup === "function" ? this.weatherLookup(flight.ades?.icao) : null;

    // Estimated movement state (display-only) for operators with no flight
    // watch — a behind-now CONFIRMED flight renders airborne/arrived from
    // its schedule instead of staying white forever.
    const estimated = estimateMovementState(flight, Date.now());
    const stateOverride = estimated
      ? { movementState: estimated, movementStateEstimated: true }
      : {};

    if (limitations.length === 0) {
      return { ...flight, ...stateOverride, checks: flightChecks, limitationIds: [], limitations: [], lim: null, wxDep, wxArr };
    }
    const allIds = limitations.map((item) => item.id);
    const primary = limitations[0] || null;
    const lim =
      primary
        ? {
            type: primary.type,
            msg: primary.description || primary.title,
          }
        : null;
    return { ...flight, ...stateOverride, checks: flightChecks, limitationIds: allIds, limitations, lim, wxDep, wxArr };
  }

  /**
   * Count, per custom limitation and per Important entry, how many cached
   * flights in the given window currently match — used by the Console to
   * show "affects N flights".
   */
  computeMatchCounts({ from, to } = {}) {
    const limitationCounts = {};
    const importantCounts = {};
    for (const [nid, flight] of this.flightsByNid.entries()) {
      if (!overlapsRange(flight, from, to)) continue;
      const aircraft = this.aircraftByFlightNid.get(nid) ?? {};
      for (const id of this.getMatchedLimitationIds(flight)) {
        limitationCounts[id] = (limitationCounts[id] || 0) + 1;
      }
      if (this.importantStore?.loaded) {
        const ctx = this.buildFlightMatchContext(flight, {
          oprId: aircraft.oprId,
          registration: aircraft.registration,
        });
        for (const entry of this.importantStore.matchFlight(ctx)) {
          importantCounts[entry.id] = (importantCounts[entry.id] || 0) + 1;
        }
      }
    }
    return { limitations: limitationCounts, important: importantCounts };
  }

  /**
   * Find a cached flight by nid (and optionally operator). Returns
   * { key, flight, aircraft } or null.
   */
  getFlightByNid(flightNid, oprId = "") {
    const nid = String(flightNid ?? "").trim();
    if (!nid) return null;
    const candidates = oprId ? [`${oprId}:${nid}`, nid] : [nid];
    for (const key of candidates) {
      if (this.flightsByNid.has(key)) {
        return {
          key,
          flight: this.flightsByNid.get(key),
          aircraft: this.aircraftByFlightNid.get(key) ?? null,
        };
      }
    }
    for (const [key, flight] of this.flightsByNid.entries()) {
      if (String(flight.flightNid) === nid) {
        return { key, flight, aircraft: this.aircraftByFlightNid.get(key) ?? null };
      }
    }
    return null;
  }

  listAirportMatches(query = "", limit = 50) {
    const q = String(query || "").trim().toLowerCase();
    const max = Math.max(1, Math.min(200, Number(limit) || 50));
    const rows = [];
    const source =
      this.airportDirectoryByIcao.size > 0
        ? [...this.airportDirectoryByIcao.values()]
        : [...new Map(
            [...this.flightsByNid.values()].flatMap((flight) => {
              const dep = normalizeIcao(flight?.adep?.icao);
              const arr = normalizeIcao(flight?.ades?.icao);
              return [dep, arr]
                .filter(Boolean)
                .map((icao) => [icao, { icao, name: "", country: "" }]);
            })
          ).values()];

    for (const row of source) {
      if (!q) {
        rows.push(row);
      } else {
        const hay = `${row.icao} ${row.name} ${row.country}`.toLowerCase();
        if (hay.includes(q)) rows.push(row);
      }
      if (rows.length >= max) break;
    }
    return rows;
  }

  listCountries(query = "", limit = 200) {
    const q = String(query || "").trim().toLowerCase();
    const max = Math.max(1, Math.min(500, Number(limit) || 200));
    return this.countryOptions
      .filter((country) => !q || country.toLowerCase().includes(q))
      .slice(0, max);
  }

  listCustomLimitations({ includeInactive = true } = {}) {
    // includeInactive=false is the WALL's view: active AND inside the date
    // window (permanent = always). The console passes true so out-of-window
    // entries stay manageable.
    const nowMs = Date.now();
    const rows = includeInactive
      ? this.customLimitations
      : this.customLimitations.filter(
          (item) => item.isActive !== false && limitationInWindow(item, nowMs)
        );
    return rows
      .slice()
      .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  }

  async upsertCustomLimitation(input = {}) {
    const title = String(input.title || "").trim();
    if (!title) {
      throw new Error("Limitation title is required.");
    }
    const dateOrNull = (value, label) => {
      const v = String(value || "").trim();
      if (!v) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(`${v}T00:00:00Z`))) {
        throw new Error(`${label} must be a YYYY-MM-DD date.`);
      }
      return v;
    };
    const startDate = dateOrNull(input.startDate, "Start date");
    const endDate = dateOrNull(input.endDate, "End date");
    if (startDate && endDate && startDate > endDate) {
      throw new Error("End date must not be before the start date.");
    }
    const matchInput = input.match && typeof input.match === "object" ? input.match : input;
    const flights = (Array.isArray(matchInput.flights) ? matchInput.flights : [])
      .map((f) => ({ nid: String(f?.nid ?? f ?? "").trim(), label: String(f?.label ?? "").trim() }))
      .filter((f) => f.nid);
    const now = new Date().toISOString();
    const id = String(input.id || `LIM-${Date.now().toString(36).toUpperCase()}`).trim();
    const next = {
      id,
      title,
      description: String(input.description || "").trim(),
      isPermanent: input.isPermanent === true,
      startDate,
      endDate,
      match: {
        flights,
        airportIcaos: toUniqueSorted((matchInput.airportIcaos || []).map(normalizeIcao)),
        countries: toUniqueSorted((matchInput.countries || []).map(normalizeCountry)),
      },
      isActive: input.isActive !== false,
      // Authorship, carried the same way the IMPORTANT store carries it. The
      // ops agent stamps these so a dispatcher reading the wall can tell a
      // person did not write the entry; without persisting them the marker
      // existed only in an audit log nobody has open.
      addedBy: input.addedBy ?? null,
      updatedBy: input.updatedBy ?? null,
      aiAuthored: input.aiAuthored === true,
      createdAt: now,
      updatedAt: now,
    };

    const index = this.customLimitations.findIndex((item) => item.id === id);
    if (index >= 0) {
      const existing = this.customLimitations[index];
      next.createdAt = existing.createdAt || now;
      // Who CREATED it never changes on an edit — otherwise an agent edit of a
      // human's limitation would silently reattribute the original to the agent.
      next.addedBy = existing.addedBy ?? input.addedBy ?? null;
      next.updatedBy = input.updatedBy ?? existing.updatedBy ?? null;
      // Once agent-touched, stays flagged: a later human edit that cleared the
      // flag would hide that an agent had a hand in it.
      next.aiAuthored = existing.aiAuthored === true || input.aiAuthored === true;
      this.customLimitations[index] = next;
    } else {
      this.customLimitations.push(next);
    }
    await this.persistLocalCache();
    return next;
  }

  async setCustomLimitationActive(id, isActive) {
    const index = this.customLimitations.findIndex((item) => item.id === id);
    if (index < 0) {
      throw new Error("Limitation not found.");
    }
    this.customLimitations[index] = {
      ...this.customLimitations[index],
      isActive: Boolean(isActive),
      updatedAt: new Date().toISOString(),
    };
    await this.persistLocalCache();
    return this.customLimitations[index];
  }

  /**
   * Soft delete: the record leaves the wall but is not destroyed.
   *
   * The complete record is kept exactly as it was, so a restore puts back a
   * known state rather than one reconstructed from a diff. Permanent
   * limitations are refused here, in the store, so the rule holds for every
   * caller — console, agent, or anything added later.
   */
  async deleteCustomLimitation(id, { actor = null } = {}) {
    const existing = this.customLimitations.find((item) => item.id === id);
    if (!existing) {
      throw new Error("Limitation not found.");
    }
    if (existing.isPermanent) {
      throw new Error("This limitation is permanent and cannot be deleted — deactivate it instead.");
    }
    this.customLimitations = this.customLimitations.filter((item) => item.id !== id);
    this.deletedLimitations = [
      { ...existing, deletedAt: new Date().toISOString(), deletedBy: actor ?? null },
      // Newest first, and bounded: the bin is a restore path, not an archive.
      ...this.deletedLimitations.filter((item) => item.id !== id),
    ].slice(0, 200);
    await this.persistLocalCache();
    return existing;
  }

  /** Put a soft-deleted limitation back, exactly as it was. */
  async restoreCustomLimitation(id, { actor = null } = {}) {
    const deleted = this.deletedLimitations.find((item) => item.id === id);
    if (!deleted) {
      throw new Error("No deleted limitation with that id — it may have been restored already.");
    }
    if (this.customLimitations.some((item) => item.id === id)) {
      throw new Error("That limitation is already on the wall.");
    }
    // deletedAt/deletedBy are bin bookkeeping, not part of the record.
    const { deletedAt: _deletedAt, deletedBy: _deletedBy, ...restored } = deleted;
    restored.updatedAt = new Date().toISOString();
    restored.updatedBy = actor ?? restored.updatedBy ?? null;
    this.customLimitations.push(restored);
    this.deletedLimitations = this.deletedLimitations.filter((item) => item.id !== id);
    await this.persistLocalCache();
    return restored;
  }

  /**
   * Destroy a soft-deleted limitation outright. Irreversible by definition —
   * this is the operation the recycle bin exists to make rare. Only a record
   * already in the bin can be purged, so nothing live can be destroyed in one
   * step.
   */
  async purgeDeletedLimitation(id) {
    const existing = this.deletedLimitations.find((item) => item.id === id);
    if (!existing) {
      throw new Error("Nothing deleted with that id — only a deleted limitation can be purged.");
    }
    this.deletedLimitations = this.deletedLimitations.filter((item) => item.id !== id);
    await this.persistLocalCache();
    return existing;
  }

  listDeletedLimitations() {
    return this.deletedLimitations
      .slice()
      .sort((a, b) => String(b.deletedAt || "").localeCompare(String(a.deletedAt || "")));
  }
}
