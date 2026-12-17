// 2.5 Services: the closest Leon service for each service a request asks for (Flight Intake v2). PURE and
// deterministic: no model, no network. A model may improve on it later; it must fail soft back to this.
//   classify(def)            → what a Leon checklist definition is: { where: "adep"|"ades"|null, permit: "landing"|"overflight"|null }
//   suggestService(words, catalogue, { countries }) → { suggestion, alternatives, needsChoice, why }
// The request's own words are never changed here: they go into the Leon remark as they are.

const up = (v) => String(v ?? "").toUpperCase();
const STOP = new Set(["THE", "A", "AN", "FOR", "OF", "AND", "TO", "AT", "IN", "ON", "PLEASE", "REQUEST", "REQUESTED", "REQUIRED", "REQ", "ARRANGE", "PROVIDE", "NEED", "NEEDED", "WITH", "X", "PAX", "PERSONS", "PERSON", "PCS", "SERVICE", "SERVICES", "OUR", "YOUR", "IS", "ARE", "BE", "WE", "KINDLY"]);
// words that mean the same thing in a request and in Leon's labels
const SYN = { HOTAC: "HOTEL", ACCOMMODATION: "HOTEL", ACCOMODATION: "HOTEL", HOTELS: "HOTEL", TRANSFER: "TRANSPORT", TRANSPORTATION: "TRANSPORT", TAXI: "TRANSPORT", CAR: "TRANSPORT", LIMO: "TRANSPORT", REFUELING: "FUEL", REFUELLING: "FUEL", FUELING: "FUEL", FUELLING: "FUEL", JET: "FUEL", UPLIFT: "FUEL", MEALS: "CATERING", MEAL: "CATERING", FOOD: "CATERING", HANDLER: "HANDLING", GROUND: "HANDLING", GH: "HANDLING", FBO: "HANDLING", SLOTS: "SLOT", PERMISSION: "PERMIT", PERMITS: "PERMIT", PERMISSIONS: "PERMIT", CLEARANCE: "PERMIT", OVF: "OVERFLIGHT", OVERFLY: "OVERFLIGHT", OVERFLYING: "OVERFLIGHT", OVERFLIGHTS: "OVERFLIGHT", LDG: "LANDING", LND: "LANDING", LOUNGES: "LOUNGE", CREWS: "CREW", PASSENGERS: "PASSENGER", CUSTOM: "CUSTOMS", IMMIGRATION: "CUSTOMS", CIQ: "CUSTOMS", DEICING: "DEICE", "DE-ICING": "DEICE", PARKING: "PARKING", HANGARAGE: "HANGAR", GPU: "GPU", LAVATORY: "LAV", TOILET: "LAV", WATER: "WATER" };
const WHERE_DEP = /\b(ADEP|DEP|DEPARTURE|ORIGIN)\b/, WHERE_ARR = /\b(ADES|DEST|ARR|ARRIVAL|DESTINATION)\b/;

export function tokens(text) {
  return up(text).replace(/[^A-Z0-9 -]+/g, " ").split(/[\s]+/).map((w) => w.replace(/^-+|-+$/g, "")).filter((w) => w && !STOP.has(w) && !/^\d+$/.test(w)).map((w) => SYN[w] ?? w);
}

/** What a Leon checklist definition is, from its label and section. */
export function classify(def) {
  const s = up(`${def?.label ?? ""} ${def?.shortLabel ?? ""}`);
  const where = WHERE_DEP.test(s) && !WHERE_ARR.test(s) ? "adep" : WHERE_ARR.test(s) && !WHERE_DEP.test(s) ? "ades" : null;
  const permit = /PERMI|PERM\b|CLEARANCE/.test(s) ? (/OVER|OVF|OVFL/.test(s) ? "overflight" : /LAND|LDG|LND/.test(s) ? "landing" : null) : null;
  return { where, permit };
}

/** A permit asked for in the request's words: { permitType, country } or null. `countries` = [{ code, name }]. */
export function permitIn(words, countries = []) {
  const s = up(words);
  if (!/PERMI|PERM\b|CLEARANCE|OVERFL|OVF\b|OVERFLY/.test(s)) return null;
  const permitType = /OVERFL|OVF\b|OVERFLY/.test(s) ? "overflight" : "landing";
  // the country: its full name as a whole word, or a three-letter code written as a code
  const byName = countries.filter((c) => c.name && new RegExp(`\\b${up(c.name).replace(/[^A-Z ]/g, ".")}\\b`).test(s)).sort((a, b) => b.name.length - a.name.length)[0] ?? null;
  const byCode = byName ? null : countries.find((c) => c.code && new RegExp(`\\b${c.code}\\b`).test(String(words ?? ""))) ?? null;
  const country = byName ?? byCode;
  return { permitType, country: country ? { code: country.code, name: country.name } : null };
}

const level = (c) => (c >= 0.75 ? "high" : c >= 0.5 ? "medium" : "low");

/** How close a request's words are to one Leon definition: 0..1. Shared words over the definition's own words, with
 *  the request's coverage as a second voice, so "crew hotel" beats "hotel" for "hotel for the crew". */
export function closeness(reqTokens, def) {
  const dt = [...new Set(tokens(`${def.label ?? ""}`).filter((w) => !["ADEP", "ADES", "DEP", "ARR", "DEPARTURE", "ARRIVAL"].includes(w)))];
  const rt = [...new Set(reqTokens)];
  if (!dt.length || !rt.length) return 0;
  const shared = dt.filter((w) => rt.includes(w)).length;
  if (!shared) return 0;
  return Math.round((0.65 * (shared / dt.length) + 0.35 * (shared / rt.length)) * 100) / 100;
}

/**
 * @param words      the request's own words for one service (and its detail)
 * @param catalogue  [{ nid, label, shortLabel, section, where, permit }]   (catalogue.mjs)
 * @param opts       { countries: [{ code, name }], airportHint: "adep"|"ades"|null }  airportHint = what the request says
 * → { suggestion: {kind:"service",nid,label,where,confidence,level} | {kind:"permit",permitType,country,confidence,level} | null,
 *     alternatives: [{ nid, label, where, confidence }], needsChoice: boolean, why: string|null }
 */
export function suggestService(words, catalogue, { countries = [], airportHint = null } = {}) {
  const permit = permitIn(words, countries);
  if (permit) {
    const confidence = permit.country ? 0.9 : 0.6;
    return { suggestion: { kind: "permit", ...permit, confidence, level: level(confidence) }, alternatives: [], needsChoice: !permit.country, why: permit.country ? null : "The request does not name the country of the permit." };
  }
  const rt = tokens(words);
  const said = WHERE_DEP.test(up(words)) && !WHERE_ARR.test(up(words)) ? "adep" : WHERE_ARR.test(up(words)) && !WHERE_DEP.test(up(words)) ? "ades" : airportHint;
  const scored = (catalogue ?? []).filter((d) => !d.permit).map((d) => ({ nid: d.nid, label: d.label, where: d.where ?? null, confidence: closeness(rt, d) })).filter((x) => x.confidence > 0)
    .sort((a, b) => b.confidence - a.confidence || String(a.label).localeCompare(String(b.label)));
  if (!scored.length) return { suggestion: null, alternatives: [], needsChoice: true, why: "Nothing in Leon's service list is close to these words." };
  // the same service for the two airports scores the same: the request's own airport decides, else the person does
  const top = scored[0].confidence; const best = scored.filter((x) => x.confidence === top);
  const sided = best.filter((x) => x.where);
  let pick = best[0], unsure = false;
  if (sided.length) {
    const match = said ? sided.find((x) => x.where === said) : null;
    if (match) pick = match; else { pick = sided[0]; unsure = sided.length > 1 || !said; }
  }
  const lv = level(pick.confidence);
  const needsChoice = lv === "low" || unsure;
  const why = unsure ? "The request does not say which airport." : lv === "low" ? "The closest Leon service is not close. Choose the right one." : null;
  return { suggestion: { kind: "service", nid: pick.nid, label: pick.label, where: pick.where, confidence: pick.confidence, level: lv }, alternatives: scored.filter((x) => x.nid !== pick.nid).slice(0, 5), needsChoice, why };
}
