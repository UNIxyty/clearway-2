// Flight Intake v2: crew as Leon crew members, and who is on a flight now. Signatures read from Leon's public reference
// on 2026-12-16 (crewList, crewPanel.crew, crewMember.create, operator.usedPositionList); to be proven by the sandbox
// proof. Like leon-writes.mjs: the GraphQL caller is passed in, a refusal is returned, no answer is "unknown", and
// nothing here decides whether a write is allowed. Nothing here logs: names and documents are personal data.
import { call } from "./leon-writes.mjs";

const MEMBER = `crewMemberNid code deleted contact{ name surname dateOfBirth nationality{ code } } passportList{ passportNid number expiresDate isDeleted } ratingList{ acftTypeId posNid isPositionDefault }`;
const Q_CREW = `query($w:String){ crewList{ crewMemberListByWildcard(wildcard:$w){ ${MEMBER} } } }`;
const Q_POSITIONS = `query{ operator{ usedPositionList{ posNid name positionType occupation order } } }`;
const Q_ON_FLIGHT = `query($n:FlightNid!){ flight(flightNid:$n){ flightNid acftType{ icao } crewMemberList{ loginNid posNid position{ name } } passengerList{ count passengerContactList{ contact{ contactNid } } } } }`;
const M_ASSIGN = `mutation($l:[CrewPanelAssignCrewRecord!]!){ crewPanel{ crew{ assign(crewRecordList:$l, isInDraftsMode:false, shouldReplaceCurrentPosition:true){ ... on NonNullBooleanValue{ value } ... on ErrorList{ errorList{ message category } } } } } }`;
const M_UNASSIGN = `mutation($l:[CrewPanelRemoveCrewRecord!]){ crewPanel{ crew{ deleteFromFlight(crewRecordList:$l, isInDraftsMode:false) } } }`;
const M_CREATE = `mutation($d:CrewMemberCreateInput!){ crewMember{ create(data:$d){ __typename ... on NonNullCrewMemberValue{ value{ crewMemberNid } } } } }`;

/** Crew members of the operator whose name matches, as candidates for person-match.mjs (ids "m:<nid>"). */
export async function searchCrew(gql, { given, surname }, opts) {
  // Leon's wildcard is one text; the surname is the narrower half, and person-match.mjs compares the full name
  const w = String(surname || given || "").trim(); if (!w) return { ok: true, candidates: [] };
  const r = await call(gql, Q_CREW, { w }, opts); if (!r.ok) return r;
  return { ok: true, candidates: (r.data.crewList?.crewMemberListByWildcard ?? []).filter((c) => c && !c.deleted).map((c) => ({
    id: `m:${c.crewMemberNid}`, given: c.contact?.name ?? "", surname: c.contact?.surname ?? "", dateOfBirth: c.contact?.dateOfBirth ?? null, nationality: c.contact?.nationality?.code ?? null,
    passports: (c.passportList ?? []).filter((p) => !p.isDeleted).map((p) => ({ id: p.passportNid, number: p.number, expiry: p.expiresDate ?? null })),
    ratings: (c.ratingList ?? []).map((x) => ({ type: x.acftTypeId, posNid: x.posNid, isDefault: !!x.isPositionDefault })) })) };
}
export async function crewPositions(gql, opts) {
  const r = await call(gql, Q_POSITIONS, {}, opts); if (!r.ok) return r;
  return { ok: true, positions: (r.data.operator?.usedPositionList ?? []).map((p) => ({ posNid: p.posNid, name: p.name, type: p.positionType ?? null, occupation: p.occupation ?? null, order: p.order ?? 0 })).sort((a, b) => a.order - b.order) };
}

/** The request's word for a crew member's job → Leon's position type, or null (the person then chooses). Pure. */
export function positionTypeOf(role) {
  const s = String(role ?? "").toUpperCase().replace(/[^A-Z0-9/ ]+/g, " ").trim();
  if (/\b(CAPTAIN|CAPT|CPT|PIC|COMMANDER|CMD|CP)\b/.test(s)) return "captain";
  if (/\b(FIRST OFFICER|CO ?PILOT|F\/O|FO|SIC)\b/.test(s)) return "officer";
  if (/\b(SENIOR|SCCM|SFA|PURSER)\b/.test(s)) return "sfa";
  if (/\b(FLIGHT ATTENDANT|CABIN|F\/A|FA|CC|STEWARD(ESS)?|HOSTESS)\b/.test(s)) return "fa";
  if (/\b(FLIGHT ENGINEER|F\/E|FE)\b/.test(s)) return "fe";
  return null;
}
/**
 * Which of the operator's positions a crew member takes. Pure. The request's role decides; without one, the member's own
 * default rating. Two positions of the same kind, or neither source: null, and the person chooses. `taken` = posNids
 * already given on this flight (one flight has one captain; two cabin crew take two cabin positions).
 */
export function positionFor({ role, ratings = [] }, positions, taken = []) {
  const free = positions.filter((p) => !taken.includes(Number(p.posNid)));
  const t = positionTypeOf(role);
  if (t) { const hit = free.filter((p) => p.type === t); if (t === "captain" || t === "officer") return hit.length === 1 ? Number(hit[0].posNid) : null; return hit.length ? Number(hit[0].posNid) : null; }
  if (String(role ?? "").trim()) return null; // a role we do not know is asked, never guessed from the ratings
  const def = [...new Set(ratings.filter((x) => x.isDefault).map((x) => Number(x.posNid)))].filter((n) => free.some((p) => Number(p.posNid) === n));
  return def.length === 1 ? def[0] : null;
}

/** Who is on the flight: { ok, crew: [{ nid, posNid, position }], pax: [contactNid…], paxCount }. */
export async function readPeople(gql, flightNid, opts) {
  const r = await call(gql, Q_ON_FLIGHT, { n: Number(flightNid) }, opts); if (!r.ok) return r;
  const f = r.data.flight; if (!f) return { ok: false, refused: true, error: "Leon does not have this flight." };
  return { ok: true, crew: (f.crewMemberList ?? []).map((c) => ({ nid: Number(c.loginNid), posNid: Number(c.posNid), position: c.position?.name ?? null })), pax: (f.passengerList?.passengerContactList ?? []).map((p) => Number(p.contact?.contactNid)).filter(Boolean), paxCount: f.passengerList?.count ?? 0 };
}
/** @param crew [{ nid, posNid }] */
export async function assignCrew(gql, flightNid, crew, opts) {
  if (!crew?.length) return { ok: true, sent: 0 };
  if (crew.some((c) => !c.posNid)) return { ok: false, refused: true, error: "A crew member has no position. Nothing was sent." };
  const r = await call(gql, M_ASSIGN, { l: crew.map((c) => ({ flightNid: Number(flightNid), positionNid: Number(c.posNid), loginNid: Number(c.nid) })) }, opts);
  if (!r.ok) return r;
  const a = r.data.crewPanel?.crew?.assign;
  return a?.value === true ? { ok: true, sent: crew.length } : { ok: false, refused: true, error: `Leon: ${String(a?.errorList?.[0]?.message ?? "the crew was not assigned").slice(0, 160)}` };
}
export async function unassignCrew(gql, flightNid, nids, opts) {
  if (!nids?.length) return { ok: true, sent: 0 };
  const r = await call(gql, M_UNASSIGN, { l: nids.map((n) => ({ flightNid: Number(flightNid), loginNid: Number(n) })) }, opts);
  return !r.ok ? r : r.data.crewPanel?.crew?.deleteFromFlight === true ? { ok: true, sent: nids.length } : { ok: false, refused: true, error: "Leon answered that the crew was not removed." };
}

/** What Leon demands for a new crew member and a request never says. Leon has no call that lists roles. */
export const NEW_CREW_NEEDS = ["trigram", "homebase"];
/**
 * A new crew member. In Leon this is a USER account: it needs a three-letter code, a home base, a login name and a role.
 * It is always made without access to Leon (canLogIntoLeon false, no e-mail, so Leon writes to nobody).
 * @param p { given, surname, gender, dateOfBirth, nationality, trigram, homebase, roleNid, externalId, aircraftNids? }
 */
export async function createCrewMember(gql, p, opts) {
  const missing = ["given", "surname", "trigram", "homebase", "roleNid", "externalId"].filter((k) => !p?.[k]);
  if (missing.length) return { ok: false, refused: true, error: `A new crew member in Leon also needs: ${missing.join(", ")}. Nothing was sent.` };
  const data = { externalId: p.externalId, trigram: String(p.trigram).toUpperCase(), firstName: p.given, lastName: p.surname, login: p.externalId, gender: p.gender || "UNKNOWN", homebase: String(p.homebase).toUpperCase(), roleNid: Number(p.roleNid), isActive: true, canLogIntoLeon: false,
    ...(p.dateOfBirth ? { dateOfBirth: p.dateOfBirth } : {}), ...(p.nationality ? { nationality: p.nationality } : {}), ...(p.aircraftNids?.length ? { aircraftAssignmentList: p.aircraftNids.map(Number) } : {}) };
  const r = await call(gql, M_CREATE, { d: data }, opts); if (!r.ok) return r;
  const c = r.data.crewMember?.create; const nid = c?.value?.crewMemberNid;
  return nid ? { ok: true, nid: Number(nid) } : { ok: false, refused: true, error: `Leon did not create the crew member (${c?.__typename ?? "no answer"}). The code or the login may be taken.` };
}
