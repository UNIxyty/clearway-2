// What an update does to the services, permits, crew and passengers of a flight that is already in Leon. PURE: no Leon
// call. The rule (2026-12-16): the agent takes away only what the agent itself put there for this request and nobody has
// worked on since. Everything else that the corrected request no longer asks for STAYS and is named with the reason.
//
// `made` = what this request created on this flight (review.v2.made[leg]):
//   { flightNid, services: [{ nid, label, remark, statusId }], permits: [{ legPermitNid, permitType, country, status }], crew: [nid] }
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const permitName = (p) => `${p.permitType === "landing" ? "Landing" : "Overflight"} permit ${p.country}`;
const samePermit = (a, b) => a.permitType === b.permitType && String(a.country ?? "").toUpperCase() === String(b.country ?? "").toUpperCase();
/** Our words are in the item's note. */
export const carries = (comment, remark) => !!norm(remark) && norm(comment).includes(norm(remark));

/**
 * @param chosen { services: [{ key, nid, label, remark }], permits: [{ key, permitType, country, remark }] }
 * @param leon   readServices(): { checklist: [{ cdNid, csId, comment }], permits: [...] | null }
 * → { write: items for createServices, newPermits, removeServices, removePermits, stays: [{ label, why }], added: [label] }
 */
export function planServices(chosen, leon, made) {
  const items = leon?.checklist ?? []; const permits = leon?.permits ?? null;
  const write = [], added = [];
  for (const s of chosen?.services ?? []) {
    const cur = items.find((i) => Number(i.cdNid) === Number(s.nid));
    if (!cur) { write.push({ ...s, existed: false }); added.push(s.label); continue; }
    if (carries(cur.comment, s.remark)) continue; // already there with these words
    const ours = made?.services?.find((m) => Number(m.nid) === Number(s.nid) && norm(m.remark) === norm(cur.comment));
    // somebody else's words are kept and ours added below; our own earlier words are replaced. The status stays as it is.
    write.push({ ...s, note: ours || !norm(cur.comment) ? s.remark : `${cur.comment}\n${s.remark}`, keepStatusId: cur.csId ?? null, existed: !made?.services?.some((m) => Number(m.nid) === Number(s.nid)) });
    added.push(s.label);
  }
  // a permit of that kind and country on the flight already is that permit, whoever made it: never a second one
  const pool = [...(permits ?? [])]; const newPermits = [];
  for (const p of chosen?.permits ?? []) { const i = pool.findIndex((x) => samePermit(x, p)); if (i >= 0) pool.splice(i, 1); else { newPermits.push(p); added.push(permitName(p)); } }

  const removeServices = [], removePermits = [], stays = [];
  for (const m of made?.services ?? []) {
    if ((chosen?.services ?? []).some((s) => Number(s.nid) === Number(m.nid))) continue;
    const cur = items.find((i) => Number(i.cdNid) === Number(m.nid)); if (!cur) continue; // gone already
    if (norm(cur.comment) !== norm(m.remark)) stays.push({ label: m.label, why: "Its note was changed in Leon." });
    else if (m.statusId != null && cur.csId !== m.statusId) stays.push({ label: m.label, why: "Its status was changed in Leon." });
    else removeServices.push({ nid: m.nid, label: m.label });
  }
  for (const m of made?.permits ?? []) {
    if ((chosen?.permits ?? []).some((p) => samePermit(p, m))) continue;
    const cur = (permits ?? []).find((x) => String(x.legPermitNid) === String(m.legPermitNid)); if (!cur) continue;
    if (cur.number) stays.push({ label: permitName(m), why: "It has a permit number." });
    else if (m.status != null && cur.status !== m.status) stays.push({ label: permitName(m), why: "Its status was changed in Leon." });
    else removePermits.push({ legPermitNid: m.legPermitNid, label: permitName(m) });
  }
  return { write, newPermits, removeServices, removePermits, stays, added };
}

/**
 * The flight's crew after an update. `want` = [{ nid, posNid }] (the request's crew, resolved). `null` = the request names
 * no crew: nothing changes. Crew the agent did not assign leave the flight only when the person said so (removeOthers).
 */
export function planCrew(want, now, made, { removeOthers = false } = {}) {
  if (!want) return { assign: [], remove: [], stays: 0 };
  const cur = new Map((now ?? []).map((c) => [Number(c.nid), Number(c.posNid)])); const mine = new Set((made?.crew ?? []).map(Number));
  const assign = want.filter((w) => cur.get(Number(w.nid)) !== Number(w.posNid));
  const gone = [...cur.keys()].filter((n) => !want.some((w) => Number(w.nid) === n));
  const remove = gone.filter((n) => mine.has(n) || removeOthers);
  return { assign, remove, stays: gone.length - remove.length };
}
/** Passengers: Leon replaces the whole list in one call, so this only says what changes. `want` = contact ids, null for a new person. */
export function planPax(want, now) {
  if (!want) return { changed: false, added: 0, removed: 0, created: 0, from: now?.length ?? 0, to: now?.length ?? 0 };
  const cur = new Set((now ?? []).map(Number)); const ids = want.filter((x) => x != null).map(Number); const created = want.length - ids.length;
  const added = ids.filter((x) => !cur.has(x)).length + created, removed = [...cur].filter((x) => !ids.includes(x)).length;
  return { changed: added + removed > 0, added, removed, created, from: cur.size, to: want.length };
}
/** The change list's rows for services and people (leon-match.mjs changeList has the flight's own values). People: counts only. */
export function extraChanges({ services, crew, crewNow, pax }) {
  const out = []; const sv = services;
  const removed = [...sv.removeServices, ...sv.removePermits].map((x) => x.label);
  if (sv.added.length || removed.length || sv.stays.length) out.push({ key: "services", label: "Services", kind: "services", from: null, to: null, added: sv.added, removed, stays: sv.stays });
  if (crew && (crew.assign.length || crew.remove.length || crew.stays)) { const n = crewNow?.length ?? 0; const fresh = crew.assign.filter((a) => !(crewNow ?? []).some((c) => Number(c.nid) === Number(a.nid))).length; out.push({ key: "crew", label: "Crew", kind: "people", from: `${n}`, to: `${n + fresh - crew.remove.length}`, added: fresh, removed: crew.remove.length, moved: crew.assign.length - fresh, stays: crew.stays }); }
  if (pax?.changed) out.push({ key: "passengers", label: "Passengers", kind: "people", from: `${pax.from}`, to: `${pax.to}`, added: pax.added, removed: pax.removed, created: pax.created });
  return out;
}
