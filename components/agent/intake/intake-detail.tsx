"use client";

// Expanded request (§I4): header, outcome banner (Leon's position first), duplicate/revision box, actions,
// then pipeline | review, then what was sent and the emails. Owns the per-request state: edits, reveal,
// the confirmation, the drawer. Keys: o drawer, [ ] legs, r raw fold, Esc collapse (§I15).

import { useCallback, useEffect, useRef, useState } from "react";
import { TONE, mono } from "../ui/tokens";
import { Button, Icon, dayTimeZ, hmZ } from "../ui/primitives";
import { Tooltip, TypeChip, useHotkeys } from "./controls";
import { intakeApi, type Leg, type People, type Prepared, type RequestDetail } from "./api";
import { CARD, LeonPill, tripWord, tripWords, dateRange, errText, fieldOf, fmtMin, legDate, legKeyOf, legNo, legRoute, listWords, plural } from "./intake-shared";
import { Pipeline } from "./intake-pipeline";
import { LegSections, ReviewCard } from "./intake-review";
import { HeadBlock } from "./v2-head";
import { SourcesSection } from "./v2-sources";
import { AlreadyInLeon, ReadBack, useLeonMatches, useV2State, type UpdatePlan } from "./v2-leon";
import { BottomBar, CheckEmailDialog, UpdateDialog } from "./v2-send";
import { EMAIL_CHANNEL, openEmailWindow } from "./v2-email-window";
import { Btn, V2_CSS } from "./v2-ui";
import { NotificationCard } from "./intake-notification";
import { CancellationPanel } from "./intake-cancel";
import { SentSection, EmailsSection, latestWrites } from "./intake-sent";
import { OriginalEmailDrawer } from "./intake-drawer";
import { emailReadAt, markEmailRead } from "@/lib/intake-email-read";
import { ConfirmDialog } from "./intake-confirm";
import type { RevealState } from "./intake-people";
import type { Def } from "./intake-services";
import { cw } from "@/lib/portal-tokens";

let defsCache: Def[] | null = null;

export function RequestDetailView({ id, updatedAt, onCollapse, onChanged, runsAs }: { id: string; updatedAt: string | null; onCollapse: () => void; onChanged: () => void; runsAs: string }) {
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [legPos, setLegPos] = useState(0);
  const [drawer, setDrawer] = useState(false);
  // Confirming needs the original email read on this device, this session (lib/intake-email-read.ts).
  const [emailRead, setEmailRead] = useState(false);
  useEffect(() => { setEmailRead(Boolean(emailReadAt(id))); }, [id]);
  const onEmailRead = useCallback(() => { markEmailRead(id); setEmailRead(true); }, [id]);
  // Flight Intake v2: the original email opens in a window of its own (a browser that blocks it gets the drawer); the
  // window tells this page when the email was opened. Then the two steps before Leon, and an update of an existing trip.
  const openEmail = useCallback(() => { if (!openEmailWindow(id)) setDrawer(true); }, [id]);
  useEffect(() => {
    let ch: BroadcastChannel | null = null;
    try { ch = new BroadcastChannel(EMAIL_CHANNEL); ch.onmessage = (e) => { if (e.data?.id === id) { markEmailRead(id); setEmailRead(true); } }; } catch { /* no channel: the service's record is read on the next refresh */ }
    return () => { try { ch?.close(); } catch { /* closed */ } };
  }, [id]);
  const [askEmail, setAskEmail] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState<UpdatePlan | null>(null);
  const [updateOpen, setUpdateOpen] = useState(false);
  const v2state = useV2State();
  const [v2open, setV2open] = useState({ services: 0, people: 0 });
  const onV2Services = useCallback((n: number) => setV2open((o) => (o.services === n ? o : { ...o, services: n })), []);
  const onV2People = useCallback((n: number) => setV2open((o) => (o.people === n ? o : { ...o, people: n })), []);
  const [rawOpen, setRawOpen] = useState(false);
  const [defs, setDefs] = useState<Def[] | null>(defsCache);
  const [people, setPeople] = useState<People | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [reveal, setRevealState] = useState<RevealState>({ phase: "off" });
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [reprocessing, setReprocessing] = useState<string | null>(null);
  const [reprocessMsg, setReprocessMsg] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try { const d = await intakeApi.detail(id); setDetail(d); setLoadError(null); }
    catch (e) { setLoadError(errText(e)); }
  }, [id]);
  // Refetch when the list says the request changed (live updates), unless an edit or a send is in flight.
  useEffect(() => { if (pending.current === 0 && !prepared) void load(); }, [load, updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  // While the send runs (or the request is being read) refresh until it settles; nothing is shown before Leon answers.
  const running = detail?.request.status === "in_progress" || detail?.request.status === "extracting";
  useEffect(() => { if (!running) return; const t = setInterval(() => { if (pending.current === 0) void load(); }, 3000); return () => clearInterval(t); }, [running, load]);
  useEffect(() => { if (defsCache) return; intakeApi.definitions().then((r) => { defsCache = [...r.definitions].sort((a, b) => a.label.localeCompare(b.label)); setDefs(defsCache); }).catch(() => {}); }, []);

  // Masked people list, once per extraction.
  const extractionId = detail?.extractions[detail.extractions.length - 1]?.id ?? null;
  const wantPeople = !!detail?.review; // also when empty: people can be added by hand
  useEffect(() => {
    if (!wantPeople) { setPeople(null); return; }
    let live = true;
    intakeApi.people(id).then((p) => { if (live) { setPeople(p); setPeopleError(null); } }).catch((e) => { if (live) setPeopleError(errText(e)); });
    return () => { live = false; };
  }, [id, extractionId, wantPeople]);

  // Reveal (§I8): 30 s, then masked again (30 everywhere since 2026-10-20); also on window blur and when this request collapses (unmount).
  const setReveal = useCallback((r: RevealState) => {
    if (revealTimer.current) { clearTimeout(revealTimer.current); revealTimer.current = null; }
    setRevealState(r);
    if (r.phase === "on") revealTimer.current = setTimeout(() => setRevealState({ phase: "off" }), 30_000); // 30 s everywhere (the passenger viewer, intake, the mailbox)
  }, []);
  useEffect(() => {
    const hide = () => setReveal({ phase: "off" });
    window.addEventListener("blur", hide);
    const vis = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", vis);
    return () => { window.removeEventListener("blur", hide); document.removeEventListener("visibilitychange", vis); if (revealTimer.current) clearTimeout(revealTimer.current); };
  }, [setReveal]);
  const doReveal = useCallback(async (section: string) => {
    setReveal({ phase: "loading", section });
    try { const data = await intakeApi.reveal(id); setReveal({ phase: "on", data }); }
    catch (e) { setReveal({ phase: "error", section, message: errText(e) }); }
  }, [id, setReveal]);

  // Every edit: shown at once (these are review edits, never Leon writes), saved one at a time in order.
  // The server's answer replaces the page only when no later edit is still queued, so quick clicks don't
  // flicker back; a failed save reloads what is really saved and says why.
  const apply = useCallback((body: Record<string, unknown>) => {
    pending.current += 1;
    setDetail((d) => (d ? optimistic(d, body) : d));
    const run = chain.current.then(async () => {
      try { const d = await intakeApi.edit(id, body); if (pending.current === 1) setDetail(d); setSaveError(null); onChanged(); return true; }
      catch (e) { setSaveError(`Not saved: ${errText(e)}`); void load(); return false; }
      finally { pending.current -= 1; }
    });
    chain.current = run.catch(() => false);
    return run;
  }, [id, onChanged, load]);

  const reprocess = useCallback(async (attachmentId: string | null) => {
    setReprocessing(attachmentId ?? "body"); setReprocessMsg(null);
    try { const d = await intakeApi.reprocess(id, attachmentId); setDetail(d); setLegPos(0); onChanged(); }
    catch (e) { setReprocessMsg(errText(e)); }
    finally { setReprocessing(null); }
  }, [id, onChanged]);

  const resolveLeg = useCallback(async (leg: number, action: "check" | "not_in_leon") => {
    try {
      const r = await intakeApi.resolveLeg(id, leg, action); const { outcome, ...d } = r; setDetail(d as RequestDetail); onChanged();
      if (action === "check") return outcome?.found ? `Found in Leon (${tripWord(outcome.tripNumber)}).` : outcome?.message ?? "Not found in Leon.";
      return null;
    } catch (e) { return errText(e); }
  }, [id, onChanged]);

  const onPrepare = useCallback(async () => {
    if (preparing) return;
    setPreparing(true); setPrepareError(null);
    try { await chain.current; const p = await intakeApi.prepare(id); setPrepared(p); }
    catch (e) { setPrepareError(errText(e) + ((e as { blockers?: string[] }).blockers?.length ? ` ${(e as { blockers: string[] }).blockers.join(" ")}` : "")); void load(); }
    finally { setPreparing(false); }
  }, [id, preparing, load]);

  const legs = detail?.review?.legs ?? [];
  const dupOpenNow = !!detail?.request.duplicate && !detail.request.duplicate.error && !detail.request.duplicateResolution;
  const matches = useLeonMatches(id, !!detail?.review && dupOpenNow && v2state != null, String(detail?.review?.version ?? 0));
  useHotkeys({
    o: (e) => { e.preventDefault(); openEmail(); },
    "[": (e) => { e.preventDefault(); if (legs.length) setLegPos((p) => (p - 1 + legs.length) % legs.length); },
    "]": (e) => { e.preventDefault(); if (legs.length) setLegPos((p) => (p + 1) % legs.length); },
    r: (e) => { if (detail?.sent.writes.length) { e.preventDefault(); setRawOpen((v) => !v); } },
    Escape: (e) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return; // dialogs and the drawer handle their own Esc
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.getAttribute("role") === "listbox")) return;
      if (document.querySelector('[role="listbox"]')) return;
      onCollapse();
    },
  });

  if (!detail) {
    return (
      <div style={{ padding: "16px 16px 20px", background: cw.bgSunken, borderTop: `1px solid ${cw.border}` }}>
        {loadError ? <div role="alert" style={{ fontSize: 13, color: cw.dangerText }}>Could not open this request: {loadError} <Button size="xs" variant="secondary" onClick={() => void load()}>Try again</Button></div>
          : <div style={{ fontSize: 13, color: cw.textMuted }}>Opening the request…</div>}
      </div>
    );
  }

  const r = detail.request;
  const closed = r.status === "closed" || r.ui.key === "handled" || r.ui.key === "cancelled" || r.ui.key === "skipped";
  const nAtt = detail.attachments.filter((a) => !a.inline).length;
  const liveLegs = legs.filter((l) => !l.removed);
  const anySent = detail.sent.writes.length > 0;
  const dupOpen = !!r.duplicate && !r.duplicate.error && !r.duplicateResolution;
  // the original email counts as opened when this window saw it open, or the request holds anyone's opening of it
  const emailSeen = emailRead || (detail.v2?.emailRead.length ?? 0) > 0;
  const v2ReloadKey = `${detail.review?.version ?? 0}:${detail.extractions[0]?.id ?? ""}`;
  const reviewProps = {
    detail, apply, defs, legPos, setLegPos, closed, people, peopleError, reveal, setReveal, doReveal: (sec: string) => void doReveal(sec),
    editPeople: async (b: Parameters<typeof intakeApi.editPeople>[1]) => { const p = await intakeApi.editPeople(id, b); setPeople(p); setReveal({ phase: "off" }); onChanged(); },
    reprocess, reprocessing, reprocessMsg, onPrepare: () => void onPrepare(), preparing, prepareError, emailRead: emailSeen, onOpenEmail: openEmail, v2ReloadKey, onV2Services, onV2People,
  };
  // 2.10: first the original email (when nobody opened it), then the final summary; an update has its own summary
  const review = () => { if (!emailSeen) { setAskEmail(true); return; } if (updating) setUpdateOpen(true); else void onPrepare(); };

  return (
    <div className="cw-expand" data-v2="request" style={{ padding: "20px 16px 20px", background: cw.bgPage, borderTop: `1px solid ${cw.border}`, display: "flex", flexDirection: "column", gap: 24, fontSize: 13, fontVariantNumeric: "tabular-nums slashed-zero" }}>
      <style>{V2_CSS}</style>
      <HeadBlock detail={detail} banner={dupOpen ? { tone: "red", icon: "circle-alert", title: "Already in Leon", body: "the flights below match. Nothing has been sent." } : bannerFor(detail, now, closed)} emailSeen={emailSeen} onOpenEmail={openEmail}
        actions={<Actions detail={detail} closed={closed} apply={apply} reprocess={reprocess} reprocessing={reprocessing}
          lookupNow={async () => { try { setDetail(await intakeApi.lookup(id)); onChanged(); } catch (e) { setSaveError(e instanceof Error ? e.message : "The look-up did not run."); } }}
          answer={async (v) => { try { setDetail(await (v === "yes" ? intakeApi.approve(id) : intakeApi.decline(id))); onChanged(); } catch (e) { setSaveError(e instanceof Error ? e.message : "The answer was not recorded."); } }} />}>
        {r.duplicate?.error && (
          <div role="alert" style={{ borderRadius: 8, padding: "12px 16px", background: TONE.red.bg, border: `1px solid ${cw.danger}`, display: "flex", gap: 12 }}>
            <Icon name="circle-alert" size={20} color={cw.dangerText} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 16, fontWeight: 600, color: cw.dangerText }}>The duplicate check did not run.</div>
              <div style={{ lineHeight: 1.5, color: cw.textBody }}>The agent could not ask Leon whether these flights already exist: {r.duplicate.error} Check Leon for the same registration, route and dates before you confirm.</div>
            </div>
          </div>
        )}
        {detail.review?.cancellation && <CancellationPanel detail={detail} answer={async (yes) => { try { setDetail(await intakeApi.cancelAnswer(id, yes)); onChanged(); } catch (e) { setSaveError(e instanceof Error ? e.message : "The answer was not recorded."); } }} />}
        {anySent && <LegChips legs={legs} cancelled={new Set((detail.sent.cancels ?? []).filter((w) => w.state === "cancelled").map((w) => w.leg))} />}
        {r.duplicateResolution && (
          <div style={{ color: cw.textMuted }}>
            {r.duplicateResolution.action === "not_duplicate" ? "Marked not a duplicate" : r.duplicateResolution.action === "updated" ? "The existing flights were updated in Leon" : "Closed as a revision to update in Leon by hand"} by {r.duplicateResolution.by}, <span style={mono()}>{hmZ(r.duplicateResolution.at)}</span>.
          </div>
        )}
        {saveError && <div role="alert" style={{ color: cw.dangerText, display: "flex", gap: 8, alignItems: "center" }}><Icon name="circle-alert" size={14} color={cw.dangerText} />Not saved: {saveError}</div>}
      </HeadBlock>

      {dupOpen && <AlreadyInLeon detail={detail} apply={apply} matches={matches} updating={updating} setUpdating={setUpdating} />}

      {r.type === "scheduled" && !liveLegs.length ? <NotificationCard detail={detail} /> : (
        <>
          {r.type !== "scheduled" && detail.review && <SourcesSection detail={detail} closed={closed} apply={apply} reprocess={reprocess} reprocessing={reprocessing} reprocessMsg={reprocessMsg} onOpenEmail={openEmail} />}
          <ReviewCard {...reviewProps} />
          <LegSections {...reviewProps} />
        </>
      )}
      {r.type === "scheduled" && liveLegs.length > 0 && <NotificationCard detail={detail} compact />}

      <ReadBack detail={detail} reloadKey={`${v2ReloadKey}:${r.status}:${detail.sent.writes.length}`} />
      <SentSection detail={detail} rawOpen={rawOpen} setRawOpen={setRawOpen} resolveLeg={resolveLeg} reload={async () => { await load(); onChanged(); }} />
      <EmailsSection detail={detail} />

      <BottomBar detail={detail} closed={closed} open={{ services: v2open.services, people: v2open.people, writes: !!v2state?.writes }} updating={updating} emailSeen={emailSeen} preparing={preparing} error={prepareError} onReview={review} />
      {askEmail && <CheckEmailDialog busy={checking} onClose={() => setAskEmail(false)}
        onOpenEmail={() => { setAskEmail(false); openEmail(); }}
        onChecked={async () => { setChecking(true); const ok = await apply({ op: "email_checked" }); setChecking(false); if (!ok) return; onEmailRead(); setAskEmail(false); if (updating) setUpdateOpen(true); else void onPrepare(); }} />}
      {updateOpen && updating && <UpdateDialog detail={detail} plan={updating} runsAs={runsAs} onClose={() => setUpdateOpen(false)} onFinished={() => { setUpdateOpen(false); setUpdating(null); void load(); onChanged(); }} />}
      <OriginalEmailDrawer detail={detail} open={drawer} onClose={() => setDrawer(false)} onRead={onEmailRead} />
      {prepared && <ConfirmDialog prepared={prepared} detail={detail} runsAs={runsAs} onFinished={(sent) => { setPrepared(null); void load(); if (sent) onChanged(); }} />}
    </div>
  );
}

// ── Outcome banner (§I4): the title always states Leon's position ─────────────────────────────────────
function Banner({ detail, now, closed }: { detail: RequestDetail; now: number; closed: boolean }) {
  const b = bannerFor(detail, now, closed);
  if (!b) return null;
  const tone = TONE[b.tone];
  const border = b.tone === "red" ? `1.5px solid ${cw.danger}` : b.tone === "amber" ? `1.5px solid ${tone.ic}` : `1px solid ${tone.bd}`;
  return (
    <div role={b.tone === "red" ? "alert" : "status"} style={{ borderRadius: 12, padding: "14px 16px", background: tone.bg, border, display: "flex", gap: 12, alignItems: "flex-start" }}>
      <Icon name={b.icon} size={20} color={tone.ic} style={{ marginTop: 1 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ fontSize: 16, fontWeight: 700, color: tone.fg }}>{b.title}</div>
        {b.body && <div style={{ fontSize: 13.5, lineHeight: 1.55, color: cw.textBody }}>{b.body}</div>}
      </div>
    </div>
  );
}

type B = { tone: "red" | "amber" | "green" | "blue" | "slate"; icon: string; title: string; body: string | null };
function legDesc(l: Leg) { const std = fieldOf(l, "std")?.value; const d = legDate(l).split(" ").slice(0, 2).join(" "); return `${legRoute(l)}${d ? `, ${d}` : ""}${std ? `, STD ${std} UTC` : ""}`; }
function legsWord(ns: number[]) { return ns.length === 1 ? `Leg ${ns[0]}` : `Legs ${listWords(ns)}`; }
export function bannerFor(detail: RequestDetail, now: number, closed: boolean): B | null {
  const r = detail.request; const legs = (detail.review?.legs ?? []).filter((l) => !l.removed);
  // Flight Intake v2: the existing flights were updated; the request created nothing
  if (r.duplicateResolution?.action === "updated") { const part = /did not land/.test(r.statusReason ?? ""); return { tone: part ? "red" : "green", icon: part ? "circle-alert" : "circle-check", title: part ? "Updated in Leon, but something did not land" : "Updated in Leon. No new flight was created", body: r.statusReason }; }
  // The provider cancelled a flight we know: that comes first, whatever else the request says.
  const cx = r.type === "scheduled" ? detail.review?.cancellation : null;
  if (cx) {
    const a = cx.approval; const note = detail.stages.find((x) => x.name === "Cancellation")?.note ?? null;
    if (a && !a.answer) return { tone: "red", icon: "circle-help", title: "The provider cancelled this flight. Cancel it in Leon?", body: `Ops were asked by email; answer by ${hmZ(a.deadlineAt)}${Date.parse(a.deadlineAt) <= now ? " (passed)" : ""}. Nothing is cancelled until someone says yes; answer below or from the email.` };
    if (a?.answer?.value === "no") return { tone: "slate", icon: "circle-minus", title: `The provider's cancellation was declined by ${a.answer.by}. The flights are unchanged in Leon.`, body: note };
    if (cx.outcome || ["ambiguous", "leon-unknown", "leon-unreadable"].includes(cx.case)) return { tone: r.status === "closed" ? "slate" : "red", icon: r.status === "closed" ? "circle-check" : "circle-alert", title: r.statusReason ?? "Cancellation", body: note };
    if (["declined-at-gate", "never-loaded", "already-cancelled"].includes(cx.case)) return { tone: "slate", icon: "circle-minus", title: r.statusReason ?? "Cancelled by the provider", body: note };
  }
  // A scheduled flight (type 1) before its record is read: the approval gate, then the portal read.
  if (r.type === "scheduled" && !legs.length) {
    const ap = detail.review?.approval;
    if (r.status === "awaiting_approval") return { tone: "amber", icon: "circle-help", title: `Awaiting approval. Nothing has been read from the provider and nothing is in Leon.`, body: `Ops were asked by email at ${ap?.askedAt ? hmZ(ap.askedAt) : "—"} whether to process this schedule${ap?.deadlineAt ? `; the question closes at ${hmZ(ap.deadlineAt)}` : ""}. Answer from the email, or here with Process / Skip.` };
    if (r.closedReason === "expired") return { tone: "slate", icon: "circle-minus", title: "Expired: nobody answered by the deadline. Nothing was read from the provider and nothing is in Leon.", body: "The request is closed. Anyone can still process it: Process anyway reads the record from the portal, as a yes would have." };
    if (r.closedReason === "declined") return { tone: "slate", icon: "circle-minus", title: `Declined${ap?.answer ? ` by ${ap.answer.by} at ${hmZ(ap.answer.at)}` : ""}. Nothing was read from the provider and nothing is in Leon.`, body: null };
    if (closed) return { tone: "slate", icon: "circle-minus", title: `${r.ui.label}. Nothing was sent to Leon.`, body: r.statusReason };
    const st = detail.stages.find((x) => x.name === "Collecting data");
    return { tone: st?.state === "fail" || st?.state === "hold" ? "red" : st?.state === "prog" ? "blue" : "amber", icon: st?.state === "prog" ? "circle-dot" : st?.state === "hold" ? "clipboard-check" : "circle-help", title: `${r.statusReason ?? "Flight notification"}. Nothing is in Leon.`, body: st?.note ?? null };
  }
  // A send in progress comes first: nothing is shown as created or failed until Leon answers.
  if (r.status === "in_progress" && detail.review) return { tone: "blue", icon: "circle-dot", title: "Sending to Leon. No leg is shown as created until Leon confirms it with a flight ID.", body: "You can keep working anywhere in the portal: this page, the list and the email update when Leon answers." };
  const inL = legs.filter((l) => l.leon?.state === "in_leon"), notL = legs.filter((l) => l.leon?.state === "not_in_leon"), unk = legs.filter((l) => l.leon?.state === "unknown");
  const N = legs.length;
  const both = N === 2 ? "Both flights are" : N === 1 ? "The flight is" : `All ${N} flights are`;
  if (unk.length) {
    const ns = unk.map(legNo);
    return { tone: "red", icon: "circle-help", title: `${legsWord(ns)}: Leon did not answer. ${inL.length ? `${inL.length} of ${N} legs are in Leon.` : "No leg is confirmed in Leon."}`, body: `The agent could not confirm whether ${ns.length === 1 ? `leg ${ns[0]}` : `legs ${listWords(ns)}`} ${ns.length === 1 ? "exists" : "exist"} in Leon. Check Leon before resending. Nothing is resent while this is open.` };
  }
  if (inL.length && notL.length) {
    const ns = notL.map(legNo); const ok = inL.map(legNo);
    return { tone: "red", icon: "circle-alert", title: `Partly loaded. ${inL.length} of ${N} legs are in Leon. ${legsWord(ns)} ${ns.length === 1 ? "is" : "are"} NOT.`,
      body: `${notL.map((l) => `Leg ${legNo(l)} (${legDesc(l)})`).join("; ")} ${ns.length === 1 ? "was" : "were"} refused by Leon and ${ns.length === 1 ? "does" : "do"} not exist there. ${legsWord(ok)} ${ok.length === 1 ? "was" : "were"} created and ${ok.length === 1 ? "is" : "are"} live in Leon.` };
  }
  if (notL.length && !inL.length) {
    const why = notL.map((l) => l.leon?.error).filter(Boolean)[0];
    return { tone: "red", icon: "circle-x", title: "Nothing was created in Leon.", body: `Leon refused ${N === 1 ? "the leg" : `all ${N} legs`}.${why ? ` Leon said: ${why}` : ""} Fix the values marked below, then resend.` };
  }
  if (inL.length && inL.length === N) {
    const items = latestWrites(detail).filter((w) => w.state === "in_leon").flatMap((w) => w.checklist ?? []);
    const missing = items.filter((c) => !c.filled).length;
    const trips = inL.map((l) => l.leon?.tripNumber ?? null);
    const at = inL.map((l) => l.leon?.at).filter(Boolean).sort()[0];
    // Passengers or crew Leon did not take: the flights stand, but the banner must not read "Loaded".
    const pplBad = (detail.sent.people ?? []).filter((p) => p.state !== "in_leon" && !(detail.sent.people ?? []).some((q) => q.leg === p.leg && q.kind === p.kind && q.state === "in_leon" && Date.parse(q.updatedAt ?? q.at) > Date.parse(p.updatedAt ?? p.at)));
    if (pplBad.length) {
      const what = [...new Set(pplBad.map((p) => (p.kind === "pax" ? "Passengers" : "Crew")))].join(" and "); const ls = [...new Set(pplBad.map((p) => p.leg + 1))];
      return { tone: "red", icon: "circle-alert", title: `${both} in Leon. ${what} of leg ${ls.join(", ")} are NOT in Leon.`, body: `${pplBad.map((p) => `Leg ${p.leg + 1}: ${p.error ?? (p.state === "unknown" ? "Leon did not answer." : "not written.")}`).join(" ")} Add them to the flight in Leon by hand; the request below has their details.` };
    }
    // Flight Intake v2: a chosen service or permit that the read-back did not find in Leon
    const results = Object.values((detail.review as { v2?: { result?: Record<string, { legIndex: number; notLanded?: string[] }> } } | null)?.v2?.result ?? {});
    const lost = results.flatMap((x) => (x.notLanded ?? []).map((n) => `leg ${x.legIndex + 1}: ${n}`));
    if (lost.length) return { tone: "red", icon: "circle-alert", title: `${both} in Leon. ${plural(lost.length, "chosen service")} did not land.`, body: `${lost.join(" · ")}. Add ${lost.length === 1 ? "it" : "them"} in Leon by hand.` };
    if (missing) return { tone: "red", icon: "circle-alert", title: `${both} in Leon. The checklist is incomplete: ${missing} of ${items.length} items were not filled.`, body: "An older request: the agent used to set checklist statuses. It no longer does; finish the checklist in Leon." };
    return { tone: "green", icon: "circle-check", title: `Loaded. ${N === 2 ? "Both legs are" : N === 1 ? "The leg is" : `All ${N} legs are`} in Leon.`,
      body: `Created${at ? ` at ${hmZ(at)}` : ""} in ${tripWords(trips)}. The client's request is in each flight's OPS notes, unactioned; no checklist status was set.${(detail.sent.people ?? []).some((p) => p.kind === "pax" && p.state === "in_leon") ? " Passengers are in the flight's passenger database (PAX → DATABASE)." : ""}${(detail.sent.people ?? []).some((p) => p.kind === "crew" && p.state === "in_leon") ? " Crew are a note in the OPS notes, not assigned in Leon." : ""}` };
  }
  // Nothing in Leon.
  if (closed) return { tone: "slate", icon: "circle-minus", title: `${r.ui.label}. Nothing was sent to Leon.`, body: r.statusReason };
  const reading = detail.stages.find((s) => s.name === "Reading request");
  // A reading that failed — the first (no review) or a re-read (the earlier values stay below). The stage note says what to do.
  if (reading?.state === "fail" && (!detail.review || /^Could not be read/.test(r.statusReason ?? ""))) return { tone: "red", icon: "file-x", title: "Could not read the request. Nothing has been sent to Leon.", body: `${reading.note ?? "Open the original, then enter the details by hand."}${detail.review ? " The values below are from the earlier reading." : ""}` };
  if (r.ui.key === "in_progress" && !detail.review) return { tone: "blue", icon: "circle-dot", title: "Reading the request. Nothing is in Leon yet.", body: null };
  const tzLeg = legs.find((l) => l.fields.some((f) => f.state === "tz_unknown"));
  if (tzLeg) {
    const tz = tzLeg.tz; const u = fmtMin(tz?.utc.departsInMin ?? null), lo = fmtMin(tz?.local.departsInMin ?? null);
    const off = tz?.offsets.find(Boolean); const offW = off ? `UTC${off.off >= 0 ? "+" : "−"}${Math.abs(off.off / 60)}` : null;
    return { tone: "red", icon: "clock", title: "Timezone unknown. Nothing can be sent to Leon until someone sets it.",
      body: `The request gives STD ${tz?.stdClock ?? fieldOf(tzLeg, "std")?.value ?? "—"} and STA ${tz?.staClock ?? fieldOf(tzLeg, "sta")?.value ?? "—"} with no timezone.${u ? ` If those are UTC the flight leaves in ${u}.` : ""}${lo ? ` If they are local time${offW ? ` (${offW})` : ""}, it leaves in ${lo}.` : ""}` };
  }
  const missing = legs.flatMap((l) => l.fields.filter((f) => f.state === "not_given" && f.required).map((f) => ({ l, f })));
  if (missing.length) {
    const byLeg = legs.filter((l) => missing.some((m) => m.l === l)).map((l) => `Leg ${legNo(l)} (${legRoute(l)}) has no ${listWords(missing.filter((m) => m.l === l).map((m) => m.f.label))}`);
    return { tone: "red", icon: "circle-pause", title: `Stopped: ${plural(missing.length, "value")} not given. Nothing has been sent to Leon.`, body: `${byLeg.join(". ")}. ${legs.length === 1 ? "The leg is not" : "Neither leg is"} in Leon. Fill them in below.`.replace("Neither leg is", legs.length > 2 ? "No leg is" : "Neither leg is") };
  }
  const lows = legs.reduce((n, l) => n + l.fields.filter((f) => f.state === "low_confidence").length, 0);
  const svc = legs.reduce((n, l) => n + l.services.filter((s) => !s.isNote).length, 0);
  const nAtt = detail.attachments.filter((a) => !a.inline && a.read).length;
  const escalated = r.ui.escalated && r.firstStd ? ` Departs in ${fmtMin(Math.round((Date.parse(r.firstStd) - now) / 60000)) ?? "less than a minute"}.` : "";
  return { tone: r.ui.key === "needs_you" ? "red" : "amber", icon: "clipboard-check", title: "Needs review. Nothing is in Leon yet.",
    body: `The agent read ${plural(legs.length, "leg")}${r.type === "handling" ? ` and ${plural(svc, "service line")}` : ""} from the email${nAtt ? ` and its ${plural(nAtt, "attachment")}` : ""}. ${lows ? `Check the ${plural(lows, "value")} marked low confidence, ` : "Check the values, "}${r.type === "handling" ? "choose the services, " : ""}then confirm.${escalated}` };
}

function LegChips({ legs, cancelled = new Set<number>() }: { legs: Leg[]; cancelled?: Set<number> }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(4,minmax(0,1fr))", gap: 8, paddingLeft: 32 }}>
      {legs.filter((l) => !l.removed).map((l) => {
        const k = legKeyOf(l); const not = k === "not";
        return (
          <div key={l.index} style={{ borderRadius: 10, padding: "10px 12px", background: not ? cw.dangerSolid : cw.bgSurface, border: `1px solid ${not ? cw.danger : cw.border}`, display: "flex", flexDirection: "column", gap: 5, color: not ? cw.textOnPrimary : cw.text }}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}><span style={mono({ fontSize: 11.5, fontWeight: 700 })}>LEG {legNo(l)}</span><span style={mono({ fontSize: 13, fontWeight: 600 })}>{legRoute(l)}</span></div>
            <div><LeonPill k={k} trip={l.leon?.tripNumber} /></div>
            {cancelled.has(l.index) && <span style={{ fontSize: 12, fontWeight: 600, color: cw.textMuted }}>Cancelled in Leon (kept, not removed)</span>}
            {not && l.leon?.error && <span style={{ fontSize: 12 }}>{l.leon.error}</span>}
          </div>
        );
      })}
    </div>
  );
}

// ── Actions row (§I4) ──────────────────────────────────────────────────────────────────────────────────
function Actions({ detail, closed, apply, reprocess, reprocessing, lookupNow, answer }: { detail: RequestDetail; closed: boolean; apply: (b: Record<string, unknown>) => Promise<boolean>; reprocess: (a: string | null) => Promise<void>; reprocessing: string | null; lookupNow: () => Promise<void>; answer: (v: "yes" | "no") => Promise<void> }) {
  const [looking, setLooking] = useState(false);
  const scheduled = detail.request.type === "scheduled";
  const [ask, setAsk] = useState<null | "handled_manually" | "cancelled" | "reextract">(null);
  const [busy, setBusy] = useState(false);
  const r = detail.request;
  // E1 from the page: a person's yes or no here is the same answer as from the email. An expired question can
  // still be processed; the portal is read only after that yes.
  if (scheduled && (r.status === "awaiting_approval" || r.closedReason === "expired") && !(detail.review?.legs ?? []).length) {
    const expired = r.closedReason === "expired";
    return (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Btn variant="primary" icon="check" disabled={looking} onClick={() => { setLooking(true); void answer("yes").finally(() => setLooking(false)); }}>{looking ? "Recording…" : expired ? "Process anyway" : "Process it"}</Btn>
        {!expired && <Btn icon="x" disabled={looking} onClick={() => { setLooking(true); void answer("no").finally(() => setLooking(false)); }}>Skip it</Btn>}
      </div>
    );
  }
  if (closed || detail.request.ui.key === "loaded") return null;
  const legs = detail.review?.legs ?? [];
  const anyInLeon = legs.some((l) => l.inLeon);
  const sending = legs.some((l) => l.leon?.state === "sending");
  if (sending) return null;
  const q = ask === "handled_manually" ? "Close this request as handled manually? The agent stops; nothing more is sent to Leon."
    : ask === "cancelled" ? "Cancel this request? Nothing is sent to Leon, and the request closes." : ask === "reextract" ? "Read the request again from the email? The values on this page are replaced by the new reading." : null;
  const run = async () => {
    setBusy(true);
    if (ask === "reextract") await reprocess(null); else if (ask) await apply({ op: "close", reason: ask });
    setBusy(false); setAsk(null);
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
        {scheduled && r.status === "collecting" && <Btn icon="search" disabled={looking} onClick={() => { setLooking(true); void lookupNow().finally(() => setLooking(false)); }}>{looking ? "Looking up…" : "Look up now"}</Btn>}
        {!scheduled && !anyInLeon && <Btn icon="rotate-cw" disabled={reprocessing !== null} onClick={() => setAsk("reextract")}>Re-extract</Btn>}
        <Btn icon="list-checks" onClick={() => setAsk("handled_manually")}>Mark handled manually</Btn>
        {!anyInLeon && <Btn variant="danger-text" onClick={() => setAsk("cancelled")}>Cancel request</Btn>}
      </div>
      {q && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, color: cw.textBody }}>
          <span>{q}</span>
          <Button size="xs" variant={ask === "cancelled" ? "destructive" : "primary"} disabled={busy} onClick={() => void run()}>{busy ? "Working…" : ask === "reextract" ? "Read again" : ask === "cancelled" ? "Cancel request" : "Close request"}</Button>
          <Button size="xs" variant="secondary" disabled={busy} onClick={() => setAsk(null)}>Keep it open</Button>
        </div>
      )}
    </div>
  );
}

/** The same change the server will make, applied locally so the control moves on the click. */
function optimistic(d: RequestDetail, body: Record<string, unknown>): RequestDetail {
  if (!d.review) return d;
  const op = String(body.op ?? ""); const legIdx = body.leg == null ? null : Number(body.leg);
  const legs = d.review.legs.map((l) => {
    if (legIdx !== null && l.index !== legIdx) return l;
    if (op === "service" || (op === "looks_right" && body.serviceId)) {
      return { ...l, services: l.services.map((sv) => {
        if (sv.id !== body.serviceId) return sv;
        if (op === "looks_right") return { ...sv, lowConfidence: false, checked: { by: "you", at: new Date().toISOString() } };
        return { ...sv,
          ...(typeof body.decision === "string" ? { decision: body.decision as typeof sv.decision } : {}),
          ...(typeof body.answer === "string" ? { answer: body.answer } : {}),
          ...(typeof body.noteOnChecklist === "boolean" ? { noteOnChecklist: body.noteOnChecklist } : {}),
          ...(body.checklistNid !== undefined ? { checklistNid: (body.checklistNid as number | null) ?? null } : {}),
        };
      }) };
    }
    if (op === "looks_right" && body.key) return { ...l, fields: l.fields.map((f) => (f.key === body.key ? { ...f, state: "checked" as const, checked: { by: "you", at: new Date().toISOString() } } : f)) };
    if (op === "field" && body.key) return { ...l, fields: l.fields.map((f) => (f.key === body.key ? { ...f, value: String(body.value ?? "") } : f)) };
    if (op === "leg_remove") return { ...l, removed: { by: "you", at: new Date().toISOString() } };
    if (op === "leg_restore") return { ...l, removed: false as const };
    return l;
  });
  return { ...d, review: { ...d.review, legs } };
}
