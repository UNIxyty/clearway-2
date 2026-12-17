"use client";

// Flight Intake v2 · leg fields 2.4: the flight type (a person's to set), and the aircraft type and MTOW against
// Leon's fleet. A type the request does not give comes from Leon's fleet by registration, marked FROM LEON, and is not
// an error. A type or MTOW that DIFFERS from Leon's for that registration turns the row red with both values, and
// stops "Create in Leon" until a person confirms which is right (ops call this check crucial; the server refuses the
// send too).

import { useState } from "react";
import { hmZ } from "../ui/primitives";
import { TextInput } from "./controls";
import type { AircraftCheck, Leg, V2Page } from "./api";
import { FGRID, FieldRow, type Apply } from "./intake-fields";
import { fieldOf } from "./intake-shared";
import { Btn, MONO, Word } from "./v2-ui";
import { useV2State } from "./v2-leon";
import { cw } from "@/lib/portal-tokens";

const ROW = { display: "grid", gridTemplateColumns: FGRID, columnGap: 16, alignItems: "center", minHeight: 52, padding: "8px 16px", borderTop: `1px solid ${cw.divider}` } as const;
const LABEL = { color: cw.textBody } as const;

export function FlightTypeRow({ leg, v2, editable, apply }: { leg: Leg; v2: V2Page | null | undefined; editable: boolean; apply: Apply }) {
  const ft = v2?.flightTypes?.[String(leg.index)] ?? null; const opts = v2?.flightTypeOptions ?? [];
  const [busy, setBusy] = useState(false);
  if (!opts.length) return null;
  const writes = !!useV2State()?.writes;
  const value = ft?.value ?? "";
  // Leon has this field (icaoType S / N / G / M / X); it is filled only once the new Leon writes are switched on
  const toLeon = writes ? "goes to Leon as its flight type" : "not sent to Leon yet; only an empty leg is marked there";
  return (
    <div data-v2="flight-type-row" style={ROW}>
      <span style={LABEL}>Flight type</span>
      <div style={{ height: 36, borderRadius: 8, border: `1px solid ${value ? cw.borderControl : cw.warning}`, background: cw.bgSurface, display: "flex", alignItems: "center", padding: "0 12px", opacity: busy ? 0.6 : 1 }}>
        <select aria-label={`Leg ${leg.index + 1} Flight type`} value={value} disabled={!editable || busy} className="ag-focus"
          onChange={async (e) => { setBusy(true); await apply({ op: "flight_type", leg: leg.index, value: e.target.value }); setBusy(false); }}
          style={{ flex: 1, minWidth: 0, height: 34, border: "none", background: "transparent", padding: 0, font: "inherit", fontWeight: 500, color: cw.text, cursor: editable ? "pointer" : "default", outline: "none" }}>
          {!value && <option value="">Choose the flight type</option>}
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <span style={{ fontFamily: MONO, color: cw.textMuted, overflowWrap: "anywhere" }}>{ft?.said ?? ft?.raw ?? "—"}</span>
        <span style={{ fontSize: 11, color: cw.textMuted }}>{ft?.said || ft?.raw ? "The request" : "Not in the request"}</span>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        {ft?.edited ? <><Word color={cw.textLink}>EDITED</Word><span style={{ color: cw.textBody }}>was {ft.edited.was} · edited by {ft.edited.by}, {hmZ(ft.edited.at)} · {toLeon}</span></>
          : value ? <><Word color={cw.textMuted}>AGENT’S PICK</Word><span style={{ color: cw.textBody }}>editable · {toLeon}</span></>
          : <><Word color={cw.warningText}>NOT GIVEN</Word><span style={{ color: cw.textBody }}>Choose one. Nothing is assumed.</span></>}
      </div>
    </div>
  );
}

function Mismatch({ leg, check, editable, apply, sub }: { leg: Leg; check: AircraftCheck; editable: boolean; apply: Apply; sub?: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const pick = async (choose: "request" | "leon") => { setBusy(choose); await apply({ op: "aircraft_confirm", leg: leg.index, field: check.field, choose }); setBusy(null); };
  const what = check.field === "type" ? "Aircraft type" : "MTOW";
  if (check.state === "confirmed") {
    return (
      <div data-v2="aircraft-confirmed" data-field={check.field} style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <span style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}><Word color={cw.diffText}>DIFFERS FROM LEON · CONFIRMED</Word><span style={{ color: cw.textBody }}>Request says {check.request} · Leon has {check.leon}</span></span>
        <span style={{ color: cw.textBody }}>{check.chosen === "leon" ? "Leon’s value is used." : "The request’s value is kept; Leon’s fleet record is not changed."} {editable && <button type="button" className="ag-focus" onClick={() => void pick(check.chosen === "leon" ? "request" : "leon")} style={{ font: "inherit", fontWeight: 600, color: cw.textLink, background: "none", border: "none", padding: 0, cursor: "pointer" }}>Change</button>}</span>
      </div>
    );
  }
  return (
    <div data-v2="aircraft-mismatch" data-field={check.field} role="alert" style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
      <span style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}><Word color={cw.dangerText}>MISMATCH</Word><span style={{ fontWeight: 600, color: cw.dangerText }}>Request says {check.request} · Leon has {check.leon}</span></span>
      <span style={{ color: cw.textBody, lineHeight: 1.5 }}>{sub ?? `${what} in the request and in Leon’s fleet record for this registration are not the same. Check the registration with the sender.`} {check.hint ? <span data-v2="mtow-hint" style={{ fontWeight: 600 }}>{check.hint} </span> : null}Nothing can be sent to Leon until you say which is right.</span>
      <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Btn disabled={!editable} busy={busy === "leon"} onClick={() => void pick("leon")} data-v2="aircraft-leon">Leon is right · {check.leon}</Btn>
        <Btn disabled={!editable} busy={busy === "request"} onClick={() => void pick("request")} data-v2="aircraft-request">The request is right · {check.request}</Btn>
      </span>
    </div>
  );
}

/** Aircraft type, then MTOW. `leg` has the aircraftType field; Leon's side comes from the registration's fleet record. */
export function AircraftRows({ leg, v2, editable, apply }: { leg: Leg; v2: V2Page | null | undefined; editable: boolean; apply: Apply }) {
  const a = v2?.aircraft?.[String(leg.index)] ?? null;
  const f = fieldOf(leg, "aircraftType");
  const typeCheck = a?.checks.find((c) => c.field === "type") ?? null; const mtowCheck = a?.checks.find((c) => c.field === "mtow") ?? null;
  const fromLeon = a?.type.source === "leon_fleet" && !typeCheck;
  const mine = leg.extra.find((x) => x.key === "mtow") ?? null;
  const open = typeCheck?.state === "open";
  const writes = !!useV2State()?.writes;
  return (
    <>
      {fromLeon ? (
        <div data-v2="aircraft-type-row" data-source="leon" style={ROW}>
          <span style={LABEL}>Aircraft type</span>
          <TextInput value={String(a?.type.value ?? "")} ariaLabel={`Leg ${leg.index + 1} Aircraft type`} readOnly={!editable} monoText height={36}
            onCommit={(v) => { const val = v.toUpperCase(); if (val && val !== String(a?.type.value ?? "")) void apply({ op: "field", leg: leg.index, key: "aircraftType", value: val }); }} />
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontFamily: MONO, color: cw.textMuted }}>—</span><span style={{ fontSize: 11, color: cw.textMuted }}>Not in the request</span></div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}><Word color={cw.textBody}>FROM LEON</Word><span style={{ color: cw.textBody }}>From Leon fleet, not in the request. {writes ? "The flight’s remarks will say so." : "The remark that says so is not sent to Leon yet."}</span></div>
        </div>
      ) : f ? (
        <div data-v2="aircraft-type-row" data-source="request" data-open={open ? "1" : "0"} style={open ? { background: cw.dangerTint, boxShadow: `inset 3px 0 0 ${cw.danger}` } : undefined}>
          <FieldRow f={f} leg={leg} editable={editable} apply={apply} />
          {typeCheck && (
            <div style={{ display: "grid", gridTemplateColumns: FGRID, columnGap: 16, padding: "0 16px 12px" }}>
              <span /><span /><span />
              <Mismatch leg={leg} check={typeCheck} editable={editable} apply={apply} />
            </div>
          )}
        </div>
      ) : null}
      <div data-v2="mtow-row" data-open={mtowCheck?.state === "open" ? "1" : "0"} style={{ ...ROW, alignItems: mtowCheck ? "start" : "center", background: mtowCheck?.state === "open" ? cw.dangerTint : "transparent", boxShadow: mtowCheck?.state === "open" ? `inset 3px 0 0 ${cw.danger}` : "none" }}>
        <span style={LABEL}>MTOW</span>
        <TextInput value={mine ? mine.value : a?.mtow.value != null ? `${Number(a.mtow.value).toLocaleString("en-GB")} kg` : ""} ariaLabel={`Leg ${leg.index + 1} MTOW`} placeholder="for example 17962 kg" readOnly={!editable} monoText height={36} borderColor={mtowCheck?.state === "open" ? cw.danger : undefined}
          onCommit={(v) => { if (v !== (mine?.value ?? "")) void apply({ op: "mtow", leg: leg.index, value: v }); }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontFamily: MONO, color: cw.textMuted }}>{mine?.said ?? (mine ? mine.value : "—")}</span><span style={{ fontSize: 11, color: cw.textMuted }}>{mine ? (mine.said ? "The request" : "Typed by a person") : "Not in the request"}</span></div>
        {mtowCheck ? <Mismatch leg={leg} check={mtowCheck} editable={editable} apply={apply} />
          : a?.mtow.source === "leon_fleet" ? <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}><Word color={cw.textBody}>FROM LEON</Word><span style={{ color: cw.textBody }}>From Leon fleet, not in the request</span></div>
          : <span style={{ color: cw.textMuted }}>{a?.mtow.source === "request" && a.known ? "Leon has the same weight, or none, for this aircraft." : a?.known ? "Leon’s fleet record gave no weight for this aircraft." : "No aircraft of this registration in Leon’s fleet to read it from."}</span>}
      </div>
    </>
  );
}
