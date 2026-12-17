// HTTP routes for the Flight intake page and the Agent mailbox. Wired from server.mjs after authentication:
// every route here runs as the signed-in user, and the mailbox routes additionally require mailbox access.
// Responses never carry personal data except the two reveal endpoints, which are audited.
import { can } from "../../../lib/permissions/grants.mjs";
import { tzStatus } from "../tzdata.mjs";
import { lookupNow, lookupState, recordAnswer, peekAnswer, answerByToken } from "./notification.mjs";
import { recordCancelAnswer } from "./cancel.mjs";
import { nameSplit } from "./leon-pax.mjs";
import { randomUUID } from "node:crypto";
import { rest, restAll } from "../knowledge/retrieval.mjs";
import { audit } from "../store.mjs";
import { personalDataGate } from "../personal-data-gate.mjs";
import { safeFetch } from "../net/safe-fetch.mjs";
import { cancelConfirmation, getConfirmation, issueConfirmation, beginConfirmation, settleConfirmation, failConfirmation } from "../confirm.mjs";
import { readKey } from "./blobstore.mjs";
import { STAGES, enqueue, processMessage, loadParsed, attachmentsOf, queueDepth } from "./pipeline.mjs";
import { prepareSend, confirmSend, sendStatus, legStates, resolveUnknown, TOOL, checklistPlan, preparePeopleSend, confirmPeopleSend } from "./send.mjs";
import { blockersFor, validateValue, recomputeTimes, applyTzChoice, tzOptions, CORE_FIELDS, fmtDate } from "./review.mjs";
import { aircraftByRegistration, airport, checklistDefinitions } from "./leon-lookup.mjs";
import { leonConfigured, leonReachable } from "./leon-client.mjs";
import { tripNumbersOf, tripNumberOf, tripWord } from "./trip-number.mjs";
import { sourcesCheck, sourceSwitch, aircraftChecks, aircraftBlockers, FLIGHT_TYPES, flightTypeOf } from "./v2/page.mjs";
import { mtowKg } from "./v2/aircraft-check.mjs";
import { maskForReader, MASK, personalTokens, scrubString } from "./personal.mjs";
import { sanitizeEmailHtml } from "./sanitize.mjs";
import { retentionDays, deleteAtFor } from "./retention.mjs";
import { notifyTo } from "./notify.mjs";
import { intakeSettings, setIntakeSettings } from "./settings.mjs";
import { intakeSilence, SILENCE_WORKING_HOURS } from "./silence.mjs";
import { agentFrom } from "../email/send.mjs";
import * as v2 from "./v2/leon/service.mjs";
import { serviceCatalogue } from "./v2/leon/catalogue.mjs";
import { sendEmail as deliver } from "../../../digital-wall/lib/mailer.mjs";

const err = (status, message) => Object.assign(new Error(message), { status });
const isPrivileged = (u) => u?.agentRole === "admin" || u?.agentRole === "developer";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const who = (user) => ({ name: user.name || user.email, at: new Date().toISOString() });

// ── Mailbox access (§M3): ops leads and intake admins. Admins/developers, plus a list in agent_settings. ──
async function mailboxReaders() { return (await intakeSettings()).mailboxReaders; }
export async function mailboxAllowed(user) { return isPrivileged(user) || (await mailboxReaders()).includes(String(user.email ?? "").toLowerCase()); }

// ── UI status for the intake list (§I3) ─────────────────────────────────────────────────────────────────
function uiStatus(r, now = Date.now()) {
  const soon = r.first_std && Date.parse(r.first_std) - now < 2 * 3600_000;
  switch (r.status) {
    case "extracting": return { key: "in_progress", label: "In progress" };
    case "awaiting_approval": return { key: "waiting", label: "Awaiting approval" };
    case "collecting": return { key: "in_progress", label: "Collecting" };
    case "needs_review": return soon ? { key: "needs_you", label: "Needs you", escalated: true } : { key: "needs_review", label: "Needs review" };
    case "needs_you": case "partly_loaded": return { key: "needs_you", label: "Needs you" };
    case "in_progress": return { key: "in_progress", label: "In progress" };
    case "loaded": return { key: "loaded", label: "Loaded" };
    case "closed": return r.closed_reason === "cancelled" ? { key: "cancelled", label: "Cancelled" } : r.closed_reason === "skipped" ? { key: "skipped", label: "Skipped" } : r.closed_reason === "declined" ? { key: "skipped", label: "Declined" } : r.closed_reason === "expired" ? { key: "skipped", label: "Expired · no answer" } : { key: "handled", label: "Handled manually" };
    default: return { key: "in_progress", label: "In progress" };
  }
}
const TABS = { needs: ["needs_you", "needs_review", "waiting", "stuck"], progress: ["in_progress"], loaded: ["loaded"], closed: ["handled", "cancelled", "skipped"] };
function stageText(r, s) {
  if (s.escalated) { const m = Math.max(0, Math.round((Date.parse(r.first_std) - Date.now()) / 60000)); return `Awaiting review · departs in ${m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`}`; }
  return r.status_reason ?? "";
}

/** Time-zone data: trusted or not, and whether IANA has published something newer. Shown as a pill on the page. */
function tzHealth() {
  const t = tzStatus();
  return { ok: t.ok, version: t.version, minimum: t.minimum, latest: t.latest, behind: t.behind,
    note: !t.ok ? `Local times are NOT converted: ${t.failures[0]}${t.failures.length > 1 ? ` (and ${t.failures.length - 1} more)` : ""}. Rebuild the agent image.`
      : t.behind ? `IANA has published ${t.latest}; this server runs ${t.version}. Rebuild the agent image to pick it up.` : `tz data ${t.version}; check conversions correct.` };
}
async function health() {
  // A read that fails is "could not read", never "0 failed, no email" (2026-11-03: every query fell back to [] and the
  // pill went green with the database down).
  let readFailed = false; const read = (q) => rest(q).catch(() => { readFailed = true; return []; });
  const last = (await read("intake_messages?select=received_at&direction=eq.inbound&order=received_at.desc&limit=1"))?.[0]?.received_at ?? null;
  const lastLeon = (await read("intake_leon_writes?select=state,updated_at&order=updated_at.desc&limit=1"))?.[0] ?? null;
  // The mailbox label tells the truth (2026-10-25): when the last email came, and how many could not be read in the last
  // 7 days (each of those is a request on this page, Needs you, until a person deals with it). "Reachable" said nothing.
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const failed = ((await read(`intake_messages?select=id&direction=eq.inbound&status=eq.failed&received_at=gte.${encodeURIComponent(since)}`)) ?? []).length;
  const unread = ((await read("intake_requests?select=id&status=eq.needs_you&status_reason=like.Could%20not%20be%20read*")) ?? []).length;
  // CNAIR: when the portal was last actually read, not that the look-up is switched on
  const lastPortal = (await read("agent_audit_log?kind=eq.intake.portal_collected&success=eq.true&select=created_at&order=created_at.desc&limit=1"))?.[0]?.created_at ?? null;
  const secret = Boolean(process.env.RESEND_WEBHOOK_SECRET);
  return {
    silence: await intakeSilence().catch(() => ({ state: "unreadable" })),
    mailbox: { ok: secret && !readFailed, readFailed, lastAt: last, failed, unread, note: readFailed ? "The mailbox could not be read just now, so this is not known." : !secret ? "No Resend webhook secret is set on the server, so nothing can arrive." : failed ? `${failed} email${failed === 1 ? "" : "s"} in the last 7 days could not be read. ${unread ? `${unread} wait${unread === 1 ? "s" : ""} on this page as Needs you.` : "Each was dealt with by a person."}` : null },
    leon: { ...(await leonReachable()), lastWrite: lastLeon },
    portals: { built: true, lookup: lookupState().on, lastReadAt: lastPortal, note: lookupState().on ? "Flight notifications are recognised; after ops approve, the record is read once from the CNAIR portal. Changes the provider makes after import are not detected." : "Flight notifications are recognised, but the CNAIR portal look-up is switched off on this server: approved requests wait for a person." },
    timezones: tzHealth(),
  };
}

function listRow(r, messages, writes) {
  const s = uiStatus(r); const m = messages.get(r.message_id);
  const ws = writes.get(r.id) ?? {};
  // A scheduled flight has no legs of its own yet (they are the provider's record): show the count the notification gives, all "not sent".
  const legs = r.request_type === "scheduled" && !(r.review?.legs ?? []).length ? Array.from({ length: r.legs_count ?? 0 }, () => ({ removed: false, state: "none" })) : (r.review?.legs ?? []).map((l) => ({ removed: !!l.removed, state: l.removed ? "removed" : ws[l.index]?.state === "in_leon" ? "in" : ws[l.index]?.state === "not_in_leon" ? "not" : ws[l.index]?.state === "unknown" || ws[l.index]?.state === "sending" ? "unknown" : "none" }));
  return { id: r.id, type: r.request_type, statusKey: s.key, statusLabel: s.label, from: r.sender_name ?? m?.from_addr ?? "", reference: r.reference ?? "—", referenceBuilt: r.reference_built, route: r.route ?? "", firstStd: r.first_std, legs, stage: stageText(r, s), updatedAt: r.updated_at, needsAttention: TABS.needs.includes(s.key) };
}

async function requestRows({ tab = "all", q = "", type = "" }) {
  // every request, not the 300 most recently updated (2026-11-07): the tab counts and the search are totals
  const rows = (await restAll("intake_requests?select=id,message_id,request_type,status,status_reason,reference,reference_built,route,registration,first_std,legs_count,sender_name,updated_at,closed_reason,review&status=neq.not_recognised&order=updated_at.desc,id.desc")) ?? [];
  const msgIds = [...new Set(rows.map((r) => r.message_id))];
  const msgs = msgIds.length ? (await rest(`intake_messages?select=id,from_addr,received_at,search_text&id=in.(${msgIds.join(",")})`)) ?? [] : [];
  const messages = new Map(msgs.map((m) => [m.id, m]));
  const ids = rows.map((r) => r.id);
  const wrows = [];
  for (let i = 0; i < ids.length; i += 200) wrows.push(...(await restAll(`intake_leon_writes?select=request_id,leg_index,state,created_at&action=eq.create&request_id=in.(${ids.slice(i, i + 200).join(",")})&order=created_at.asc,id.asc`)));
  const writes = new Map(); for (const w of wrows) { const m = writes.get(w.request_id) ?? {}; m[w.leg_index] = w; writes.set(w.request_id, m); }
  let out = rows.map((r) => ({ ...listRow(r, messages, writes), _search: `${r.reference ?? ""} ${r.route ?? ""} ${r.registration ?? ""} ${r.first_std ? fmtDate(r.first_std) : ""} ${r.first_std?.slice(0, 10) ?? ""} ${messages.get(r.message_id)?.search_text ?? ""}` }));
  const counts = { all: out.length, needs: out.filter((r) => r.needsAttention).length, progress: out.filter((r) => TABS.progress.includes(r.statusKey)).length, loaded: out.filter((r) => r.statusKey === "loaded").length, closed: out.filter((r) => TABS.closed.includes(r.statusKey)).length };
  if (tab !== "all" && TABS[tab]) out = out.filter((r) => TABS[tab].includes(r.statusKey));
  if (type) out = out.filter((r) => r.type === type);
  if (q) { const needle = q.toLowerCase().replace(/[\s→-]+/g, " ").trim(); out = out.filter((r) => r._search.toLowerCase().replace(/[\s→-]+/g, " ").includes(needle)); }
  return { rows: out.map(({ _search, ...r }) => r), counts };
}

// Passengers' names in an attachment's file name ("Passport_SMITH_JOHN.pdf") are masked like the rest of their personal
// data (portal foundations 1.4). Opening the file is the reveal, and it is logged.
const paxTokens = (people) => personalTokens((people ?? []).filter((p) => p?.list === "pax"));
const maskFileName = (name, tokens) => (name && tokens.length ? scrubString(name, tokens, MASK) : name);
async function peopleOf(extractionId) {
  if (!extractionId) return [];
  return (await rest(`intake_extractions?select=personal&id=eq.${extractionId}`))?.[0]?.personal?.people ?? [];
}

async function peopleCounts(extractionId) {
  if (!extractionId) return { hasPersonal: false, legs: {} };
  const ex = (await rest(`intake_extractions?select=personal&id=eq.${extractionId}`))?.[0];
  const people = ex?.personal?.people ?? [];
  const legs = {};
  for (const p of people) { const k = p.leg ?? "all"; legs[k] = legs[k] ?? { crew: 0, pax: 0 }; legs[k][p.list] += 1; }
  return { hasPersonal: people.length > 0, count: people.length, legs, purged: ex && ex.personal === null && people.length === 0 ? null : undefined };
}

async function requestDetail(id) {
  if (!UUID.test(id)) throw err(404, "No such request.");
  const r = (await rest(`intake_requests?select=*&id=eq.${id}`))?.[0]; if (!r) throw err(404, "No such request.");
  const m = (await rest(`intake_messages?select=id,from_addr,to_addrs,subject,received_at,purged_at,has_personal_data&id=eq.${r.message_id}`))?.[0];
  const allWrites = (await rest(`intake_leon_writes?select=id,leg_index,state,leon_flight_nid,leon_trip_nid,leon_error,checklist,http_status,answered_ms,payload,created_at,updated_at,sent_by_email,resolved_by,resolved_note&request_id=eq.${id}&action=eq.create&order=created_at.asc`)) ?? [];
  const ws = legStates(allWrites);
  // Passenger / crew writes: counts, states and Leon's (scrubbed) words only. A missing table (SQL not yet run) reads as none.
  // Cancel attempts (the provider cancelled; ops approved): one row per leg, written before each Leon call.
  const cancelWrites = (await rest(`intake_leon_writes?select=leg_index,state,leon_flight_nid,leon_error,http_status,answered_ms,created_at,updated_at,sent_by_email&request_id=eq.${id}&action=eq.cancel&order=created_at.asc`).catch(() => null)) ?? [];
  const peopleWrites = (await rest(`intake_leon_people_writes?select=leg_index,kind,state,people_count,leon_flight_nid,leon_error,http_status,created_at,updated_at,sent_by_email,detail&request_id=eq.${id}&order=created_at.asc`).catch(() => null)) ?? [];
  const review = r.review ? structuredClone(r.review) : null;
  // Leon's trip number for every flight this request has in Leon: what the page names a flight by (never the internal id)
  const trips = await tripNumbersOf([...allWrites, ...cancelWrites, ...peopleWrites].map((w) => w.leon_flight_nid).concat((review?.cancellation?.legs ?? []).map((l) => l.flightNid)));
  const tripOf = (nid) => (nid == null ? null : trips.get(String(nid)) ?? null);
  if (review?.cancellation) { for (const l of review.cancellation.legs ?? []) l.tripNumber = l.tripNumber ?? tripOf(l.flightNid); for (const l of review.cancellation.outcome?.legs ?? []) l.tripNumber = l.tripNumber ?? tripOf(l.flightNid); }
  if (review) for (const l of review.legs) { const w = ws[l.index]; l.leon = w ? { state: w.state, flightNid: w.leon_flight_nid, tripNumber: tripOf(w.leon_flight_nid), error: w.leon_error, at: w.updated_at } : { state: "not_sent" }; l.inLeon = w?.state === "in_leon"; if (l.fields.some((f) => f.state === "tz_unknown") || l.tzChoice) l.tz = tzOptions(l); }
  const { blockers, warnings } = review ? blockersFor(review, r, { lookups: { aircraftNidByRegistration: new Map(review.legs.flatMap((l) => l.fields.filter((f) => f.key === "registration" && f.aircraft?.nid).map((f) => [String(f.value).toUpperCase().replace(/[^A-Z0-9]/g, ""), f.aircraft.nid]))) } }) : { blockers: [], warnings: [] };
  const extractions = (await rest(`intake_extractions?select=id,version,model_id,created_at,created_by,input_tokens,output_tokens&request_id=eq.${id}&order=version.desc`)) ?? [];
  const sent = (await rest(`intake_messages?select=id,sent_kind,subject,received_at,to_addrs,delivery_status&request_id=eq.${id}&direction=eq.outbound&order=received_at.asc`)) ?? [];
  const firstSend = allWrites[0]; const lastAnswer = allWrites.filter((w) => w.answered_ms != null).slice(-1)[0];
  const defs = await checklistDefinitions().catch(() => []);
  const plans = review ? review.legs.filter((l) => !l.removed).map((l) => ({ leg: l.index, ...checklistPlan(l, defs, { reference: r.reference, receivedAt: r.created_at, requester: r.sender_name ?? null }) })) : [];
  return {
    request: { id: r.id, type: r.request_type, typeLabel: r.request_type === "scheduled" ? "Scheduled flight" : "Handling request", reference: r.reference, referenceBuilt: r.reference_built, status: r.status, ui: uiStatus(r), statusReason: r.status_reason, sender: r.sender_name, fromAddr: m?.from_addr, toAddrs: m?.to_addrs, subject: m?.subject, receivedAt: m?.received_at, messageId: r.message_id, route: r.route, firstStd: r.first_std, legsCount: r.legs_count, closedReason: r.closed_reason, duplicate: r.duplicate, duplicateResolution: r.duplicate_resolution, purged: !!m?.purged_at, hasPersonal: !!m?.has_personal_data },
    stageNames: STAGES[r.request_type], stages: r.stages ?? [],
    review, blockers, warnings,
    attachments: await (async () => { const t = paxTokens(await peopleOf(r.current_extraction_id)); return (r.attachment_roles ?? []).map((a) => ({ ...a, name: maskFileName(a.name, t), url: a.id ? `/agent/api/intake/attachments/${a.id}` : null })); })(),
    requestSource: review?.requestSource ?? null,
    sent: { writes: allWrites.map((w) => ({ leg: w.leg_index, state: w.state, flightNid: w.leon_flight_nid, tripNid: w.leon_trip_nid, tripNumber: tripOf(w.leon_flight_nid), error: w.leon_error, httpStatus: w.http_status, ms: w.answered_ms, at: w.created_at, updatedAt: w.updated_at, by: w.sent_by_email, resolvedBy: w.resolved_by, checklist: w.checklist, payload: w.payload })), firstAt: firstSend?.created_at ?? null, lastMs: lastAnswer?.answered_ms ?? null,
      cancels: cancelWrites.map((w) => ({ leg: w.leg_index, state: w.state, flightNid: w.leon_flight_nid, tripNumber: tripOf(w.leon_flight_nid), error: w.leon_error, httpStatus: w.http_status, ms: w.answered_ms, at: w.created_at, updatedAt: w.updated_at, by: w.sent_by_email })),
      people: peopleWrites.filter((w) => w.kind !== "contact").map((w) => ({ leg: w.leg_index, kind: w.kind, state: w.state, people: w.people_count, flightNid: w.leon_flight_nid, tripNumber: tripOf(w.leon_flight_nid), error: w.leon_error, httpStatus: w.http_status, at: w.created_at, updatedAt: w.updated_at, by: w.sent_by_email, detail: w.detail ?? null })) },
    checklistPlan: plans,
    // Flight Intake v2 (2026-12-13), the page's own part: attachments against the email, the aircraft checks, the
    // flight types, who opened the original email. The Leon side has its own routes (docs/intake-v2-api.md).
    v2: review ? await (async () => {
      const facts = r.current_extraction_id ? ((await rest(`intake_extractions?select=atts:fields->attachments&id=eq.${r.current_extraction_id}`).catch(() => null))?.[0]?.atts ?? []) : [];
      const factsByName = Object.fromEntries((Array.isArray(facts) ? facts : []).map((a) => [a.name, a.facts ?? []]));
      const t = paxTokens(await peopleOf(r.current_extraction_id));
      const src = sourcesCheck(review, r.attachment_roles ?? [], factsByName);
      const flightTypes = Object.fromEntries(review.legs.map((l) => { const x = (l.extra ?? []).find((e) => e.key === "flightType"); return [l.index, { value: flightTypeOf(x?.value), said: x?.said ?? null, raw: x?.value ?? null, edited: x?.edited ?? null }]; }));
      return { sources: { ...src, main: { ...src.main, name: maskFileName(src.main.name, t) }, switched: src.switched ? { ...src.switched, name: maskFileName(src.switched.name, t) } : null, files: src.files.map((f) => ({ ...f, name: maskFileName(f.name, t) })) },
        aircraft: aircraftChecks(review), flightTypes, flightTypeOptions: FLIGHT_TYPES,
        emailRead: Object.values(review.emailRead ?? {}).map((x) => ({ by: x.by, at: x.at, how: x.how ?? "opened" })) };
    })() : null,
    extractions: extractions.map((e) => ({ id: e.id, version: e.version, model: e.model_id, at: e.created_at, by: e.created_by, tokens: (e.input_tokens ?? 0) + (e.output_tokens ?? 0) })),
    emails: sent.map((s) => ({ id: s.id, kind: s.sent_kind, subject: s.subject, at: s.received_at, to: s.to_addrs, delivery: s.delivery_status })),
    people: await peopleCounts(r.current_extraction_id),
    retention: { days: await retentionDays() },
  };
}

/** One field edit, as a person makes it: validated, marked (who, when, what it was), Leon's own airport / aircraft read
 *  again, the times recomputed. False when nothing changes. `how` is added to the note (a switch of the main source). */
async function applyFieldEdit(leg, field, raw, me, edits, how = null) {
  const kind = CORE_FIELDS.find((c) => c.key === field.key)?.kind ?? field.kind;
  const before = field.value; const v = validateValue(kind, raw);
  if (v.value === before && (field.state !== "tz_unknown")) return false;
  edits.push({ path: `legs.${leg.index}.${field.key}`, previous: { value: before, state: field.state }, value: { value: v.value, ...(how ? { how } : {}) } });
  field.edited = { was: before === "" ? (field.state === "not_given" ? "not given" : field.state === "unknown" ? "Unknown" : "empty") : before, by: me.name, at: me.at, first: field.edited?.first ?? before };
  field.value = v.value; field.note = v.note ?? `was ${field.edited.was} · ${how ? `${how}, chosen by` : "edited by"} ${me.name}`;
  field.state = v.state === "not_given" ? "not_given" : v.state === "invalid" ? "invalid" : v.state === "unknown" ? "unknown" : v.state === "zero" ? "zero" : "edited";
  if (field.state === "not_given") field.note = "Cleared by a person"; if (field.state === "unknown") field.note = `Set to Unknown by ${me.name}. Not the same as 0.`;
  delete field.conflict;
  if (field.kind === "airport" && field.state === "edited") { const a = await airport(field.value).catch(() => undefined); if (a === null) { field.state = "invalid"; field.note = "Not an airport code Leon knows."; } else if (a) field.airport = { icao: a.icao, iata: a.iata, city: a.city, tz: a.tz }; }
  if (field.key === "registration" && field.state === "edited") { const a = await aircraftByRegistration(field.value).catch(() => undefined); if (a === null) { field.state = "invalid"; field.note = "Not an aircraft of this operator in Leon."; delete field.aircraft; } else if (a) field.aircraft = { nid: a.nid, type: a.type, ...(a.mtowKg != null ? { mtowKg: a.mtowKg } : {}) }; }
  if (["date", "std", "sta"].includes(field.key)) recomputeTimes(leg);
  return true;
}

// ── Review edits ───────────────────────────────────────────────────────────────────────────────────────
async function editRequest(id, user, body) {
  const r = (await rest(`intake_requests?select=*&id=eq.${id}`))?.[0]; if (!r) throw err(404, "No such request.");
  const op = String(body.op ?? "");
  // A request the agent could not read has no review; closing it is still a person's right (2026-10-25). Every other edit needs the reading.
  if (!r.review && op !== "close") throw err(409, "This request has no reading to edit. Re-extract it, or close it.");
  const ws = legStates((await rest(`intake_leon_writes?select=leg_index,state,created_at&request_id=eq.${id}&action=eq.create&order=created_at.asc`)) ?? []);
  if (Object.values(ws).some((w) => w.state === "sending")) throw err(409, "A send to Leon is running. Wait for Leon's answer.");
  const review = r.review ?? { legs: [] }; const me = who(user);
  const leg = body.leg != null ? review.legs.find((l) => l.index === Number(body.leg)) : null;
  if (body.leg != null && !leg) throw err(404, "No such leg.");
  if (leg && ws[leg.index]?.state === "in_leon" && op !== "service_view") throw err(409, `This leg is in Leon (${tripWord(await tripNumberOf(ws[leg.index].leon_flight_nid))}). Values are read-only here; change them in Leon.`);
  const edits = []; let auditDetail = { op, leg: body.leg ?? null };
  const field = leg ? leg.fields.find((f) => f.key === body.key) : null;
  switch (op) {
    case "field": {
      if (!field) throw err(404, "No such field.");
      const before = field.value;
      if (!(await applyFieldEdit(leg, field, body.value, me, edits))) return null;
      if (field.key === "registration" || field.key === "aircraftType") delete leg.aircraftConfirm;   // the aircraft check starts again
      auditDetail = { ...auditDetail, field: field.key, from: before, to: field.value };
      break;
    }
    // ── Flight Intake v2 (2026-12-13) ──
    case "use_source": {
      // 2.2 "Use this file instead": the attachment becomes the main source and the values it states replace the
      // review's, as a person's edits (each one marked and kept in the edit log). No model runs: these are the facts
      // the extraction already read from that file. `attachmentId: null` goes back to the email.
      if (review.legs.some((l) => l.inLeon)) throw err(409, "A leg is already in Leon, so the main source cannot be changed.");
      if (body.attachmentId == null) {
        const sw = review.v2src; if (!sw) return null;
        const back = [];
        for (const [legIndex, values] of Object.entries(sw.fieldValues ?? {})) {
          const l = review.legs.find((x) => x.index === Number(legIndex)); if (!l) continue;
          for (const [key, value] of Object.entries(values)) { const f = l.fields.find((x) => x.key === key); if (!f) continue; const was = f.value; if (await applyFieldEdit(l, f, value, me, edits, "back to the email")) { back.push({ leg: l.index + 1, key, label: f.label, from: was || null, to: f.value || null }); delete l.aircraftConfirm; } }
        }
        delete review.v2src; auditDetail = { ...auditDetail, source: "email", changed: back.length };
        break;
      }
      const att = (r.attachment_roles ?? []).find((a) => a.id === body.attachmentId); if (!att) throw err(404, "No such attachment.");
      const all = r.current_extraction_id ? ((await rest(`intake_extractions?select=atts:fields->attachments&id=eq.${r.current_extraction_id}`))?.[0]?.atts ?? []) : [];
      const facts = (Array.isArray(all) ? all : []).find((a) => a.name === att.name)?.facts ?? [];
      if (!facts.length) throw err(409, "That file states no flight values, so it cannot be the main source.");
      if (review.v2src) throw err(409, "Another file is the main source. Go back to the email first.");
      const plan = sourceSwitch(review, facts);
      const fieldValues = {}; const changed = [];
      for (const e of plan.edits) { const l = review.legs.find((x) => x.index === e.legIndex); const f = l?.fields.find((x) => x.key === e.key); if (!f) continue; const was = f.value;
        if (await applyFieldEdit(l, f, e.value, me, edits, "from the file")) { (fieldValues[e.legIndex] ??= {})[e.key] = was; changed.push({ leg: l.index + 1, key: e.key, label: f.label, from: was || null, to: f.value || null }); delete l.aircraftConfirm; } }
      review.v2src = { attachmentId: att.id, name: att.name, by: me.name, at: me.at, emailValues: plan.emailValues, fieldValues, changed };
      auditDetail = { ...auditDetail, source: "attachment", attachmentId: att.id, changed: changed.length };
      break;
    }
    case "aircraft_confirm": {
      // 2.4: the request's aircraft type (or MTOW) differs from Leon's for the registration. A person says which is
      // right; until then the send is refused (review.mjs blockersFor).
      if (!leg) throw err(404, "No such leg.");
      const what = body.field === "mtow" ? "mtow" : "type"; const choose = body.choose === "leon" ? "leon" : body.choose === "request" ? "request" : null;
      if (!choose) throw err(400, "Choose the request's value or Leon's.");
      const check = aircraftChecks(review)[leg.index]?.checks.find((c) => c.field === what);
      if (!check) throw err(409, "Nothing differs from Leon here.");
      leg.aircraftConfirm = { ...(leg.aircraftConfirm ?? {}), [what]: { choose, by: me.name, at: me.at, request: check.request, leon: check.leon } };
      edits.push({ path: `legs.${leg.index}.aircraft.${what}`, previous: { request: check.request, leon: check.leon }, value: { choose } });
      auditDetail = { ...auditDetail, field: what, choose };
      break;
    }
    case "flight_type": {
      // 2.4: the flight type is a person's to set. Leon has no field for it; it decides the empty-leg flag.
      if (!leg) throw err(404, "No such leg.");
      const value = FLIGHT_TYPES.find((x) => x === body.value); if (!value) throw err(400, "Not a flight type.");
      leg.extra = leg.extra ?? [];
      let x = leg.extra.find((e) => e.key === "flightType");
      if (!x) { x = { key: "flightType", label: "Flight type", value: "", said: null, source: "Added by you", state: "extra", note: null }; leg.extra.unshift(x); }
      const was = x.value; if (was === value) return null;
      x.edited = { was: was || "not given", by: me.name, at: me.at, first: x.edited?.first ?? was }; x.value = value;
      x.note = null;
      edits.push({ path: `legs.${leg.index}.flightType`, previous: { value: was }, value: { value } });
      auditDetail = { ...auditDetail, field: "flightType", from: was, to: value };
      break;
    }
    case "mtow": {
      // 2.4: the request's maximum take-off weight, typed or corrected by a person; empty = the request gives none
      if (!leg) throw err(404, "No such leg.");
      const value = String(body.value ?? "").trim().slice(0, 30); const kg = mtowKg(value);
      if (value && (!kg || kg < 300 || kg > 700000)) throw err(400, "Not a weight. Write it with its unit, for example 17962 kg or 39600 lb.");
      leg.extra = leg.extra ?? []; let x = leg.extra.find((e) => e.key === "mtow"); const was = x?.value ?? "";
      if (was === value) return null;
      if (!value) leg.extra = leg.extra.filter((e) => e.key !== "mtow");
      else { if (!x) { x = { key: "mtow", label: "MTOW", said: null, source: "Added by you", state: "extra", note: null }; leg.extra.push(x); } x.value = value; x.edited = { was: was || "not given", by: me.name, at: me.at, first: x.edited?.first ?? was }; }
      delete leg.aircraftConfirm; edits.push({ path: `legs.${leg.index}.mtow`, previous: { value: was }, value: { value } }); auditDetail = { ...auditDetail, field: "mtow", from: was, to: value };
      break;
    }
    case "email_checked": {
      // 2.10: the person says they have checked the original email without opening it here. Kept with their name.
      review.emailRead = { ...(review.emailRead ?? {}), [String(user.email).toLowerCase()]: { by: me.name, at: me.at, how: "said" } };
      break;
    }
    case "looks_right": {
      if (body.serviceId) { const s = leg?.services.find((x) => x.id === body.serviceId); if (!s) throw err(404, "No such service."); s.checked = { by: me.name, at: me.at }; s.lowConfidence = false; auditDetail.service = s.name; break; }
      if (!field || field.state !== "low_confidence") throw err(409, "That value is not marked low confidence.");
      field.state = "checked"; field.checked = { by: me.name, at: me.at }; field.note = `Checked by ${me.name}`; auditDetail.field = field.key; break;
    }
    case "conflict": {
      if (!field?.conflict) throw err(409, "That value has no conflict.");
      const pick = body.use === "attachment" ? field.conflict.attachment : field.conflict.body;
      const num = String(pick ?? "").match(/\d+|TBA|TBC/i)?.[0] ?? "";
      const v = validateValue(field.kind, field.kind === "count" ? num : pick);
      field.edited = { was: `${field.value || "—"} (conflict)`, by: me.name, at: me.at };
      field.state = v.state === "unknown" ? "unknown" : v.state === "invalid" ? "invalid" : "edited"; field.value = v.value; field.note = `Chose ${body.use === "attachment" ? field.conflict.attachmentName ?? "the attachment" : "the email body"}: ${JSON.stringify(pick)} · ${me.name}`;
      field.resolvedConflict = field.conflict; delete field.conflict;
      edits.push({ path: `legs.${leg.index}.${field.key}`, previous: { conflict: field.resolvedConflict }, value: { use: body.use, value: field.value } }); auditDetail.field = field.key; auditDetail.use = body.use; break;
    }
    case "ack_refusal": {
      if (!field || field.state !== "leon_refused") throw err(409, "Leon did not refuse that value.");
      field.edited = { was: `${field.value} (refused by Leon)`, by: me.name, at: me.at }; field.state = "edited";
      field.note = `Refusal acknowledged by ${me.name}; resending unchanged. Leon said: ${String(field.note ?? "").replace(/^Leon:\s*/, "")}`;
      edits.push({ path: `legs.${leg.index}.${field.key}`, previous: { state: "leon_refused" }, value: { ack: true } }); auditDetail.field = field.key; break;
    }
    case "tz": { if (!["utc", "local"].includes(body.choice)) throw err(400, "Choose utc or local."); applyTzChoice(leg, body.choice, me); edits.push({ path: `legs.${leg.index}.tz`, previous: null, value: { choice: body.choice } }); auditDetail.choice = body.choice; break; }
    case "service": {
      const s = leg?.services.find((x) => x.id === body.serviceId); if (!s) throw err(404, "No such service.");
      if (body.decision && ["provide", "to_confirm", "decline"].includes(body.decision) && body.decision !== s.decision) {
        // A person's choice is marked permanently, as a field edit is: who, when, what it was, and the agent's original.
        auditDetail.from = s.decision; s.agentDecision ??= s.decided?.first ?? s.decision;
        s.decided = { by: me.name, at: me.at, was: s.decision, first: s.decided?.first ?? s.decision };
        s.decision = body.decision; auditDetail.decision = body.decision;
      }
      if (typeof body.answer === "string") { s.answer = body.answer.slice(0, 300); auditDetail.answer = true; }
      if (typeof body.noteOnChecklist === "boolean") { s.noteOnChecklist = body.noteOnChecklist; auditDetail.noteOnChecklist = body.noteOnChecklist; }
      if (body.checklistNid !== undefined) { const defs = await checklistDefinitions(); const d = defs.find((x) => x.nid === Number(body.checklistNid)); if (body.checklistNid !== null && !d) throw err(400, "Not a Leon checklist item."); s.checklistNid = d?.nid ?? null; s.checklistLabel = d?.label ?? null; auditDetail.checklistNid = s.checklistNid; }
      if (typeof body.name === "string" && s.added) s.name = body.name.slice(0, 80);
      auditDetail.service = s.name; break;
    }
    case "service_add": { const n = leg.services.length; leg.services.push({ id: `a${leg.index}-${Date.now().toString(36)}`, no: "+", said: null, source: "Added by you", name: String(body.name ?? "New service").slice(0, 80), detail: null, conditional: false, condition: null, isNote: false, requested: "provide", decision: "provide", answer: "", checklistNid: body.checklistNid ?? null, checklistLabel: null, lowConfidence: false, added: { by: me.name, at: me.at } }); auditDetail.service = leg.services[n].name; break; }
    case "leg_add": {
      const idx = Math.max(-1, ...review.legs.map((l) => l.index)) + 1;
      const fields = CORE_FIELDS.map((c) => ({ key: c.key, label: c.label, kind: c.kind, value: "", said: null, source: "Added by you", state: "not_given", note: null, confidence: null, required: c.required, sent: ["flightNumber", "departure", "arrival", "date", "std", "sta", "registration", "paxTotal"].includes(c.key) }));
      review.legs.push({ index: idx, direction: "added", added: { by: me.name, at: me.at }, removed: false, fields, extra: [], services: [], tzChoice: null }); auditDetail.leg = idx; break;
    }
    case "leg_remove": case "leg_restore": {
      if (op === "leg_remove" && review.legs.filter((l) => !l.removed).length <= 1) throw err(409, "The last leg cannot be removed.");
      leg.removed = op === "leg_remove" ? { by: me.name, at: me.at } : false; break;
    }
    case "duplicate": {
      if (!r.duplicate) throw err(409, "No possible duplicate on this request.");
      if (body.action === "not_duplicate") { await rest(`intake_requests?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ duplicate_resolution: { action: "not_duplicate", by: me.name, email: user.email, at: me.at }, status: "needs_review", status_reason: "Awaiting review · marked not a duplicate", updated_at: me.at, updated_by: user.email, stages: (r.stages ?? []).map((s) => s.name === "Awaiting review" ? { ...s, state: "wait", note: `${me.name} said it is not a duplicate. Waiting for review.` } : s) }) }); }
      else if (body.action === "close") { await rest(`intake_requests?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ duplicate_resolution: { action: "close", by: me.name, email: user.email, at: me.at }, status: "closed", closed_reason: "update_by_hand", status_reason: `Closed · ${me.name} will update Leon by hand`, updated_at: me.at, updated_by: user.email }) }); }
      else throw err(400, "Unknown duplicate action.");
      await audit({ kind: "intake.duplicate_decision", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, action: body.action, leonIds: r.duplicate?.leonIds ?? [] } }).catch(() => {});
      return true;
    }
    case "close": {
      const reason = ["handled_manually", "cancelled", "skipped"].includes(body.reason) ? body.reason : "handled_manually";
      await rest(`intake_requests?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: "closed", closed_reason: reason, status_reason: `${reason === "cancelled" ? "Cancelled" : reason === "skipped" ? "Skipped" : "Handled manually"} · ${me.name}${body.note ? ` · ${String(body.note).slice(0, 120)}` : ""}`, updated_at: me.at, updated_by: user.email }) });
      await audit({ kind: "intake.closed", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, reason } }).catch(() => {});
      return true;
    }
    default: throw err(400, "Unknown edit.");
  }
  review.version = (review.version ?? 1) + 1;
  await rest(`intake_requests?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ review, updated_at: me.at, updated_by: user.email, ...(r.status === "needs_you" && /timezone unknown/.test(r.status_reason ?? "") && !review.legs.some((l) => l.fields.some((f) => f.state === "tz_unknown")) ? { status: "needs_review", status_reason: "Awaiting review" } : {}) }) });
  for (const e of edits) await rest("intake_field_edits", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([{ request_id: id, extraction_id: review.extractionId ?? r.current_extraction_id, field_path: e.path, previous: e.previous, value: e.value, edited_by: user.userId, edited_by_email: user.email }]) }).catch(() => {});
  await audit({ kind: `intake.${op === "field" ? "edit" : op}`, userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, ...auditDetail } }).catch(() => {});
  return true;
}

/**
 * A person's answer to a passport ask (leon-pax.mjs: same name and date of birth as a Leon contact, another passport):
 * "renewal" (the request's passport is added to that contact on the next send) or "different" (a new contact). The key
 * must be one the leg's last passenger write asked about; the decision is kept on the request and audited. Nothing is
 * sent to Leon here — the person then presses Send passengers to Leon, with its confirmation.
 */
async function decidePassport(id, user, body) {
  const decision = String(body.decision ?? "");
  if (!["renewal", "different"].includes(decision)) throw err(400, "Choose: a renewed passport, or a different person.");
  const key = String(body.key ?? "");
  const writes = (await rest(`intake_leon_people_writes?select=leg_index,detail,updated_at&request_id=eq.${id}&kind=eq.pax&order=updated_at.desc`).catch(() => [])) ?? [];
  const ask = writes.flatMap((w) => (w.detail?.asks ?? []).map((a) => ({ ...a, leg: w.leg_index }))).find((a) => a.key === key);
  if (!ask) throw err(404, "No such passenger question on this request.");
  const r = (await rest(`intake_requests?select=review,status&id=eq.${id}`))?.[0]; if (!r?.review) throw err(404, "No such request.");
  const me = who(user);
  const review = r.review; review.passportDecisions = { ...(review.passportDecisions ?? {}), [key]: { decision, by: me.name, at: me.at, row: ask.row, leg: ask.leg } };
  await rest(`intake_requests?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ review, updated_at: me.at, updated_by: user.email }) });
  await audit({ kind: "intake.passport_decided", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, leg: ask.leg, row: ask.row, decision, contactNid: ask.contactNid } }).catch(() => {});
}

async function peopleFor(id, reveal) {
  const r = (await rest(`intake_requests?select=current_extraction_id,review&id=eq.${id}`))?.[0]; if (!r) throw err(404, "No such request.");
  const ex = r.current_extraction_id ? (await rest(`intake_extractions?select=personal&id=eq.${r.current_extraction_id}`))?.[0] : null;
  const people = ex?.personal?.people ?? []; const nameOrder = ex?.personal?.nameOrder ?? null;
  const legs = (r.review?.legs ?? []).map((l) => ({ leg: l.index, crew: [], pax: [] }));
  for (const [idx, p] of people.entries()) {
    const targets = p.leg == null ? legs : legs.filter((l) => l.leg === p.leg);
    // The name as Leon will get it: surname and given names, split by the request's declared order (or by a person).
    const split = nameSplit(p, nameOrder);
    // Passengers' names are masked with their other personal data until a person reveals them (portal foundations
    // 1.4). Crew names stay readable: they are the operator's own staff, and ops work with them.
    const hide = (v) => (v && !reveal && p.list === "pax" ? MASK : v);
    const row = { idx, surname: hide(split.surname), given: hide(split.given), splitHow: split.how, splitBy: split.by ?? null, splitSaid: split.said ?? null, id: p.id ?? null, added: p.added ? { by: p.added.by, at: p.added.at } : null, role: p.role ?? p.type ?? null, salutation: p.salutation ?? null, sex: p.sex ?? null, name: hide(p.name), dob: p.dob ? (reveal ? p.dob : MASK) : null, nationality: p.nationality ?? null, passport: p.passport ? (reveal ? p.passport : MASK) : null, expiry: p.expiry ? (reveal ? p.expiry : MASK) : null, source: p.source ?? null, copied: p.leg == null && !p.added };
    for (const t of targets) t[p.list].push(row);
  }
  return { legs, purged: !ex?.personal && !!r.current_extraction_id, masked: !reveal, nameOrder: nameOrder ? { said: nameOrder.said, order: nameOrder.order } : null };
}

/**
 * A person adds or removes a crew member / passenger by hand. Stored with the extracted people (masked by every
 * endpoint, cleared by retention), marked with who added them; the audit row carries no values.
 */
async function editPeople(id, user, body) {
  const r = (await rest(`intake_requests?select=id,message_id,current_extraction_id,review,status&id=eq.${id}`))?.[0];
  if (!r?.current_extraction_id) throw err(409, "Nothing has been read from this request yet.");
  if (r.status === "closed") throw err(409, "This request is closed.");
  const ex = (await rest(`intake_extractions?select=id,personal&id=eq.${r.current_extraction_id}`))?.[0];
  const people = [...(ex?.personal?.people ?? [])];
  const me = who(user);
  const clip = (v, n) => { const t = String(v ?? "").trim().replace(/\s+/g, " "); return t ? t.slice(0, n) : null; };
  if (body.op === "add") {
    const leg = Number(body.leg); if (!(r.review?.legs ?? []).some((l) => l.index === leg)) throw err(404, "No such leg.");
    if (!["crew", "pax"].includes(body.list)) throw err(400, "Choose crew or passenger.");
    const p = body.person ?? {}; const name = clip(p.name, 120); if (!name) throw err(400, "A name, please.");
    people.push({ id: randomUUID(), leg, list: body.list, role: clip(p.role, 40), type: body.list === "pax" ? clip(p.role, 40) : null, salutation: clip(p.salutation, 12), sex: clip(p.sex, 12), name, dob: clip(p.dob, 24), nationality: clip(p.nationality, 40), passport: clip(p.passport, 24), expiry: clip(p.expiry, 24), source: `Added by ${me.name}`, added: { by: me.name, at: me.at } });
  } else if (body.op === "remove") {
    const i = people.findIndex((p) => p.id && p.id === body.personId);
    if (i < 0) throw err(404, "No such person.");
    if (!people[i].added) throw err(409, "Only people added by hand can be removed here. Edit the request instead, or re-read it.");
    people.splice(i, 1);
  } else if (body.op === "split") {
    // Surname / given names corrected by a person before anything is sent: kept on the person, marked with who and when.
    const i = Number(body.idx); if (!Number.isInteger(i) || !people[i]) throw err(404, "No such person.");
    const surname = clip(body.surname, 80), given = clip(body.given, 80);
    if (!surname || !given) throw err(400, "Leon needs both a surname and a given name.");
    people[i] = { ...people[i], split: { surname, given, by: me.name, at: me.at } };
  } else throw err(400, "Unknown people edit.");
  await rest(`intake_extractions?id=eq.${ex.id}`, { method: "PATCH", body: JSON.stringify({ personal: { ...(ex?.personal ?? {}), people } }) });
  if (body.op === "add") await rest(`intake_messages?id=eq.${r.message_id}`, { method: "PATCH", body: JSON.stringify({ has_personal_data: true }) }).catch(() => {});
  await audit({ kind: body.op === "add" ? "intake.person_added" : body.op === "split" ? "intake.person_name_split" : "intake.person_removed", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: id, leg: body.leg ?? null, list: body.list ?? null } }).catch(() => {});
}

// ── Mailbox ────────────────────────────────────────────────────────────────────────────────────────────
const VIEW = { needs: "status=in.(not_recognised,failed,waiting)", processed: "status=eq.processed", replies: "status=eq.reply", ignored: "status=eq.ignored", all: "" };
async function mailboxRows({ box = "received", view = "needs", q = "", days = 7, address = "" }) {
  const since = new Date(Date.now() - Math.max(1, Math.min(366, Number(days) || 7)) * 86400000).toISOString();
  const dir = box === "sent" ? "outbound" : "inbound";
  let filter = `direction=eq.${dir}&received_at=gte.${encodeURIComponent(since)}`;
  if (box === "sent") { if (view === "needs") filter += "&delivery_status=in.(delivery_delayed,bounced,complained,failed)"; }
  else if (VIEW[view]) filter += `&${VIEW[view]}`;
  if (address) filter += `&to_addrs=cs.{${encodeURIComponent(address)}}`;
  let rows = (await rest(`intake_messages?select=kind:understood->>kind,classified:understood->classification->>type,id,direction,received_at,from_addr,to_addrs,subject,status,status_reason,request_id,has_personal_data,delivery_status,sent_kind,ignored_by,ignored_reason,search_text&${filter}&order=received_at.desc&limit=500`)) ?? [];
  let personalQuery = false;
  if (q) {
    const needle = q.trim().toLowerCase();
    // A search that looks like personal data returns nothing, on purpose (§M4.4): it is not in the index.
    if ((/^(?=[a-z0-9]{6,12}$)(?=(?:[a-z]*\d){6})[a-z]{0,3}\d/i.test(needle) && !/^\d{1,2}(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2,4}$/i.test(needle)) || /^\d{1,2}[ .\/-](\d{1,2}|[a-z]{3})[ .\/-]\d{2,4}$/i.test(needle)) { personalQuery = true; rows = []; }
    else rows = rows.filter((r) => String(r.search_text ?? "").toLowerCase().includes(needle)).map((r) => ({ ...r, matched: matchReason(r, needle) }));
  }
  const reqIds = [...new Set(rows.map((r) => r.request_id).filter(Boolean))];
  const reqs = reqIds.length ? new Map(((await rest(`intake_requests?select=id,reference,status,status_reason,review,first_std,closed_reason,updated_at,sender_name,request_type,message_id,route,legs_count,registration&id=in.(${reqIds.join(",")})`)) ?? []).map((x) => [x.id, x])) : new Map();
  const attCounts = new Map();
  // every row's attachments, 200 ids a query (2026-11-07: rows past the first 200 showed 0)
  for (let i = 0; i < rows.length; i += 200) for (const a of await restAll(`intake_attachments?select=id,message_id&message_id=in.(${rows.slice(i, i + 200).map((r) => r.id).join(",")})&order=id.asc`)) attCounts.set(a.message_id, (attCounts.get(a.message_id) ?? 0) + 1);
  // A message that was not recognised keeps an internal request row (for "Process as handling request"), but
  // there is no request for ops to open: no reference, no link.
  const all = rows.map((r) => { const req0 = r.request_id ? reqs.get(r.request_id) : null; const req = req0 && req0.status !== "not_recognised" ? req0 : null; return { id: r.id, direction: r.direction, at: r.received_at, from: r.from_addr, to: r.to_addrs, subject: r.subject, status: r.status, label: r.direction === "inbound" && r.status === "ignored" && r.kind === "notforus" && !r.ignored_by ? "Not for us" : r.direction === "inbound" && r.status === "not_recognised" && r.classified ? "Needs a decision" : null, what: r.direction === "outbound" ? `${r.sent_kind ?? "Email"}` : r.status === "ignored" && r.ignored_by ? `Marked by ${r.ignored_by} · ${r.ignored_reason}` : r.status_reason ?? "", ref: req?.reference ?? null, requestId: r.request_id, requestState: req ? uiStatus(req).label : null, attachments: attCounts.get(r.id) ?? 0, delivery: r.delivery_status, matched: r.matched ?? null }; });
  return { rows: all, personalQuery };
}
function matchReason(r, needle) {
  const t = String(r.search_text ?? "").toLowerCase(); const i = t.indexOf(needle); if (i < 0) return null;
  if (String(r.subject ?? "").toLowerCase().includes(needle)) return "Matched in subject";
  if (String(r.from_addr ?? "").toLowerCase().includes(needle)) return "Matched in sender";
  if (/^[a-z0-9]{1,2}-?[a-z0-9]{2,5}$/i.test(needle)) return `Matched in body: registration or code ${needle.toUpperCase()}`;
  return `Matched in body: ${needle.toUpperCase()}`;
}

async function mailboxCounts(days = 7) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const rows = await restAll(`intake_messages?select=direction,status,delivery_status&received_at=gte.${encodeURIComponent(since)}&order=received_at.asc,id.asc`);   // every row (limit=5000 was 1000)
  const inb = rows.filter((r) => r.direction === "inbound"), out = rows.filter((r) => r.direction === "outbound");
  return { received: inb.length, sent: out.length, needs: inb.filter((r) => ["not_recognised", "failed", "waiting"].includes(r.status)).length, processed: inb.filter((r) => r.status === "processed").length, replies: inb.filter((r) => r.status === "reply").length, ignored: inb.filter((r) => r.status === "ignored").length, sentNeeds: out.filter((r) => ["delivery_delayed", "bounced", "complained", "failed"].includes(r.delivery_status)).length, waiting: inb.filter((r) => r.status === "waiting").length };
}

let resendDomains = { at: 0, value: null };
async function addressHealth() {
  const addrs = (await intakeSettings()).addresses;
  if (Date.now() - resendDomains.at > 60_000) {
    try { const r = await fetch(`${String(process.env.RESEND_API_BASE || "https://api.resend.com").replace(/\/+$/, "")}/domains`, { headers: { authorization: `Bearer ${String(process.env.RESEND_API_KEY || "")}` }, signal: AbortSignal.timeout(8000) }); resendDomains = { at: Date.now(), value: r.ok ? (await r.json()).data ?? [] : { error: `HTTP ${r.status}` } }; }
    catch (e) { resendDomains = { at: Date.now(), value: { error: e.message } }; }
  }
  const secret = Boolean(process.env.RESEND_WEBHOOK_SECRET);
  const out = [];
  for (const a of addrs) {
    const dom = a.split("@")[1]; const d = Array.isArray(resendDomains.value) ? resendDomains.value.find((x) => x.name === dom) : null;
    const last = (await rest(`intake_messages?select=received_at&direction=eq.inbound&to_addrs=cs.{${encodeURIComponent(a)}}&order=received_at.desc&limit=1`).catch(() => []))?.[0]?.received_at ?? null;
    const receiving = d?.capabilities?.receiving === "enabled";
    // "ok" is the set-up (receiving on, webhook secret set); "proven" is mail that actually arrived in the last 7 days
    out.push({ address: a, ok: receiving && secret, proven: Boolean(last && Date.now() - Date.parse(last) < 7 * 86400_000), lastAt: last, why: !d ? (resendDomains.value?.error ? `Resend did not answer (${resendDomains.value.error})` : `${dom} is not a Resend domain`) : !receiving ? `Receiving is ${d.capabilities?.receiving ?? "off"} for ${dom} in Resend` : !secret ? "No webhook secret on the server" : null });
  }
  // Resend, by what it did (2026-11-03: green meant the domain list loaded, and "delayed" was always 0): the last real
  // send and its delivery status, and the delayed / failed sends of the last 24 hours.
  const day = encodeURIComponent(new Date(Date.now() - 86400_000).toISOString());
  const lastSend = (await rest("intake_messages?direction=eq.outbound&select=received_at,delivery_status&order=received_at.desc&limit=1").catch(() => null))?.[0] ?? null;
  const recent = await restAll(`intake_messages?direction=eq.outbound&received_at=gte.${day}&select=delivery_status&order=received_at.asc,id.asc`).catch(() => null);
  return { addresses: out, resend: { ok: Array.isArray(resendDomains.value), apiAnswers: Array.isArray(resendDomains.value), lastSendAt: lastSend?.received_at ?? null, lastSendStatus: lastSend?.delivery_status ?? null,
    delayed: recent ? recent.filter((r) => r.delivery_status === "delivery_delayed").length : null, failed24h: recent ? recent.filter((r) => /^(failed|bounced|suppressed|complained)$/.test(String(r.delivery_status))).length : null } };
}

async function readerPayload(id, user) {
  if (!UUID.test(id)) throw err(404, "No such message.");
  const m = (await rest(`intake_messages?select=*&id=eq.${id}`))?.[0]; if (!m) throw err(404, "No such message.");
  const req0 = m.request_id ? (await rest(`intake_requests?select=id,reference,status,status_reason,first_std,closed_reason,current_extraction_id,request_type,message_id&id=eq.${m.request_id}`))?.[0] : null;
  const req = req0 && req0.status !== "not_recognised" ? req0 : null; // nothing to open for a message that was not recognised
  const days = await retentionDays();
  const deleteAt = deleteAtFor(m.received_at, req0 ? (await rest(`intake_requests?select=review&id=eq.${req0.id}`).catch(() => []))?.[0]?.review : null, days);
  const base = { id: m.id, direction: m.direction, subject: m.subject, from: m.from_addr, to: m.to_addrs, cc: m.cc_addrs, at: m.received_at, status: m.status, statusReason: m.status_reason, understood: m.understood, history: m.history ?? [], request: req ? { id: req.id, reference: req.reference, state: uiStatus(req).label } : null, hasPersonal: m.has_personal_data, purged: !!m.purged_at, retention: m.purged_at ? `Removed by retention on ${fmtDate(m.purged_at)}` : `Kept ${days} days after arrival or the last flight · ${m.has_personal_data ? "personal data and attachments " : ""}deleted ${fmtDate(deleteAt.toISOString())}`, ignored: m.ignored_by ? { by: m.ignored_by, reason: m.ignored_reason, note: m.ignored_note } : null, auth: m.auth ?? null, rfcMessageId: m.rfc_message_id };
  // Thread: this request's inbound message + every email we sent for it.
  let thread = [];
  if (req) {
    const rows = (await rest(`intake_messages?select=id,direction,subject,received_at,from_addr,to_addrs,delivery_status,sent_kind&or=(request_id.eq.${req.id},id.eq.${req.message_id})&order=received_at.asc`)) ?? [];
    thread = rows.map((x) => ({ id: x.id, kind: x.direction === "inbound" ? "in" : "out", title: x.direction === "inbound" ? x.subject : `${x.sent_kind ?? "Email"} · ${x.subject}`, sub: x.direction === "inbound" ? x.from_addr : `to ${(x.to_addrs ?? []).join(", ")} · ${x.delivery_status ?? ""}`, at: x.received_at, current: x.id === m.id }));
  }
  if (m.direction === "outbound") return { ...base, sent: { kind: m.sent_kind, resendId: m.provider === "resend" ? m.provider_message_id : null, delivery: m.delivery_status, events: m.delivery_events ?? [], detail: m.delivery_detail?.error ?? null }, thread, attachments: [] };
  const atts = (await rest(`intake_attachments?select=id,bytes,sniffed_type,declared_type,declared_name,purged_at&message_id=eq.${m.id}`)) ?? [];
  const roles = req ? (await rest(`intake_requests?select=attachment_roles&id=eq.${req.id}`))?.[0]?.attachment_roles ?? [] : [];
  const tokens = paxTokens(await peopleForMessage(m));
  return { ...base, thread, attachments: atts.map((a) => { const r = roles.find((x) => x.id === a.id); return { id: a.id, name: maskFileName(a.declared_name, tokens) ?? "(no name)", type: a.sniffed_type, declared: a.declared_type, bytes: a.bytes, purged: !!a.purged_at, role: r?.role ?? null, why: r?.why ?? null, personal: r?.personal ?? false, url: `/agent/api/intake/attachments/${a.id}` }; }) };
}

async function peopleForMessage(m) {
  if (!m.request_id) return [];
  const r = (await rest(`intake_requests?select=current_extraction_id&id=eq.${m.request_id}`))?.[0];
  if (!r?.current_extraction_id) return [];
  return (await rest(`intake_extractions?select=personal&id=eq.${r.current_extraction_id}`))?.[0]?.personal?.people ?? [];
}
/** Body for the reader, masked. Masked values are \u0000M{n}\u0000 markers; `values` (server-side only) are the real ones. */
async function renderBody(id, { mode = "html", images = false }) {
  const m = (await rest(`intake_messages?select=*&id=eq.${id}`))?.[0]; if (!m) throw err(404, "No such message.");
  if (m.direction === "outbound") return { out: { mode: "html", html: sanitizeEmailHtml(m.sent_html ?? "", {}).html, text: m.delivery_detail?.text ?? "", masks: 0, remoteImages: [], links: [] }, values: [] };
  if (m.purged_at) return { out: { purged: true, purgedAt: m.purged_at }, values: [] };
  let parsed;
  try { ({ parsed } = await loadParsed(m)); }
  catch (e) { return { out: { mode: "text", text: "", masks: 0, unavailable: m.fetch_status === "failed" ? `The message was never fetched from Resend (${m.fetch_error ?? "unknown error"}). Only the envelope is stored.` : `The stored message could not be read (${e.code === "ENOENT" ? "the file is missing" : e.message}).` }, values: [] }; }
  const people = await peopleForMessage(m);
  const values = [];
  const maskText = (t) => { const r = maskForReader(t, people, (i) => `\u0000M${values.length + i}\u0000`); values.push(...r.values); return r.text; };
  if (mode === "text" || !parsed.html) return { out: { mode: "text", text: maskText(parsed.text ?? ""), masks: values.length, hasHtml: !!parsed.html }, values };
  const cids = new Set((parsed.attachments ?? []).filter((a) => a.cid).map((a) => a.cid));
  const s = sanitizeEmailHtml(parsed.html, { showRemote: images, cidUrl: (cid) => (cids.has(cid) ? `/agent/api/mailbox/messages/${id}/cid/${encodeURIComponent(cid)}` : null), proxyUrl: (u) => `/agent/api/mailbox/messages/${id}/image?u=${encodeURIComponent(u)}` });
  // Masking runs on text between tags only; a value never spans a tag in the sanitiser's output.
  const html = s.html.replace(/>([^<]+)</g, (all, t) => `>${maskText(t)}<`);
  return { out: { mode: "html", html, masks: values.length, remoteImages: s.remoteImages, links: s.links, hasText: !!parsed.text }, values };
}

// ── Route table ────────────────────────────────────────────────────────────────────────────────────────
export async function handleIntakeRoutes({ req, res, url, pathname, user, sendJson, readJsonBody }) {
  // Attachments are personal data (agent/lib/personal-data-gate.mjs): without the reveal permission a payload carries no
  // link to them, and says why, instead of an Open button that leads to a refusal.
  const canOpenPersonal = await can(user.agentRole, "intake.people.reveal").catch(() => false);
  const lock = (list) => (Array.isArray(list) && !canOpenPersonal ? list.map((a) => ({ ...a, url: null, locked: "Opening attachments needs the permission to see passengers' personal data." })) : list);
  const send = (payload, status = 200) => {
    if (payload && !canOpenPersonal) {
      if (Array.isArray(payload.attachments)) payload = { ...payload, attachments: lock(payload.attachments) };
      if (payload.message && Array.isArray(payload.message.attachments)) payload = { ...payload, message: { ...payload.message, attachments: lock(payload.message.attachments) } };
    }
    sendJson(res, payload, status); return true;
  };
  const fail = (e) => send({ ok: false, message: e.message, blockers: e.blockers }, e.status ?? 500);
  const P = pathname;
  try {
    // ---- Flight intake ----
    if (P === "/api/intake/overview" && req.method === "GET") return send({ ok: true, health: await health(), queue: queueDepth() });
    if (P === "/api/intake/requests" && req.method === "GET") return send({ ok: true, ...(await requestRows({ tab: url.searchParams.get("tab") ?? "all", q: url.searchParams.get("q") ?? "", type: url.searchParams.get("type") ?? "" })) });
    let m;
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/lookup$/.exec(P)) && req.method === "POST") {
      const out = await lookupNow(m[1], { email: user.email, name: who(user).name });
      return send({ ok: true, lookup: out, ...(await requestDetail(m[1])) });
    }
    // E1 answered from the intake page: the person's name is the answer's author.
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/(approve|decline)$/.exec(P)) && req.method === "POST") {
      const out = await recordAnswer(m[1], { value: m[2] === "approve" ? "yes" : "no", by: who(user).name, how: "intake page" });
      if (out.state === "invalid") throw err(404, "Not a scheduled-flight request.");
      return send({ ok: true, answer: out, ...(await requestDetail(m[1])) });
    }
    // "Cancel in Leon?" answered from the intake page (the provider cancelled a loaded flight): the person's name is the answer's author.
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/cancel-(approve|decline)$/.exec(P)) && req.method === "POST") {
      const out = await recordCancelAnswer(m[1], { value: m[2] === "approve" ? "yes" : "no", by: who(user).name, how: "intake page" });
      if (out.state === "invalid") throw err(404, "This request has no cancellation to answer.");
      if (out.state === "already") throw err(409, `Already answered: ${out.answered?.by ?? "someone"} said ${out.answered?.value ?? "?"}.`);
      return send({ ok: true, answer: out, ...(await requestDetail(m[1])) });
    }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})$/.exec(P)) && req.method === "GET") return send({ ok: true, ...(await requestDetail(m[1])) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/email$/.exec(P)) && req.method === "GET") {
      // The one email this request came from, for whoever may review the request (intake.requests.email, checked by
      // the route table): masked exactly as the mailbox shows it to a reader, and logged. Not the mailbox — no other
      // message, no thread; the mailbox's own gate is untouched.
      const r = (await rest(`intake_requests?select=id,message_id&id=eq.${m[1]}`))?.[0]; if (!r) throw err(404, "No such request.");
      // ?mode=html (Flight Intake v2, the original-email window): the HTML body sanitised (no script, no form, links
      // inert), inline images from the message itself, remote images only through our proxy; the image addresses are
      // this request's own routes below, so a reviewer needs no mailbox access.
      const html = url.searchParams.get("mode") === "html";
      let { out } = r.message_id ? await renderBody(r.message_id, { mode: html ? "html" : "text", images: html }) : { out: { mode: "text", text: "", masks: 0, unavailable: "This request was entered by hand. There is no email behind it." } };
      if (html && out.mode === "html") out = { ...out, html: String(out.html).split(`/agent/api/mailbox/messages/${r.message_id}/`).join(`/agent/api/intake/requests/${m[1]}/email/`) };
      // Opening it is kept on the request, with the person's name (2.9): the page asks before a send when nobody has.
      if (html) { const row = (await rest(`intake_requests?select=review&id=eq.${m[1]}`))?.[0]; if (row?.review) { const me = who(user); const review = { ...row.review, emailRead: { ...(row.review.emailRead ?? {}), [String(user.email).toLowerCase()]: { by: me.name, at: me.at, how: "opened" } } }; await rest(`intake_requests?id=eq.${m[1]}`, { method: "PATCH", body: JSON.stringify({ review }) }).catch(() => {}); } }
      await audit({ kind: "intake.email_read", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { requestId: m[1], messageId: r.message_id, masks: out.masks ?? 0, purged: Boolean(out.purged) } }).catch(() => {});
      return send({ ok: true, body: out });
    }
    // The original email's images, for whoever may read that email: an inline image of the message, or a remote one
    // fetched by us (never by the browser), and only an address that is in that message.
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/email\/(cid\/.+|image)$/.exec(P)) && req.method === "GET") {
      const r = (await rest(`intake_requests?select=id,message_id&id=eq.${m[1]}`))?.[0]; if (!r?.message_id) throw err(404, "No such image.");
      const msg = (await rest(`intake_messages?select=*&id=eq.${r.message_id}`))?.[0]; if (!msg || msg.purged_at) throw err(404, "No such image.");
      const { parsed } = await loadParsed(msg);
      if (m[2] !== "image") {
        const cid = decodeURIComponent(m[2].slice(4)); const a = (parsed.attachments ?? []).find((x) => x.cid === cid && /^image\/(png|jpeg|gif|webp)$/.test(x.contentType));
        if (!a) throw err(404, "No such image."); res.writeHead(200, { "content-type": a.contentType, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" }); res.end(a.content); return true;
      }
      const u = url.searchParams.get("u") ?? "";
      if (!/^https?:\/\//i.test(u) || (!String(parsed.html ?? "").includes(u.replace(/&/g, "&amp;")) && !String(parsed.html ?? "").includes(u))) throw err(404, "Not an image in this message.");
      let got;
      try { got = await safeFetch(u, { timeoutMs: 8000, maxBytes: 5_000_000 }); }
      catch (e) { await audit({ kind: "intake.email_image_refused", userId: user.userId, userEmail: user.email, success: false, confirmationStatus: "not_required", detail: { requestId: m[1], reason: e.reason ?? "network" } }).catch(() => {}); throw err(404, "This image could not be loaded."); }
      if (got.status !== 200 || !/^image\/(png|jpeg|gif|webp)/.test(got.contentType)) throw err(404, "Not an image.");
      res.writeHead(200, { "content-type": got.contentType, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" }); res.end(got.body); return true;
    }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/edit$/.exec(P)) && req.method === "POST") { await editRequest(m[1], user, await readJsonBody(req)); return send({ ok: true, ...(await requestDetail(m[1])) }); }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/people$/.exec(P)) && req.method === "GET") return send({ ok: true, ...(await peopleFor(m[1], false)), canReveal: await can(user.agentRole, "intake.people.reveal") });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/people\/edit$/.exec(P)) && req.method === "POST") { await editPeople(m[1], user, await readJsonBody(req)); return send({ ok: true, ...(await peopleFor(m[1], false)), canReveal: await can(user.agentRole, "intake.people.reveal") }); }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/people\/passport-decision$/.exec(P)) && req.method === "POST") { await decidePassport(m[1], user, await readJsonBody(req)); return send({ ok: true, ...(await requestDetail(m[1])) }); }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/people\/reveal$/.exec(P)) && req.method === "POST") {
      // the same door as the scan, the list and the .eml (agent/lib/personal-data-gate.mjs)
      const gate = await personalDataGate(user, { what: "text", detail: { requestId: m[1], seconds: 30 } });
      if (!gate.ok) return send({ ok: false, message: gate.message, permission: gate.permission }, gate.status);
      const out = await peopleFor(m[1], true);
      await gate.record();
      return send({ ok: true, ...out, revealedBy: user.name || user.email, at: new Date().toISOString() });
    }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/reprocess$/.exec(P)) && req.method === "POST") {
      const body = await readJsonBody(req); const r = (await rest(`intake_requests?select=message_id&id=eq.${m[1]}`))?.[0]; if (!r) throw err(404, "No such request.");
      const out = await processMessage(r.message_id, { actor: { email: user.email, name: user.name || user.email }, requestAttachmentId: body.attachmentId ?? null });
      if (out?.refused) throw err(409, out.refused);
      await audit({ kind: "intake.reprocessed", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: !out?.failed, error: out?.failed ?? null, confirmationStatus: "not_required", detail: { requestId: m[1], attachmentId: body.attachmentId ?? null } }).catch(() => {});
      return send({ ok: true, ...(await requestDetail(m[1])) });
    }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/prepare$/.exec(P)) && req.method === "POST") {
      const out = await prepareSend(m[1], user);
      if (!out.ok) await audit({ kind: "intake.send_refused", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: false, error: out.blockers.join(" | ").slice(0, 400), confirmationStatus: "not_required", detail: { requestId: m[1] } }).catch(() => {});
      return send(out.ok ? { ok: true, ...out } : { ok: false, blockers: out.blockers, warnings: out.warnings, message: "Can't confirm yet." }, out.ok ? 200 : 409);
    }
    if ((m = /^\/api\/intake\/send\/([0-9a-f-]{36})\/(confirm|cancel)$/.exec(P)) && req.method === "POST") {
      if (m[2] === "cancel") { const c = cancelConfirmation(m[1], user); await audit({ kind: "intake.send_cancelled", userId: user.userId, userEmail: user.email, success: true, confirmationStatus: "rejected", detail: { token: m[1], requestId: c?.input?.requestId ?? null } }).catch(() => {}); return send({ ok: true }); }
      const accepted = await confirmSend(m[1], user);
      return send({ ok: true, ...accepted }, 202);
    }
    // A leg already in Leon: its passengers sent (again) to Leon's passenger database, confirmed by a person.
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/legs\/(\d+)\/people\/prepare$/.exec(P)) && req.method === "POST") return send(await preparePeopleSend(m[1], Number(m[2]), user));
    if ((m = /^\/api\/intake\/people\/([0-9a-f-]{36})\/confirm$/.exec(P)) && req.method === "POST") { const out = await confirmPeopleSend(m[1], user); return send({ ok: true, ...out, ...(out.outcome ? {} : {}) }); }
    if ((m = /^\/api\/intake\/send\/([0-9a-f-]{36})$/.exec(P)) && req.method === "GET") { const st = sendStatus(m[1], user); if (!st) throw err(404, "No such send."); return send({ ok: true, ...st }); }
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/legs\/(\d+)\/(check|not_in_leon)$/.exec(P)) && req.method === "POST") { const out = await resolveUnknown(m[1], Number(m[2]), user, m[3]); return send({ ok: true, outcome: out, ...(await requestDetail(m[1])) }); }
    if ((m = /^\/api\/intake\/attachments\/([0-9a-f-]{36})$/.exec(P)) && req.method === "GET") {
      const a = (await rest(`intake_attachments?select=id,message_id,storage_key,sniffed_type,declared_name,purged_at,bytes&id=eq.${m[1]}`))?.[0];
      if (!a) throw err(404, "No such attachment.");
      if (a.purged_at) throw err(410, "Removed by retention.");
      // A request's attachment is personal data: a passport scan carries the number, the birth date, the photo; a
      // passenger list has a person on every line. Same door as the text reveal: permission, one bucket, one row.
      const reqRow = (await rest(`intake_requests?select=id&message_id=eq.${a.message_id}&limit=1`))?.[0];
      const gate = await personalDataGate(user, { what: "attachment", detail: { requestId: reqRow?.id ?? null, messageId: a.message_id, attachmentId: a.id, download: url.searchParams.has("download") } });
      if (!gate.ok) return send({ ok: false, message: gate.message, permission: gate.permission }, gate.status);
      const buf = await readKey(a.storage_key);
      await gate.record({ bytes: a.bytes });
      const inlineOk = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/plain)$/.test(a.sniffed_type) && !url.searchParams.has("download");
      const safeName = String(a.declared_name ?? "attachment").replace(/[^\w.\- ]+/g, "_").slice(0, 120);
      res.writeHead(200, { "content-type": inlineOk ? a.sniffed_type : "application/octet-stream", "content-length": buf.length, "content-disposition": `${inlineOk ? "inline" : "attachment"}; filename="${safeName}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; plugin-types application/pdf" });
      res.end(buf); return true;
    }
    // Intake settings (Agent settings page): admins and developers only, read and write.
    // ---- Flight Intake v2: the Leon side (docs/intake-v2-api.md; v2/leon/service.mjs). Reads work always; every new
    // write to Leon needs the flag INTAKE_V2_LEON_WRITES (off by default) and answers 409 { flag: false } without it.
    if (P === "/api/intake/v2/state" && req.method === "GET") return send({ ok: true, ...v2.stateView() });
    if (P === "/api/intake/v2/catalogue" && req.method === "GET") { const c = await serviceCatalogue({ refresh: url.searchParams.get("refresh") === "1" }); return send({ ok: true, operator: c.operator, readAt: c.readAt, stale: !!c.stale, services: c.services, permitTypes: ["landing", "overflight"] }); }
    if (P === "/api/intake/v2/countries" && req.method === "GET") return send({ ok: true, ...(await v2.countriesView(url.searchParams.get("q"))) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/services$/.exec(P)) && req.method === "GET") return send({ ok: true, ...(await v2.servicesView(m[1])) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/services$/.exec(P)) && req.method === "PUT") return send({ ok: true, ...(await v2.putServices(m[1], await readJsonBody(req), user)) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/people$/.exec(P)) && req.method === "GET") return send({ ok: true, ...(await v2.peopleView(m[1])) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/people$/.exec(P)) && req.method === "PUT") return send({ ok: true, ...(await v2.putPeople(m[1], await readJsonBody(req), user)) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/leon-matches$/.exec(P)) && req.method === "GET") return send({ ok: true, ...(await v2.leonMatchesView(m[1])) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/result$/.exec(P)) && req.method === "GET") return send({ ok: true, ...(await v2.resultView(m[1])) });
    if ((m = /^\/api\/intake\/requests\/([0-9a-f-]{36})\/v2\/update\/prepare$/.exec(P)) && req.method === "POST") {
      // an aircraft type or MTOW that differs from Leon stops an update as it stops a create (2.4)
      const open = aircraftBlockers((await rest(`intake_requests?select=review&id=eq.${m[1]}`))?.[0]?.review); if (open.length) return send({ ok: false, error: open.join(" "), blockers: open }, 409);
      try { return send({ ok: true, ...(await v2.prepareUpdate(m[1], await readJsonBody(req), user)) }); } catch (e) { if (e.flag === false) return send({ ok: false, flag: false, error: e.message }, 409); throw e; }
    }
    if ((m = /^\/api\/intake\/v2\/update\/([0-9a-f-]{36})\/confirm$/.exec(P)) && req.method === "POST") {
      try { return send({ ok: true, ...(await v2.confirmUpdate(m[1], user)) }); } catch (e) { if (e.flag === false) return send({ ok: false, flag: false, error: e.message }, 409); throw e; }
    }
    if ((m = /^\/api\/intake\/v2\/update\/([0-9a-f-]{36})$/.exec(P)) && req.method === "GET") { const st = v2.progressOf(m[1], user); if (!st) throw err(404, "No such confirmation."); return send({ ok: true, ...st }); }
    if (P === "/api/intake/settings" && (req.method === "GET" || req.method === "PUT")) {
      // Reading them: admins and developers, or anyone the grid lets change them (intake.settings, Admin → Permissions).
      if (!isPrivileged(user) && !(await can(user.agentRole, "intake.settings"))) throw err(403, "Intake settings are for admins.");
      if (req.method === "PUT") {
        const body = await readJsonBody(req); const before = await intakeSettings({ fresh: true });
        const after = await setIntakeSettings(body, user);
        await audit({ kind: "settings.changed", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { intake: Object.fromEntries(Object.keys(body).filter((k) => k in after).map((k) => [k, { from: before[k], to: after[k] }])) } }).catch(() => {});
      }
      const s = await intakeSettings({ fresh: true });
      const silence = await intakeSilence().catch((e) => ({ state: "unreadable", error: String(e?.message ?? e).slice(0, 120) }));
      return send({ ok: true, settings: s, health: await addressHealth().catch(() => null), silence: { ...silence, thresholdHours: SILENCE_WORKING_HOURS } });
    }
    if (P === "/api/intake/checklist-definitions" && req.method === "GET") return send({ ok: true, definitions: (await checklistDefinitions()).map((d) => ({ nid: d.nid, label: d.label, section: d.section })) });

    // ---- Agent mailbox (restricted) ----
    if (P.startsWith("/api/mailbox/")) {
      if (P === "/api/mailbox/access" && req.method === "GET") { const readers = await mailboxReaders(); return send({ ok: true, allowed: await mailboxAllowed(user), readersCount: readers.length }); }
      if (!(await mailboxAllowed(user))) { await audit({ kind: "mailbox.denied", userId: user.userId, userEmail: user.email, success: false, confirmationStatus: "not_required", detail: { path: P } }).catch(() => {}); throw err(403, "You don't have access to the agent mailbox."); }
      if (P === "/api/mailbox/overview" && req.method === "GET") return send({ ok: true, counts: await mailboxCounts(Number(url.searchParams.get("days") || 7)), health: await addressHealth(), queue: queueDepth(), notifyTo: await notifyTo(), mailMode: String(process.env.INTAKE_MAIL_MODE || "send") });
      if (P === "/api/mailbox/messages" && req.method === "GET") return send({ ok: true, ...(await mailboxRows({ box: url.searchParams.get("box") ?? "received", view: url.searchParams.get("view") ?? "needs", q: url.searchParams.get("q") ?? "", days: url.searchParams.get("days") ?? 7, address: url.searchParams.get("address") ?? "" })) });
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})$/.exec(P)) && req.method === "GET") { const out = await readerPayload(m[1], user); await audit({ kind: "mailbox.opened", userId: user.userId, userEmail: user.email, success: true, confirmationStatus: "not_required", detail: { messageId: m[1] } }).catch(() => {}); return send({ ok: true, message: out }); }
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})\/body$/.exec(P)) && req.method === "GET") {
        const images = url.searchParams.get("images") === "1";
        if (images) await audit({ kind: "mailbox.images_shown", userId: user.userId, userEmail: user.email, success: true, confirmationStatus: "not_required", detail: { messageId: m[1] } }).catch(() => {});
        return send({ ok: true, body: (await renderBody(m[1], { mode: url.searchParams.get("mode") ?? "html", images })).out });
      }
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})\/reveal$/.exec(P)) && req.method === "POST") {
        // its own permission (intake.mailbox.reveal, for mailbox readers) but the same bucket and the same kind of row
        const gate = await personalDataGate(user, { what: "mailbox", permission: "intake.mailbox.reveal", detail: { messageId: m[1], seconds: 60 } });
        if (!gate.ok) return send({ ok: false, message: gate.message, permission: gate.permission }, gate.status);
        const { values } = await renderBody(m[1], { mode: url.searchParams.get("mode") ?? "html", images: url.searchParams.get("images") === "1" });
        await gate.record();
        return send({ ok: true, values, revealedBy: user.name || user.email });
      }
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})\/raw$/.exec(P)) && req.method === "GET") {
        const msg = (await rest(`intake_messages?select=*&id=eq.${m[1]}`))?.[0]; if (!msg) throw err(404, "No such message.");
        if (msg.direction === "outbound") return send({ ok: true, headers: [["From", msg.from_addr], ["To", (msg.to_addrs ?? []).join(", ")], ["Subject", msg.subject], ["Date", msg.received_at]], raw: msg.sent_html ?? "", auth: null });
        if (msg.purged_at || !msg.raw_key) return send({ ok: true, headers: [["From", msg.from_addr ?? ""], ["To", (msg.to_addrs ?? []).join(", ")], ["Subject", msg.subject ?? ""], ["Date", msg.received_at]], raw: "", auth: msg.auth ?? null, unavailable: msg.purged_at ? `Removed by retention on ${fmtDate(msg.purged_at)}.` : `The raw message was never stored (${msg.fetch_error ?? "fetch failed"}). Only the envelope above is kept.` });
        const raw = await readKey(msg.raw_key);
        if (url.searchParams.has("download")) {
          // the original email carries every attachment unmasked: the same door as the scan and the text
          const reqRow = (await rest(`intake_requests?select=id&message_id=eq.${m[1]}&limit=1`))?.[0];
          const gate = await personalDataGate(user, { what: "mail", detail: { requestId: reqRow?.id ?? null, messageId: m[1] } });
          if (!gate.ok) return send({ ok: false, message: gate.message, permission: gate.permission }, gate.status);
          await gate.record();
          res.writeHead(200, { "content-type": "message/rfc822", "content-disposition": `attachment; filename="message-${m[1].slice(0, 8)}.eml"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" }); res.end(raw); return true; }
        const { parsed } = await loadParsed(msg); const people = await peopleForMessage(msg);
        const headers = []; for (const line of parsed.headerLines ?? []) { const i = line.line.indexOf(":"); headers.push([line.line.slice(0, i), maskForReader(line.line.slice(i + 1).trim().replace(/\r?\n\s+/g, " "), people, () => MASK).text]); }
        const text = raw.toString("latin1").replace(/(\r?\n\r?\n)((?:[A-Za-z0-9+\/=]{60,}\r?\n){3})(?:[A-Za-z0-9+\/=]{20,}\r?\n)+/g, (a, sep, keep) => `${sep}${keep}…\n`);
        return send({ ok: true, headers, raw: maskForReader(text.slice(0, 200000), people, () => MASK).text, auth: msg.auth ?? null });
      }
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})\/cid\/(.+)$/.exec(P)) && req.method === "GET") {
        const msg = (await rest(`intake_messages?select=*&id=eq.${m[1]}`))?.[0]; if (!msg || msg.purged_at) throw err(404, "No such image.");
        const { parsed } = await loadParsed(msg); const cid = decodeURIComponent(m[2]); const a = (parsed.attachments ?? []).find((x) => x.cid === cid && /^image\//.test(x.contentType));
        if (!a) throw err(404, "No such image."); res.writeHead(200, { "content-type": a.contentType, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" }); res.end(a.content); return true;
      }
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})\/image$/.exec(P)) && req.method === "GET") {
        // Remote images are fetched by us, never by the browser, and only URLs that are in that message.
        const u = url.searchParams.get("u") ?? ""; const msg = (await rest(`intake_messages?select=*&id=eq.${m[1]}`))?.[0]; if (!msg || msg.purged_at) throw err(404, "No such image.");
        const { parsed } = await loadParsed(msg); if (!/^https?:\/\//i.test(u) || !String(parsed.html ?? "").includes(u.replace(/&/g, "&amp;")) && !String(parsed.html ?? "").includes(u)) throw err(404, "Not an image in this message.");
        // agent/lib/net/safe-fetch.mjs: public addresses only (checked after DNS, connection pinned), no redirects, a
        // timeout, a size cap. A sender pointing an image at 127.0.0.1 or the cloud metadata address gets nothing.
        let r;
        try { r = await safeFetch(u, { timeoutMs: 8000, maxBytes: 5_000_000 }); }
        catch (e) { await audit({ kind: "mailbox.image_refused", userId: user.userId, userEmail: user.email, success: false, confirmationStatus: "not_required", detail: { messageId: m[1], reason: e.reason ?? "network" } }).catch(() => {}); throw err(404, "This image could not be loaded."); }
        const ct = r.contentType;
        if (r.status !== 200 || !/^image\/(png|jpeg|gif|webp)/.test(ct)) throw err(404, "Not an image.");
        res.writeHead(200, { "content-type": ct, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" }); res.end(r.body); return true;
      }
      if ((m = /^\/api\/mailbox\/messages\/([0-9a-f-]{36})\/(ignore|unignore|reprocess|forward|process-handling|process-notification)$/.exec(P)) && req.method === "POST") {
        const body = await readJsonBody(req); const id = m[1]; const msg = (await rest(`intake_messages?select=*&id=eq.${id}`))?.[0]; if (!msg) throw err(404, "No such message.");
        const me = who(user); const hist = [...(msg.history ?? []), { at: me.at, status: msg.status, reason: msg.status_reason, by: me.name, action: m[2] }];
        if (m[2] === "ignore") {
          const reasons = ["Not for us", "Spam", "Newsletter", "Duplicate", "Handled elsewhere", "Other"]; if (!reasons.includes(body.reason)) throw err(400, "Choose a reason."); if (body.reason === "Other" && !String(body.note ?? "").trim()) throw err(400, "Say why, for Other.");
          await rest(`intake_messages?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: "ignored", ignored_by: me.name, ignored_reason: body.reason, ignored_note: String(body.note ?? "").slice(0, 300) || null, history: hist }) });
        } else if (m[2] === "unignore" || m[2] === "reprocess") {
          await rest(`intake_messages?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: "waiting", status_reason: "In the queue", ignored_by: null, ignored_reason: null, ignored_note: null, history: hist }) });
          enqueue(id, { actor: { email: user.email, name: me.name }, forceHandling: false });
        } else if (m[2] === "process-handling") {
          // §4.15: the request-creating action is confirmed with a server-verified, expiring token.
          if (!body.token) { const c = issueConfirmation({ user, toolName: "intake.process_as_handling", input: { messageId: id }, level: "write", summary: "Create a handling request from this email", targetId: id, targetLabel: msg.subject }); return send({ ok: true, confirmation: c }); }
          const b = beginConfirmation({ token: body.token, user, toolName: "intake.process_as_handling", input: { messageId: id } }); if (b.error) throw err(409, b.error === "expired" ? "This confirmation expired. Nothing was created." : "This confirmation does not match."); if (b.replay) return send({ ok: true, result: b.entry.result });
          await rest(`intake_messages?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: "waiting", status_reason: "In the queue · process as handling request", history: hist }) });
          const out = await processMessage(id, { actor: { email: user.email, name: me.name }, forceHandling: true }).catch((e) => ({ failed: e.message }));
          settleConfirmation(b.entry, out);
          if (out?.failed) failConfirmation(b.entry);
          await audit({ kind: "mailbox.process_as_handling", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: !out?.failed, error: out?.failed ?? null, confirmationStatus: "confirmed", detail: { messageId: id, requestId: out?.requestId ?? null } }).catch(() => {});
          return send({ ok: !out?.failed, result: out, message: out?.failed ?? null });
        } else if (m[2] === "process-notification") {
          // A person says: this is a provider's flight notification. Creates a type 1 request (no Leon write),
          // confirmed with the same server-verified token as "Process as handling request".
          const reference = String(body.reference ?? "").trim();
          if (!body.token) { const c = issueConfirmation({ user, toolName: "intake.process_as_notification", input: { messageId: id, reference }, level: "write", summary: "Treat this email as a provider's flight notification", targetId: id, targetLabel: msg.subject }); return send({ ok: true, confirmation: { token: c.token, expiresAt: c.expiresAt } }); }
          const b = beginConfirmation({ token: body.token, user, toolName: "intake.process_as_notification", input: { messageId: id, reference } }); if (b.error) throw err(409, b.error === "expired" ? "This confirmation expired. Nothing was created." : "This confirmation does not match."); if (b.replay) return send({ ok: true, result: b.entry.result });
          await rest(`intake_messages?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: "waiting", status_reason: "In the queue · process as flight notification", history: hist }) });
          const out = await processMessage(id, { actor: { email: user.email, name: me.name }, forceType: "scheduled", reference }).catch((e) => ({ failed: e.message }));
          if (out?.failed) await rest(`intake_messages?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: msg.status, status_reason: msg.status_reason }) });
          settleConfirmation(b.entry, out);
          if (out?.failed) failConfirmation(b.entry);
          await audit({ kind: "mailbox.process_as_notification", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: !out?.failed, error: out?.failed ?? null, confirmationStatus: "confirmed", detail: { messageId: id, requestId: out?.requestId ?? null } }).catch(() => {});
          return send({ ok: !out?.failed, result: out, message: out?.failed ?? null });
        } else if (m[2] === "forward") {
          const to = String(body.to ?? "").trim(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw err(400, "A valid address, please.");
          if (msg.purged_at || !msg.raw_key) throw err(410, "The message was removed by retention.");
          // forwarding sends the original email, every attachment in it, out of the platform: the same door as the
          // download (agent/lib/personal-data-gate.mjs) — the reveal permission, the shared bucket, a reveal row
          const reqRow = (await rest(`intake_requests?select=id&message_id=eq.${id}&limit=1`))?.[0];
          const gate = await personalDataGate(user, { what: "mail-forward", detail: { requestId: reqRow?.id ?? null, messageId: id } });
          if (!gate.ok) return send({ ok: false, message: gate.message, permission: gate.permission }, gate.status);
          const raw = await readKey(msg.raw_key);
          await gate.record();
          const note = String(body.note ?? "").slice(0, 1000);
          const html = `<p style="font-family:sans-serif;font-size:14px">${note ? note.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]) + "<br><br>" : ""}Forwarded by ${me.name} from the Clearway agent mailbox. The original message is attached as received.</p>`;
          const mode = String(process.env.INTAKE_MAIL_MODE || "").trim() === "capture" ? "capture" : "send";
          let r2 = { ok: true, id: null }; if (mode === "send") r2 = await deliver({ to: [to], from: agentFrom(), subject: `Fwd: ${msg.subject ?? ""}`, html, attachments: [{ filename: "original-message.eml", content: raw }] });
          await rest("intake_messages", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([{ provider: mode === "capture" ? "capture" : "resend", provider_message_id: r2.id ?? `${mode}-fwd-${Date.now()}`, direction: "outbound", received_at: me.at, from_addr: agentFrom(), to_addrs: [to], subject: `Fwd: ${msg.subject ?? ""}`, status: "sent", status_reason: `Forward · ${note ? `"${note.slice(0, 80)}"` : "no note"}`, sent_kind: "Forward", sent_html: html, delivery_status: r2.ok ? (mode === "capture" ? "captured" : "sent") : "failed", delivery_detail: r2.ok ? null : { error: r2.error }, request_id: msg.request_id, fetch_status: "stored", search_text: `Fwd: ${msg.subject ?? ""} ${to}` }]) });
          await rest(`intake_messages?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ history: [...hist.slice(0, -1), { at: me.at, action: "forward", by: me.name, to }] }) });
          await audit({ kind: "mailbox.forwarded", userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: r2.ok, error: r2.ok ? null : r2.error, confirmationStatus: "not_required", detail: { messageId: id, to, personal: !!msg.has_personal_data } }).catch(() => {});
          if (!r2.ok) throw err(502, `Resend refused the forward: ${r2.error}`);
        }
        await audit({ kind: `mailbox.${m[2]}`, userId: user.userId, userEmail: user.email, actorId: user.userId, actorEmail: user.email, success: true, confirmationStatus: "not_required", detail: { messageId: id, reason: body.reason ?? null } }).catch(() => {});
        return send({ ok: true, message: await readerPayload(id, user) });
      }
    }
  } catch (e) {
    if (!e.status) process.stderr.write(`[intake] ${req.method} ${P} failed: ${e?.stack || e}\n`);
    return fail(e);
  }
  return false;
}
void TOOL; void getConfirmation;
