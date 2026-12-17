"use client";

// Flight Intake v2 · the original email in its own browser window (2.9). As received: the HTML body SANITISED by the
// agent service (no script, no form, links inert), in a frame with an empty sandbox and its own CSP; inline images
// come from the message itself, remote images only through our proxy (the browser never asks the sender's server);
// the attachments open as on the request page. Personal values stay masked here. Opening the window is recorded on
// the request with the person's name (the service does it when it serves this body), and the request page is told
// at once (BroadcastChannel), so "Review and create" stops asking.

import { useEffect, useState } from "react";
import { Icon, dayTimeZ } from "../ui/primitives";
import { intakeApi, type MailBody, type RequestDetail } from "./api";
import { IntakeStyles } from "./controls";
import { errText, plural } from "./intake-shared";
import { SandboxFrame } from "./mailbox-body";
import { MONO, HEADROW } from "./v2-ui";
import { markEmailRead } from "@/lib/intake-email-read";
import { cw } from "@/lib/portal-tokens";

export const EMAIL_CHANNEL = "cw-intake-email";
export const emailWindowName = (id: string) => `cw-intake-email-${id}`;
/** Open (or bring forward) the window of a request's original email. Returns false when the browser blocked it. */
export function openEmailWindow(id: string): boolean {
  const w = window.open(`/agent/intake/email/${id}`, emailWindowName(id), "popup=yes,width=840,height=900,resizable=yes,scrollbars=yes");
  if (!w) return false;
  try { w.focus(); } catch { /* another origin never happens here */ }
  return true;
}

export default function EmailWindow({ id }: { id: string }) {
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [body, setBody] = useState<MailBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    intakeApi.detail(id).then((d) => { if (live) { setDetail(d); document.title = `Original email · ${d.request.reference}`; } }).catch((e) => { if (live) setError(errText(e)); });
    intakeApi.emailHtml(id).then((x) => {
      if (!live) return; setBody(x.body);
      // read = saw what there is, including "removed by retention" or "entered by hand"
      markEmailRead(id);
      try { const ch = new BroadcastChannel(EMAIL_CHANNEL); ch.postMessage({ id, at: new Date().toISOString() }); ch.close(); } catch { /* an old browser: the page asks the service on its next refresh */ }
    }).catch((e) => { if (live) setError(errText(e)); });
    return () => { live = false; };
  }, [id]);
  const r = detail?.request;
  const atts = (detail?.attachments ?? []).filter((a) => !a.inline);
  const from = r ? (r.sender && r.fromAddr && r.sender !== r.fromAddr.replace(/"/g, "") ? r.sender : null) : null;
  const addr = r?.fromAddr?.replace(/"/g, "").replace(/^.*<([^>]+)>.*$/, "$1") ?? null;
  return (
    <div data-v2="email-window" style={{ height: "100vh", display: "flex", flexDirection: "column", background: cw.bgSurface, color: cw.text, fontFamily: "'Public Sans', system-ui, sans-serif", fontSize: 13 }}>
      <IntakeStyles />
      <div style={{ height: 40, flex: "none", padding: "0 12px", display: "flex", alignItems: "center", gap: 8, background: cw.bgSunken, borderBottom: `1px solid ${cw.border}` }}>
        <Icon name="mail" size={16} color={cw.textMuted} />
        <span style={{ flex: 1, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Original email{r ? <> · <span style={{ fontFamily: MONO }}>{r.reference}</span></> : null} <span style={{ fontWeight: 400, color: cw.textMuted }}>· its own window: drag it to another screen</span></span>
        <span style={{ color: cw.textMuted }}>As received. The agent never edits it.</span>
      </div>
      {r && (
        <div data-v2="email-head" style={{ flex: "none", padding: "16px 24px", borderBottom: `1px solid ${cw.border}`, display: "grid", gridTemplateColumns: "72px minmax(0,1fr) auto", rowGap: 4, columnGap: 12 }}>
          <span style={{ color: cw.textMuted }}>From</span><span style={{ overflowWrap: "anywhere" }}>{from ?? addr ?? "—"}{from && addr ? <> <span style={{ fontFamily: MONO, color: cw.textMuted }}>&lt;{addr}&gt;</span></> : null}</span><span style={{ fontFamily: MONO, fontWeight: 500, color: cw.textMuted }}>{r.receivedAt ? dayTimeZ(r.receivedAt, { alwaysDate: true }) : ""}</span>
          <span style={{ color: cw.textMuted }}>To</span><span style={{ fontFamily: MONO, overflowWrap: "anywhere" }}>{(r.toAddrs ?? []).join(", ") || "—"}</span><span />
          <span style={{ color: cw.textMuted }}>Subject</span><span data-sender-text style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{r.subject ?? "(no subject)"}</span><span />
        </div>
      )}
      <div data-paper="" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: cw.paper, color: cw.paperInk }}>
        {error ? <div role="alert" style={{ padding: 24, color: cw.dangerText }}>The email could not be opened: {error}</div>
          : !body ? <div style={{ padding: 24, color: cw.textMuted }}>Opening the email…</div>
          : body.purged ? <div style={{ padding: 24, color: cw.textMuted }}>The email body and its attachments were removed by retention{detail ? ` (${detail.retention.days} days)` : ""}.</div>
          : body.unavailable ? <div style={{ padding: 24, color: cw.textMuted }}>{body.unavailable}</div>
          : body.mode === "html" && body.html ? (
            <>
              {(body.masks ?? 0) > 0 && <div style={{ flex: "none", padding: "8px 24px", background: cw.bgSunken, color: cw.textMuted, borderBottom: `1px solid ${cw.divider}` }}>{plural(body.masks ?? 0, "personal value")} masked here. The agent mailbox can show them, logged.</div>}
              <SandboxFrame html={body.html} values={null} label="The email as received, sandboxed" fill />
            </>
          ) : <pre data-v2="email-text" style={{ margin: 0, padding: "24px 32px", flex: 1, overflow: "auto", fontFamily: MONO, fontSize: 13, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{(body.text ?? "").replace(/\u0000M\d+\u0000/g, "••••••••") || "(empty body)"}</pre>}
      </div>
      <div data-v2="email-attachments" style={{ flex: "none", padding: "12px 24px", borderTop: `1px solid ${cw.border}`, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", background: cw.bgSurface }}>
        <span style={{ ...HEADROW, marginRight: 4 }}>{atts.length ? plural(atts.length, "attachment") : "No attachments"}</span>
        {atts.map((a) => a.url ? (
          <a key={a.id ?? a.name} href={a.url} target="_blank" rel="noopener noreferrer" className="ag-focus" style={{ height: 36, padding: "0 12px", borderRadius: 8, border: `1px solid ${cw.borderControl}`, display: "inline-flex", alignItems: "center", gap: 8, textDecoration: "none", color: cw.text }}><Icon name="paperclip" size={16} color={cw.textMuted} /><span style={{ fontFamily: MONO, fontWeight: 500 }}>{a.name}</span></a>
        ) : (
          <span key={a.id ?? a.name} style={{ minHeight: 36, padding: "0 12px", borderRadius: 8, border: `1px dashed ${cw.borderControl}`, display: "inline-flex", alignItems: "center", gap: 8, color: cw.textMuted }}><Icon name="paperclip" size={16} color={cw.textMuted} /><span style={{ fontFamily: MONO, fontWeight: 500 }}>{a.name}</span><span>· {a.locked ?? "Not available"}</span></span>
        ))}
        {atts.some((a) => a.personal) && <span style={{ flexBasis: "100%", color: cw.textMuted }}>Attachments with personal data open in a new tab, and opening one is logged.</span>}
      </div>
    </div>
  );
}
