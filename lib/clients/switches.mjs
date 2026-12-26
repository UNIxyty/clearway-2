// Client access (Stage 5, 2026-10-25): what a client may be shown of THEIR flights — the switches and the three
// passenger levels, one list for the portal (Admin › Clients), the wall backend (which enforces them) and the agent
// (passengers). Six switches exist today: Flight board (always on), Weather, NOTAM information, Flight radar,
// Service status (2026-12-13) and Airport search (2026-12-26), the last two off unless ops turn them on. Seven
// are retired (two on 2026-11-10, five on 2026-11-15) and can never be turned on again; see the notes in the list.
// A switch that is off adds nothing; nothing is greyed. The Ops Agent, Flight intake, Admin, Developer, Users and
// Permissions are not switches: they are not in this list and appear nowhere a client can see.
// Plain module: Node (agent, wall) and the portal (including its edge middleware) import it alike.

export const SWITCHES = [
  // On the wall
  { key: "flight_board", group: "wall", label: "Flight board", required: true, starting: true },
  { key: "weather", group: "wall", label: "Weather", starting: true },
  { key: "notams", group: "wall", label: "NOTAM information", starting: true },
  { key: "radar", group: "wall", label: "Flight radar", starting: true },
  // Service status (2026-12-13, ops' December changes): OFF for a new client and for every client that existed before
  // it. When on, the client sees a flight's service status bar and list, ALWAYS through the one shared filter
  // (shared/service-status.mjs): no internal notes, no Leon request numbers, no hidden items; the wall sends a
  // client the filtered list only. Its key is new ("services"): the retired "service_status" below meant the sync
  // line, and a row that still stores that old key must not get this switched on by it.
  { key: "services", group: "wall", label: "Service status" },
  // Airport search (2026-12-26, Client Access Bug Report 2): OFF for a new client and for every client that existed
  // before it. When on, the client may search ANY airport and see its weather (METAR, TAF), its NOTAMs and its own
  // AD 2 PDF from our cache: an Airports page on the desk, Airport info on the phone, and the same sheet from an
  // airport of a flight. Nothing of ops comes with it (no NOTAM check, no limitations, no AIP library). Its key is new
  // ("airports"): the retired "airport_search" below was the old Airports/AIP area, and a row that still stores that
  // key must not get this switched on by it.
  { key: "airports", group: "wall", label: "Airport search" },
  // A retired switch grants nothing anywhere: normaliseSwitches drops it, so no stored value and no save can turn it
  // on; Admin › Clients does not show it; no page or read is behind it. The keys stay listed so an old row's value
  // and an old decision record are understood, never re-granted. A row that still stores one needs no migration.
  //
  // Retired 2026-11-15 (ops-only; a client never sees them): the old service status (the sync line), the NOTAM check, Limitations, Important
  // notices and CAA details are the ops room's working notes. A client sees their flights (route, times, status,
  // aircraft), weather, NOTAMs to read, the map, and passenger names when that level is on. Nothing else.
  { key: "service_status", group: "wall", label: "Service status", retired: true },
  { key: "notam_check_status", group: "wall", label: "NOTAM check status", retired: true },
  // Reference
  // Retired 2026-11-10 (design "Client View v2": a client watches flights and does no reference work).
  { key: "documents", group: "reference", label: "Documents", retired: true },
  { key: "airport_search", group: "reference", label: "Airport & AIP search", retired: true },
  // Retired 2026-11-15 (ops-only, see above).
  { key: "limitations", group: "reference", label: "Limitations", retired: true },
  { key: "important", group: "reference", label: "Important notices", retired: true },
  { key: "caa", group: "reference", label: "CAA details", retired: true },
];
/** The switches that exist today (retired ones left out): what Admin › Clients shows and what a row may hold. */
export const ACTIVE_SWITCHES = SWITCHES.filter((s) => !s.retired);
export const RETIRED_SWITCH_KEYS = SWITCHES.filter((s) => s.retired).map((s) => s.key);
export const SWITCH_KEYS = ACTIVE_SWITCHES.map((s) => s.key);
/** What a new client starts with. Never a retired switch, whatever the list above says. */
export const STARTING_SWITCHES = ACTIVE_SWITCHES.filter((s) => s.starting).map((s) => s.key);
/** Always on once anything is. Never a retired switch. */
export const REQUIRED_SWITCHES = ACTIVE_SWITCHES.filter((s) => s.required).map((s) => s.key);

/** off: nothing about passengers · names: names, nationality and sex · documents: one passenger's document on reveal, logged. */
export const PASSENGER_LEVELS = ["off", "names", "documents"];

/** operator: every flight of a Leon operator · registration: every flight of an aircraft · trip: only those trips. */
export const SCOPE_KINDS = ["operator", "registration", "trip"];

export const CLIENT_STATUSES = ["requested", "approved", "refused", "removed"];

/** Normalises what ops saved or a row stores: today's switches only (a retired or unknown key is dropped, so it can
 *  never be turned on), the required ones always present once any are. */
export function normaliseSwitches(list) {
  const set = new Set((Array.isArray(list) ? list : []).map((s) => String(s)).filter((s) => SWITCH_KEYS.includes(s)));
  if (set.size) for (const r of REQUIRED_SWITCHES) set.add(r);
  return SWITCH_KEYS.filter((k) => set.has(k));
}

/** For reading an OLD decision record only: every key the list has ever known, retired ones included, in list order.
 *  It grants nothing and must never feed a scope or a save: use normaliseSwitches for those. */
export function recordedSwitches(list) {
  const set = new Set((Array.isArray(list) ? list : []).map((s) => String(s)));
  return SWITCHES.map((s) => s.key).filter((k) => set.has(k));
}

/** Normalises a scope list: [{ kind, value }] with known kinds, trimmed values, operators lower-case, registrations upper-case, no duplicates. */
export function normaliseScope(list) {
  const out = []; const seen = new Set();
  for (const e of Array.isArray(list) ? list : []) {
    const kind = String(e?.kind || "").toLowerCase(); let value = String(e?.value || "").trim();
    if (!SCOPE_KINDS.includes(kind) || !value) continue;
    if (kind === "operator") value = value.toLowerCase();
    if (kind === "registration") value = value.toUpperCase().replace(/\s+/g, "");
    const id = `${kind}:${value}`; if (seen.has(id)) continue; seen.add(id);
    out.push({ kind, value });
  }
  return out;
}
