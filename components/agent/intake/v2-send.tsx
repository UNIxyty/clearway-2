"use client";

// Flight Intake v2 · before Leon (2.10): the bar at the bottom of the request says what will happen in Leon and what
// is still open. "Review and create in Leon" first asks to open the original email when nobody has ("Open original
// email" / "I've checked it"), then shows the final summary; nothing is sent until "Send to Leon" there. Updating an
// existing trip goes the same way, with its own summary of the changes.

import { useEffect, useRef, useState } from "react";
import { Icon } from "../ui/primitives";
import { intakeApi, type Confirmation, type RequestDetail, type V2Change, type V2ResultLeg } from "./api";
import { errText, legNo, plural } from "./intake-shared";
import { confirmPlan } from "./intake-review";
import { changeWords, otherCrewOf, staysOf, type UpdatePlan } from "./v2-leon";
import { Btn, HEADROW, MONO, Modal, TITLE } from "./v2-ui";
import { cw } from "@/lib/portal-tokens";

export type V2Open = { services: number; people: number; writes: boolean };

export function BottomBar({ detail, closed, open, updating, emailSeen, preparing, error, onReview }: { detail: RequestDetail; closed: boolean; open: V2Open; updating: UpdatePlan | null; emailSeen: boolean; preparing: boolean; error: string | null; onReview: () => void }) {
  const legs = detail.review?.legs ?? [];
  const { live, resend, scheduled } = confirmPlan(detail);
  if (closed || !detail.review || detail.request.duplicateResolution?.action === "updated") return null;
  if (detail.request.status === "in_progress" || legs.some((l) => l.leon?.state === "sending")) return null;   // a send is running
  if (!updating && live.length === 0 && (legs.some((l) => l.inLeon) || detail.blockers.length === 0)) return null;   // nothing left to send
  const unsettled = live.filter((l) => l.leon?.state === "unknown").map(legNo);
  const dupOpen = !!detail.request.duplicate && !detail.request.duplicate.error && !detail.request.duplicateResolution;
  const blockers = updating ? [
    ...detail.blockers.filter((b) => !/possible duplicate/i.test(b)),
    ...(open.services ? [`${plural(open.services, "service")} to choose (the airport, the country or the Leon service).`] : []),
    ...(open.people ? [`${plural(open.people, "person", "people")} to match with Leon.`] : []),
  ] : [
    ...detail.blockers.filter((b) => !(dupOpen && /possible duplicate/i.test(b))),
    ...(dupOpen ? ["Decide on the flights already in Leon, above."] : []),
    ...(unsettled.length && !detail.blockers.some((b) => /did not answer|Unknown/i.test(b)) ? [`${unsettled.length === 1 ? `Leg ${unsettled[0]}` : `Legs ${unsettled.join(", ")}`}: Leon did not answer. Settle it under What was sent to Leon first.`] : []),
    ...(open.writes && open.services ? [`${plural(open.services, "service")} to choose (the airport, the country or the Leon service).`] : []),
    ...(open.writes && open.people ? [`${plural(open.people, "person", "people")} to match with Leon.`] : []),
  ];
  const svc = live.flatMap((l) => l.services).filter((s) => !s.isNote && s.decision !== "decline").length;
  const nPeople = Object.entries(detail.people?.legs ?? {}).filter(([k]) => live.some((l) => String(l.index) === k)).reduce((n, [, v]) => n + (v.pax ?? 0) + (v.crew ?? 0), 0);
  const nChanges = updating ? updating.legs.reduce((n, l) => n + l.changes.length, 0) : 0;
  const nums = live.map(legNo);
  const title = updating ? `Updates ${[...new Set(updating.legs.map((l) => l.name))].join(", ")} in Leon · ${plural(nChanges, "change")}`
    : resend ? `Resends ${nums.length === 1 ? `leg ${nums[0]}` : `legs ${nums.join(", ")}`} to Leon`
    : `${scheduled ? "Sends" : "Creates"} ${plural(live.length, "flight")} in Leon${nPeople ? ` · ${plural(nPeople, "person", "people")}` : ""}${svc ? ` · ${plural(svc, "service")} ${open.writes ? "with remarks" : "in the OPS notes"}` : ""}`;
  const label = updating ? "Review and update in Leon" : resend ? `Review and resend ${nums.length === 1 ? `leg ${nums[0]}` : "the legs"}` : scheduled ? "Review and send to Leon" : "Review and create in Leon";
  const blocked = blockers.length > 0;
  const low = detail.warnings.length;
  return (
    <div data-v2="bottom-bar" style={{ position: "sticky", bottom: 0, zIndex: 5, margin: "0 -16px -20px", borderTop: `1px solid ${cw.border}`, background: cw.bgPage }}>
      <div style={{ padding: "12px 32px", display: "flex", alignItems: "center", gap: 16, maxWidth: 1440 }}>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
          <span data-v2="bar-title" style={{ fontWeight: 600 }}>{title}</span>
          {blocked ? <span data-v2="bar-open" role="status" style={{ color: cw.warningText, lineHeight: 1.5 }}>Still open: {blockers.map((b) => b.replace(/\.$/, "")).join(" · ")}</span>
            : low > 0 ? <span style={{ color: cw.warningText }}>{plural(low, "value")} still marked low confidence. You can go on, but check them first.</span>
            : !emailSeen ? <span style={{ color: cw.textMuted }}>The original email has not been opened yet. You will be asked first.</span> : null}
          {error && <span role="alert" style={{ color: cw.dangerText }}>Could not prepare the send: {error}</span>}
        </div>
        <Btn variant="primary" disabled={blocked} busy={preparing} title={blocked ? "Something is still open: see the line on the left" : undefined} onClick={onReview} data-v2="review">{preparing ? "Preparing…" : label}</Btn>
      </div>
    </div>
  );
}

/** "Check the original email first": nobody has opened the email this request came from. */
export function CheckEmailDialog({ onOpenEmail, onChecked, onClose, busy }: { onOpenEmail: () => void; onChecked: () => void; onClose: () => void; busy: boolean }) {
  return (
    <Modal onClose={busy ? null : onClose} width={480} label="Check the original email first">
      <div data-v2="check-email" style={{ padding: "20px 24px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={TITLE}>Check the original email first</span>
        <span style={{ lineHeight: 1.5, color: cw.textBody }}>You haven’t opened the email this request came from. The agent may have missed something in its tables, images or attachments.</span>
      </div>
      <div style={{ padding: "12px 24px", borderTop: `1px solid ${cw.border}`, display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Btn icon="mail" onClick={onOpenEmail} disabled={busy} autoFocus data-v2="check-open">Open original email</Btn>
        <Btn variant="primary" onClick={onChecked} busy={busy} data-v2="check-said">{busy ? "Saving…" : "I’ve checked it"}</Btn>
      </div>
    </Modal>
  );
}

type Phase = "review" | "sending" | "running" | "done" | "failed";
/** The final summary of an UPDATE: every change Leon gets. Nothing is sent until "Send update to Leon". */
export function UpdateDialog({ detail, plan, runsAs, onClose, onFinished }: { detail: RequestDetail; plan: UpdatePlan; runsAs: string; onClose: () => void; onFinished: () => void }) {
  const [conf, setConf] = useState<Confirmation | null>(null); const [legs, setLegs] = useState<{ legIndex: number; name: string; changes: V2Change[] }[]>(plan.legs);
  const [phase, setPhase] = useState<Phase>("review"); const [error, setError] = useState<string | null>(null); const [result, setResult] = useState<V2ResultLeg[] | null>(null);
  const fired = useRef(false); const id = detail.request.id;
  useEffect(() => { let live = true; intakeApi.v2UpdatePrepare(id, plan.legs.map((l) => ({ legIndex: l.legIndex, ref: l.ref, ...(l.removeOtherCrew ? { removeOtherCrew: true } : {}) }))).then((p) => { if (live) { setConf(p.confirmation); setLegs(p.legs); } }).catch((e) => { if (live) setError(errText(e)); }); return () => { live = false; }; }, [id, plan]);
  useEffect(() => {
    if (phase !== "running" || !conf) return;
    const t = setInterval(() => { intakeApi.v2UpdateStatus(conf.token).then((s) => { if (s.status === "running") return; const r = Array.isArray(s.result) ? s.result : s.result?.legs ?? []; setResult(r); setPhase(s.status === "done" ? "done" : "failed"); }).catch((e) => { setError(errText(e)); setPhase("failed"); }); }, 2000);
    return () => clearInterval(t);
  }, [phase, conf]);
  const send = async () => { if (fired.current || !conf) return; fired.current = true; setPhase("sending"); try { await intakeApi.v2UpdateConfirm(conf.token); setPhase("running"); } catch (e) { setError(errText(e)); setPhase("failed"); } };
  const names = [...new Set(legs.map((l) => l.name))].join(", ");
  const busy = phase === "sending" || phase === "running";
  const notLanded = (result ?? []).flatMap((l) => l.notLanded.map((n) => `Leg ${l.legIndex + 1}: ${n}`));
  // "done" means the run ended, not that Leon took it: each leg's own flight state decides what is said
  const updated = (result ?? []).filter((l) => l.flight?.state === "updated"); const allUpdated = phase === "done" && updated.length === legs.length && legs.length > 0;
  const troubles = (result ?? []).filter((l) => l.flight?.state !== "updated").map((l) => `Leg ${l.legIndex + 1}: ${l.flight?.state === "unknown" ? "Leon did not answer, so it is not known whether it changed. Check Leon before anything else." : `not updated. ${l.flight?.error ?? ""}`}`);
  return (
    <Modal onClose={busy ? null : phase === "review" ? onClose : onFinished} width={760} label={`Update ${names} in Leon`} accent>
      <div data-v2="update-summary" style={{ padding: "20px 24px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={TITLE}>{allUpdated ? `Leon has the update · ${names}` : phase === "done" ? `Only ${updated.length} of ${legs.length} legs were updated in Leon` : phase === "failed" ? "The update did not go through" : `Update ${names} in Leon`}</span>
        <span style={{ color: cw.textBody }}>{phase === "review" ? "Check what changes in Leon. Nothing is sent until you press Send update to Leon." : allUpdated ? (notLanded.length ? "The flight changed. Some services did not land: see below." : "The flight and its chosen services were read back from Leon.") : phase === "done" ? "See below what happened to each leg." : phase === "failed" && !error ? "The update stopped before it finished. Check the flight in Leon." : busy ? "Waiting for Leon. Nothing is shown as changed until Leon confirms it." : ""}</span>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        {legs.map((l) => (
          <div key={l.legIndex}>
            <div style={{ height: 32, padding: "0 24px", display: "flex", alignItems: "center", justifyContent: "space-between", background: cw.bgSunken, borderTop: `1px solid ${cw.divider}` }}><span style={HEADROW}>Leg {l.legIndex + 1} · {l.name}</span><span style={{ fontFamily: MONO, fontSize: 11, color: cw.textMuted }}>{plural(l.changes.length, "change")}</span></div>
            {l.changes.length === 0 && <div style={{ padding: "8px 24px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>Nothing differs on this leg.</div>}
            {l.changes.map((c, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "168px minmax(0,1fr) minmax(0,1fr)", columnGap: 16, alignItems: "baseline", minHeight: 36, padding: "8px 24px", borderTop: `1px solid ${cw.divider}` }}>
                <span style={{ color: cw.textBody }}>{c.label}</span><span style={{ fontFamily: MONO, color: cw.textMuted, textDecoration: changeWords(c).from ? "line-through" : "none" }}>{changeWords(c).from ?? "—"}</span><span style={{ fontFamily: MONO, fontWeight: 600 }}>{changeWords(c).to}</span>
              </div>
            ))}
            {staysOf(l.changes).map((x) => <div key={x.label} style={{ padding: "8px 24px", borderTop: `1px solid ${cw.divider}`, color: cw.textBody }}>{x.label} stays in Leon. {x.why}</div>)}
            {otherCrewOf(l.changes) > 0 && <div style={{ padding: "8px 24px", borderTop: `1px solid ${cw.divider}`, color: cw.textBody }}>{plural(otherCrewOf(l.changes), "crew member")} put on by someone else {otherCrewOf(l.changes) === 1 ? "stays" : "stay"} on the flight.</div>}
          </div>
        ))}
        {troubles.length > 0 && <div role="alert" data-v2="update-troubles" style={{ padding: "12px 24px", borderTop: `1px solid ${cw.divider}`, background: cw.dangerTint, color: cw.dangerText, fontWeight: 600 }}>{troubles.join(" ")}</div>}
        {notLanded.length > 0 && <div role="alert" data-v2="not-landed" style={{ padding: "12px 24px", borderTop: `1px solid ${cw.divider}`, background: cw.dangerTint, color: cw.dangerText, fontWeight: 600 }}>Not in Leon after the update: {notLanded.join(" · ")}. Add {notLanded.length === 1 ? "it" : "them"} in Leon by hand.</div>}
        {error && <div role="alert" style={{ padding: "12px 24px", borderTop: `1px solid ${cw.divider}`, color: cw.dangerText }}>{error}</div>}
      </div>
      <div style={{ padding: "12px 24px", borderTop: `1px solid ${cw.border}`, display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ flex: 1, color: cw.textMuted }}>{phase === "review" ? `Runs as ${runsAs}. Personal data goes to Leon and is not shown here.` : busy ? <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}><Icon name="circle-dot" size={16} color={cw.textLink} />Waiting for Leon…</span> : ""}</span>
        {phase === "review" && <Btn onClick={onClose}>Back</Btn>}
        {phase === "review" && <Btn variant="primary" icon="send" disabled={!conf} onClick={() => void send()} data-v2="send-update">Send update to Leon</Btn>}
        {(phase === "done" || phase === "failed") && <Btn onClick={onFinished} autoFocus>Close</Btn>}
      </div>
    </Modal>
  );
}
