// 2.2 Attachments against the email (Flight Intake v2). One attachment (a GENDEC) is compared with what the email
// says, field by field: flight number, route, date, times, registration, crew and passengers. The answer is
// "Info matches" or "Discrepancy" with the whole list. `useAttachment` gives the values after "Use this file instead"
// and what changed. Pure: both sides arrive as plain values.
//
// A side: { flightNumber, departure, arrival, date (YYYY-MM-DD), std, sta (HH:MM or ISO, UTC), registration,
//           crew: [name…] | number, passengers: [name…] | number }.  A value a side does not give is null/undefined.

export const FIELDS = [
  ["flightNumber", "Flight number"], ["route", "Route"], ["date", "Date"], ["std", "STD"], ["sta", "STA"],
  ["registration", "Registration"], ["crew", "Crew"], ["passengers", "Passengers"],
];

const up = (v) => String(v ?? "").toUpperCase();
const alnum = (v) => up(v).replace(/[^A-Z0-9]/g, "");
/** "08:40", "0840", "0840Z", an ISO time → "08:40"; anything else → null. */
export function clock(v) {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  let m = s.match(/T(\d{2}):(\d{2})/) || s.match(/^(\d{1,2}):(\d{2})/) || s.match(/^(\d{2})(\d{2})Z?$/i);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]); if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}
/** A person's name for comparing: letters only, the words sorted, so "DOE John" and "John Doe" are one name. */
export const nameKey = (n) => up(n).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z ]+/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
const people = (v) => (Array.isArray(v) ? { count: v.length, names: v.map(nameKey).filter(Boolean).sort() } : v == null || v === "" ? null : { count: Number(v), names: null });

function norm(side) {
  const s = side ?? {};
  return {
    flightNumber: alnum(s.flightNumber) || null,
    route: s.departure || s.arrival ? `${up(s.departure).trim() || "?"}-${up(s.arrival).trim() || "?"}` : null,
    date: s.date ? String(s.date).slice(0, 10) : null,
    std: clock(s.std), sta: clock(s.sta),
    registration: alnum(s.registration) || null,
    crew: people(s.crew), passengers: people(s.passengers),
  };
}
const show = (key, side) => {
  const s = side ?? {};
  if (key === "route") return s.departure || s.arrival ? `${up(s.departure) || "?"} → ${up(s.arrival) || "?"}` : null;
  if (key === "std" || key === "sta") return clock(s[key]);
  if (key === "crew" || key === "passengers") return s[key] == null || s[key] === "" ? null : String(Array.isArray(s[key]) ? s[key].length : s[key]);
  if (key === "date") return s.date ? String(s.date).slice(0, 10) : null;
  return s[key] == null || s[key] === "" ? null : String(s[key]);
};

/** People differ when the counts differ, or (both sides name them) when the names differ. Returns the words, or null. */
function peopleDiffer(a, b) {
  if (a.count !== b.count) return `${a.count} in the email, ${b.count} in the file`;
  if (a.names && b.names) {
    const onlyA = a.names.filter((n) => !b.names.includes(n)).length, onlyB = b.names.filter((n) => !a.names.includes(n)).length;
    if (onlyA || onlyB) return `the same number, but ${Math.max(onlyA, onlyB)} name${Math.max(onlyA, onlyB) === 1 ? "" : "s"} differ`;   // a count, never the names (personal data)
  }
  return null;
}

/**
 * Compare one attachment with the email.
 * → { verdict: "matches" | "discrepancy" | "nothing_to_compare", label, rows: [{ key, label, email, file, state, note }] }
 *   state: "same" | "differs" | "only_email" | "only_file" | "neither".  Only "differs" makes a discrepancy: a value
 *   one side does not give is not a contradiction, and the row says which side is silent.
 */
export function compareAttachment(email, file) {
  const a = norm(email), b = norm(file);
  const rows = FIELDS.map(([key, label]) => {
    const x = a[key], y = b[key]; let state, note = null;
    if (x == null && y == null) state = "neither";
    else if (x == null) state = "only_file";
    else if (y == null) state = "only_email";
    else if (key === "crew" || key === "passengers") { note = peopleDiffer(x, y); state = note ? "differs" : "same"; }
    else state = x === y ? "same" : "differs";
    return { key, label, email: show(key, email), file: show(key, file), state, note };
  });
  const differs = rows.filter((r) => r.state === "differs"), compared = rows.filter((r) => r.state === "same" || r.state === "differs");
  const verdict = differs.length ? "discrepancy" : compared.length ? "matches" : "nothing_to_compare";
  return { verdict, label: verdict === "matches" ? "Info matches" : verdict === "discrepancy" ? "Discrepancy" : "Nothing to compare", rows, discrepancies: differs };
}

/**
 * "Use this file instead": the attachment becomes the primary source. Every value the file gives replaces the
 * current one; a value the file does not give is kept (the file is silent, it does not erase).
 * → { values, changed: [{ key, label, from, to }] } — `changed` is what the page shows after switching.
 */
export function useAttachment(current, file) {
  const values = { ...(current ?? {}) }; const changed = [];
  const LABEL = { flightNumber: "Flight number", departure: "From", arrival: "To", date: "Date", std: "STD", sta: "STA", registration: "Registration", crew: "Crew", passengers: "Passengers" };
  const same = (k, x, y) => (k === "std" || k === "sta" ? clock(x) === clock(y) : k === "crew" || k === "passengers" ? JSON.stringify(people(x)) === JSON.stringify(people(y)) : k === "flightNumber" || k === "registration" ? alnum(x) === alnum(y) : up(x).trim() === up(y).trim());
  const words = (k, v) => (v == null || v === "" ? null : k === "crew" || k === "passengers" ? String(Array.isArray(v) ? v.length : v) : k === "std" || k === "sta" ? clock(v) : String(v));
  for (const k of Object.keys(LABEL)) {
    const v = file?.[k]; if (v == null || v === "") continue;
    if (!same(k, values[k], v)) changed.push({ key: k, label: LABEL[k], from: words(k, values[k]), to: words(k, v) });
    values[k] = v;
  }
  return { values, changed };
}
