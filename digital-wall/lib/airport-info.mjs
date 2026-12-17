// Airport info for the phone app (v4, 2026-12-13): find any airport by ICAO, IATA or name, and one person's own phone
// settings that must follow them to another phone (the Flights list's Day · Week · All, the airports they looked up).
// The directory is the wall's own (Supabase `airports`: icao, name, country); it holds no IATA codes, so those come from
// seeds/iata-by-icao.json (OurAirports, public domain; built 2026-12-13, 8478 airports).
import fs from "node:fs/promises";

let iataByIcao = null;
let icaoByIata = null;
async function loadIata() {
  if (iataByIcao) return;
  // beside this file (digital-wall/seeds/), not under the working directory: the rig starts the wall from elsewhere
  try { iataByIcao = JSON.parse(await fs.readFile(new URL("../seeds/iata-by-icao.json", import.meta.url), "utf-8")); }
  catch (error) { console.warn(`[airport-info] no IATA table (${error?.code || "unreadable"}): search works by ICAO and name only`); iataByIcao = {}; }
  icaoByIata = new Map();
  for (const [icao, iata] of Object.entries(iataByIcao)) if (!icaoByIata.has(iata)) icaoByIata.set(iata, icao);
}

/** IATA code of an ICAO, or "" (after the table has been read once). */
export async function iataOf(icao) { await loadIata(); return iataByIcao[String(icao || "").toUpperCase()] || ""; }

/**
 * Airports matching `q`, best first: the ICAO itself, the IATA itself, an ICAO or IATA that starts with it, then a name
 * or country that holds it. `directory` = the wall's rows ({ icao, name, country }). A well-formed ICAO or a known IATA
 * that the directory does not hold is still answered (the airport exists; the wall just has no name for it).
 */
export async function searchAirports(directory, q, limit = 20) {
  await loadIata();
  const s = String(q || "").trim().toUpperCase();
  if (s.length < 2) return [];
  const max = Math.max(1, Math.min(50, Number(limit) || 20));
  const low = s.toLowerCase();
  const ranked = [];
  const seen = new Set();
  for (const row of directory) {
    const iata = iataByIcao[row.icao] || "";
    let rank = -1;
    if (row.icao === s) rank = 0;
    else if (iata && iata === s) rank = 1;
    else if (row.icao.startsWith(s)) rank = 2;
    else if (iata && iata.startsWith(s)) rank = 3;
    else if (s.length >= 3 && String(row.name || "").toLowerCase().includes(low)) rank = 4;
    else if (s.length >= 4 && String(row.country || "").toLowerCase().includes(low)) rank = 5;
    if (rank < 0) continue;
    seen.add(row.icao);
    ranked.push({ rank, icao: row.icao, iata, name: row.name || "", country: row.country || "" });
  }
  // four letters that are no airport we know and match nothing else: still answered, the code may be a real one we have no name for
  if (/^[A-Z]{4}$/.test(s) && !seen.has(s) && (ranked.length === 0 || iataByIcao[s])) ranked.push({ rank: 0, icao: s, iata: iataByIcao[s] || "", name: "", country: "" });
  const byIata = s.length === 3 ? icaoByIata.get(s) : null;
  if (byIata && !seen.has(byIata)) ranked.push({ rank: 1, icao: byIata, iata: s, name: "", country: "" });
  ranked.sort((a, b) => a.rank - b.rank || a.icao.localeCompare(b.icao));
  return ranked.slice(0, max).map(({ rank, ...row }) => row);
}

/** The rows of exact ICAO codes, in the order asked (the recent list): what the directory knows, or the bare code. */
export async function airportsByCode(directoryByIcao, codes) {
  await loadIata();
  const out = [];
  for (const raw of Array.isArray(codes) ? codes : []) {
    const icao = String(raw || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(icao) || out.some((r) => r.icao === icao)) continue;
    const row = directoryByIcao.get(icao);
    out.push({ icao, iata: iataByIcao[icao] || "", name: row?.name || "", country: row?.country || "" });
    if (out.length >= 12) break;
  }
  return out;
}

// ── one person's phone settings that follow the account ──
export const LIST_SPANS = ["day", "week", "all"];
const RECENT_MAX = 8;
/** Whatever was stored or sent, in the one shape the phone reads. */
export function tidyPhonePrefs(p) {
  const o = p && typeof p === "object" ? p : {};
  const recent = [];
  for (const x of Array.isArray(o.recentAirports) ? o.recentAirports : []) {
    const icao = String(x || "").trim().toUpperCase();
    if (/^[A-Z0-9]{4}$/.test(icao) && !recent.includes(icao)) recent.push(icao);
    if (recent.length >= RECENT_MAX) break;
  }
  return { listSpan: LIST_SPANS.includes(o.listSpan) ? o.listSpan : null, recentAirports: recent };
}
