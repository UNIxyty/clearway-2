// Leon trip numbers for intake (2026-12-13, ops' Flight Intake Bug Report 1 / Part 4.5): wherever intake names a
// flight that is in Leon, to a person, it names it by Leon's TRIP NUMBER (the one ops see in Leon, e.g. 11-2026/43),
// never by the internal flight id (flightNid). The ids stay in the data, the logs' structured fields and the calls.
// The number is read from Leon (flight → trip → tripNumber, the field the duplicate check has read since October);
// the read is best-effort and cached: a failed read never fails a page, a send or a mail — the words then say that
// the trip number was not read, and still never show the internal id.
import { leonGraphql } from "./leon-client.mjs";

const cache = new Map(); // flightNid (string) → tripNumber (string). Only numbers that were read are kept.
const missed = new Map(); // flightNid → when a read last gave nothing: not asked again for a minute (a page polls)
const MISS_MS = 60_000;
export const NOT_READ = "trip number not read";

/** The trip number of one Leon flight, or null when Leon did not give it (in time). Never throws. */
export async function tripNumberOf(flightNid, { timeoutMs = 4000 } = {}) {
  const key = String(flightNid ?? ""); if (!/^\d+$/.test(key)) return null;
  if (cache.has(key)) return cache.get(key);
  if (Date.now() - (missed.get(key) ?? 0) < MISS_MS) return null;
  try {
    const r = await leonGraphql(`query($n:FlightNid!){ flight(flightNid:$n){ flightNid trip{ tripNumber } } }`, { n: Number(key) }, { timeoutMs });
    const n = r?.data?.flight?.trip?.tripNumber;
    if (typeof n === "string" && n.trim()) { cache.set(key, n.trim()); return n.trim(); }
    if (typeof n === "number") { cache.set(key, String(n)); return String(n); }
  } catch { /* best-effort */ }
  missed.set(key, Date.now());
  return null;
}

/** Several flights at once: Map(flightNid string → tripNumber | null). Never throws. */
export async function tripNumbersOf(flightNids, opts) {
  const keys = [...new Set((flightNids ?? []).map((n) => String(n ?? "")).filter((k) => /^\d+$/.test(k)))];
  const out = new Map(); await Promise.all(keys.map(async (k) => out.set(k, await tripNumberOf(k, opts))));
  return out;
}

/** A number already known (a create answer, the duplicate check's flightList) goes in the cache, so no read is needed. */
export function rememberTripNumber(flightNid, tripNumber) { if (flightNid != null && tripNumber) { cache.set(String(flightNid), String(tripNumber)); missed.delete(String(flightNid)); } }

/** "trip 11-2026/43", or "trip number not read" — the words for one flight. */
export const tripWord = (tripNumber) => (tripNumber ? `trip ${tripNumber}` : NOT_READ);

/** The words for several flights: unique trip numbers in order; flights whose number was not read are counted once.
 *  ["11-2026/43","11-2026/43",null] → "trip 11-2026/43 and 1 more (trip number not read)". */
export function tripWords(tripNumbers) {
  const list = tripNumbers ?? []; const known = [...new Set(list.filter(Boolean).map(String))]; const unknown = list.filter((n) => !n).length;
  if (!known.length) return list.length > 1 ? `${list.length} flights (${NOT_READ})` : NOT_READ;
  const head = `trip${known.length === 1 ? "" : "s"} ${known.join(", ")}`;
  return unknown ? `${head} and ${unknown} more (${NOT_READ})` : head;
}

export function _clearTripNumbers() { cache.clear(); missed.clear(); }
