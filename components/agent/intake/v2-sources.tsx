"use client";

// Flight Intake v2 · "What the agent read" (2.2): the email and its attachments. Each attachment's own values are
// compared with the email's, field by field, by code (the file's facts were read with the request; no model runs
// here): "Info matches", or "Discrepancy" with every differing field, the email's value then the file's.
// "Use this file instead" makes that file the main source and re-fills the values from it; what changed is listed.

import { useState } from "react";
import { Icon, hmZ, kb } from "../ui/primitives";
import type { RequestDetail, SourceFile } from "./api";
import { plural } from "./intake-shared";
import { Btn, HEADROW, MONO, SECTION, TITLE } from "./v2-ui";
import { cw } from "@/lib/portal-tokens";

const GRID = "24px minmax(0,1fr) 200px minmax(200px,360px)";
const DGRID = "96px 168px minmax(0,1fr) minmax(0,1fr)";
const KIND: Record<string, string> = { gendec: "General declaration", crew_list: "Crew list", pax_list: "Passenger list", permit: "Permit", form: "Form", image: "Image", schedule: "Schedule", email: "Attached email", other: "Attachment" };

export function SourcesSection({ detail, closed, apply, reprocess, reprocessing, reprocessMsg, onOpenEmail }: { detail: RequestDetail; closed: boolean; apply: (b: Record<string, unknown>) => Promise<boolean>; reprocess: (id: string | null) => Promise<void>; reprocessing: string | null; reprocessMsg: string | null; onOpenEmail: () => void }) {
  const v2 = detail.v2?.sources ?? null;
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const r = detail.request;
  const atts = detail.attachments.filter((a) => !a.inline || a.role !== "noise");
  const anyInLeon = (detail.review?.legs ?? []).some((l) => l.inLeon);
  const canSwitch = !closed && !anyInLeon;
  const emailMain = !v2 || v2.main.kind === "email";
  const use = async (attachmentId: string | null, key: string) => { setBusy(key); await apply({ op: "use_source", attachmentId }); setBusy(null); setOpen(null); };
  const nFiles = atts.length;
  return (
    <section data-v2="sources" data-anchor="attachments" aria-label="What the agent read" style={SECTION}>
      <div style={{ padding: "12px 16px", display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <span style={TITLE}>What the agent read</span>
        <span style={{ color: cw.textMuted }}>{nFiles ? `The email and ${plural(nFiles, "attachment")}. Each attachment is checked against the email.` : "The email. It has no attachments."}</span>
      </div>

      {v2?.switched && (
        <div data-v2="source-changed" role="status" style={{ padding: "12px 16px 12px 56px", borderTop: `1px solid ${cw.divider}`, background: cw.bgSelected, display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontWeight: 600 }}>The main source is now <span style={{ fontFamily: MONO }}>{v2.switched.name}</span> · chosen by {v2.switched.by}, <span style={{ fontFamily: MONO }}>{hmZ(v2.switched.at)}</span></span>
          {v2.switched.changed.length === 0 ? <span style={{ color: cw.textBody }}>No value changed: the file says what the email said.</span> : (
            <>
              <span style={{ color: cw.textBody }}>{plural(v2.switched.changed.length, "value")} changed. Each is marked EDITED on its leg.</span>
              {v2.switched.changed.map((c, i) => (
                <span key={i} data-v2="source-change" style={{ display: "grid", gridTemplateColumns: "64px 168px minmax(0,1fr)", columnGap: 16, alignItems: "baseline" }}>
                  <span style={{ fontFamily: MONO, color: cw.textMuted }}>Leg {c.leg}</span><span style={{ color: cw.textBody }}>{c.label}</span>
                  <span style={{ fontFamily: MONO }}><span style={{ color: cw.textMuted, textDecoration: c.from ? "line-through" : "none" }}>{c.from ?? "not given"}</span> → <span style={{ fontWeight: 600 }}>{c.to ?? "—"}</span></span>
                </span>
              ))}
            </>
          )}
        </div>
      )}

      <div data-v2="source-row" data-source="email" style={{ display: "grid", gridTemplateColumns: GRID, columnGap: 16, alignItems: "center", minHeight: 56, padding: "8px 16px", borderTop: `1px solid ${cw.divider}` }}>
        <Icon name="mail" size={20} color={cw.textMuted} />
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontWeight: 600 }}>Email body</span>
          <span data-sender-text style={{ color: cw.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{emailMain ? r.subject ?? "(no subject)" : "No longer the main source"}</span>
        </div>
        <div>{emailMain && <span style={{ fontWeight: 600, color: cw.textBody }}>Main source</span>}</div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          {!emailMain && <Btn disabled={!canSwitch} busy={busy === "email"} title={canSwitch ? undefined : "A leg is already in Leon, or the request is closed."} onClick={() => void use(null, "email")}>{busy === "email" ? "Switching…" : "Use the email instead"}</Btn>}
          <Btn iconAfter="arrow-up-right" onClick={onOpenEmail}>Open</Btn>
        </div>
      </div>

      {atts.map((a) => {
        const f: SourceFile | undefined = v2?.files.find((x) => (x.id && x.id === a.id) || x.name === a.name);
        const key = a.id ?? a.name; const st = f?.state ?? "not_compared"; const isOpen = open === key && st === "discrepancy";
        const bad = a.role === "unreadable";
        const sub = [KIND[a.kind] ?? a.kind, kb(a.bytes), a.pages ? plural(a.pages, "page") : null].filter(Boolean).join(" · ");
        return (
          <div key={key}>
            <div data-v2="source-row" data-source={key} data-state={st} style={{ display: "grid", gridTemplateColumns: GRID, columnGap: 16, alignItems: "center", minHeight: 56, padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, background: st === "main" ? cw.bgSelected : "transparent" }}>
              <Icon name={bad ? "file-x" : "file-text"} size={20} color={bad ? cw.dangerText : cw.textMuted} />
              <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <span style={{ fontFamily: MONO, fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={a.name}>{a.name}</span>
                <span style={{ color: cw.textMuted }}>{sub}{a.role === "request" && st !== "main" ? " · the agent read the request from this file" : ""}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center" }}>
                {st === "matches" && <span data-v2="info-matches" style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 600, color: cw.successText }}><Icon name="check" size={16} color={cw.successText} />Info matches</span>}
                {st === "discrepancy" && f && (
                  <button type="button" className="ag-focus" aria-expanded={isOpen} data-v2="discrepancy" onClick={() => setOpen(isOpen ? null : key)}
                    style={{ fontFamily: "inherit", height: 36, padding: "0 12px", borderRadius: 8, border: `1px solid ${cw.dangerBorder}`, background: isOpen ? cw.dangerTint : cw.bgSurface, display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, color: cw.dangerText, cursor: "pointer", whiteSpace: "nowrap" }}>
                    <Icon name="circle-alert" size={16} color={cw.dangerText} />Discrepancy<span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500 }}>{f.differences}</span><Icon name="chevron-down" size={16} color={cw.dangerText} />
                  </button>
                )}
                {st === "main" && <span style={{ fontWeight: 600, color: cw.textBody }}>Main source</span>}
                {st === "not_compared" && <span style={{ color: bad ? cw.dangerText : cw.textMuted, lineHeight: 1.4 }}>{bad ? "Could not be read" : f?.why ?? "Not compared"}</span>}
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                {f?.canUse && st !== "main" && emailMain && <Btn data-v2="use-file" disabled={!canSwitch} busy={busy === key} title={canSwitch ? undefined : "A leg is already in Leon, or the request is closed."} onClick={() => void use(a.id, key)}>{busy === key ? "Switching…" : "Use this file instead"}</Btn>}
                {/* a file with no flight values of its own (the request itself, attached): the agent can read the request again from it */}
                {!f?.canUse && st !== "main" && a.id && !bad && a.role !== "noise" && a.role !== "request" && asking !== a.id && <Btn disabled={!canSwitch || reprocessing !== null} onClick={() => setAsking(a.id)} title="The agent reads the request again, from this file">Read the request from this file</Btn>}
                {a.url ? <a href={a.url} target="_blank" rel="noopener noreferrer" className="ag-focus v2-btn v2-btn-secondary" style={{ height: 36, padding: "0 12px", borderRadius: 8, border: `1px solid ${cw.borderControl}`, background: cw.bgSurface, color: cw.text, display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>Open<Icon name="arrow-up-right" size={16} color={cw.textMuted} /></a>
                  : a.locked ? <span style={{ color: cw.textMuted, maxWidth: 200, lineHeight: 1.4 }} data-attachment-locked>{a.locked}</span> : null}
              </div>
            </div>
            {asking === a.id && (
              <div style={{ padding: "8px 16px 12px 56px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", borderTop: `1px solid ${cw.divider}` }}>
                <span style={{ color: cw.textBody }}>The agent reads the request again, from this file. The values on this page are replaced by the new reading.</span>
                <Btn variant="primary" busy={reprocessing === a.id} onClick={async () => { await reprocess(a.id); setAsking(null); }}>{reprocessing === a.id ? "Reading the file again…" : "Read it again"}</Btn>
                <Btn onClick={() => setAsking(null)}>Cancel</Btn>
              </div>
            )}
            {isOpen && f && (
              <div data-v2="discrepancy-list" style={{ padding: "0 16px 16px 56px", borderTop: `1px solid ${cw.divider}` }}>
                <div style={{ padding: "12px 0 8px", display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 600 }}>{plural(f.differences, "difference")} between this file and the email</span>
                  <span style={{ color: cw.textMuted }}>{emailMain ? "The email is the main source. The values below are what this file says instead." : "Compared with what the email said."}{f.why ? ` ${f.why}` : ""}</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: DGRID, columnGap: 16, padding: "8px 0", borderTop: `1px solid ${cw.border}`, ...HEADROW }}><span>Leg</span><span>Field</span><span>The email says</span><span>This file says</span></div>
                {f.rows.map((d, i) => (
                  <div key={i} data-v2="discrepancy-row" style={{ display: "grid", gridTemplateColumns: DGRID, columnGap: 16, alignItems: "center", minHeight: 36, borderTop: `1px solid ${cw.divider}` }}>
                    <span style={{ fontFamily: MONO, fontWeight: 500, color: cw.textMuted }}>Leg {d.leg}</span><span style={{ color: cw.textBody }}>{d.label}</span>
                    <span style={{ fontFamily: MONO, fontWeight: 500 }}>{d.email ?? "—"}</span><span style={{ fontFamily: MONO, fontWeight: 600, color: cw.dangerText }}>{d.file ?? "—"}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {anyInLeon && atts.length > 0 && <div style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>A leg is already in Leon, so the main source cannot be changed.</div>}
      {reprocessMsg && <div role="alert" style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.dangerText }}>{reprocessMsg}</div>}
    </section>
  );
}
