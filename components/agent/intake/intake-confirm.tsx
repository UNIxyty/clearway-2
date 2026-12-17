"use client";

// Confirmation dialog (§I10, base §4.15). Shows exactly what will be written, runs as the signed-in person,
// and never shows a leg as created until Leon answered with a flight ID. Confirming only hands the send to the
// server: the dialog closes at once and the request row shows a spinner until Leon has answered (the page polls).

import { useId, useRef, useState } from "react";
import { TONE, mono } from "../ui/tokens";
import { Button, Icon } from "../ui/primitives";
import { Dialog, PulseDot, useCountdown } from "./controls";
import { intakeApi, type Prepared, type RequestDetail, type SendResult } from "./api";
import { LeonPill, errText, fieldOf, hm, plural, writeKey } from "./intake-shared";
import { Btn } from "./v2-ui";
import { cw } from "@/lib/portal-tokens";

type Phase = { k: "review" } | { k: "sending" } | { k: "done"; result: SendResult } | { k: "error"; message: string } | { k: "cancelling" };

export function ConfirmDialog({ prepared, detail, runsAs, onFinished }: { prepared: Prepared; detail: RequestDetail; runsAs: string; onFinished: (sent: boolean) => void }) {
  const titleId = useId();
  const [phase, setPhase] = useState<Phase>({ k: "review" });
  const fired = useRef(false);
  const cd = useCountdown(phase.k === "review" ? prepared.confirmation.expiresAt : null);
  const expired = cd != null && cd.seconds <= 0;
  const legs = prepared.legs;
  const scheduled = detail.request.type === "scheduled";
  const nums = legs.map((l) => l.index + 1);
  const title = prepared.resend ? `Resend ${nums.length === 1 ? `leg ${nums[0]}` : `legs ${nums.join(", ")}`} to Leon` : scheduled ? `Send ${plural(legs.length, "flight")} to Leon` : `Create ${plural(legs.length, "flight")} in Leon`;
  const go = prepared.resend ? "Resend to Leon" : "Send to Leon";   // Flight Intake v2: one word for the last step
  const reviewLegs = detail.review?.legs ?? [];

  const confirm = async () => {
    if (fired.current || expired) return; // double-click must not matter; the server also runs it once
    fired.current = true; phaseRef.current = "sending"; setPhase({ k: "sending" });
    try { await intakeApi.confirm(prepared.confirmation.token); onFinished(true); }
    catch (e) { setPhase({ k: "error", message: errText(e) }); }
  };
  // The dialog's focus trap keeps the first close handler it was given, so every close decision reads the
  // live phase from a ref: Esc while waiting for Leon must never cancel or close.
  const phaseRef = useRef<Phase["k"]>("review"); phaseRef.current = phase.k;
  const cancel = async () => {
    if (phaseRef.current !== "review") return;
    phaseRef.current = "cancelling"; setPhase({ k: "cancelling" });
    await intakeApi.cancel(prepared.confirmation.token).catch(() => {});
    onFinished(false);
  };
  const handleClose = () => { const k = phaseRef.current; if (k === "review") void cancel(); else if (k === "done" || k === "error") onFinished(true); };
  const onClose = phase.k === "sending" || phase.k === "cancelling" ? null : handleClose;

  const legLine = (l: Prepared["legs"][number]) => {
    const p = l.payload as Record<string, unknown>;
    const rl = reviewLegs.find((x) => x.index === l.index);
    const std = String(p.startTimeUTC ?? ""), sta = String(p.endTimeUTC ?? "");
    const date = rl ? fieldOf(rl, "date")?.value ?? "" : "";
    const reg = rl ? fieldOf(rl, "registration")?.value ?? "" : "";
    const type = rl ? fieldOf(rl, "aircraftType")?.value ?? "" : "";
    return [`LEG ${l.index + 1}`, `${p.adepCode ?? "····"} → ${p.adesCode ?? "····"}`, date, `${hm(std) || "--:--"} → ${hm(sta) || "--:--"} UTC`, [p.flightNo, type, reg].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  };
  // What goes to Leon about services: the note in each flight's OPS notes, word for word; no checklist status.
  const services = legs.map((l) => { const rl = detail.review?.legs.find((x) => x.index === l.index); const svc = (rl?.services ?? []).filter((s) => !s.isNote); const byPeople = svc.filter((s) => s.decided).length; return `Leg ${l.index + 1}: ${svc.length ? `${svc.length} requested · ${svc.filter((s) => s.decision === "provide").length} provide · ${svc.filter((s) => s.decision === "to_confirm").length} to confirm · ${svc.filter((s) => s.decision === "decline").length} declined${byPeople ? ` · ${byPeople} decided by people` : ""}` : "none requested"}`; });
  const checklist = legs.map((l) => (l.note ? `Leg ${l.index + 1}: the request goes into the flight's OPS notes, unactioned (${l.note.split("\n").length} lines). No checklist status is set: every item stays at Leon's default (?).` : `Leg ${l.index + 1}: no services; the OPS notes carry only the agent's marker. No checklist status is set.`));

  const rows: { k: string; lines: string[]; mono?: boolean; bg?: string; color?: string }[] = [
    { k: "Where", lines: [prepared.resend ? "Leon · flights not yet in Leon" : "Leon · new flights"] },
    { k: "Request", lines: [detail.request.reference], mono: true },
    { k: "Legs", lines: legs.map(legLine), mono: true },
    { k: "Services", lines: services }, { k: "In Leon", lines: checklist },
    { k: "People", lines: legs.map((l) => { const p = l.people; const pax = p?.pax ? `${plural(p.pax.people, "passenger")} → Leon's passenger database (PAX → DATABASE), one contact with passport each${p.pax.undeclaredSplits ? ` · ${p.pax.undeclaredSplits} name split${p.pax.undeclaredSplits === 1 ? "" : "s"} not declared by the request: check them` : ""}` : "no passenger names"; const crew = p?.crew ? `${p.crew.people ? `${p.crew.people} crew` : `crew count ${p.crew.count}`} → a note in the flight's OPS notes, as the operator's crew — NOT assigned in Leon` : "no crew"; return `Leg ${l.index + 1}: ${pax} · ${crew}`; }).concat(legs.some((l) => l.people?.pax || l.people?.crew) ? ["Passengers become contacts in Leon's address book (cwy-cwy) with their passports, and the flight's passenger list is set to them in one go; a passenger already in Leon (same passport, or same name and date of birth) is reused, never changed. The request's own passenger list goes into the OPS notes. Crew go in as a note, not as crew assignments: Leon assigns crew only from its own crew records, and the agent creates none. Names and documents are not shown here."] : []) },
    ...(prepared.edited.length ? [{ k: "Changed", lines: prepared.edited.map((e) => `Leg ${e.leg + 1} · ${e.label} → ${e.value}`), bg: cw.primaryTint, color: cw.textLink }] : []),
    ...(prepared.notChecked.length ? [{ k: "Not checked", lines: prepared.notChecked.map((e) => `Leg ${e.leg + 1} · ${e.label} · ${e.value}`), bg: TONE.amber.bg, color: TONE.amber.fg }] : []),
  ];

  const pick = (k: string) => rows.find((r) => r.k === k)?.lines ?? [];
  const groups: { label: string; n: string; mono?: boolean; bg?: string; color?: string; rows: { a: string; b: string; c?: string }[] }[] = [
    { label: "FLIGHTS", n: `${legs.length} ${prepared.resend ? "to resend" : "new"}`, mono: true, rows: pick("Legs").map((a) => ({ a, b: prepared.resend ? "Resend" : "Create" })) },
    { label: "PEOPLE", n: "", rows: pick("People").map((a) => ({ a, b: "" })) },
    { label: "SERVICES", n: "", rows: [...pick("Services"), ...pick("In Leon")].map((a) => ({ a, b: "" })) },
    ...(prepared.edited.length ? [{ label: "EDITED BY YOU", n: String(prepared.edited.length), color: cw.textLink, rows: pick("Changed").map((a) => ({ a, b: "Edited", c: cw.textLink })) }] : []),
    ...(prepared.notChecked.length ? [{ label: "NOT CHECKED", n: String(prepared.notChecked.length), color: TONE.amber.fg, rows: pick("Not checked").map((a) => ({ a, b: "Low confidence", c: TONE.amber.fg })) }] : []),
  ];

  return (
    <Dialog open onClose={onClose} labelledBy={titleId} width={760} accent="primary">
      {/* Flight Intake v2 (2.10): the final summary, in groups. Nothing is sent until the last button. */}
      <div data-v2="summary" style={{ padding: "20px 24px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
          <span id={titleId} style={{ fontSize: 16, fontWeight: 600, flex: 1 }}>{phase.k === "done" ? leonAnswerTitle(phase.result) : title}</span>
          {phase.k === "review" && cd && <span role="timer" style={{ ...mono({ fontSize: 12 }), color: expired ? cw.dangerText : cw.textMuted }}>{expired ? "Expired" : `Expires in ${cd.text}`}</span>}
        </div>
        {phase.k !== "done" && <span style={{ fontSize: 13, color: cw.textBody }}>Check what goes into Leon. Nothing is sent until you press {go}.</span>}
      </div>

      {phase.k !== "done" && (
        <div style={{ maxHeight: "min(60vh, 560px)", overflow: "auto", fontSize: 13 }}>
          {groups.map((g) => (
            <div key={g.label} data-v2-group={g.label}>
              <div style={{ height: 32, padding: "0 24px", display: "flex", alignItems: "center", justifyContent: "space-between", background: g.bg ?? cw.bgSunken, borderTop: `1px solid ${cw.divider}` }}>
                <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.08em", color: g.color ?? cw.textMuted }}>{g.label}</span>
                <span style={{ ...mono({ fontSize: 11 }), color: cw.textMuted }}>{g.n}</span>
              </div>
              {g.rows.map((r, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", columnGap: 16, alignItems: "baseline", minHeight: 36, padding: "8px 24px", borderTop: `1px solid ${cw.divider}` }}>
                  <span style={{ ...(g.mono ? mono({ fontSize: 13, fontWeight: 500 }) : {}), lineHeight: 1.5, overflowWrap: "anywhere" }}>{r.a}</span>
                  <span style={{ fontWeight: 600, color: r.c ?? cw.text, whiteSpace: "nowrap" }}>{r.b}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {phase.k === "done" && <Answer result={phase.result} />}

      <div style={{ padding: "12px 16px 14px", borderTop: `1px solid ${cw.divider}`, display: "flex", alignItems: "center", gap: 8 }}>
        {(phase.k === "review" || phase.k === "cancelling") && (
          <>
            <span style={{ fontSize: 13, color: expired ? cw.dangerText : cw.textMuted, flex: 1 }}>{expired ? "This confirmation expired. Go back and review again." : `Runs as ${prepared.runsAs ?? runsAs}. Personal data goes to Leon and is not shown here.`}</span>
            <Btn data-v2="summary-back" autoFocus onClick={() => void cancel()} disabled={phase.k === "cancelling"}>Back</Btn>
            <Btn variant="primary" icon="send" data-v2="summary-send" onClick={() => void confirm()} disabled={expired || phase.k === "cancelling"}>{go}</Btn>
          </>
        )}
        {phase.k === "sending" && (
          <span role="status" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: cw.textBody, flex: 1 }}><PulseDot color={cw.textLink} />Handing the send to the agent…</span>
        )}
        {phase.k === "error" && (
          <>
            <span role="alert" style={{ fontSize: 12.5, color: cw.dangerText, flex: 1 }}>{phase.message} Nothing is shown as created. Check the Sent section on this page for each leg&apos;s state.</span>
            <Button variant="secondary" size="sm" data-autofocus onClick={() => onFinished(true)}>Close</Button>
          </>
        )}
        {phase.k === "done" && (
          <>
            <span style={{ fontSize: 12.5, color: cw.textBody, flex: 1 }}>{phase.result.legs.some((l) => l.state === "in_leon") ? (scheduled ? "Created. This page and the email will show it." : "Created. The checklist fills next; this page and the email will show it.") : "Nothing was created in Leon."}</span>
            <Button variant="secondary" size="sm" data-autofocus onClick={() => onFinished(true)}>Close</Button>
          </>
        )}
      </div>
    </Dialog>
  );
}

function leonAnswerTitle(r: SendResult) {
  const inL = r.legs.filter((l) => l.state === "in_leon").length;
  if (inL === r.legs.length) return `Leon confirmed ${plural(inL, "flight")}`;
  if (inL === 0) return "Leon created nothing";
  return `Leon confirmed ${inL} of ${r.legs.length} flights`;
}

function Answer({ result }: { result: SendResult }) {
  return (
    <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 6 }}>
      {result.legs.map((l) => {
        const k = writeKey(l.state); const ok = l.state === "in_leon"; const bad = l.state === "not_in_leon";
        return (
          <div key={l.index} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 8, background: ok ? TONE.green.bg : bad ? TONE.red.bg : l.state === "unknown" ? TONE.amber.bg : cw.bgSunken, flexWrap: "wrap" }}>
            <span style={mono({ fontSize: 12.5, fontWeight: 700 })}>{ok ? "✓" : bad ? "✕" : "?"} LEG {l.index + 1}</span>
            <LeonPill k={k} trip={l.tripNumber} />
            {l.already && <span style={{ fontSize: 12, color: cw.textMuted }}>was already in Leon</span>}
            {bad && l.error && <span style={{ fontSize: 12.5, color: cw.dangerText }}>Leon: {l.error}</span>}
            {l.state === "unknown" && <span style={{ fontSize: 12.5, color: TONE.amber.fg }}>Leon did not answer. The agent is checking whether it exists.</span>}
            {ok && (l.people ?? []).filter((p) => p.state !== "none").map((p) => <span key={p.kind} style={{ flexBasis: "100%", fontSize: 12.5, color: p.state === "in_leon" ? cw.textBody : cw.dangerText, fontWeight: p.state === "in_leon" ? 400 : 600 }}>{p.kind === "pax" ? (p.state === "in_leon" ? `${plural(p.people, "passenger")} in Leon's passenger list.` : `Passengers NOT in Leon. ${p.error ?? ""}`) : p.state === "in_leon" ? `Crew in OPS notes, not assigned.` : `Crew NOT in Leon. ${p.error ?? ""}`}</span>)}
          </div>
        );
      })}
      {result.checklist.total > 0 && <span style={{ fontSize: 12.5, color: cw.textMuted, marginTop: 4 }}>Checklist: {result.checklist.filled} of {result.checklist.total} items filled so far.</span>}
      {!result.email.ok && result.email.error && <span style={{ fontSize: 12.5, color: TONE.amber.fg }}>The notification email was not sent: {result.email.error}</span>}
    </div>
  );
}
