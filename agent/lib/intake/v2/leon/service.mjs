// Flight Intake v2, the Leon side behind the page's routes (docs/intake-v2-api.md). Reads Leon freely; WRITES only
// with the flag on (flag.mjs) and, for an update, a person's confirmation. What a person chooses is kept on the request
// (review.v2). No personal data is logged or returned unmasked from here.
import { createHash } from "node:crypto";
import { rest } from "../../../knowledge/retrieval.mjs";
import { audit } from "../../../store.mjs";
import { issueConfirmation, beginConfirmation, settleConfirmation, failConfirmation, getConfirmation } from "../../../confirm.mjs";
import { leonGraphql, leonOperator } from "../../leon-client.mjs";
import { flightsBetween, aircraftByRegistration } from "../../leon-lookup.mjs";
import { countryFor, contactPlan, writeLegPax, LEON_PAX_DOCUMENTS } from "../../leon-pax.mjs";
import { matchPerson } from "../person-match.mjs";
import { findLeonMatches, changeList } from "../leon-match.mjs";
import { serviceCatalogue } from "./catalogue.mjs";
import { suggestService } from "./service-suggest.mjs";
import { createServices, removeServices, deletePermit, createPermits, readServices, verifyLanded, remarkFor, flightUpdateInput, flightFieldCount, updateFlight, readFlight } from "./leon-writes.mjs";
import { planServices, planCrew, planPax, extraChanges, carries } from "./plan.mjs";
import { searchCrew, crewPositions, positionFor, readPeople, assignCrew, unassignCrew, createCrewMember, NEW_CREW_NEEDS } from "./crew.mjs";
import { personNameKey } from "../person-match.mjs";
import { v2Writes, v2Sandbox, requireV2Writes } from "./flag.mjs";

export const UPDATE_TOOL = "intake.leon_update";
const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const field = (leg, key) => { const f = leg?.fields?.find((x) => x.key === key); return f && f.value !== "" && f.value != null ? String(f.value) : null; };
const liveLegs = (review) => (review?.legs ?? []).filter((l) => !l.removed);
const timeout = () => ({ timeoutMs: Number(process.env.INTAKE_LEON_TIMEOUT_MS || 30000) });
const NOTIFICATION = { state: "not_supported", words: "Leon's API has no call that sends its NEW flights notice. Ask Leon support how API-made flights can send it." };

async function load(id) { const r = (await rest(`intake_requests?select=id,reference,review,stages,current_extraction_id,status&id=eq.${id}`))?.[0]; if (!r) throw err(404, "No such request."); if (!r.review) throw err(409, "Nothing has been read from this request yet."); return r; }
/** Change review.v2 on the freshest copy of the request (another save may have happened since the page loaded). */
async function saveV2(id, mutate) {
  const r = await load(id); const v2 = { services: {}, people: {}, added: {}, result: {}, made: {}, newCrew: {}, ...(r.review.v2 ?? {}) };
  mutate(v2, r);
  await rest(`intake_requests?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ review: { ...r.review, v2 }, updated_at: new Date().toISOString() }) });
  return { ...r, review: { ...r.review, v2 } };
}

export const stateView = () => ({ writes: v2Writes(), sandbox: v2Sandbox(), operator: leonOperator() });

// ── 2.5 services ────────────────────────────────────────────────────────────────────────────────────────────────
/** The services a leg asks for that could be a Leon service: not remarks, not parties, not declined on review. */
function requested(leg) {
  return (leg.services ?? []).map((s, i) => ({ s, i })).filter(({ s }) => s.kind !== "party" && !s.isNote && s.decision !== "decline")
    .map(({ s, i }) => ({ key: `${leg.index}:svc:${i}`, words: [s.added ? s.name : s.said ?? s.name, s.detail && !String(s.said ?? "").includes(s.detail) ? s.detail : null].filter(Boolean).join(" · "), source: "request" }));
}
/** Countries a permit request may name: each word (and pair of words) Leon knows as a country. Leon answers; cached there. */
async function countriesIn(words) {
  if (!/permi|perm\b|clearance|overfl|ovf\b/i.test(words)) return [];
  const w = String(words).replace(/[^A-Za-z ]+/g, " ").split(/\s+/).filter((x) => x.length >= 3);
  const tries = [...new Set([...w.slice(0, -1).map((x, i) => `${x} ${w[i + 1]}`), ...w])].filter((x) => !/^(landing|overflight|permit|permits|permission|clearance|request|for|the|and)$/i.test(x)).slice(0, 24);
  const out = [];
  for (const t of tries) { const code = await countryFor(t).catch(() => null); if (code && !out.some((c) => c.code === code)) out.push({ code, name: t.length === 3 && t === t.toUpperCase() ? code : t }); }
  return out;
}
const sameChoice = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
function validChoice(c, catalogue) {
  if (!c || typeof c !== "object") return null;
  if (c.kind === "none") return { kind: "none" };
  if (c.kind === "service") { const d = catalogue.find((x) => Number(x.nid) === Number(c.nid)); if (!d) throw err(400, "Choose a service from Leon's list."); return { kind: "service", nid: d.nid, where: d.where ?? (["adep", "ades"].includes(c.where) ? c.where : null) }; }
  if (c.kind === "permit") { if (!["landing", "overflight"].includes(c.permitType)) throw err(400, "A permit is a landing or an overflight permit."); if (!/^[A-Z]{2,3}$/.test(String(c.country ?? ""))) throw err(400, "Choose the permit's country."); return { kind: "permit", permitType: c.permitType, country: c.country }; }
  throw err(400, "Not a choice the page offers.");
}

/** One leg's items with suggestion and stored choice; `effective` is what a send would use (server-side only). */
async function legItems(leg, v2, catalogue) {
  const stored = v2?.services?.[leg.index] ?? {}; const added = v2?.added?.[leg.index] ?? [];
  const items = [];
  for (const it of requested(leg)) {
    const sg = suggestService(it.words, catalogue, { countries: await countriesIn(it.words) });
    const choice = stored[it.key] ?? null;
    const needsChoice = !choice && sg.needsChoice;
    const effective = choice ?? (sg.suggestion && !sg.needsChoice ? (sg.suggestion.kind === "permit" ? { kind: "permit", permitType: sg.suggestion.permitType, country: sg.suggestion.country.code } : { kind: "service", nid: sg.suggestion.nid, where: sg.suggestion.where }) : null);
    items.push({ ...it, suggestion: sg.suggestion, alternatives: sg.alternatives, choice, needsChoice, why: needsChoice ? sg.why : null, effective });
  }
  for (const a of added) items.push({ key: a.key, words: a.words ?? "", source: "added", suggestion: null, alternatives: [], choice: a.choice, needsChoice: false, why: null, effective: a.choice });
  return items;
}
async function servicesFor(r) {
  const cat = await serviceCatalogue();
  const legs = [];
  for (const leg of liveLegs(r.review)) legs.push({ legIndex: leg.index, adep: field(leg, "departure"), ades: field(leg, "arrival"), items: await legItems(leg, r.review.v2, cat.services) });
  return { cat, legs };
}
const publicItems = (legs) => legs.map((l) => ({ ...l, items: l.items.map(({ effective, ...x }) => x) }));
export async function servicesView(id) {
  const { cat, legs } = await servicesFor(await load(id));
  return { catalogueReadAt: cat.readAt, stale: !!cat.stale, legs: publicItems(legs), blocking: legs.flatMap((l) => l.items).filter((i) => i.needsChoice).length };
}
export async function putServices(id, body, user) {
  const cat = await serviceCatalogue();
  await saveV2(id, (v2, r) => {
    for (const l of body?.legs ?? []) {
      const leg = liveLegs(r.review).find((x) => x.index === Number(l.legIndex)); if (!leg) throw err(400, "No such leg.");
      const keys = new Set(requested(leg).map((x) => x.key));
      const mine = (v2.services[leg.index] = { ...(v2.services[leg.index] ?? {}) }); let adds = [...(v2.added[leg.index] ?? [])];
      for (const it of l.items ?? []) {
        if (keys.has(it.key)) { if (it.choice == null) delete mine[it.key]; else mine[it.key] = validChoice(it.choice, cat.services); }
        else { const a = adds.find((x) => x.key === it.key); if (!a) throw err(400, "No such service on this leg."); a.choice = validChoice(it.choice, cat.services); }
      }
      for (const a of l.add ?? []) { const choice = validChoice(a.choice, cat.services); if (!choice || choice.kind === "none") throw err(400, "Pick the service from Leon's list."); const n = (adds.reduce((m, x) => Math.max(m, Number(String(x.key).split(":")[2]) || 0), 0)) + 1; adds.push({ key: `${leg.index}:add:${n}`, choice, words: String(a.words ?? "").slice(0, 300), by: user.name || user.email, at: new Date().toISOString() }); }
      if (l.remove?.length) adds = adds.filter((x) => !l.remove.includes(x.key));
      v2.added[leg.index] = adds;
    }
  });
  await audit({ kind: "intake.v2_services_chosen", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, legs: (body?.legs ?? []).map((l) => l.legIndex) } }).catch(() => {});
  return servicesView(id);
}
export async function countriesView(q) {
  const s = String(q ?? "").trim(); if (s.length < 2) return { countries: [] };
  const r = await leonGraphql(`query($w:String){ countriesByWildcard(wildcard:$w){ code codeIso name } }`, { w: s }, timeout());
  if (r.errors?.length) throw err(503, "Leon's country list could not be read.");
  return { countries: (r.data?.countriesByWildcard ?? []).slice(0, 20).map((c) => ({ code: c.code, name: c.name })) };
}
/** What a send would create for one leg: { services: [{ key, nid, label, remark }], permits: [{ key, permitType, country, remark }], open: n } */
export async function chosenFor(r, leg) {
  const cat = await serviceCatalogue(); const items = await legItems(leg, r.review.v2, cat.services);
  const services = [], permits = [];
  for (const it of items) {
    const c = it.effective; if (!c || c.kind === "none") continue;
    const remark = remarkFor(it.words, r.reference);
    if (c.kind === "service") { const d = cat.services.find((x) => Number(x.nid) === Number(c.nid)); if (d && !services.some((s) => Number(s.nid) === Number(d.nid))) services.push({ key: it.key, nid: d.nid, label: d.label, remark }); else if (d) { const s = services.find((x) => Number(x.nid) === Number(d.nid)); s.remark = `${s.remark} | ${remark}`; } }
    else permits.push({ key: it.key, permitType: c.permitType, country: c.country, remark });
  }
  return { services, permits, open: items.filter((i) => i.needsChoice).length };
}

// ── 2.6 people ──────────────────────────────────────────────────────────────────────────────────────────────────
const cid = (nid) => `c:${nid}`;
const mask = {
  name: (g, s) => [g, s].filter(Boolean).map((w) => `${String(w)[0] ?? ""}${"•".repeat(Math.max(2, String(w).length - 1))}`).join(" "),
  date: (d) => (d ? `${String(d).slice(0, 2)}••-••-••` : null),
  passport: (n) => (n ? `${"•".repeat(Math.max(3, String(n).length - 3))}${String(n).slice(-3)}` : null),
};
async function personalOf(r) { return r.current_extraction_id ? (await rest(`intake_extractions?select=personal&id=eq.${r.current_extraction_id}`))?.[0]?.personal ?? {} : {}; }
function legPeople(people, legIndex) { const on = (people ?? []).filter((p) => p.leg == null || p.leg === legIndex); return [...on.filter((p) => p.list === "pax").map((p, i) => ({ p, kind: "pax", row: i + 1 })), ...on.filter((p) => p.list === "crew").map((p, i) => ({ p, kind: "crew", row: i + 1 }))]; }
/** Leon's contacts with this person's name, with their details read: the matcher's candidates. Read-only. */
export async function leonCandidates(plan, gql = leonGraphql) {
  if (!plan.given && !plan.surname) return [];
  const sr = await gql(LEON_PAX_DOCUMENTS.byName, { f: { wildcard: `${plan.given} ${plan.surname}`.trim(), limit: 50 } }, timeout());
  if (sr.errors?.length) throw err(503, "Leon's contact search could not be read.");
  const nids = (sr.data?.contactByWildcardForDuplicationList ?? []).map((c) => c.contactNid);
  if (!nids.length) return [];
  const full = await gql(LEON_PAX_DOCUMENTS.byNids, { l: nids.map(Number) }, timeout());
  if (full.errors?.length) throw err(503, "Leon's contacts could not be read.");
  return (full.data?.contact?.contactsByNids ?? []).filter((c) => c && !c.isDeleted).map((c) => ({ id: cid(c.contactNid), given: c.name, surname: c.surname, dateOfBirth: c.dateOfBirth ?? null, nationality: c.nationality?.code ?? null, passports: (c.passportList ?? []).map((p) => ({ id: p.passportNid, number: p.number, expiry: p.expiresDate ?? null })) }));
}
/** The Leon role a new crew member gets. Leon has no call that lists roles, so a person sets its id once; unset = no new crew. */
const crewRole = () => { const n = Number(process.env.INTAKE_LEON_CREW_ROLE_NID); return Number.isInteger(n) && n > 0 ? n : null; };
const crewAddNew = () => (crewRole() ? { allowed: true, optional: true, needs: NEW_CREW_NEEDS, why: null } : { allowed: false, optional: true, needs: NEW_CREW_NEEDS, why: "A new crew member in Leon needs a role, and no role is set up for this yet. Add the person in Leon, then look again." });
/** Every person of one leg against Leon. `_cands` and `_plan` are server-side only (publicPeople drops them). */
async function peopleRows(r, leg, personal, positions, gql) {
  const stored = r.review.v2?.people?.[leg.index] ?? {}; const rows = []; const taken = [];
  for (const { p, kind, row } of legPeople(personal.people, leg.index)) {
    const plan = contactPlan(p, personal.nameOrder ?? null);
    const nat = plan.nationality ? await countryFor(plan.nationality).catch(() => null) : null;
    let cands;
    if (kind === "crew") { const c = await searchCrew(gql, plan, timeout()); if (!c.ok) throw err(503, `Leon's crew could not be searched (${c.error}).`); cands = c.candidates; } else cands = await leonCandidates(plan, gql);
    const m = matchPerson({ kind, given: plan.given, surname: plan.surname, dateOfBirth: plan.dob, nationality: nat, passport: { number: plan.passport, expiry: plan.expiry } }, cands);
    const choice = stored[`${kind}:${row}`] ?? null;
    const out = { row, kind, decision: m.decision, selected: m.selected, reason: m.reason, addNew: kind === "crew" ? crewAddNew() : m.addNew, choice, matches: m.candidates, _cands: cands, _plan: { ...plan, nat } };
    if (kind === "crew") {
      const who = cands.find((c) => c.id === (choice?.use ?? m.selected));
      const pos = choice?.posNid ?? positionFor({ role: p.role, ratings: who?.ratings ?? [] }, positions, taken);
      if (pos && !choice?.skip) taken.push(Number(pos));
      out.position = pos ? { posNid: pos, name: positions.find((x) => Number(x.posNid) === Number(pos))?.name ?? null } : null;
      out.needsPosition = !pos && !choice?.skip;
    }
    rows.push(out);
  }
  return rows;
}
function publicPeople({ _cands, _plan, matches, ...x }) {
  const byId = new Map(_cands.map((c) => [c.id, c]));
  return { ...x, candidates: matches.map((c) => { const y = byId.get(c.id); const pp = y.passports.find((q) => q.id === c.passportId) ?? y.passports[0] ?? null; return { id: c.id, strong: c.strong, conflicts: c.conflicts, agrees: c.agrees, masked: { name: mask.name(y.given, y.surname), dateOfBirth: mask.date(y.dateOfBirth), passport: mask.passport(pp?.number), nationality: y.nationality } }; }) };
}
const hasCrew = (personal, leg) => legPeople(personal.people, leg.index).some((x) => x.kind === "crew");
async function positionsFor(personal, leg, gql) { if (!hasCrew(personal, leg)) return []; const p = await crewPositions(gql, timeout()); if (!p.ok) throw err(503, `Leon's crew positions could not be read (${p.error}).`); return p.positions; }
export async function peopleView(id, gql = leonGraphql) {
  const r = await load(id); const personal = await personalOf(r);
  const legs = [];
  for (const leg of liveLegs(r.review)) {
    const positions = await positionsFor(personal, leg, gql);
    const rows = await peopleRows(r, leg, personal, positions, gql);
    const toChoose = rows.filter((x) => x.decision === "choose" && !x.choice).length;
    legs.push({ legIndex: leg.index, people: rows.map(publicPeople), positions: positions.map((p) => ({ posNid: p.posNid, name: p.name })), toChoose, blocking: rows.some((x) => x.decision === "choose" && !x.choice && x.kind !== "crew") });
  }
  return { legs };
}
function position(leg, c, ch) {
  if (c.kind !== "crew" || ch.posNid == null) return {};
  if (!leg.positions.some((p) => Number(p.posNid) === Number(ch.posNid))) throw err(400, "That is not one of the operator's crew positions.");
  return { posNid: Number(ch.posNid) };
}
export async function putPeople(id, body, user) {
  const view = await peopleView(id);
  await saveV2(id, (v2) => {
    for (const l of body?.legs ?? []) {
      const leg = view.legs.find((x) => x.legIndex === Number(l.legIndex)); if (!leg) throw err(400, "No such leg.");
      const mine = (v2.people[leg.legIndex] = { ...(v2.people[leg.legIndex] ?? {}) });
      for (const c of l.choices ?? []) {
        const person = leg.people.find((x) => x.row === Number(c.row) && x.kind === c.kind); if (!person) throw err(400, "No such person on this leg.");
        const k = `${c.kind}:${c.row}`; const ch = c.choice;
        if (ch == null) { delete mine[k]; continue; }
        if (ch.use) { if (!person.candidates.some((x) => x.id === ch.use)) throw err(400, "That is not one of the people Leon has under this name."); mine[k] = { use: ch.use, ...position(leg, c, ch), by: user.name || user.email, at: new Date().toISOString() }; }
        else if (ch.addNew === true && c.kind === "crew") {
          if (!person.addNew.allowed) throw err(409, person.addNew.why);
          const trigram = String(ch.trigram ?? "").trim().toUpperCase(), homebase = String(ch.homebase ?? "").trim().toUpperCase();
          if (!/^[A-Z0-9]{2,4}$/.test(trigram) || !/^[A-Z0-9]{3,4}$/.test(homebase)) throw err(400, "A new crew member needs a short code (2 to 4 letters) and a home base airport.");
          mine[k] = { addNew: true, trigram, homebase, ...position(leg, c, ch), by: user.name || user.email, at: new Date().toISOString() };
        }
        else if (ch.addNew === true) mine[k] = { addNew: true, by: user.name || user.email, at: new Date().toISOString() };
        else if (ch.skip === true && c.kind === "crew") mine[k] = { skip: true, by: user.name || user.email, at: new Date().toISOString() };
        else throw err(400, "Choose one of the people, or add as new.");
      }
    }
  });
  await audit({ kind: "intake.v2_people_chosen", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, choices: (body?.legs ?? []).reduce((n, l) => n + (l.choices?.length ?? 0), 0) } }).catch(() => {});
  return peopleView(id);
}
/** For the passenger write (leon-pax.mjs): the stored choice for one passenger row of a leg, or null. */
export const paxChoice = (review, legIndex, row) => review?.v2?.people?.[legIndex]?.[`pax:${row}`] ?? null;

// ── 2.7 already in Leon ─────────────────────────────────────────────────────────────────────────────────────────
const ref = (requestId, nid) => `f:${sha(`${requestId}/${nid}`).slice(0, 20)}`;
/** A leg's STD or STA as an instant. The field's VALUE is the clock a person sees ("09:30"); the instant is in `utc`.
 *  (2026-12-16: the clock was compared with Leon's date-times, so no real request ever matched a flight.) */
const instant = (leg, key) => { const f = leg?.fields?.find((x) => x.key === key); const v = f?.utc ?? f?.value; return v && Number.isFinite(Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`)) ? String(v) : undefined; };
export const legValues = (leg) => ({ flightNo: field(leg, "flightNumber") ?? undefined, departure: field(leg, "departure") ?? undefined, arrival: field(leg, "arrival") ?? undefined, std: instant(leg, "std"), sta: instant(leg, "sta"), registration: field(leg, "registration") ?? undefined });
async function matchesFor(r, { gql = leonGraphql, removeOthers = {} } = {}) {
  const legs = []; const personal = await personalOf(r);
  for (const leg of liveLegs(r.review)) {
    const v = legValues(leg); const t = v.std ? Date.parse(/Z$/.test(v.std) ? v.std : `${v.std}Z`) : NaN;
    let flights = [];
    if (Number.isFinite(t)) flights = await flightsBetween(new Date(t - 36 * 3600_000).toISOString().slice(0, 19), new Date(t + 36 * 3600_000).toISOString().slice(0, 19));
    const found = findLeonMatches({ leonFlightId: leg.leonFlightNid ?? null, registration: v.registration, departure: v.departure, arrival: v.arrival, std: v.std }, flights);
    const matches = [];
    for (const m of found) {
      const own = changeList(m.flight, v); let plan = null, partial = null;
      try { plan = await legPlan({ r, leg, personal, flightNid: m.flight.nid, removeOthers: !!removeOthers[leg.index], gql }); } catch (e) { partial = String(e.message).slice(0, 200); }
      const changes = [...own.changes, ...(plan?.changes ?? [])];
      matches.push({ nid: m.flight.nid, ref: ref(r.id, m.flight.nid), by: m.by, tripNumber: m.tripNumber, name: m.name, hoursApart: m.hoursApart == null ? null : Math.round(m.hoursApart * 10) / 10, flight: m.flight, changes, nothing: changes.length === 0 && !partial, waiting: plan?.waiting ?? null, partial, plan });
    }
    legs.push({ leg, values: v, matches });
  }
  return legs;
}
export async function leonMatchesView(id) {
  const legs = await matchesFor(await load(id));
  return { legs: legs.map((l) => ({ legIndex: l.leg.index, matches: l.matches.map(({ nid, flight, plan, ...m }) => ({ ...m, flightNo: flight.flightNo, std: flight.std, sta: flight.sta, adep: flight.adep, ades: flight.ades, registration: flight.registration })) })) };
}

/**
 * Everything a leg's request means for one Leon flight, beyond the flight's own values. Reads only.
 * A leg that names no crew (or no passengers) leaves them as they are in Leon: silence never empties a list.
 */
async function legPlan({ r, leg, personal, flightNid, removeOthers = false, gql = leonGraphql }) {
  const m0 = r.review.v2?.made?.[leg.index]; const made = m0 && String(m0.flightNid) === String(flightNid) ? m0 : null;
  const chosen = await chosenFor(r, leg);
  const back = await readServices(gql, flightNid, timeout()); if (!back.ok) throw err(503, `The flight's services could not be read (${back.error}).`);
  if (back.permits == null && (chosen.permits.length || made?.permits?.length)) throw err(503, `The flight's permits could not be read (${back.permitsError}).`);
  const services = planServices(chosen, back, made);
  let crewWant = null, crewPlan = null, pax = null, now = null, uses = {}, rows = []; const waiting = { pax: 0, crew: 0 };
  const listed = legPeople(personal.people, leg.index);
  if (listed.length) {
    now = await readPeople(gql, flightNid, timeout()); if (!now.ok) throw err(503, `The flight's crew and passengers could not be read (${now.error}).`);
    rows = await peopleRows(r, leg, personal, await positionsFor(personal, leg, gql), gql);
    const of = (x) => x.choice ?? (x.decision === "same_person" ? { use: x.selected } : null);
    const px = rows.filter((x) => x.kind === "pax");
    if (px.length) {
      const want = px.map((x) => { const c = of(x); if (c?.use) { uses[`pax:${x.row}`] = { use: c.use }; return Number(String(c.use).slice(2)); } if (c?.addNew) { uses[`pax:${x.row}`] = { addNew: true }; return null; } if (x.decision === "add_new") return null; waiting.pax++; return null; });
      pax = planPax(want, now.pax);
    }
    const cr = rows.filter((x) => x.kind === "crew" && !x.choice?.skip);
    if (cr.length) {
      crewWant = []; const fresh = [];
      for (const x of cr) { const c = of(x); if (!x.position || (!c?.use && !c?.addNew)) { waiting.crew++; continue; } if (c.use) crewWant.push({ nid: Number(String(c.use).slice(2)), posNid: x.position.posNid }); else fresh.push({ row: x.row, ...c, posNid: x.position.posNid, plan: x._plan }); }
      // while someone still waits for a choice nobody is taken off the flight: the missing one may be that person
      crewPlan = planCrew(crewWant, now.crew, made, { removeOthers: removeOthers && !waiting.crew && !fresh.length });
      if (waiting.crew) { crewPlan.stays += crewPlan.remove.length; crewPlan.remove = []; }
      crewPlan.fresh = fresh;
    }
  }
  const changes = extraChanges({ services, crew: crewPlan, crewNow: now?.crew, pax });
  if (crewPlan?.fresh.length) { const c = changes.find((x) => x.key === "crew"); if (c) { c.added += crewPlan.fresh.length; c.to = `${Number(c.to) + crewPlan.fresh.length}`; c.created = crewPlan.fresh.length; } else changes.push({ key: "crew", label: "Crew", kind: "people", from: `${now.crew.length}`, to: `${now.crew.length + crewPlan.fresh.length}`, added: crewPlan.fresh.length, removed: 0, created: crewPlan.fresh.length, stays: crewPlan.stays }); }
  return { chosen, made, before: back, services, crew: crewPlan, crewNow: now?.crew ?? [], pax, uses, waiting, changes, bind: [crewPlan?.assign ?? null, crewPlan?.remove ?? null, crewPlan?.fresh?.map((f) => [f.row, f.trigram, f.homebase, f.posNid]) ?? null, pax && [pax, uses], services.removeServices, services.removePermits] };
}

// ── the read-back record ────────────────────────────────────────────────────────────────────────────────────────
/** A leg's new crew members, made in Leon once per request and person: a second leg or a second update finds the first one. */
async function makeCrew({ r, leg, fresh, gql }) {
  const out = []; const role = crewRole();
  for (const f of fresh) {
    const ext = `cwy-intake-${sha(`${r.id}/${personNameKey(f.plan)}/${f.plan.dob ?? ""}`).slice(0, 24)}`;
    const had = (await load(r.id)).review.v2?.newCrew?.[ext] ?? null;
    if (had?.nid) { out.push({ nid: had.nid, posNid: f.posNid }); continue; }
    if (had) { out.push({ error: "An earlier try to add this crew member got no answer. Look in Leon before adding again." }); continue; }
    const acft = leg.fields?.find((x) => x.key === "registration")?.aircraft?.nid ?? null;
    await saveV2(r.id, (v2) => { v2.newCrew[ext] = { state: "sending", at: new Date().toISOString() }; });
    const c = await createCrewMember(gql, { given: f.plan.given, surname: f.plan.surname, gender: f.plan.gender, dateOfBirth: f.plan.dob, nationality: f.plan.nat, trigram: f.trigram, homebase: f.homebase, roleNid: role, externalId: ext, aircraftNids: acft ? [acft] : [] }, timeout());
    await saveV2(r.id, (v2) => { if (c.ok) v2.newCrew[ext] = { nid: c.nid, at: new Date().toISOString() }; else if (!c.unknown) delete v2.newCrew[ext]; });
    out.push(c.ok ? { nid: c.nid, posNid: f.posNid, created: true } : { error: c.error, unknown: !!c.unknown });
    if (c.unknown) break;
  }
  return out;
}

/**
 * Carries out a legPlan on one flight, in order, and reads the flight back. Once an answer is unknown nothing more is
 * written. → the read-back's services, permits, removed, stays, people and notLanded; and `made` for the request.
 */
async function applyPlan({ r, leg, personal, flightNid, plan, user, gql = leonGraphql, withPax }) {
  const o = timeout(); let halted = null; const errors = {};
  const run = async (name, fn) => { if (halted) { errors[name] = `Not sent: ${halted}`; return null; } const x = await fn(); if (!x.ok) errors[name] = x.error; if (x.unknown) halted = "an earlier answer from Leon is unknown."; return x; };
  const { services: sv, chosen } = plan;
  if (sv.write.length) await run("services", () => createServices(gql, flightNid, sv.write, o));
  let newPermits = [];
  if (sv.newPermits.length) await run("permits", async () => { newPermits = await createPermits(gql, flightNid, sv.newPermits, o); const bad = newPermits.find((x) => !x.ok); return { ok: !bad, error: bad?.error, unknown: newPermits.some((x) => x.unknown) }; });
  if (sv.removeServices.length) await run("removeServices", () => removeServices(gql, flightNid, sv.removeServices.map((x) => x.nid), o));
  for (const p of sv.removePermits) await run(`removePermit:${p.legPermitNid}`, () => deletePermit(gql, p.legPermitNid, o));

  const people = { pax: null, crew: null }; let crewMade = [...(plan.made?.crew ?? [])];
  if (plan.crew) {
    const c = plan.crew; let assign = c.assign; let created = 0;
    if (c.remove.length) { const x = await run("crewRemove", () => unassignCrew(gql, flightNid, c.remove, o)); if (x?.ok) crewMade = crewMade.filter((n) => !c.remove.includes(Number(n))); }
    if (c.fresh.length) await run("crewNew", async () => { const made = await makeCrew({ r, leg, fresh: c.fresh, gql }); assign = [...assign, ...made.filter((x) => x.nid)]; created = made.filter((x) => x.created).length; const bad = made.find((x) => x.error); return { ok: !bad, error: bad?.error, unknown: made.some((x) => x.unknown) }; });
    if (assign.length) { const x = await run("crew", () => assignCrew(gql, flightNid, assign, o)); if (x?.ok) crewMade = [...new Set([...crewMade, ...assign.map((a) => Number(a.nid))])]; }
    const back = await readPeople(gql, flightNid, o); const on = back.ok ? new Set(back.crew.map((x) => x.nid)) : new Set();
    people.crew = { assigned: assign.filter((a) => on.has(Number(a.nid))).length, wanted: assign.length, removed: c.remove.filter((n) => back.ok && !on.has(n)).length, created, waiting: plan.waiting.crew, stays: c.stays, error: errors.crewRemove ?? errors.crewNew ?? errors.crew ?? (back.ok ? null : back.error) };
  }
  if (withPax && plan.pax?.changed) {
    const list = legPeople(personal.people, leg.index).filter((x) => x.kind === "pax").map((x) => x.p);
    let p = null;
    if (!halted) p = await writeLegPax({ requestId: r.id, leg, flightNid, pax: list, nameOrder: personal.nameOrder ?? null, user, people: personal.people, decisions: { ...(r.review.passportDecisions ?? {}), __v2people: plan.uses }, attemptKey: withPax });
    people.pax = { sent: p?.state === "in_leon" ? list.length : 0, wanted: list.length, reused: p?.reused ?? 0, created: p?.created ?? 0, waiting: plan.waiting.pax, error: halted ? `Not sent: ${halted}` : p?.state === "in_leon" ? null : p?.error ?? "The passenger list was not confirmed by Leon." };
  }

  const back = await readServices(gql, flightNid, o);
  const landed = verifyLanded(chosen, back.ok ? back : { checklist: [], permits: null, permitsError: back.error });
  for (const s of landed.services) if (!s.landed) s.error = errors.services ?? (back.ok ? s.error : back.error);
  for (const p of landed.permits) { const w = newPermits.find((x) => x.key === p.key); if (!p.landed) p.error = w?.error ?? errors.permits ?? p.error; }
  const removed = [
    ...sv.removeServices.map((x) => ({ label: x.label, gone: back.ok && !back.checklist.some((i) => Number(i.cdNid) === Number(x.nid)), error: errors.removeServices ?? null })),
    ...sv.removePermits.map((x) => ({ label: x.label, gone: back.ok && back.permits != null && !back.permits.some((i) => String(i.legPermitNid) === String(x.legPermitNid)), error: errors[`removePermit:${x.legPermitNid}`] ?? null })),
  ].map((x) => ({ ...x, error: x.gone ? null : x.error ?? "It is still on the flight in Leon." }));

  // what is ours now: kept from before and still there, plus what this run made. An item that was on the flight before us
  // is never recorded as ours, even with our words added to it.
  const kept = (plan.made?.services ?? []).filter((m) => !sv.write.some((w) => Number(w.nid) === Number(m.nid)) && !removed.some((x) => x.gone && x.label === m.label));
  const madeNow = !back.ok ? null : {
    flightNid: String(flightNid),
    services: [...kept, ...sv.write.filter((w) => !w.existed).flatMap((w) => { const i = back.checklist.find((x) => Number(x.cdNid) === Number(w.nid) && carries(x.comment, w.remark)); return i ? [{ nid: w.nid, label: w.label, remark: w.note ?? w.remark, statusId: i.csId ?? null }] : []; })],
    permits: [...(plan.made?.permits ?? []).filter((m) => back.permits == null || back.permits.some((x) => String(x.legPermitNid) === String(m.legPermitNid))), ...newPermits.filter((x) => x.ok).map((x) => { const p = sv.newPermits.find((y) => y.key === x.key); return { legPermitNid: x.legPermitNid, permitType: p.permitType, country: p.country, status: back.permits?.find((y) => String(y.legPermitNid) === String(x.legPermitNid))?.status ?? null }; })],
    crew: crewMade,
  };
  const notLanded = [...landed.notLanded, ...removed.filter((x) => !x.gone).map((x) => `Not removed: ${x.label}`),
    ...(people.crew && (people.crew.error || people.crew.assigned < people.crew.wanted || people.crew.removed < plan.crew.remove.length) ? ["Crew"] : []), ...(people.pax?.error ? ["Passengers"] : [])];
  return { services: landed.services, permits: landed.permits, removed, stays: sv.stays, people, notLanded, made: madeNow };
}
async function record(requestId, legIndex, entry, user, kind) {
  const saved = await saveV2(requestId, (v2, r) => {
    const { made, ...shown } = entry; v2.result[legIndex] = shown; if (made) v2.made[legIndex] = made;
    const stages = (r.stages ?? []).map((s) => ({ ...s }));
    const note = `Leg ${legIndex + 1} (${entry.name}): ${entry.services.filter((s) => s.landed).length} of ${entry.services.length} services and ${entry.permits.filter((p) => p.landed).length} of ${entry.permits.length} permits are in Leon${entry.removed?.some((x) => x.gone) ? ` · removed: ${entry.removed.filter((x) => x.gone).map((x) => x.label).join(", ")}` : ""}${entry.people?.crew ? ` · crew assigned: ${entry.people.crew.assigned}` : ""}${entry.people?.pax ? ` · passengers: ${entry.people.pax.sent}` : ""}${entry.notLanded.length ? ` · NOT in Leon: ${entry.notLanded.join(", ")}` : ""}`;
    const at = new Date().toISOString();
    const st = stages.find((s) => s.name === "Services noted");
    // a create's stage is written by the send itself (send.mjs, v2StageWords); an update writes its own line here
    if (st && entry.mode === "update") { st.note = [st.note, `Updated by ${user.name || user.email}: ${note}`].filter(Boolean).join(" · "); st.state = entry.notLanded.length ? "part" : st.state; st.doneAt = at; r._stages = stages; }
  });
  if (saved._stages) await rest(`intake_requests?id=eq.${requestId}`, { method: "PATCH", body: JSON.stringify({ stages: saved._stages }) }).catch(() => {});
  await audit({ kind, userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, toolName: kind === "intake.v2_updated" ? UPDATE_TOOL : "intake.leon_send", success: entry.notLanded.length === 0 && entry.flight.state !== "not_in_leon", confirmationStatus: "confirmed", detail: { requestId, leg: legIndex, mode: entry.mode, services: entry.services.length, permits: entry.permits.length, notLanded: entry.notLanded.length, flight: entry.flight.state } }).catch(() => {});
  const { made, ...shown } = entry; return shown;
}

/**
 * Called by the send (send.mjs) right after Leon confirms a created flight. With the flag off it does nothing and
 * returns null: the send is exactly as before. With it on: the chosen services and permits are created, read back and
 * recorded. It never throws into the send: a failure is a recorded "not landed".
 */
export async function afterLegCreated({ requestId, legIndex, flightNid, tripNumber = null, user }) {
  if (!v2Writes()) return null;
  try {
    const r = await load(requestId); const leg = liveLegs(r.review).find((l) => l.index === legIndex); if (!leg) return null;
    // passengers of a new flight go with the send itself (leon-people.mjs); services, permits and crew go here
    const personal = await personalOf(r); const plan = await legPlan({ r, leg, personal, flightNid });
    const out = await applyPlan({ r, leg, personal, flightNid, plan, user, withPax: null });
    return await record(requestId, legIndex, { legIndex, mode: "create", name: tripNumber ? `trip ${tripNumber}` : "trip number not read", at: new Date().toISOString(), flight: { state: "in_leon", error: null }, ...out, notification: NOTIFICATION }, user, "intake.v2_services_created");
  } catch (e) { return { legIndex, mode: "create", error: String(e?.message ?? e).slice(0, 200), notLanded: ["the services (the step stopped; check the flight in Leon)"] }; }
}
/** The "Services noted" stage's words for the legs a send just created (send.mjs). */
export function v2StageWords(results) {
  return results.map((e) => (e.error ? `Leg ${e.legIndex + 1}: the services step stopped (${e.error}). Check the flight in Leon.` : `Leg ${e.legIndex + 1}: ${e.services.filter((s) => s.landed).length} of ${e.services.length} services and ${e.permits.filter((p) => p.landed).length} of ${e.permits.length} permits created in Leon with the request's words, read back${e.notLanded.length ? ` · NOT in Leon: ${e.notLanded.join(", ")}` : ""}`)).join(" · ");
}
export async function resultView(id) { const r = await load(id); return { legs: Object.values(r.review.v2?.result ?? {}) }; }

// ── "Update existing flight" ────────────────────────────────────────────────────────────────────────────────────
export async function prepareUpdate(id, body, user) {
  requireV2Writes();
  const removeOthers = Object.fromEntries((body?.legs ?? []).map((b) => [Number(b.legIndex), b.removeOtherCrew === true]));
  const r = await load(id); const legs = await matchesFor(r, { removeOthers }); const plan = [];
  for (const b of body?.legs ?? []) {
    const l = legs.find((x) => x.leg.index === Number(b.legIndex)); const m = l?.matches.find((x) => x.ref === b.ref);
    if (!m) throw err(404, "That flight is not one Leon has for this leg any more. Look again.");
    if (m.partial) throw err(503, `The change list is not complete, so nothing can be confirmed: ${m.partial}`);
    if (m.waiting?.pax) throw err(409, `${m.waiting.pax} passenger${m.waiting.pax === 1 ? "" : "s"} on leg ${l.leg.index + 1} still need${m.waiting.pax === 1 ? "s" : ""} your choice. Leon replaces the whole passenger list, so all of them must be settled first.`);
    if (m.plan.services && (await chosenFor(r, l.leg)).open) throw err(409, `A service on leg ${l.leg.index + 1} still needs your choice.`);
    plan.push({ legIndex: l.leg.index, nid: m.nid, name: m.name, changes: m.changes, values: l.values, waiting: m.waiting, bind: m.plan.bind, removeOthers: !!removeOthers[l.leg.index] });
  }
  if (!plan.length) throw err(400, "Choose the flight to update.");
  if (plan.every((p) => !p.changes.length)) throw err(409, "Leon already has all of this. There is nothing to update.");
  const input = { requestId: id, legs: plan.map((p) => ({ legIndex: p.legIndex, nid: String(p.nid), removeOthers: p.removeOthers, sha: sha(JSON.stringify([p.changes, p.values, p.bind])) })) };
  const summary = `Update ${plan.map((p) => p.name).join(", ")} in Leon for ${r.reference}`;
  const conf = issueConfirmation({ user, toolName: UPDATE_TOOL, input, level: "write", summary, targetId: id, targetLabel: r.reference });
  return { confirmation: conf, legs: plan.map(({ nid, values, bind, removeOthers: _r, ...p }) => p) };
}
export async function confirmUpdate(token, user) {
  requireV2Writes();
  const pending = getConfirmation(token, user);
  if (!pending || pending.toolName !== UPDATE_TOOL) throw err(404, "No such confirmation for you. It may have expired.");
  const begun = beginConfirmation({ token, user, toolName: UPDATE_TOOL, input: pending.input });
  if (begun.error) throw err(409, begun.error === "expired" ? "This confirmation expired. Nothing was sent. Look again and confirm again." : "This confirmation does not match what was shown. Nothing was sent.");
  if (begun.replay || begun.inFlight) return { accepted: true, already: true };
  const entry = begun.entry;
  entry.executing = runUpdate(entry, user).then((result) => { settleConfirmation(entry, result); return result; }, (e) => { failConfirmation(entry); return { failed: String(e.message) }; });
  return { accepted: true };
}
export function progressOf(token, user) {
  const e = getConfirmation(token, user); if (!e || e.toolName !== UPDATE_TOOL) return null;
  return { status: e.status === "applied" ? "done" : e.executing ? "running" : e.status, result: e.status === "applied" ? e.result : null };
}
/** The request after an update. Every live leg updated: the duplicate is settled as "updated" and the request is done, so
 *  the same flights cannot be created as well (review.mjs blockersFor refuses). Anything else: it stays open, the
 *  duplicate still blocks a create, and the reason says which legs are not updated. */
async function settleAfterUpdate(requestId, out, user) {
  const r = await load(requestId); const live = liveLegs(r.review).map((l) => l.index); const at = new Date().toISOString(); const by = user.name || user.email;
  const good = out.filter((e) => e.flight.state === "updated").map((e) => e.legIndex); const left = live.filter((i) => !good.includes(i));
  const missing = out.some((e) => e.notLanded.length); const names = [...new Set(out.map((e) => e.name))].join(", ");
  const patch = left.length
    ? { status: "needs_you", status_reason: `Update in Leon: leg ${left.map((i) => i + 1).join(", ")} not updated · check Leon` }
    : { status: "loaded", status_reason: `Updated ${names} in Leon · ${by}${missing ? " · something did not land" : ""}`, duplicate_resolution: { action: "updated", by, email: user.email, at } };
  const stages = (r.stages ?? []).map((s) => (s.name !== "Sent to Leon" ? s : { ...s, state: left.length ? "part" : "done", at: s.at ?? at, doneAt: at, note: `Updated ${good.length} of ${live.length} flights (${names}) · ${by}. No new flight was created.` }));
  await rest(`intake_requests?id=eq.${requestId}`, { method: "PATCH", body: JSON.stringify({ ...patch, stages, updated_at: at, updated_by: user.email }) });
}
async function runUpdate(entry, user, gql = leonGraphql) {
  const { requestId } = entry.input; const r = await load(requestId); const personal = await personalOf(r); const out = [];
  const legs = await matchesFor(r, { gql, removeOthers: Object.fromEntries(entry.input.legs.map((b) => [b.legIndex, b.removeOthers])) });
  for (const b of entry.input.legs) {
    const l = legs.find((x) => x.leg.index === b.legIndex); const m = l?.matches.find((x) => String(x.nid) === b.nid);
    if (!m?.plan || sha(JSON.stringify([m.changes, l.values, m.plan.bind])) !== b.sha) throw err(409, `Leg ${b.legIndex + 1} or its flight in Leon changed after the confirmation was shown. Nothing was sent. Look again.`);
    const reg = m.changes.find((c) => c.key === "registration"); const acft = reg ? await aircraftByRegistration(l.values.registration).catch(() => null) : null;
    const input = flightUpdateInput(m.nid, m.changes, { aircraftNid: acft?.nid ?? null, values: l.values });
    await audit({ kind: "intake.v2_update_attempt", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, toolName: UPDATE_TOOL, success: true, confirmationStatus: "confirmed", detail: { requestId, leg: b.legIndex, fields: flightFieldCount(input) } }).catch(() => {});
    const up = await updateFlight(gql, input, timeout());
    const flight = up.ok ? { state: "updated", error: null } : { state: up.unknown ? "unknown" : "not_in_leon", error: up.error };
    let sv = { services: [], permits: [], removed: [], stays: [], people: null, notLanded: [], made: null };
    if (up.ok) sv = await applyPlan({ r, leg: l.leg, personal, flightNid: m.nid, plan: m.plan, user, gql, withPax: entry.token });
    const after = up.ok ? await readFlight(gql, m.nid, timeout()) : null;
    out.push(await record(requestId, b.legIndex, { legIndex: b.legIndex, mode: "update", name: m.name, at: new Date().toISOString(), flight, sameFlight: after?.ok ? String(after.flight.nid) === String(m.nid) : null, ...sv, notLanded: [...(up.ok ? [] : ["the flight's own values"]), ...sv.notLanded], notification: NOTIFICATION }, user, "intake.v2_updated"));
    if (up.unknown) break; // nothing more is sent while a result is unknown
  }
  await settleAfterUpdate(requestId, out, user);
  return { legs: out };
}
export const _runUpdateForTests = runUpdate;
