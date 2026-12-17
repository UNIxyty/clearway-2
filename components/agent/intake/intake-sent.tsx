"use client";

// What was sent to Leon, and the checklist (§I11), plus the emails the agent sent for this request (§I12).
// A leg's Leon state is shown as Leon reported it; a leg Leon never answered for gets the red strip and the
// two ways to settle it. Resend only ever goes through the confirm bar.

import Link from "next/link";
import { useState } from "react";
import { TONE, mono } from "../ui/tokens";
import { Icon, dayTimeZ, hmsZ } from "../ui/primitives";
import { Tag } from "./controls";
import { intakeApi, type Leg, type PassportAsk, type PeopleWrite, type RequestDetail, type Write } from "./api";
import { CARD, EYEBROW, LeonPill, fmtDur, legRoute, plural, writeKey } from "./intake-shared";
import { SmallButton } from "./intake-fields";
import { cw } from "@/lib/portal-tokens";

export function latestWrites(detail: RequestDetail): Write[] {
  const by = new Map<number, Write>();
  for (const w of detail.sent.writes) { const p = by.get(w.leg); if (!p || Date.parse(w.updatedAt ?? w.at) >= Date.parse(p.updatedAt ?? p.at)) by.set(w.leg, w); }
  return [...by.values()].sort((a, b) => a.leg - b.leg);
}

export function SentSection({ detail, rawOpen, setRawOpen, resolveLeg, reload = async () => {} }: { detail: RequestDetail; rawOpen: boolean; setRawOpen: (v: boolean) => void; resolveLeg: (leg: number, action: "check" | "not_in_leon") => Promise<string | null>; reload?: () => Promise<void> }) {
  const writes = latestWrites(detail);
  const legs = detail.review?.legs ?? [];
  const legOf = (i: number) => legs.find((l) => l.index === i);
  const dup = !!detail.request.duplicate && !detail.request.duplicate?.error && detail.request.duplicateResolution?.action !== "not_duplicate";
  if (!writes.length) {
    return (
      <section aria-label="What was sent to Leon" style={{ ...CARD, padding: "16px 18px", display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>What was sent to Leon</span>
        <span style={{ fontSize: 12.5, color: cw.textMuted }}>{dup ? "Nothing has been sent to Leon. The agent stopped before building the request." : "Nothing has been sent to Leon."}</span>
      </section>
    );
  }
  const created = writes.filter((w) => w.state === "in_leon").length, refused = writes.filter((w) => w.state === "not_in_leon").length, unknown = writes.filter((w) => w.state === "unknown" || w.state === "sending").length;
  const outcome = [created ? `${created} created` : null, refused ? `${refused} refused` : null, unknown ? `${unknown} not answered` : null].filter(Boolean).join(", ");
  const summary = `One request with ${plural(writes.length, "leg")} · sent ${hmsZ(detail.sent.firstAt ?? writes[0].at)}${detail.sent.lastMs != null ? ` · Leon answered in ${fmtDur(detail.sent.lastMs)}` : ""}: ${outcome}`;
  const checklist = writes.filter((w) => w.state === "in_leon" && w.checklist).flatMap((w) => (w.checklist ?? []).map((c) => ({ ...c, leg: w.leg })));
  const filled = checklist.filter((c) => c.filled).length, notFilled = checklist.length - filled;
  const nPut = checklist.length;
  const http = [...new Set(writes.map((w) => w.httpStatus).filter((x) => x != null))].join("/");
  const rawSum = `Leon GraphQL createTrip / flightCreate${http ? ` · HTTP ${http}` : ""}${detail.sent.lastMs != null ? ` · ${fmtDur(detail.sent.lastMs)}` : ""}${nPut ? ` · then ${nPut} checklist writes` : ""}`;
  const reqJson = JSON.stringify(writes.map((w) => ({ leg: w.leg + 1, ...(w.payload ?? {}) })), null, 2);
  const resJson = JSON.stringify(writes.map((w) => ({ leg: w.leg + 1, state: w.state, httpStatus: w.httpStatus, tripNumber: w.tripNumber ?? null, flightNid: w.flightNid, tripNid: w.tripNid, error: w.error, ms: w.ms, at: w.at })), null, 2);

  return (
    <section aria-label="What was sent to Leon" style={{ ...CARD, padding: "16px 18px", display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>What was sent to Leon</span>
        <span style={{ fontSize: 12.5, color: cw.textMuted }}>{summary}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", border: `1px solid ${cw.border}`, borderRadius: 10, overflow: "hidden" }}>
        {writes.map((w, i) => {
          const l = legOf(w.leg); const k = writeKey(w.state);
          return (
            <div key={w.leg} style={{ borderTop: i ? `1px solid ${cw.divider}` : "none" }}>
              <div style={{ display: "grid", gridTemplateColumns: "64px 180px 190px 1fr", gap: 12, padding: "9px 14px", alignItems: "center" }}>
                <span style={mono({ fontSize: 12, fontWeight: 700 })}>LEG {w.leg + 1}</span>
                <span style={mono({ fontSize: 13, fontWeight: 600 })}>{l ? legRoute(l) : "—"}</span>
                <span style={{ justifySelf: "start" }}><LeonPill k={k} /></span>
                <span style={{ fontSize: 13, color: cw.textBody }}>
                  {w.state === "in_leon" ? <>Created{w.tripNumber ? <> in <span style={mono({ fontWeight: 600 })} data-leon-trip="">trip {w.tripNumber}</span></> : <span style={{ color: cw.textMuted }}> (trip number not read)</span>}{w.by ? <span style={{ color: cw.textMuted }}> · by {w.by}</span> : null}</>
                    : w.state === "not_in_leon" ? <>Refused by Leon. Not created.{w.error ? <span style={{ color: cw.dangerText }}> {w.error}</span> : null}{w.resolvedBy ? <span style={{ color: cw.textMuted }}> · confirmed not in Leon by {w.resolvedBy}</span> : null}</>
                    : w.state === "sending" ? "Waiting for Leon." : w.state === "unknown" ? "Leon did not answer." : "Not sent."}
                </span>
              </div>
              {w.state === "in_leon" && <PeopleLines leg={w.leg} detail={detail} reload={reload} />}
              {w.state === "unknown" && l && <UnknownStrip leg={l} resolveLeg={resolveLeg} />}
            </div>
          );
        })}
      </div>

      {writes.some((w) => w.state === "in_leon" && typeof w.payload?.opsNotes === "string") && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
            <span style={EYEBROW}>The request in Leon · OPS notes of each flight</span>
            <span style={{ fontSize: 12.5, color: cw.textMuted }}>Word for word, marked NOT ACTIONED. No checklist status was set: every item is at Leon&apos;s default (?).{(detail.sent.people ?? []).some((p) => p.kind === "crew" && p.state === "in_leon") ? " The crew and passenger blocks below went to Leon in these notes with the flight; their names are not kept here." : ""}</span>
          </div>
          {writes.filter((w) => w.state === "in_leon" && typeof w.payload?.opsNotes === "string").map((w) => (
            <pre key={w.leg} style={{ margin: 0, ...mono({ fontSize: 12 }), lineHeight: 1.5, color: cw.textBody, background: cw.bgPage, border: `1px solid ${cw.border}`, borderRadius: 10, padding: "10px 14px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>LEG {w.leg + 1}{"\n"}{String(w.payload!.opsNotes)}</pre>
          ))}
        </div>
      )}

      {checklist.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "baseline" }}>
            <span style={EYEBROW}>Leon checklist (older requests)</span>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: notFilled ? cw.dangerText : cw.successText }}>{filled} of {checklist.length} items filled{notFilled ? ` · ${notFilled} not filled` : ""}</span>
          </div>
          <div role="table" aria-label="Leon checklist" style={{ border: `1px solid ${cw.border}`, borderRadius: 10, overflow: "hidden" }}>
            {checklist.map((c, i) => (
              <div role="row" key={`${c.leg}-${c.defNid}-${i}`} style={{ display: "grid", gridTemplateColumns: "64px 160px 110px 130px 1fr", gap: 12, padding: "7px 14px", borderTop: i ? `1px solid ${cw.divider}` : "none", alignItems: "center", background: c.filled ? cw.bgSurface : TONE.red.bg }}>
                <span role="cell" style={mono({ fontSize: 12, fontWeight: 700 })}>LEG {c.leg + 1}</span>
                <span role="cell" style={{ fontSize: 13, fontWeight: 600 }}>{c.label}</span>
                <span role="cell" style={{ fontSize: 12, color: cw.textMuted }}>{c.decision === "provide" ? "Provide" : c.decision === "to_confirm" ? "To confirm" : "Note"}</span>
                <span role="cell" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: c.filled ? cw.successText : cw.dangerText }}><Icon name={c.filled ? "circle-check" : "circle-x"} size={12} color={c.filled ? cw.successText : cw.dangerText} />{c.filled ? "Filled" : "NOT filled"}</span>
                <span role="cell" style={{ fontSize: 12.5, color: c.filled ? cw.textBody : cw.dangerText }}>{c.filled ? c.note ?? "" : c.reason ?? "Leon did not accept it."}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ border: `1px solid ${cw.border}`, borderRadius: 10, overflow: "hidden" }}>
        <button type="button" className="ag-focus" aria-expanded={rawOpen} onClick={() => setRawOpen(!rawOpen)}
          style={{ width: "100%", fontFamily: "inherit", display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", cursor: "pointer", background: cw.bgPage, border: "none", textAlign: "left" }}>
          <Icon name={rawOpen ? "chevron-down" : "chevron-right"} size={14} color={cw.textMuted} />
          <span style={{ fontSize: 13, fontWeight: 600, color: cw.text }}>Raw request and response</span>
          <span style={{ ...mono({ fontSize: 12 }), color: cw.textMuted, flex: 1 }}>{rawSum}</span>
          <span style={{ fontSize: 12, color: cw.textMuted }}>{rawOpen ? "Hide" : "Show"} <span style={{ ...mono({ fontSize: 11 }), border: `1px solid ${cw.borderControl}`, borderRadius: 5, padding: "0 5px" }}>r</span></span>
        </button>
        {rawOpen && (
          <div className="cw-expand" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", borderTop: `1px solid ${cw.border}` }}>
            <RawPane heading={`Request · sent ${hmsZ(detail.sent.firstAt ?? writes[0].at)}`} text={reqJson} border />
            <RawPane heading={`Leon response · ${hmsZ(writes[writes.length - 1].updatedAt ?? writes[writes.length - 1].at)}`} text={resJson} />
          </div>
        )}
      </div>
    </section>
  );
}

/** What Leon took of a created leg's passengers and crew. Counts only; a failure is red with Leon's words. */
function PeopleLines({ leg, detail, reload }: { leg: number; detail: RequestDetail; reload: () => Promise<void> }) {
  const latest = new Map<string, PeopleWrite>();
  for (const p of detail.sent.people ?? []) if (p.leg === leg) { const q = latest.get(p.kind); if (!q || Date.parse(p.updatedAt ?? p.at) >= Date.parse(q.updatedAt ?? q.at)) latest.set(p.kind, p); }
  const counts = detail.people?.legs?.[String(leg)] ?? { crew: 0, pax: 0 }, all = detail.people?.legs?.all ?? { crew: 0, pax: 0 };
  const inRequest = { pax: counts.pax + all.pax, crew: counts.crew + all.crew };
  const lines: { key: string; tone: "ok" | "bad" | "warn" | "muted"; text: string }[] = [];
  for (const kind of ["pax", "crew"] as const) {
    const p = latest.get(kind); const n = p?.people ?? 0;
    const noun = kind === "pax" ? (n === 1 ? "passenger" : "passengers") : "crew";
    if (!p) { if (inRequest[kind]) lines.push({ key: kind, tone: "warn", text: `${kind === "pax" ? "Passengers" : "Crew"}: NOT in Leon. No ${kind === "pax" ? "passenger" : "crew"} write is recorded for this leg (${inRequest[kind]} in the request).` }); continue; }
    const d = p.detail;
    if (p.state === "in_leon" && kind === "pax") {
      lines.push({ key: kind, tone: "ok", text: `${n} ${noun} in the flight's passenger database in Leon (PAX → DATABASE)${d ? `: ${d.created} new contact${d.created === 1 ? "" : "s"}, ${d.reused} existing contact${d.reused === 1 ? "" : "s"} reused${d.renewed ? ` (${d.renewed} with a renewed passport added)` : ""}` : ""}. The request's own list is in the OPS notes.` });
      for (const x of d?.differs ?? []) lines.push({ key: `d${x.row}`, tone: "warn", text: `Passenger ${x.row}: the existing contact in Leon differs from the request in ${x.fields.join(", ")}. It was reused and not changed — a person decides which is right.` });
      for (const x of d?.notes ?? []) lines.push({ key: `n${x.row}`, tone: "warn", text: `Passenger ${x.row}: ${x.notes.join("; ")}.` });
      continue;
    }
    if (p.state === "in_leon") lines.push({ key: kind, tone: kind === "pax" ? "ok" : "warn", text: kind === "pax" ? `${n} ${noun} in the flight's passenger database in Leon.` : `${n ? `${n} crew` : "The crew count"} written into the flight's OPS notes with the flight, as the operator's crew. NOT assigned in Leon: Leon assigns crew only from its own crew records.` });
    else if (p.state === "not_in_leon") lines.push({ key: kind, tone: "bad", text: `${kind === "pax" ? "Passengers NOT in Leon's passenger database" : "Crew NOT in Leon"}. ${p.error ?? "Leon refused it."}${kind === "pax" && d ? ` (${d.created} contact${d.created === 1 ? "" : "s"} created and ${d.reused} reused are kept: a resend does not create them again.)` : ""}` });
    else lines.push({ key: kind, tone: "bad", text: `${kind === "pax" ? "Passengers" : "Crew"}: ${p.state === "sending" ? "waiting for Leon." : `${p.error ?? "Leon did not answer."} Check the flight in Leon.`}` });
  }
  if (!lines.length) return null;
  const color = { ok: cw.successText, bad: cw.dangerText, warn: TONE.amber.fg, muted: cw.textMuted };
  const paxState = latest.get("pax")?.state;
  const asks = paxState === "not_in_leon" ? latest.get("pax")?.detail?.asks ?? [] : [];
  const undecided = asks.filter((a) => !detail.review?.passportDecisions?.[a.key]).length;
  const canSend = inRequest.pax > 0 && paxState !== "in_leon" && paxState !== "sending" && !undecided;
  return (
    <div style={{ margin: "0 14px 10px 90px", display: "flex", flexDirection: "column", gap: 4 }}>
      {asks.map((a) => <PassportAskCard key={a.key} ask={a} detail={detail} reload={reload} />)}
      {canSend && <SendPassengers detail={detail} leg={leg} people={inRequest.pax} unknown={paxState === "unknown"} reload={reload} />}
      {lines.map((x) => (
        <span key={x.key} role={x.tone === "bad" ? "alert" : undefined} style={{ display: "flex", gap: 6, alignItems: "baseline", fontSize: 12.5, lineHeight: 1.45, color: color[x.tone], fontWeight: x.tone === "bad" ? 600 : 400 }}>
          <Icon name={x.tone === "ok" ? "circle-check" : x.tone === "bad" ? "circle-x" : "circle-alert"} size={12} color={color[x.tone]} />{x.text}
        </span>
      ))}
    </div>
  );
}

/**
 * A passenger whose name and date of birth match a contact in Leon that holds ANOTHER passport (2026-10-25). A manifest
 * goes to border authorities, and a name and birthday cannot tell a renewed passport from two people, so the agent stopped
 * and a person decides here. Both passports are shown by country and expiry; the numbers stay where they are (the
 * request's in the passenger's document above, Leon's in the contact's record in Leon).
 */
function PassportAskCard({ ask, detail, reload }: { ask: PassportAsk; detail: RequestDetail; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<"renewal" | "different" | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const decided = detail.review?.passportDecisions?.[ask.key] ?? null;
  const passport = (p: { country: string | null; expires: string | null }) => `${p.country ? `${p.country} passport` : "passport, country not given"}${p.expires ? `, expires ${dayTimeZ(p.expires).replace(/ \d\d:\d\dZ$/, "")}` : ", no expiry given"}`;
  const decide = async (decision: "renewal" | "different") => { setBusy(decision); setMsg(null); try { await intakeApi.passportDecision(detail.request.id, { key: ask.key, decision }); await reload(); } catch (e) { setMsg(e instanceof Error ? e.message : "Not saved."); } setBusy(null); };
  return (
    <div data-passport-ask={ask.row} style={{ background: TONE.amber.bg, border: `1.5px solid ${TONE.amber.bd}`, borderRadius: 10, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8, marginBottom: 4 }}>
      <span role="alert" style={{ fontSize: 13, lineHeight: 1.5, color: TONE.amber.fg, fontWeight: 600 }}>Passenger {ask.row}: Leon has a contact with this name and date of birth, but another passport. Which is it?</span>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8, fontSize: 12.5, lineHeight: 1.45, color: cw.textBody }}>
        <span><strong>In Leon:</strong> {passport(ask.leon)}{ask.leon.passports > 1 ? ` (${ask.leon.passports} passports on the contact)` : ""}.</span>
        <span><strong>In the request:</strong> {passport(ask.request)}.</span>
      </div>
      <span style={{ fontSize: 12, color: cw.textMuted }}>The numbers differ. The request&apos;s number is in the passenger&apos;s document above (Show personal data); Leon&apos;s is in the contact&apos;s record in Leon.</span>
      {decided ? (
        <span style={{ fontSize: 12.5, color: cw.textBody }}>
          <Icon name="circle-check" size={12} color={cw.successText} /> Decided by {decided.by}, {dayTimeZ(decided.at)}: {decided.decision === "renewal" ? "the same person with a renewed passport — the request's passport is added to the contact in Leon when you send." : "a different person — a new contact is created when you send."}
        </span>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <SmallButton icon="refresh-cw" busy={busy === "renewal"} busyLabel="Saving…" disabled={busy !== null} onClick={() => void decide("renewal")}>Same person · renewed passport</SmallButton>
          <SmallButton icon="user-plus" busy={busy === "different"} busyLabel="Saving…" disabled={busy !== null} onClick={() => void decide("different")}>Different person</SmallButton>
        </div>
      )}
      {msg && <span role="alert" style={{ fontSize: 12.5, color: cw.dangerText }}>{msg}</span>}
    </div>
  );
}

/** A person sends a leg's passengers (again) to Leon's passenger database: the same confirmation as every Leon write. */
function SendPassengers({ detail, leg, people, unknown, reload }: { detail: RequestDetail; leg: number; people: number; unknown: boolean; reload: () => Promise<void> }) {
  const [phase, setPhase] = useState<"idle" | "preparing" | "ready" | "sending">("idle");
  const [token, setToken] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const prepare = async () => { setPhase("preparing"); setMsg(null); try { const p = await intakeApi.peoplePrepare(detail.request.id, leg); setToken(p.confirmation.token); setPhase("ready"); } catch (e) { setMsg(e instanceof Error ? e.message : "Not prepared."); setPhase("idle"); } };
  const confirm = async () => { if (!token) return; setPhase("sending"); setMsg(null); try { await intakeApi.peopleConfirm(token); await reload(); setPhase("idle"); } catch (e) { setMsg(e instanceof Error ? e.message : "Not sent."); setPhase("idle"); } };
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 4 }}>
      {phase === "ready" ? (
        <>
          <span style={{ fontSize: 12.5, color: cw.textBody }}>Send {people} passengers to leg {leg + 1}&apos;s passenger database in Leon? Contacts already created are reused, not created again; the flight&apos;s passenger list is replaced by these {people}.{unknown ? " The last write's result is unknown: this sends the list again." : ""}</span>
          <SmallButton busy={false} onClick={() => void confirm()}>Confirm and send</SmallButton>
          <SmallButton onClick={() => { setPhase("idle"); setToken(null); }}>Cancel</SmallButton>
        </>
      ) : (
        <SmallButton icon="send" busy={phase !== "idle"} busyLabel={phase === "sending" ? "Sending to Leon…" : "Preparing…"} onClick={() => void prepare()}>Send passengers to Leon</SmallButton>
      )}
      {msg && <span role="alert" style={{ fontSize: 12.5, color: cw.dangerText }}>{msg}</span>}
    </div>
  );
}

function RawPane({ heading, text, border }: { heading: string; text: string; border?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ padding: "12px 14px", borderRight: border ? `1px solid ${cw.border}` : "none", display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span style={{ ...EYEBROW, flex: 1 }}>{heading}</span>
        <button type="button" className="ag-focus" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }} style={{ fontFamily: "inherit", fontSize: 12, fontWeight: 600, color: cw.textLink, background: "none", border: "none", cursor: "pointer", padding: 0 }}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre style={{ margin: 0, background: cw.bgSunken, borderRadius: 8, padding: 12, ...mono({ fontSize: 12 }), lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 360, overflowY: "auto" }}>{text}</pre>
    </div>
  );
}

function UnknownStrip({ leg, resolveLeg }: { leg: Leg; resolveLeg: (leg: number, action: "check" | "not_in_leon") => Promise<string | null> }) {
  const [busy, setBusy] = useState<"check" | "not_in_leon" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (a: "check" | "not_in_leon") => { setBusy(a); setMsg(null); const m = await resolveLeg(leg.index, a); setMsg(m); setBusy(null); };
  const n = leg.index + 1;
  return (
    <div style={{ margin: "0 14px 10px", background: TONE.red.bg, border: `1.5px solid ${cw.danger}`, borderRadius: 10, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
      <span role="alert" style={{ fontSize: 13, lineHeight: 1.5, color: cw.dangerText, fontWeight: 600 }}>Leon did not answer. The agent could not confirm whether leg {n} exists in Leon. Check Leon before resending.</span>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <SmallButton icon="search" busyLabel="Checking Leon…" busy={busy === "check"} disabled={busy !== null} onClick={() => void run("check")}>Check Leon for this leg</SmallButton>
        <SmallButton tone="danger" busy={busy === "not_in_leon"} disabled={busy !== null} onClick={() => void run("not_in_leon")}>I checked: it is not in Leon</SmallButton>
      </div>
      {msg && <span style={{ fontSize: 12.5, color: cw.textBody }}>{msg}</span>}
    </div>
  );
}

export function EmailsSection({ detail }: { detail: RequestDetail }) {
  if (!detail.emails.length) return null;
  return (
    <section aria-label="Emails the agent sent" style={{ ...CARD, padding: "16px 18px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>Emails the agent sent for this request</span>
        <span style={{ fontSize: 12.5, color: cw.textMuted }}>No personal data in any of them: counts only.</span>
      </div>
      <div style={{ border: `1px solid ${cw.border}`, borderRadius: 10, overflow: "hidden" }}>
        {detail.emails.map((e, i) => (
          <Link key={e.id} href={`/agent/mailbox?m=${encodeURIComponent(e.id)}`} className="ag-focus cw-row" style={{ display: "grid", gridTemplateColumns: "150px minmax(0,1fr) 150px 120px", gap: 12, padding: "9px 14px", borderTop: i ? `1px solid ${cw.divider}` : "none", alignItems: "center", textDecoration: "none", color: cw.text }}>
            <span><Tag tone={{ fg: cw.neutralText, bg: cw.neutralTint }}>{e.kind}</Tag></span>
            <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.subject}</span>
            <span style={{ ...mono({ fontSize: 12 }), color: cw.textBody }}>{dayTimeZ(e.at, { alwaysDate: true })}</span>
            <span style={{ fontSize: 12, color: e.delivery === "bounced" || e.delivery === "failed" ? cw.dangerText : cw.textMuted }}>{e.delivery ?? "—"}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

