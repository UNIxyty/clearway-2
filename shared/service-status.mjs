// A flight's service status as a person outside the ops desk may read it (2026-12-13, ops' "Mobile View Service Status
// Filter" report): ONE module for the phone and for the client view. It takes what Leon holds (the OPS checklist items
// of a flight and its permits) and gives back only what may be shown:
//   - some items are never listed (HIDDEN_SERVICE_ITEMS): ops' own working steps;
//   - every detail line is cleaned (cleanServiceLine): Leon request numbers (exactly six digits) with the "/" and ";"
//     around them go, and the ":notes:", ":note:" and ":pax:" prefixes go; every other number stays;
//   - landing and overflight permits come from Leon's permit fields (country, number, status), never from note text;
//   - Leon's group labels (Ops, Handling, Crew, Customs, Contract) are not carried;
//   - each item is in one of three groups (leonStateGroup); "not applicable" items are listed apart and not counted.
// Plain module, no imports: the wall backend (which filters before anything reaches a client), the wall app and the
// rig's test (rig/service-status-test.mjs) use the same code.

/** Items never listed, by label (case, spacing and punctuation do not matter). */
export const HIDDEN_SERVICE_ITEMS = Object.freeze([
  "NOTAM", "Weather & NOTAMs", "Runway analysis", "Crew aware of flight", "Flight briefing sent", "Operation flight plan",
  "ATC flight plan", "Insurance special coverage", "Files sent to crew briefing", "GENDEC",
]);
const norm = (s) => String(s ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
const HIDDEN = new Set([...HIDDEN_SERVICE_ITEMS.map(norm), "weather and notam", "notams", "operational flight plan", "gen dec", "general declaration"]);
export const isHiddenServiceItem = (label) => HIDDEN.has(norm(label));

// Leon's checklist status ids (docs/leon-api-reference.md; each operator may add its own, so the caption is read when
// the id is not known) → confirmed | in_process | pending | na
const BY_ID = {
  CNF: "confirmed", YES: "confirmed", COM: "confirmed", ACK: "confirmed", OKI: "confirmed", CONFIRMED: "confirmed",
  PRS: "in_process",
  RQS: "pending", REQUESTED: "pending", QSM: "pending", UNT: "pending", PND: "pending", REJ: "pending", "?": "pending",
  NAP: "na",
};
/** One Leon checklist value (a status id or its caption) → "confirmed" | "pending" | "in_process" | "na". */
export function leonStateGroup(value, caption) {
  const id = String(value ?? "").trim().toUpperCase();
  if (BY_ID[id]) return BY_ID[id];
  const t = String(caption ?? value ?? "").trim().toLowerCase();
  if (!t || t === "?") return "pending";
  if (/not\s*applicable|^n\/?a$|not\s*required|not\s*needed/.test(t)) return "na";
  if (/reject|denied|refus|cancel/.test(t)) return "pending";
  if (/in\s*progress|in\s*process|processing|being\s+(arranged|processed)|under\s+way/.test(t)) return "in_process";
  if (/request|sent|await|wait|asked|applied|submitted|pending/.test(t)) return "pending";
  if (/confirm|approved|granted|received|done|complet|booked|acknowledg|valid|issued|obtained|^ok\b|^yes$/.test(t)) return "confirmed";
  return "pending";
}
export const SERVICE_STATE_WORD = Object.freeze({ confirmed: "Confirmed", in_process: "In process", pending: "Pending" });
// The word shown beside one service (design "Mobile Open Flight v4": Confirmed, Yes, Requested, Pending, In process,
// Acknowledged). A fixed vocabulary: Leon's own caption is never passed on, so an operator's wording cannot leak.
export const SERVICE_WORDS = Object.freeze(["Confirmed", "Yes", "Acknowledged", "Requested", "Pending", "In process"]);
const WORD_BY_ID = { CNF: "Confirmed", CONFIRMED: "Confirmed", COM: "Confirmed", OKI: "Confirmed", YES: "Yes", ACK: "Acknowledged", RQS: "Requested", REQUESTED: "Requested", PRS: "In process" };
export function serviceWord(value, caption) {
  const id = String(value ?? "").trim().toUpperCase();
  if (WORD_BY_ID[id]) return WORD_BY_ID[id];
  const g = leonStateGroup(value, caption); const t = String(caption ?? "").toLowerCase();
  if (g === "confirmed") return /^yes$/.test(t.trim()) ? "Yes" : /acknowledg/.test(t) ? "Acknowledged" : "Confirmed";
  if (g === "in_process") return "In process";
  return /request|sent|asked|applied|submitted/.test(t) ? "Requested" : "Pending";
}

/** One detail line, cleaned. "" when nothing is left. */
export function cleanServiceLine(text) {
  let s = String(text ?? "");
  s = s.replace(/:(?:notes?|pax):/gi, " ");
  // a number of exactly six digits (not part of a longer number, a phone, a permit number or a time), with the
  // slashes and semicolons that surround it
  s = s.replace(/(?:[\/;]\s*)*(?<![\dA-Za-z+\-.:])\d{6}(?![\dA-Za-z\-.:])(?:\s*[\/;])*/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^[\/;|,\s]+/, "").replace(/[\/;,\s]+$/, "").trim();
  return s;
}
const linesOf = (comment) => String(comment ?? "").split(/\r?\n/).map(cleanServiceLine).filter(Boolean);

const PERMIT_ITEM = /\b(landing|overflight|overfly|ovf)\b.*\bpermi|\bpermi.*\b(landing|overflight)\b|^permits?$/i;
const pick = (o, names) => { for (const n of names) { const v = n.split(".").reduce((x, k) => (x == null ? x : x[k]), o); if (v != null && String(v).trim() !== "") return v; } return null; };
/** Leon's permit records (Flight.landingPermits / overflightPermits { number permitStatus country{ code name } }, proven in
 *  Leon's sandbox 2026-12-16; other spellings are accepted) → [{ kind, country, number, state, status }]. */
export function normalisePermits(permits) {
  const out = [];
  const add = (kind, list) => {
    for (const p of Array.isArray(list) ? list : []) {
      if (!p || typeof p !== "object") continue;
      const country = pick(p, ["country.name", "countryName", "country", "country.code", "countryCode", "fir", "airport.country"]);
      const number = pick(p, ["permitNumber", "number", "permitNo", "confirmationCode", "reference", "permit"]);
      const statusRaw = pick(p, ["permitStatus", "permitStatus.checklistStatusId", "status.checklistStatusId", "statusId", "csId", "status.status", "status"]);
      const caption = pick(p, ["status.caption", "statusCaption", "caption"]);
      const k = String(p.kind ?? p.type ?? kind ?? "").toLowerCase().includes("over") ? "overflight" : (String(p.kind ?? p.type ?? kind ?? "").toLowerCase().includes("land") ? "landing" : kind);
      const group = leonStateGroup(typeof statusRaw === "object" ? null : statusRaw, caption);
      out.push({ kind: k === "overflight" ? "overflight" : "landing", country: country == null ? null : String(typeof country === "object" ? (country.name ?? country.code ?? "") : country).trim() || null,
        number: number == null ? null : String(number).trim() || null, state: group, word: serviceWord(typeof statusRaw === "object" ? null : statusRaw, caption), status: String(caption ?? (typeof statusRaw === "string" ? statusRaw : "") ?? "").trim() || null });
    }
  };
  if (Array.isArray(permits)) add(null, permits);
  else if (permits && typeof permits === "object") { add("landing", permits.landing ?? permits.landingPermits); add("overflight", permits.overflight ?? permits.overflightPermits); }
  return out;
}
export const permitLine = (p) => [p.country || "Country not given", p.number || "No number yet", p.state === "na" ? "Not applicable" : p.word].join(" · ");
const permitOut = ({ kind, country, number, state, word }) => ({ kind, country, number, state, word });

/**
 * @param leonChecklist  [{ nid?, label, section?, status (id), caption?, comment? }] — the wall's getFlightServices rows
 * @param opts.permits   Leon's permit records: [{...}] or { landing: [...], overflight: [...] }
 * @returns { items: [{ key, label, state, lines, where?, permits? }], notApplicable: [label], counts: { confirmed, pending, inProcess } }
 */
export function filterServiceItems(leonChecklist, { permits } = {}) {
  const items = []; const notApplicable = [];
  const perm = normalisePermits(permits);
  const used = new Set();
  for (const [i, it] of (Array.isArray(leonChecklist) ? leonChecklist : []).entries()) {
    const label = String(it?.label ?? "").trim();
    if (!label || isHiddenServiceItem(label)) continue;
    const isPermit = PERMIT_ITEM.test(label);
    const kind = isPermit ? (/over|ovf/i.test(label) ? "overflight" : "landing") : null;
    const mine = isPermit ? perm.filter((p) => p.kind === kind) : [];
    const state = leonStateGroup(it.status, it.caption);
    // where the service is: the label's own word, or an ADEP/ADES word in the definition (never a Leon group label)
    const whereM = /\b(ADEP|ADES)\b/i.exec(label) || /\b(ADEP|ADES)\b/i.exec(String(it.where ?? it.affectedAirport ?? ""));
    const row = { key: String(it.nid ?? it.key ?? `i${i}`), label, state, word: serviceWord(it.status, it.caption), lines: [] };
    if (whereM) row.where = whereM[1].toUpperCase();
    if (isPermit) {
      // permits: country, number and status from Leon's permit fields, never from the note text
      if (mine.length) { mine.forEach((p) => used.add(p)); const live = mine.filter((p) => p.state !== "na"); row.permits = live.map(permitOut); row.lines = live.map(permitLine); if (!live.length) row.state = "na"; else row.state = live.some((p) => p.state === "pending") ? "pending" : live.some((p) => p.state === "in_process") ? "in_process" : "confirmed"; }
      else row.permits = [];
    } else row.lines = linesOf(it.comment);
    if (row.state === "na") { notApplicable.push(label); continue; }
    items.push(row);
  }
  // permits Leon holds with no checklist item of their kind still show
  for (const kind of ["landing", "overflight"]) {
    const left = perm.filter((p) => p.kind === kind && !used.has(p) && p.state !== "na");
    if (!left.length) continue;
    items.push({ key: `permits-${kind}`, label: kind === "landing" ? "Landing permits" : "Overflight permits", state: left.some((p) => p.state === "pending") ? "pending" : left.some((p) => p.state === "in_process") ? "in_process" : "confirmed",
      lines: left.map(permitLine), permits: left.map(permitOut) });
  }
  const counts = { confirmed: 0, pending: 0, inProcess: 0 };
  for (const r of items) { if (r.state === "confirmed") counts.confirmed += 1; else if (r.state === "in_process") counts.inProcess += 1; else counts.pending += 1; }
  return { items, notApplicable, counts };
}

/** What must never be in a filtered result (the feed check and the server's own last look): [problem] or []. */
export function unfilteredLeaks(result) {
  const bad = [];
  // a permit row's own line may hold six digits: Leon's permit number (2026-12-17: a real one ends in six digits)
  const permitLines = new Set();
  (result?.items ?? []).forEach((i, n) => { const own = new Set((i?.permits ?? []).map(permitLine)); (i?.lines ?? []).forEach((l, m) => { if (own.has(l)) permitLines.add(`services.items[${n}].lines[${m}]`); }); });
  const walk = (v, path) => {
    if (typeof v === "string") {
      if (/(?<![\dA-Za-z+\-.:])\d{6}(?![\dA-Za-z\-.:])/.test(v) && !/permits\b/.test(path) && !permitLines.has(path)) bad.push(`${path}: a six-digit number`);
      if (/:(?:notes?|pax):/i.test(v)) bad.push(`${path}: a note prefix`);
      if (/(^|\.)label$/.test(path) && isHiddenServiceItem(v)) bad.push(`${path}: a hidden item`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (["comment", "csId", "cdNid", "section", "caption", "nid", "groupId"].includes(k)) bad.push(`${path}.${k}: a raw checklist key`); walk(x, `${path}.${k}`); }
  };
  walk(result, "services");
  for (const l of result?.notApplicable ?? []) if (isHiddenServiceItem(l)) bad.push("notApplicable: a hidden item");
  return bad;
}
