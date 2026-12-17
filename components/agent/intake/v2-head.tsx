"use client";

// Flight Intake v2: the top of a request, compressed to two lines. Line 1: reference, type, sender, route, date and
// legs, with the STATUS BUTTON on the right. Line 2: where the request stands, and every action. The button names only
// the current stage; clicking it shows all the stages of the request (12 for a handling request) with their times and
// one line each, from the request's real history (detail.stages).

import { useState, type ReactNode } from "react";
import { Icon, hmZ, hmsZ } from "../ui/primitives";
import type { RequestDetail, Stage } from "./api";
import { dateRange, plural } from "./intake-shared";
import { Btn, MONO, Popup, TITLE } from "./v2-ui";
import { cw } from "@/lib/portal-tokens";

const STATE: Record<Stage["state"], { icon: string; color: string; dot: string; word: string }> = {
  done: { icon: "circle-check", color: cw.success, dot: cw.success, word: "Done" },
  prog: { icon: "circle-dot", color: cw.textLink, dot: cw.primary, word: "In progress" },
  wait: { icon: "hourglass", color: cw.warning, dot: cw.warning, word: "Waiting on a person" },
  fail: { icon: "circle-x", color: cw.dangerText, dot: cw.danger, word: "Failed" },
  part: { icon: "circle-alert", color: cw.dangerText, dot: cw.danger, word: "Partly failed" },
  hold: { icon: "circle-pause", color: cw.dangerText, dot: cw.danger, word: "Stopped" },
  skip: { icon: "circle-minus", color: cw.textMuted, dot: cw.borderStrong, word: "Skipped" },
  none: { icon: "circle", color: cw.borderStrong, dot: cw.borderStrong, word: "Not started" },
};

/** The request's stages in order, each with its state; a stage the history has no record of is "not started". */
export function stageList(detail: RequestDetail): Stage[] {
  const byName = new Map(detail.stages.map((s) => [s.name, s]));
  const names = detail.stageNames?.length ? detail.stageNames : detail.stages.map((s) => s.name);
  return names.map((n) => byName.get(n) ?? { name: n, state: "none", at: null, ms: null, note: null });
}
/** The current stage: the one in work, waiting or stopped; else the last one reached. */
export function currentStage(list: Stage[]): { stage: Stage; index: number } | null {
  if (!list.length) return null;
  const open = list.findIndex((s) => ["prog", "wait", "hold", "fail", "part"].includes(s.state));
  if (open >= 0) return { stage: list[open], index: open };
  let last = -1; list.forEach((s, i) => { if (s.state !== "none") last = i; });
  return last >= 0 ? { stage: list[last], index: last } : { stage: list[0], index: 0 };
}

export function StatusButton({ detail }: { detail: RequestDetail }) {
  const [open, setOpen] = useState(false);
  const list = stageList(detail); const cur = currentStage(list);
  if (!cur) return null;
  const look = STATE[cur.stage.state] ?? STATE.none;
  const updated = list.map((s) => (s.state === "done" ? s.doneAt ?? s.at : s.at)).filter(Boolean).sort().slice(-1)[0] ?? null;
  return (
    <div style={{ position: "relative", flex: "none" }}>
      <button type="button" className="ag-focus v2-btn v2-btn-secondary" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)} data-v2="status-button"
        style={{ fontFamily: "inherit", height: 36, padding: "0 12px", borderRadius: 8, border: `1px solid ${cw.borderControl}`, background: open ? cw.bgActive : cw.bgSurface, color: cw.text, display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>
        <span aria-hidden style={{ width: 8, height: 8, borderRadius: "50%", background: look.dot }} />
        <span data-v2="stage-now">{cur.stage.name}</span>
        <span style={{ fontWeight: 400, color: cw.textMuted }}>· {look.word}</span>
        <Icon name="chevron-down" size={16} color={cw.textMuted} />
      </button>
      {open && (
        <Popup onClose={() => setOpen(false)} label="Request status" style={{ top: 44, right: 0, width: 480, maxWidth: "calc(100vw - 48px)" }}>
          <div style={{ padding: "12px 16px", display: "flex", alignItems: "baseline", gap: 12, borderBottom: `1px solid ${cw.border}` }}>
            <span style={{ ...TITLE, flex: 1 }}>Request status</span>
            <span style={{ color: cw.textMuted }}>{cur.index + 1} of {list.length}{updated ? <> · updated <span style={{ fontFamily: MONO }}>{hmZ(updated)}</span></> : null}</span>
          </div>
          <ol data-v2="stages" style={{ listStyle: "none", margin: 0, padding: "8px 0", maxHeight: "min(70vh, 640px)", overflow: "auto" }}>
            {list.map((s, i) => {
              const l = STATE[s.state] ?? STATE.none; const now = i === cur.index && s.state !== "done";
              const t = s.state === "done" ? s.doneAt ?? s.at : s.at;
              const todo = s.state === "none" || s.state === "skip";
              return (
                <li key={`${s.name}-${i}`} data-stage-state={s.state} style={{ display: "grid", gridTemplateColumns: "24px minmax(0,1fr) 80px", columnGap: 12, padding: "8px 16px", background: now ? (s.state === "wait" ? cw.warningTint : s.state === "prog" ? cw.bgSelected : cw.dangerTint) : "transparent", position: "relative" }}>
                  {i < list.length - 1 && <span aria-hidden style={{ position: "absolute", left: 27, top: 28, bottom: -12, width: 1, background: s.state === "done" ? cw.success : cw.border }} />}
                  <span style={{ position: "relative", width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center" }}><span style={{ background: cw.bgRaised, borderRadius: "50%", display: "flex" }}><Icon name={l.icon} size={16} color={l.color} /></span></span>
                  <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                    <span style={{ fontWeight: now ? 700 : 500, color: todo ? cw.textMuted : cw.text }}>{s.name}{s.state !== "done" && s.state !== "none" ? <span style={{ fontWeight: 400, color: l.color === cw.borderStrong ? cw.textMuted : l.color }}> · {l.word}</span> : null}</span>
                    {s.note && <span style={{ color: cw.textMuted, lineHeight: 1.4, overflowWrap: "anywhere" }}>{s.note}</span>}
                  </div>
                  <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, color: cw.textMuted, textAlign: "right", paddingTop: 2 }}>{t ? `${s.state === "wait" || s.state === "prog" ? "since " : ""}${hmsZ(t)}` : ""}</span>
                </li>
              );
            })}
          </ol>
        </Popup>
      )}
    </div>
  );
}

export type HeadBanner = { tone: "red" | "amber" | "green" | "blue" | "slate"; icon: string; title: string; body: string | null } | null;
const TONE_C: Record<NonNullable<HeadBanner>["tone"], string> = { red: cw.dangerText, amber: cw.warningText, green: cw.successText, blue: cw.textLink, slate: cw.textBody };

export function HeadBlock({ detail, banner, emailSeen, onOpenEmail, actions, children }: { detail: RequestDetail; banner: HeadBanner; emailSeen: boolean; onOpenEmail: () => void; actions: ReactNode; children?: ReactNode }) {
  const r = detail.request; const legs = detail.review?.legs ?? []; const live = legs.filter((l) => !l.removed);
  const nAtt = detail.attachments.filter((a) => !a.inline).length;
  const addr = r.fromAddr?.replace(/"/g, "").replace(/^.*<([^>]+)>.*$/, "$1") ?? null;
  const dates = dateRange(legs);
  return (
    <div data-v2="head" style={{ display: "flex", flexDirection: "column", gap: 12, paddingBottom: 20, borderBottom: `1px solid ${cw.border}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 16px" }}>
          <span style={{ fontFamily: MONO, fontSize: 22, fontWeight: 600, lineHeight: 1.2 }}>{r.reference}</span>
          <span style={{ alignSelf: "center", height: 22, padding: "0 8px", borderRadius: 4, border: `1px solid ${cw.borderControl}`, display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 600, color: cw.textBody }}><Icon name={r.type === "scheduled" ? "calendar-clock" : "clipboard-list"} size={12} color={cw.textBody} />{r.type === "scheduled" ? "Scheduled" : "Handling"}</span>
          <span style={{ color: cw.textBody }}>{r.sender ?? "Unknown sender"}{addr && addr !== r.sender ? <> <span style={{ fontFamily: MONO, color: cw.textMuted }}>{addr}</span></> : null}</span>
          {r.route && <span style={{ fontFamily: MONO }}>{r.route}</span>}
          {dates && <span style={{ fontFamily: MONO }}>{dates}</span>}
          <span style={{ color: cw.textBody }}>{plural(live.length || r.legsCount || 0, "leg")}</span>
          {r.receivedAt && <span style={{ color: cw.textMuted }}>received <span style={{ fontFamily: MONO }}>{hmZ(r.receivedAt)}</span></span>}
        </div>
        <StatusButton detail={detail} />
      </div>
      {r.referenceBuilt && <span style={{ color: cw.textMuted, marginTop: -6 }}>The email has no reference. The agent built this one from the callsign and date.</span>}
      <div style={{ display: "flex", alignItems: "flex-start", gap: "8px 12px", flexWrap: "wrap" }}>
        <span role={banner?.tone === "red" ? "alert" : "status"} data-v2="banner" data-tone={banner?.tone ?? ""} style={{ flex: 1, minWidth: 280, display: "flex", alignItems: "flex-start", gap: 8, paddingTop: 8, lineHeight: 1.5 }}>
          {banner && <span style={{ paddingTop: 2, display: "flex" }}><Icon name={banner.icon} size={16} color={TONE_C[banner.tone]} /></span>}
          {banner && <span style={{ color: cw.textBody }}><span style={{ fontWeight: 600, color: TONE_C[banner.tone] }}>{banner.title}</span>{banner.body ? ` · ${banner.body}` : ""}</span>}
        </span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <Btn icon="mail" onClick={onOpenEmail} ariaHaspopup="dialog" data-v2="open-email">Original email<span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, color: cw.textMuted }}>{nAtt}</span>{emailSeen && <Icon name="check" size={16} color={cw.successText} />}</Btn>
          {actions}
        </div>
      </div>
      {children}
    </div>
  );
}
