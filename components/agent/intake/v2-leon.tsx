"use client";

// Flight Intake v2 · the Leon side of the page (docs/intake-v2-api.md): Services (2.5), Crew and passengers (2.6),
// Already in Leon (2.7). Everything a person chooses here is stored on the request by the agent service. NOTHING on
// this page writes to Leon by itself: the writes run on Send, and only when the service's one flag is on
// (INTAKE_V2_LEON_WRITES, read as v2State().writes). While it is off the page says so in words and the send works as
// it did before (services as words in the OPS notes, people as before).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon, hmZ } from "../ui/primitives";
import { ApiError, intakeApi, type CatalogueService, type Leg, type People, type Person, type RequestDetail, type Service, type SvcChoice, type SvcItem, type V2Catalogue, type V2Change, type V2Match, type V2Matches, type V2People, type V2Person, type V2Position, type V2ResultLeg, type V2Services, type V2State } from "./api";
import { errText, fieldOf, legNo, plural, sourceLabel, tripWord } from "./intake-shared";
import type { Apply } from "./intake-fields";
import { Btn, HEADROW, MONO, Popup, SECTION, Seg, TITLE, Word } from "./v2-ui";
import { cw } from "@/lib/portal-tokens";

// ── the flag, read once per page load ──
let stateCache: Promise<V2State | null> | null = null;
export function useV2State() {
  const [st, setSt] = useState<V2State | null | undefined>(undefined);
  useEffect(() => { stateCache ??= intakeApi.v2State().catch(() => null); let live = true; void stateCache.then((s) => { if (live) setSt(s); }); return () => { live = false; }; }, []);
  return st; // undefined = reading, null = the service has no v2 routes
}
let catCache: Promise<V2Catalogue | null> | null = null;
function useCatalogue(enabled: boolean) {
  const [cat, setCat] = useState<V2Catalogue | null>(null);
  useEffect(() => { if (!enabled) return; catCache ??= intakeApi.v2Catalogue().catch(() => { catCache = null; return null; }); let live = true; void catCache.then((c) => { if (live) setCat(c); }); return () => { live = false; }; }, [enabled]);
  return cat;
}
const missing = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 501);
export const FLAG_WORDS = "Not switched on yet: it is being proven in Leon’s sandbox first.";

// ════════════════════════════════ 2.5 Services ════════════════════════════════
const SVGRID = "minmax(0,1fr) minmax(0,1.35fr) 296px";
type Decision = "provide" | "to_confirm" | "decline";
const DECISIONS: { value: Decision; label: string; tone: string }[] = [{ value: "provide", label: "Provide", tone: cw.successText }, { value: "to_confirm", label: "To confirm", tone: cw.warningText }, { value: "decline", label: "Decline", tone: cw.textMuted }];
/** "Handling (ADEP)", "Handling ADES" → "Handling": the service without its airport. */
export const baseLabel = (label: string) => label.replace(/\s*[(·-]?\s*\b(ADEP|ADES)\b\s*\)?\s*$/i, "").trim();
const pct = (c: number | null | undefined) => (c == null ? "" : `${Math.round((c <= 1 ? c * 100 : c))}%`);

/** What the send would use for an item: the person's choice, else the agent's suggestion. */
function effective(it: SvcItem): SvcChoice | null {
  if (it.choice) return it.choice;
  const s = it.suggestion; if (!s) return null;
  return s.kind === "service" ? { kind: "service", nid: s.nid, where: s.where } : { kind: "permit", permitType: s.permitType, country: s.country?.code ?? null };
}

export function ServicesV2({ detail, leg, editable, apply, fallback, reloadKey, onOpen }: { detail: RequestDetail; leg: Leg; editable: boolean; apply: Apply; fallback: ReactNode; reloadKey: string; onOpen?: (n: number) => void }) {
  const state = useV2State();
  const [data, setData] = useState<V2Services | null>(null);
  const [gone, setGone] = useState(false); const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null); const [adding, setAdding] = useState(false); const [busy, setBusy] = useState(false);
  const cat = useCatalogue(state != null);
  const id = detail.request.id;
  const load = useCallback(() => { intakeApi.v2Services(id).then((d) => { setData(d); setError(null); }).catch((e) => { if (missing(e)) setGone(true); else setError(errText(e)); }); }, [id]);
  useEffect(() => { if (state) load(); }, [state, load, reloadKey]);
  // every leg's services still to choose, for the bar at the bottom of the page
  useEffect(() => { if (data) onOpen?.(data.legs.reduce((n, l) => n + l.items.filter((i) => i.needsChoice && !i.choice).length, 0)); }, [data, onOpen]);
  const put = useCallback(async (body: Record<string, unknown>) => {
    setBusy(true);
    try { setData(await intakeApi.v2ServicesPut(id, { legs: [{ legIndex: leg.index, ...body }] })); setError(null); }
    catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }, [id, leg.index]);

  if (state === null || gone) return <>{fallback}</>;   // the service has no v2 routes: the page's earlier services section
  const L = data?.legs.find((x) => x.legIndex === leg.index) ?? null;
  const items = L?.items ?? []; const byKey = new Map(items.map((i) => [i.key, i]));
  const rows = leg.services.map((s, i) => ({ s, i })).filter(({ s }) => !s.isNote);
  const notes = leg.services.filter((s) => s.isNote);
  const added = items.filter((i) => i.source === "added");
  const c = (d: Service["decision"]) => rows.filter(({ s }) => s.decision === d).length;
  const dep = L?.adep ?? fieldOf(leg, "departure")?.value ?? "", arr = L?.ades ?? fieldOf(leg, "arrival")?.value ?? "";
  const svcOf = (nid: number) => cat?.services.find((x) => x.nid === nid) ?? null;
  const sibling = (svc: CatalogueService | null, where: "adep" | "ades") => (svc ? cat?.services.find((x) => x.where === where && baseLabel(x.label) === baseLabel(svc.label)) ?? null : null);
  const openN = items.filter((i) => i.needsChoice && !i.choice).length;

  const row = (it: SvcItem | null, s: Service | null, key: string) => {
    const eff = it ? effective(it) : null;
    const chosen = eff?.kind === "service" ? svcOf(eff.nid) : null;
    const sugg = it?.suggestion ?? null;
    const label = eff?.kind === "service" ? baseLabel(chosen?.label ?? (sugg?.kind === "service" ? sugg.label : "Leon service")) : eff?.kind === "permit" ? `${eff.permitType === "landing" ? "Landing" : "Overflight"} permit(s)` : eff?.kind === "none" ? "Not a Leon service" : "Choose a Leon service";
    const conf = it && !it.choice && sugg ? pct(sugg.confidence) : it?.choice ? "you" : "";
    const low = sugg?.level === "low" && !it?.choice;
    const hasAirport = eff?.kind === "service" && (chosen?.where != null || (sugg?.kind === "service" && sugg.where != null) || (chosen && (sibling(chosen, "adep") || sibling(chosen, "ades"))));
    const where = eff?.kind === "service" ? (it?.choice?.kind === "service" ? it.choice.where : chosen?.where ?? (sugg?.kind === "service" ? sugg.where : null)) : null;
    const noAirport = !!hasAirport && !where;
    const said = it?.words ?? s?.said ?? s?.name ?? "";
    const groupPermits = it && eff?.kind === "permit" ? [it, ...added.filter((a) => a.words === it.words && effective(a)?.kind === "permit")] : [];
    const declined = s?.decision === "decline";
    return (
      <div key={key} data-v2="service-row" data-key={it?.key ?? key} data-needs={it?.needsChoice && !it.choice ? "1" : "0"} style={{ display: "grid", gridTemplateColumns: SVGRID, columnGap: 24, alignItems: "start", padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, opacity: declined ? 0.75 : 1 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 8, minWidth: 0 }}>
          <span style={{ fontStyle: "italic", lineHeight: 1.5, color: cw.text, overflowWrap: "anywhere" }}>{said ? `“${said}”` : <span style={{ fontStyle: "normal", color: cw.textMuted }}>Added by you</span>}</span>
          <span style={{ fontSize: 11, color: cw.textMuted }}>{s ? sourceLabel(s.source, leg) : "Added from Leon’s list"}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, position: "relative" }}>
          {declined ? <span style={{ paddingTop: 8, color: cw.textMuted }}>Declined: nothing is created in Leon for it.</span> : !it ? <span style={{ paddingTop: 8, color: cw.textMuted }}>{data ? "No Leon service is proposed for this line." : error ? "Leon’s services could not be read." : "Reading Leon’s services…"}</span> : (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="ag-focus v2-pick" disabled={!editable} aria-haspopup="listbox" aria-expanded={pick === it.key} onClick={() => { setPick(pick === it.key ? null : it.key); setAdding(false); }} data-v2="service-pick"
                  style={{ fontFamily: "inherit", flex: "1 1 200px", minWidth: 0, maxWidth: 320, height: 36, padding: "0 8px 0 12px", borderRadius: 8, border: `1px solid ${pick === it.key ? cw.focus : !eff || low ? cw.warning : cw.borderControl}`, background: cw.bgSurface, display: "flex", alignItems: "center", gap: 8, cursor: editable ? "pointer" : "default", fontSize: 13, color: cw.text }}>
                  <span style={{ flex: 1, minWidth: 0, textAlign: "left", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: eff ? cw.text : cw.warningText }}>{label}</span>
                  {conf && <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, color: low ? cw.warningText : cw.textMuted }}>{conf}</span>}
                  <Icon name="chevron-down" size={16} color={cw.textMuted} />
                </button>
                {hasAirport && eff?.kind === "service" && (
                  <Seg label="Airport" value={where} warn={noAirport} disabled={!editable || busy}
                    options={[{ value: "adep" as const, label: "ADEP", code: dep }, { value: "ades" as const, label: "ADES", code: arr }]}
                    onChange={(w) => { const sib = sibling(chosen, w) ?? chosen; if (sib) void put({ items: [{ key: it.key, choice: { kind: "service", nid: sib.nid, where: w } }] }); }} />
                )}
              </div>
              {(noAirport || (it.needsChoice && !it.choice && it.why)) && <span data-v2="service-warn" style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, color: cw.warningText }}><Icon name="circle-help" size={16} color={cw.warningText} />{noAirport ? "Choose the airport. The request doesn’t say where." : it.why}</span>}
              {groupPermits.map((p) => <PermitRow key={p.key} item={p} editable={editable && !busy} put={put} removable={p.source === "added"} />)}
              {eff?.kind === "permit" && editable && <Btn variant="dashed" icon="plus" disabled={busy} style={{ alignSelf: "flex-start" }} onClick={() => void put({ add: [{ choice: { kind: "permit", permitType: eff.permitType, country: null }, words: it.words }] })}>Add permit</Btn>}
              {eff?.kind !== "none" && said && <span style={{ fontSize: 11, lineHeight: 1.5, color: cw.textMuted }}>Remark in Leon: “{said}”</span>}
              {pick === it.key && <ServicePicker cat={cat} item={it} current={eff} onClose={() => setPick(null)} onPick={(choice) => { setPick(null); void put({ items: [{ key: it.key, choice }] }); }} />}
            </>
          )}
        </div>
        {s && !s.added ? (
          <Seg grow label={`Decision, ${s.name}`} value={(s.decision === "note" ? null : s.decision) as Decision | null} disabled={!editable} options={DECISIONS}
            onChange={(d) => { if (d !== s.decision) void apply({ op: "service", leg: leg.index, serviceId: s.id, decision: d }).then(() => load()); }} />
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 8, height: 36 }}>
            <span style={{ flex: 1, fontWeight: 600, color: cw.successText }}>Provide · added by you</span>
            {editable && it?.source === "added" && <Btn variant="ghost" icon="x" disabled={busy} onClick={() => void put({ remove: [it.key] })}>Remove</Btn>}
          </div>
        )}
      </div>
    );
  };
  const standalone = added.filter((a) => !(effective(a)?.kind === "permit" && items.some((i) => i.source === "request" && i.words === a.words && effective(i)?.kind === "permit")));

  return (
    <section data-v2="services" data-anchor="services" aria-label={`Services, leg ${legNo(leg)}`} style={SECTION}>
      <div style={{ padding: "12px 16px", display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <span style={TITLE}>Services · leg {legNo(leg)}</span>
        <span style={{ color: cw.textMuted }}>{rows.length} requested · {c("provide")} provide · {c("to_confirm")} to confirm · {c("decline")} declined{added.length ? ` · ${added.length} added` : ""}{openN ? <span style={{ color: cw.warningText, fontWeight: 600 }}> · {openN} to choose</span> : null}</span>
      </div>
      {state && !state.writes && (
        <div data-v2="flag-off" role="note" style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, background: cw.bgSunken, color: cw.textBody, lineHeight: 1.5 }}>
          Creating these services and permits in Leon is not switched on yet: it is being proven in Leon’s sandbox first. Your choices are kept. Until then a send writes the request’s words into each flight’s OPS notes, as before.
        </div>
      )}
      {error && <div role="alert" style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.dangerText }}>{error} <button type="button" className="ag-focus" onClick={load} style={{ font: "inherit", fontWeight: 600, color: cw.textLink, background: "none", border: "none", cursor: "pointer" }}>Try again</button></div>}
      {(rows.length > 0 || standalone.length > 0) && <div aria-hidden style={{ display: "grid", gridTemplateColumns: SVGRID, columnGap: 24, padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, ...HEADROW }}><span>The request said</span><span>Leon service</span><span>Decision</span></div>}
      {rows.length === 0 && standalone.length === 0 && <div style={{ padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>The request lists no services for this leg.</div>}
      {rows.map(({ s, i }) => row(byKey.get(`${leg.index}:svc:${i}`) ?? null, s, s.id))}
      {standalone.map((a) => row(a, null, a.key))}
      {notes.length > 0 && <div style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>{plural(notes.length, "remark")} from the request {notes.length === 1 ? "is" : "are"} kept as a note in the OPS notes: {notes.map((n) => `“${n.said ?? n.name}”`).join(" · ")}</div>}
      <div style={{ padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, position: "relative" }}>
        <Btn icon="plus" disabled={!editable || !cat} ariaExpanded={adding} ariaHaspopup="listbox" title={cat ? undefined : "Leon’s service list has not been read"} onClick={() => { setAdding((v) => !v); setPick(null); }} style={{ background: adding ? cw.bgActive : cw.bgSurface }} data-v2="add-service">Add service</Btn>
        {cat?.stale && <span style={{ marginLeft: 12, color: cw.warningText }}>Leon’s list could not be read just now; this is the copy of {cat.readAt ? hmZ(cat.readAt) : "earlier"}.</span>}
        {adding && cat && <AddService cat={cat} dep={dep} arr={arr} onClose={() => setAdding(false)} onPick={(svc) => { setAdding(false); void put({ add: [{ choice: { kind: "service", nid: svc.nid, where: svc.where }, words: "" }] }); }} />}
      </div>
    </section>
  );
}

function PermitRow({ item, editable, put, removable }: { item: SvcItem; editable: boolean; put: (b: Record<string, unknown>) => Promise<void>; removable: boolean }) {
  const eff = effective(item); const [open, setOpen] = useState(false);
  if (eff?.kind !== "permit") return null;
  const name = item.choice?.kind === "permit" ? null : item.suggestion?.kind === "permit" ? item.suggestion.country?.name ?? null : null;
  return (
    <div data-v2="permit-row" data-country={eff.country ?? ""} style={{ display: "flex", alignItems: "center", gap: 8, position: "relative" }}>
      <Seg label="Permit type" value={eff.permitType} disabled={!editable} options={[{ value: "landing" as const, label: "Landing" }, { value: "overflight" as const, label: "Overflight" }]}
        onChange={(t) => void put({ items: [{ key: item.key, choice: { kind: "permit", permitType: t, country: eff.country } }] })} />
      <button type="button" className="ag-focus v2-pick" disabled={!editable} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-v2="permit-country"
        style={{ fontFamily: "inherit", flex: 1, minWidth: 0, maxWidth: 216, height: 36, padding: "0 8px 0 12px", borderRadius: 8, border: `1px solid ${eff.country ? cw.borderControl : cw.warning}`, background: cw.bgSurface, display: "flex", alignItems: "center", gap: 8, cursor: editable ? "pointer" : "default", fontSize: 13, color: eff.country ? cw.text : cw.warningText }}>
        <span style={{ flex: 1, minWidth: 0, textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontWeight: eff.country ? 500 : 600 }}>{eff.country ? name ?? eff.country : "Choose the country"}</span>
        <Icon name="chevron-down" size={16} color={cw.textMuted} />
      </button>
      {editable && <button type="button" className="ag-focus v2-btn v2-btn-ghost" aria-label="Remove permit" onClick={() => void put(removable ? { remove: [item.key] } : { items: [{ key: item.key, choice: { kind: "none" } }] })} style={{ flex: "none", width: 36, height: 36, borderRadius: 8, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}><Icon name="x" size={16} color={cw.textMuted} /></button>}
      {open && <CountryPicker onClose={() => setOpen(false)} onPick={(code) => { setOpen(false); void put({ items: [{ key: item.key, choice: { kind: "permit", permitType: eff.permitType, country: code } }] }); }} />}
    </div>
  );
}

function SearchBox({ value, onChange, placeholder, onEnter }: { value: string; onChange: (v: string) => void; placeholder: string; onEnter?: () => void }) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div style={{ padding: 8, borderBottom: `1px solid ${cw.border}` }}>
      <div style={{ height: 36, padding: "0 12px", borderRadius: 8, border: `1px solid ${cw.focus}`, boxShadow: `0 0 0 3px ${cw.focusHalo}`, display: "flex", alignItems: "center", gap: 8 }}>
        <Icon name="search" size={16} color={cw.textMuted} />
        <input ref={ref} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onEnter?.(); }} placeholder={placeholder} aria-label={placeholder} spellCheck={false} autoComplete="off" style={{ flex: 1, minWidth: 0, height: 34, border: "none", outline: "none", background: "transparent", padding: 0, font: "inherit", color: cw.text }} />
      </div>
    </div>
  );
}
const OPT = { fontFamily: "inherit", width: "100%", minHeight: 36, padding: "4px 12px", display: "flex", alignItems: "center", gap: 8, border: "none", background: "transparent", cursor: "pointer", fontSize: 13, color: cw.text, textAlign: "left" } as const;

function CountryPicker({ onClose, onPick }: { onClose: () => void; onPick: (code: string) => void }) {
  const [q, setQ] = useState(""); const [list, setList] = useState<{ code: string; name: string }[]>([]); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (q.trim().length < 2) { setList([]); return; } let live = true; const t = setTimeout(() => { intakeApi.v2Countries(q.trim()).then((r) => { if (live) { setList(r.countries); setErr(null); } }).catch((e) => { if (live) setErr(errText(e)); }); }, 200); return () => { live = false; clearTimeout(t); }; }, [q]);
  return (
    <Popup onClose={onClose} label="Choose the country" style={{ left: 0, top: 40, width: 320 }}>
      <SearchBox value={q} onChange={setQ} placeholder="Search Leon’s countries" onEnter={() => { if (list[0]) onPick(list[0].code); }} />
      <div role="listbox" style={{ maxHeight: 260, overflow: "auto" }}>
        {list.map((c) => <button key={c.code} type="button" role="option" aria-selected={false} className="ag-focus v2-row" onClick={() => onPick(c.code)} style={OPT}><span style={{ flex: 1 }}>{c.name}</span><span style={{ fontFamily: MONO, fontSize: 11, color: cw.textMuted }}>{c.code}</span></button>)}
      </div>
      <div style={{ padding: "8px 12px", borderTop: `1px solid ${cw.divider}`, fontSize: 11, color: err ? cw.dangerText : cw.textMuted }}>{err ?? (q.trim().length < 2 ? "Type two letters. Only Leon’s own countries can be chosen." : list.length ? "Enter picks the first one." : "No country in Leon by that name.")}</div>
    </Popup>
  );
}

function ServicePicker({ cat, item, current, onClose, onPick }: { cat: V2Catalogue | null; item: SvcItem; current: SvcChoice | null; onClose: () => void; onPick: (c: SvcChoice) => void }) {
  const [q, setQ] = useState("");
  const all = useMemo(() => (cat?.services ?? []).filter((s) => !s.permit), [cat]);
  const sugg = item.suggestion;
  const hits = all.filter((s) => !q.trim() || s.label.toLowerCase().includes(q.trim().toLowerCase()));
  const top = sugg?.kind === "service" ? [{ nid: sugg.nid, label: sugg.label, where: sugg.where, confidence: sugg.confidence }, ...item.alternatives] : item.alternatives;
  return (
    <Popup onClose={onClose} label="Leon service" style={{ left: 0, top: 40, width: 360 }}>
      <SearchBox value={q} onChange={setQ} placeholder="Search Leon services" onEnter={() => { const h = hits[0]; if (h) onPick({ kind: "service", nid: h.nid, where: h.where }); }} />
      <div role="listbox" data-v2="service-options" style={{ maxHeight: 320, overflow: "auto" }}>
        {!q.trim() && (top.length > 0 || sugg?.kind === "permit") && <div style={{ padding: "8px 12px 4px", ...HEADROW }}>Agent’s suggestion</div>}
        {!q.trim() && sugg?.kind === "permit" && <button type="button" role="option" aria-selected={current?.kind === "permit"} className="ag-focus v2-row" onClick={() => onPick({ kind: "permit", permitType: sugg.permitType, country: sugg.country?.code ?? null })} style={{ ...OPT, background: current?.kind === "permit" ? cw.bgSelected : "transparent" }}><Icon name="check" size={16} color={current?.kind === "permit" ? cw.textLink : "transparent"} /><span style={{ flex: 1, fontWeight: 600 }}>{sugg.permitType === "landing" ? "Landing" : "Overflight"} permit{sugg.country ? ` · ${sugg.country.name}` : ""}</span><span style={{ fontFamily: MONO, fontSize: 11, color: cw.textMuted }}>{pct(sugg.confidence)}</span></button>}
        {!q.trim() && top.map((o) => { const on = current?.kind === "service" && current.nid === o.nid; return <button key={o.nid} type="button" role="option" aria-selected={on} className="ag-focus v2-row" onClick={() => onPick({ kind: "service", nid: o.nid, where: o.where })} style={{ ...OPT, background: on ? cw.bgSelected : "transparent" }}><Icon name="check" size={16} color={on ? cw.textLink : "transparent"} /><span style={{ flex: 1, fontWeight: 600 }}>{o.label}</span><span style={{ fontFamily: MONO, fontSize: 11, color: cw.textMuted }}>{pct(o.confidence)}</span></button>; })}
        <div style={{ padding: "8px 12px 4px", borderTop: !q.trim() && top.length ? `1px solid ${cw.divider}` : "none", marginTop: !q.trim() && top.length ? 4 : 0, ...HEADROW }}>{q.trim() ? "Leon services" : "All Leon services"}</div>
        {hits.slice(0, 60).map((s) => <button key={s.nid} type="button" role="option" aria-selected={false} className="ag-focus v2-row" onClick={() => onPick({ kind: "service", nid: s.nid, where: s.where })} style={{ ...OPT, paddingLeft: 36 }}>{s.label}</button>)}
        {!q.trim() && <div style={{ padding: "4px 12px", ...HEADROW, borderTop: `1px solid ${cw.divider}`, marginTop: 4, paddingTop: 8 }}>Permits</div>}
        {!q.trim() && (["landing", "overflight"] as const).map((t) => <button key={t} type="button" role="option" aria-selected={false} className="ag-focus v2-row" onClick={() => onPick({ kind: "permit", permitType: t, country: null })} style={{ ...OPT, paddingLeft: 36 }}>{t === "landing" ? "Landing permit" : "Overflight permit"} · a permit record with its country</button>)}
        {!q.trim() && <button type="button" role="option" aria-selected={current?.kind === "none"} className="ag-focus v2-row" onClick={() => onPick({ kind: "none" })} style={{ ...OPT, paddingLeft: 36, color: cw.textBody, borderTop: `1px solid ${cw.divider}` }}>Not a Leon service · keep it in the OPS notes only</button>}
      </div>
      <div style={{ padding: "8px 12px", borderTop: `1px solid ${cw.divider}`, fontSize: 11, color: cw.textMuted }}>{cat ? `${all.length} services in Leon · type to filter` : "Leon’s service list has not been read."}</div>
    </Popup>
  );
}

function AddService({ cat, dep, arr, onClose, onPick }: { cat: V2Catalogue; dep: string; arr: string; onClose: () => void; onPick: (s: CatalogueService) => void }) {
  const [q, setQ] = useState("");
  const all = cat.services.filter((s) => !s.permit); const t = q.trim().toLowerCase();
  const hits = all.filter((s) => !t || s.label.toLowerCase().includes(t));
  return (
    <Popup onClose={onClose} label="Add service" style={{ left: 16, bottom: 52, width: 400 }}>
      <SearchBox value={q} onChange={setQ} placeholder="Search Leon services" onEnter={() => { if (hits[0]) onPick(hits[0]); }} />
      <div style={{ padding: "8px 12px 4px", display: "flex", justifyContent: "space-between", ...HEADROW }}><span>Leon services</span><span style={{ fontFamily: MONO, letterSpacing: 0 }}>{hits.length} of {all.length}</span></div>
      <div role="listbox" data-v2="add-options" style={{ maxHeight: 300, overflow: "auto" }}>
        {hits.slice(0, 80).map((s, i) => { const at = t ? s.label.toLowerCase().indexOf(t) : -1; return (
          <button key={s.nid} type="button" role="option" aria-selected={i === 0} className="ag-focus v2-row" onClick={() => onPick(s)} style={{ ...OPT, minHeight: 40, gap: 12, background: i === 0 ? cw.bgSelected : "transparent" }}>
            <span style={{ flex: 1 }}>{at >= 0 ? <>{s.label.slice(0, at)}<span style={{ fontWeight: 700 }}>{s.label.slice(at, at + t.length)}</span>{s.label.slice(at + t.length)}</> : s.label}</span>
            <span style={{ fontFamily: MONO, fontSize: 11, color: cw.textMuted }}>{s.where === "ades" ? arr : s.where === "adep" ? dep : ""}</span>
          </button>); })}
        {hits.length === 0 && <div style={{ padding: "12px", color: cw.textMuted }}>No Leon service by that name.</div>}
      </div>
      <div style={{ padding: "8px 12px", borderTop: `1px solid ${cw.divider}`, fontSize: 11, color: cw.textMuted }}>Only Leon’s own services can be added. Enter picks the highlighted one.</div>
    </Popup>
  );
}

// ════════════════════════════════ 2.6 Crew and passengers ════════════════════════════════
const PGRID = "296px minmax(0,1fr) 200px";
const M = { dob: "•• ••• ••••", pp: "•••••••••" };
type RevealLite = { on: boolean; data: People | null };

export function PeopleV2({ detail, leg, people, reveal, onReveal, onHide, canReveal, editable, fallback, reloadKey, onOpen }: { detail: RequestDetail; leg: Leg; people: People | null; reveal: RevealLite; onReveal: () => void; onHide: () => void; canReveal: boolean; editable: boolean; fallback: ReactNode; reloadKey: string; onOpen?: (n: number) => void }) {
  const state = useV2State();
  const [data, setData] = useState<V2People | null>(null); const [gone, setGone] = useState(false); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  const id = detail.request.id;
  const load = useCallback(() => { intakeApi.v2People(id).then((d) => { setData(d); setError(null); }).catch((e) => { if (missing(e)) setGone(true); else setError(errText(e)); }); }, [id]);
  useEffect(() => { if (state) load(); }, [state, load, reloadKey]);
  // passengers still to match (crew may be left out: adding crew is optional), for the bar at the bottom of the page
  useEffect(() => { if (data) onOpen?.(data.legs.reduce((n, l) => n + l.people.filter((p) => p.kind === "pax" && p.decision === "choose" && !p.choice).length, 0)); }, [data, onOpen]);
  const choose = async (p: V2Person, choice: V2Person["choice"]) => {
    setBusy(true);
    // The same person on another leg (the same Leon records found, agreeing and differing in the same details) and not
    // decided there yet: the choice holds for them too. Each leg shows it, and can be changed on its own.
    const mark = (x: V2Person) => JSON.stringify([x.kind, x.candidates.map((c) => [c.id, c.agrees])]);
    const legs = [{ legIndex: leg.index, choices: [{ row: p.row, kind: p.kind, choice }] }];
    if (p.candidates.length) for (const l of data?.legs ?? []) { if (l.legIndex === leg.index) continue; const same = l.people.filter((x) => mark(x) === mark(p)); if (same.length === 1 && !same[0].choice) legs.push({ legIndex: l.legIndex, choices: [{ row: same[0].row, kind: same[0].kind, choice }] }); }
    try { setData(await intakeApi.v2PeoplePut(id, { legs })); setError(null); }
    catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  if (state === null || gone) return <>{fallback}</>;
  const L = data?.legs.find((x) => x.legIndex === leg.index) ?? null;
  const src = (reveal.on && reveal.data ? reveal.data : people)?.legs.find((l) => l.leg === leg.index) ?? null;
  const groups: { kind: "crew" | "pax"; label: string; rows: Person[] }[] = [{ kind: "crew", label: "CREW", rows: src?.crew ?? [] }, { kind: "pax", label: "PASSENGERS", rows: src?.pax ?? [] }];
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <section data-v2="people" data-anchor="people" aria-label={`Crew and passengers, leg ${legNo(leg)}`} style={SECTION}>
      <div style={{ padding: "12px 16px", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <span style={TITLE}>Crew and passengers · leg {legNo(leg)}</span>
        <span style={{ flex: 1, color: cw.textMuted }}>Each person is matched against Leon before anything is added.</span>
        {reveal.on && <span style={{ color: cw.warningText }}>Shown for 30 s · logged under your name</span>}
        {total > 0 && <Btn icon={reveal.on ? "eye-off" : "eye"} disabled={!reveal.on && !canReveal} title={canReveal ? undefined : "Needs the permission to see passengers’ personal data"} onClick={reveal.on ? onHide : onReveal} data-v2="show-pii">{reveal.on ? "Hide personal data" : "Show personal data"}</Btn>}
      </div>
      {state && !state.writes && <div data-v2="flag-off" role="note" style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, background: cw.bgSunken, color: cw.textBody, lineHeight: 1.5 }}>Using these choices when sending is not switched on yet: it is being proven in Leon’s sandbox first. Your choices are kept. Until then a send adds passengers as before.</div>}
      {error && <div role="alert" style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.dangerText }}>{error} <button type="button" className="ag-focus" onClick={load} style={{ font: "inherit", fontWeight: 600, color: cw.textLink, background: "none", border: "none", cursor: "pointer" }}>Try again</button></div>}
      {total === 0 ? <div style={{ padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>{people ? "The request names no crew and no passengers for this leg." : "Reading the people…"}</div> : (
        <>
          <div aria-hidden style={{ display: "grid", gridTemplateColumns: PGRID, columnGap: 24, padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, ...HEADROW }}><span>In the request</span><span>Found in Leon</span><span>Result</span></div>
          {groups.map((g) => g.rows.length === 0 ? null : (
            <div key={g.kind}>
              <div style={{ height: 32, padding: "0 16px", display: "flex", alignItems: "center", justifyContent: "space-between", background: cw.bgSunken, borderTop: `1px solid ${cw.divider}` }}><span style={HEADROW}>{g.label}</span><span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, color: cw.textMuted }}>{g.rows.length}</span></div>
              {g.rows.map((r, i) => <PersonRow key={`${g.kind}-${i}`} positions={L?.positions ?? []} adep={fieldOf(leg, "departure")?.value ?? ""} r={r} n={i + 1} kind={g.kind} m={L?.people.find((p) => p.kind === g.kind && p.row === i + 1) ?? null} shown={reveal.on} loading={!data && !error} editable={editable && !busy} choose={choose} />)}
            </div>
          ))}
        </>
      )}
      <div style={{ padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, display: "flex", flexDirection: "column", gap: 12 }}>
        <div><Btn icon={edit ? "chevron-up" : "pencil"} ariaExpanded={edit} onClick={() => setEdit((v) => !v)} data-v2="edit-people">{edit ? "Close the people editor" : "Add or correct people by hand"}</Btn></div>
        {edit && <div data-v2="people-editor" style={{ border: `1px solid ${cw.border}`, borderRadius: 8, overflow: "hidden" }}>{fallback}</div>}
      </div>
    </section>
  );
}

const SELECT = { fontFamily: "inherit", fontSize: 13, height: 36, borderRadius: 8, borderWidth: 1, borderStyle: "solid", borderColor: cw.borderControl, background: cw.bgSurface, color: cw.text, padding: "0 12px" } as const;
/** What Leon needs for a new crew member: a short code, a home base, and the position on this flight. */
function NewCrew({ positions, adep, current, onCancel, onSave }: { positions: V2Position[]; adep: string; current: V2Position | null; onCancel: () => void; onSave: (v: { trigram: string; homebase: string; posNid?: number }) => Promise<void> }) {
  const [trigram, setTrigram] = useState(""); const [homebase, setHomebase] = useState(adep); const [pos, setPos] = useState(current ? String(current.posNid) : ""); const [busy, setBusy] = useState(false);
  const ok = /^[A-Za-z0-9]{2,4}$/.test(trigram.trim()) && /^[A-Za-z0-9]{3,4}$/.test(homebase.trim()) && !!pos;
  const box = { ...SELECT, width: 96, fontFamily: MONO, textTransform: "uppercase" as const };
  return (
    <div data-v2="new-crew" role="group" aria-label="New crew member in Leon" style={{ margin: "4px 0 8px 32px", padding: 12, border: `1px solid ${cw.border}`, borderRadius: 8, background: cw.bgSurface, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>Code<input className="ag-focus" aria-label="Crew code" value={trigram} maxLength={4} onChange={(e) => setTrigram(e.target.value)} style={box} /></label>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>Home base<input className="ag-focus" aria-label="Home base airport" value={homebase} maxLength={4} onChange={(e) => setHomebase(e.target.value)} style={box} /></label>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>Position<select className="ag-focus" aria-label="Position of the new crew member" value={pos} onChange={(e) => setPos(e.target.value)} style={SELECT}><option value="">Choose</option>{positions.map((p) => <option key={p.posNid} value={p.posNid}>{p.name}</option>)}</select></label>
      <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      <Btn variant="primary" busy={busy} disabled={!ok} title={ok ? undefined : "Leon needs a code (2 to 4 letters), a home base and a position"} onClick={async () => { setBusy(true); await onSave({ trigram: trigram.trim().toUpperCase(), homebase: homebase.trim().toUpperCase(), posNid: Number(pos) }); setBusy(false); }}>Add as new crew</Btn>
      <span style={{ flexBasis: "100%", color: cw.textMuted, lineHeight: 1.5 }}>This makes a new user account in Leon, without access to Leon and without an e-mail to the person.</span>
    </div>
  );
}

function PersonRow({ r, n, kind, m, shown, loading, editable, choose, positions, adep }: { positions: V2Position[]; adep: string; r: Person; n: number; kind: "crew" | "pax"; m: V2Person | null; shown: boolean; loading: boolean; editable: boolean; choose: (p: V2Person, c: V2Person["choice"]) => Promise<void> }) {
  const sel = m ? (m.choice && "use" in m.choice ? m.choice.use : m.choice && "addNew" in m.choice ? "new" : m.choice && "skip" in m.choice ? "skip" : m.selected) : null;
  const open = !!m && m.decision === "choose" && !m.choice;
  const [adding, setAdding] = useState(false);
  const crew = kind === "crew"; const linked = crew && !!sel && sel !== "new" && sel !== "skip";
  const differs = !!m && m.candidates.length === 1 && m.candidates[0].conflicts.length > 0;
  const R: [string, string, string, string] = !m ? [loading ? "Looking in Leon…" : "Not looked up", cw.textMuted, "circle", loading ? "" : "Leon could not be asked about this person."]
    : sel === "skip" ? ["Not added", cw.textBody, "circle-minus", "Left out of Leon by your choice."]
    : crew && (linked || sel === "new") && !m.position ? ["Choose the position", cw.warningText, "circle-help", "Without a position this crew member is not put on the flight."]
    : crew && linked ? ["On the flight", m.choice ? cw.textBody : cw.successText, "circle-check", `Assigned as ${m.position?.name ?? ""} on send.`]
    : crew && sel !== "new" && m.decision === "add_new" ? ["Not put on the flight", cw.textBody, "circle-minus", "No crew member of this name in Leon. The name stays in the OPS notes."]
    : sel === "new" ? ["Added as new", cw.textBody, "user-plus", crew ? `A new Leon crew account, without sign-in. ${m.position ? `Assigned as ${m.position.name}; Leon may refuse a member without a rating.` : ""}` : "A new person is created in Leon on send."]
    : m.decision === "same_person" && !m.choice ? ["Same person", cw.successText, "circle-check", "Date of birth and passport agree. Linked to this Leon record."]
    : m.decision === "add_new" ? ["New in Leon", cw.textBody, "user-plus", kind === "crew" ? "No one in Leon by this name. Adding is optional for crew." : "No one in Leon by this name. Added on send."]
    : sel ? ["Record chosen", cw.textBody, "circle-check", "Linked to the chosen record. The others stay in Leon as they are."]
    : differs ? ["Details differ", cw.warningText, "circle-alert", "The name matches, the details do not all agree. Pick the record, or add as new."]
    : ["Choose one", cw.warningText, "circle-help", `${m.candidates.length} records in Leon could be this person. Pick one, or add as new.`];
  const line = `DOB ${r.dob ?? M.dob} · ${r.nationality ?? "—"} · Passport ${r.passport ?? M.pp} · exp ${r.expiry ?? M.dob}`;
  const radio = (on: boolean) => ({ flex: "none", width: 16, height: 16, borderRadius: "50%", border: on ? `5px solid ${cw.primary}` : `1px solid ${cw.borderStrong}`, background: cw.bgSurface, boxSizing: "border-box" as const });
  const cell = (text: string | null | undefined, state: string | undefined) => { const d = state === "differs"; return <span style={{ fontFamily: MONO, fontWeight: 500, color: d ? cw.warningText : cw.textBody, background: d ? cw.warningTint : "transparent", padding: d ? "0 4px" : 0 }}>{text ?? "—"}{d ? " ≠" : ""}</span>; };
  const optBtn = { fontFamily: "inherit", fontSize: 13, width: "100%", minHeight: 40, padding: "4px 0", display: "grid", gridTemplateColumns: "24px minmax(0,1fr)", columnGap: 8, alignItems: "start", background: "none", border: "none", textAlign: "left" as const, color: cw.text, cursor: editable ? "pointer" : "default" };
  return (
    <div data-v2="person-row" data-kind={kind} data-row={n} data-decision={m?.decision ?? ""} data-open={open ? "1" : "0"} style={{ display: "grid", gridTemplateColumns: PGRID, columnGap: 24, alignItems: "start", padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, background: open ? cw.warningTint : "transparent" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
        <span style={{ display: "flex", alignItems: "baseline", gap: 8 }}><span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, color: cw.textMuted, width: 32, flex: "none" }}>{(r.role ?? (kind === "crew" ? "CREW" : "PAX")).slice(0, 4).toUpperCase()}</span><span style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{r.name ?? ([r.surname, r.given].filter(Boolean).join(" ") || "••••••••")}</span></span>
        <span style={{ paddingLeft: 40, fontFamily: MONO, fontSize: 11, fontWeight: 500, lineHeight: 1.6, color: cw.textMuted, background: shown ? cw.warningTint : "transparent" }}>{line}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        {m && m.candidates.length === 0 && <span style={{ paddingTop: 2, color: cw.textMuted }}>No match by name in Leon.</span>}
        {m?.candidates.map((cnd, j) => (
          <button key={cnd.id} type="button" role="radio" aria-checked={sel === cnd.id} disabled={!editable} className="ag-focus" data-v2="candidate" onClick={() => void choose(m, { use: cnd.id })} style={{ ...optBtn, borderTop: j ? `1px solid ${cw.divider}` : "none" }}>
            <span style={{ ...radio(sel === cnd.id), marginTop: 4 }} />
            <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 16px" }}><span style={{ fontWeight: 600 }}>{cnd.masked.name}</span>{cell(cnd.masked.dateOfBirth, cnd.agrees.dateOfBirth)}{cell(cnd.masked.nationality, cnd.agrees.nationality)}{cell(cnd.masked.passport, cnd.agrees.passportNumber)}{cnd.masked.passportExpiry !== undefined || cnd.agrees.passportExpiry === "differs" ? cell(cnd.masked.passportExpiry ?? "expiry", cnd.agrees.passportExpiry) : null}</span>
              <span style={{ fontSize: 11, color: cw.textMuted }}>Leon{cnd.masked.lastUsed ? ` · ${cnd.masked.lastUsed}` : ""}{cnd.strong ? " · date of birth and passport agree" : cnd.conflicts.length ? ` · differs: ${cnd.conflicts.map((k) => ({ dateOfBirth: "date of birth", passportNumber: "passport number", passportExpiry: "passport expiry", nationality: "nationality" } as Record<string, string>)[k] ?? k).join(", ")}` : ""}</span>
            </span>
          </button>
        ))}
        {m && (m.candidates.length > 0 || crew) && m.addNew.allowed && (
          <button type="button" role="radio" aria-checked={sel === "new"} disabled={!editable} className="ag-focus" data-v2="add-new" onClick={() => (crew ? setAdding(true) : void choose(m, { addNew: true }))} style={{ ...optBtn, alignItems: "center", borderTop: `1px solid ${cw.divider}` }}><span style={radio(sel === "new")} /><span style={{ fontWeight: 600 }}>Add as new person in Leon</span></button>
        )}
        {m && crew && !m.addNew.allowed && m.addNew.why && <span data-v2="add-new-why" style={{ padding: "8px 0 8px 32px", color: cw.textMuted, lineHeight: 1.5 }}>A new crew member cannot be added from here. {m.addNew.why}</span>}
        {m && crew && adding && editable && <NewCrew positions={positions} adep={adep} current={m.position ?? null} onCancel={() => setAdding(false)} onSave={async (v) => { await choose(m, { addNew: true, ...v }); setAdding(false); }} />}
        {m && linked && positions.length > 0 && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0 4px 32px", color: cw.textBody }}>Position
            <select data-v2="crew-position" aria-label={`Position, crew ${n}`} className="ag-focus" disabled={!editable} value={m.position?.posNid ?? ""} onChange={(e) => { if (e.target.value) void choose(m, { use: sel as string, posNid: Number(e.target.value) }); }} style={{ ...SELECT, borderColor: m.position ? cw.borderControl : cw.warning }}>
              {!m.position && <option value="">Choose</option>}{positions.map((p) => <option key={p.posNid} value={p.posNid}>{p.name}</option>)}
            </select>
          </label>
        )}
        {m && m.addNew.optional && (
          <button type="button" role="radio" aria-checked={sel === "skip"} disabled={!editable} className="ag-focus" data-v2="skip-person" onClick={() => void choose(m, { skip: true })} style={{ ...optBtn, alignItems: "center", borderTop: `1px solid ${cw.divider}` }}><span style={radio(sel === "skip")} /><span style={{ fontWeight: 600 }}>Do not add to Leon</span></button>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 2 }}>
        <span data-v2="person-result" style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, color: R[1] }}><Icon name={R[2]} size={16} color={R[1]} />{R[0]}</span>
        <span style={{ color: cw.textMuted, lineHeight: 1.5 }}>{m?.reason && (open || !R[3]) ? m.reason : R[3]}</span>
      </div>
    </div>
  );
}

// ════════════════════════════════ 2.7 Already in Leon ════════════════════════════════
const CGRID = "168px minmax(0,1fr) minmax(0,1fr) 96px";
const UGRID = "96px 168px minmax(0,1fr) minmax(0,1fr)";
export type UpdatePlan = { legs: { legIndex: number; ref: string; name: string; changes: V2Change[]; removeOtherCrew?: boolean }[] };
/** One change as two cells: what Leon has now, and what the update does. Lists say what is added and taken off. */
export function changeWords(c: V2Change): { from: string | null; to: string } {
  if (c.kind === "services") { const add = Array.isArray(c.added) ? c.added : [], off = Array.isArray(c.removed) ? c.removed : []; return { from: off.length ? off.join(", ") : c.from ?? null, to: [add.length ? `+ ${add.join(", ")}` : null, off.length ? `taken off: ${off.join(", ")}` : null].filter(Boolean).join(" · ") || (c.to ?? "—") }; }
  if (c.kind === "people") { const n = (v: unknown) => (typeof v === "number" ? v : 0); const bits = [n(c.added) ? `${n(c.added)} added` : null, n(c.removed) ? `${n(c.removed)} taken off` : null, n(c.moved) ? `${n(c.moved)} in another position` : null, n(c.created) ? `${n(c.created)} new in Leon` : null].filter(Boolean); return { from: c.from ?? null, to: [c.to, bits.join(", ")].filter(Boolean).join(" · ") || "—" }; }
  return { from: c.from ?? null, to: c.to ?? "—" };
}
/** What stays in Leon although the request no longer asks for it, with the reason for each. */
export const staysOf = (changes: V2Change[]) => changes.flatMap((c) => (Array.isArray(c.stays) ? c.stays : []));
export const otherCrewOf = (changes: V2Change[]) => { const c = changes.find((x) => x.key === "crew"); return c && typeof c.stays === "number" ? c.stays : 0; };

/** The matches Leon holds for this request's legs (read-only). null = the service has no v2 routes. */
export function useLeonMatches(id: string, enabled: boolean, reloadKey: string) {
  const [m, setM] = useState<V2Matches | null | undefined>(undefined);
  useEffect(() => { if (!enabled) return; let live = true; intakeApi.v2Matches(id).then((d) => { if (live) setM(d); }).catch(() => { if (live) setM(null); }); return () => { live = false; }; }, [id, enabled, reloadKey]);
  return m;
}
export function bestMatches(m: V2Matches | null | undefined): { legIndex: number; match: V2Match }[] {
  return (m?.legs ?? []).filter((l) => l.matches.length > 0).map((l) => ({ legIndex: l.legIndex, match: l.matches[0] }));
}

export function AlreadyInLeon({ detail, apply, matches, updating, setUpdating }: { detail: RequestDetail; apply: Apply; matches: V2Matches | null | undefined; updating: UpdatePlan | null; setUpdating: (u: UpdatePlan | null) => void }) {
  const state = useV2State();
  const d = detail.request.duplicate!; const [busy, setBusy] = useState<string | null>(null);
  const best = bestMatches(matches);
  const trips = [...new Set((best.length ? best.map((b) => b.match.tripNumber) : d.leonTrips ?? d.matches.map((x) => x.leon.tripNumber ?? null)).filter(Boolean))] as string[];
  const tripName = trips.length === 1 ? `trip ${trips[0]}` : trips.length ? `trips ${trips.join(", ")}` : tripWord(d.tripNumber);
  const act = async (action: "close" | "not_duplicate") => { setBusy(action); await apply({ op: "duplicate", action }); setBusy(null); };
  const partial = best.map((b) => b.match.partial).find(Boolean) ?? null;
  const canUpdate = !!state?.writes && best.length > 0 && !partial;
  const whyNot = !state ? "The Leon side of this page is not available." : !state.writes ? `Updating a flight from here is not switched on yet: it is being proven in Leon’s sandbox first. Until then update ${tripName} in Leon by hand, or create new.` : !best.length ? "Leon’s flights could not be matched leg by leg, so there is nothing to update from here." : partial ? `Leon could not be read in full, so the change list is incomplete and cannot be confirmed: ${partial}` : null;

  if (updating) {
    const rows = updating.legs.flatMap((l) => l.changes.map((c) => ({ leg: l.legIndex + 1, ...c })));
    return (
      <section data-v2="dup-update" data-anchor="dup" style={{ ...SECTION, borderColor: cw.primaryTintBorder }}>
        <div style={{ padding: 16, display: "flex", gap: 12, alignItems: "flex-start" }}>
          <Icon name="refresh-cw" size={20} color={cw.textLink} />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4, maxWidth: 760 }}>
            <span style={TITLE}>Updating <span style={{ fontFamily: MONO }}>{tripName}</span> in Leon</span>
            <span style={{ lineHeight: 1.5, color: cw.textBody }}>No new flights will be created. These are the changes Leon will get when you send. Everything else in the trip stays as it is.</span>
          </div>
          <Btn icon="arrow-left" onClick={() => setUpdating(null)}>Back to the comparison</Btn>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: UGRID, columnGap: 16, padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, ...HEADROW }}><span>Leg</span><span>Field</span><span>In Leon now</span><span>After update</span></div>
        {rows.map((r, i) => (
          <div key={i} data-v2="update-row" style={{ display: "grid", gridTemplateColumns: UGRID, columnGap: 16, alignItems: "center", minHeight: 36, padding: "4px 16px", borderTop: `1px solid ${cw.divider}` }}>
            <span style={{ fontFamily: MONO, fontWeight: 500, color: cw.textMuted }}>Leg {r.leg}</span><span style={{ color: cw.textBody }}>{r.label}</span>
            <span style={{ fontFamily: MONO, fontWeight: 500, color: cw.textMuted, textDecoration: changeWords(r).from ? "line-through" : "none" }}>{changeWords(r).from ?? "—"}</span><span style={{ fontFamily: MONO, fontWeight: 600 }}>{changeWords(r).to}</span>
          </div>
        ))}
        {updating.legs.map((l) => { const stays = staysOf(l.changes), others = otherCrewOf(l.changes); return (stays.length || others || l.removeOtherCrew) ? (
          <div key={`s${l.legIndex}`} data-v2="stays" style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, background: cw.bgSunken, display: "flex", flexDirection: "column", gap: 4 }}>
            {stays.map((x) => <span key={x.label} style={{ color: cw.textBody }}><span style={{ fontWeight: 600 }}>Leg {l.legIndex + 1}: {x.label} stays in Leon.</span> {x.why}</span>)}
            {(others > 0 || l.removeOtherCrew) && (
              <label data-v2="remove-other-crew" style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer", color: cw.textBody, lineHeight: 1.5 }}>
                <input type="checkbox" className="ag-focus" checked={!!l.removeOtherCrew} onChange={(e) => setUpdating({ legs: updating.legs.map((y) => (y.legIndex === l.legIndex ? { ...y, removeOtherCrew: e.target.checked } : y)) })} style={{ width: 16, height: 16, marginTop: 2 }} />
                <span><span style={{ fontWeight: 600 }}>Leg {l.legIndex + 1}: also take off the {others ? `${plural(others, "crew member")} ` : "crew "}someone else put on this flight.</span> They are not in this request, and the agent did not assign them. Left alone unless you tick this.</span>
              </label>
            )}
          </div>) : null; })}
        <div style={{ padding: "12px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>{rows.length === 0 ? "Nothing differs: Leon already has these values." : "Every other field is the same in Leon and stays unchanged."} The chosen services and permits of these legs go too.{rows.some((r) => r.kind === "people") ? "" : " Crew and passengers stay as they are in Leon."}</div>
      </section>
    );
  }
  return (
    <section data-v2="dup-found" data-anchor="dup" role="alert" style={{ ...SECTION, borderColor: cw.dangerBorder }}>
      <div style={{ padding: 16, display: "flex", gap: 12, alignItems: "flex-start" }}>
        <Icon name="copy" size={20} color={cw.dangerText} />
        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: 760 }}>
          <span style={TITLE}>Already in Leon: <span style={{ fontFamily: MONO }} data-leon-trip="">{tripName}</span></span>
          <span style={{ lineHeight: 1.5, color: cw.textBody }}>{d.matches.length === 1 ? "A leg matches a flight" : `${d.matches.length} legs match flights`} in {tripName}{d.matches[0]?.why ? ` (${d.matches[0].why})` : ""}. Creating {d.matches.length === 1 ? "it" : "them"} again would make duplicates. Update the trip instead, unless this really is a different flight.</span>
        </div>
      </div>
      {d.rows.length > 0 && <div style={{ display: "grid", gridTemplateColumns: CGRID, columnGap: 16, padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, ...HEADROW }}><span>Field</span><span>This request</span><span>Leon · {tripName}</span><span /></div>}
      {d.rows.map((x, i) => (
        <div key={i} data-v2="dup-row" style={{ display: "grid", gridTemplateColumns: CGRID, columnGap: 16, alignItems: "center", minHeight: 36, padding: "4px 16px", borderTop: `1px solid ${cw.divider}`, background: x.differs ? cw.diffTint : "transparent" }}>
          <span style={{ color: cw.textBody }}>{x.field}</span><span style={{ fontFamily: MONO, fontWeight: 500 }}>{x.mine}</span><span style={{ fontFamily: MONO, fontWeight: 500, color: x.differs ? cw.diffText : cw.textMuted }}>{x.theirs}</span>
          <span>{x.differs ? <Word color={cw.diffText}>DIFFERS</Word> : null}</span>
        </div>
      ))}
      <div style={{ padding: "12px 16px", borderTop: `1px solid ${cw.border}`, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Btn variant="primary" icon="refresh-cw" disabled={!canUpdate || busy !== null} title={whyNot ?? undefined} data-v2="update-existing"
          onClick={() => setUpdating({ legs: best.map((b) => ({ legIndex: b.legIndex, ref: b.match.ref, name: b.match.name, changes: b.match.changes })) })}>Update existing flight</Btn>
        <Btn iconAfter="arrow-up-right" disabled title="No link to Leon is set up for this operator">Open in Leon</Btn>
        <Btn disabled={busy !== null} busy={busy === "not_duplicate"} onClick={() => void act("not_duplicate")} data-v2="not-duplicate">{busy === "not_duplicate" ? "Saving…" : "Not a duplicate · create new"}</Btn>
        <span style={{ flex: 1 }} />
        <Btn variant="ghost" disabled={busy !== null} busy={busy === "close"} onClick={() => void act("close")} title="Closes the request: you update Leon by hand" data-v2="dup-close">{busy === "close" ? "Closing…" : "Close · I will update Leon by hand"}</Btn>
      </div>
      {whyNot && <div data-v2="update-why-not" style={{ padding: "0 16px 12px", color: cw.textBody, lineHeight: 1.5 }}>{whyNot}</div>}
    </section>
  );
}

// ════════════════════════════════ The read-back ════════════════════════════════
/** What Leon holds after a send or an update, read back service by service. Anything that did not land is red and says
 *  what to do. Shown only when the service has a result (the v2 writes were on); nothing here is assumed. */
export function ReadBack({ detail, reloadKey }: { detail: RequestDetail; reloadKey: string }) {
  const [legs, setLegs] = useState<V2ResultLeg[]>([]); const id = detail.request.id; const state = useV2State();
  useEffect(() => { if (!state) return; let live = true; intakeApi.v2Result(id).then((r) => { if (live) setLegs(r.legs ?? []); }).catch(() => { if (live) setLegs([]); }); return () => { live = false; }; }, [id, reloadKey, state]);
  if (!legs.length) return null;
  const bad = legs.some((l) => l.notLanded.length > 0 || !["in_leon", "updated"].includes(l.flight?.state ?? ""));
  const row = (key: string, what: string, landed: boolean, words: string | null) => (
    <div key={key} data-v2="landed-row" data-landed={landed ? "1" : "0"} style={{ display: "grid", gridTemplateColumns: "24px minmax(0,1fr) minmax(0,1fr)", columnGap: 16, alignItems: "center", minHeight: 36, padding: "4px 16px", borderTop: `1px solid ${cw.divider}`, background: landed ? "transparent" : cw.dangerTint }}>
      <Icon name={landed ? "circle-check" : "circle-x"} size={16} color={landed ? cw.successText : cw.dangerText} /><span style={{ fontWeight: landed ? 500 : 600 }}>{what}</span>
      <span style={{ color: landed ? cw.textMuted : cw.dangerText }}>{landed ? words ?? "In Leon, read back" : `NOT in Leon. ${words ?? ""} Add it in Leon by hand.`}</span>
    </div>
  );
  return (
    <section data-v2="read-back" aria-label="What Leon holds now" style={{ ...SECTION, borderColor: bad ? cw.dangerBorder : cw.border }}>
      <div style={{ padding: "12px 16px", display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}><span style={TITLE}>What Leon holds now</span><span style={{ color: bad ? cw.dangerText : cw.textMuted, fontWeight: bad ? 600 : 400 }}>{bad ? "Something did not land: see the red lines." : "Every chosen service and permit was read back from Leon."}</span></div>
      {legs.map((l) => (
        <div key={l.legIndex}>
          <div style={{ minHeight: 32, padding: "4px 16px", display: "flex", alignItems: "center", gap: 12, background: cw.bgSunken, borderTop: `1px solid ${cw.divider}` }}><span style={HEADROW}>Leg {l.legIndex + 1}</span><span data-leon-trip="" style={{ fontFamily: MONO, fontWeight: 600 }}>{l.name}</span><span style={{ color: cw.textMuted }}>{l.mode === "update" ? "updated" : "created"}{l.at ? ` · ${hmZ(l.at)}` : ""}</span></div>
          {!["in_leon", "updated"].includes(l.flight?.state ?? "") && row(`f${l.legIndex}`, "The flight", false, l.flight?.state === "unknown" ? "Leon did not answer: check the flight there first." : l.flight?.error ?? "")}
          {l.services.map((s) => row(s.key, s.label, s.landed, s.error))}
          {l.permits.map((p, i) => row(`${p.key}-${i}`, `${p.permitType === "landing" ? "Landing" : "Overflight"} permit · ${p.country}`, p.landed, p.landed ? `Permit record in Leon${p.number ? `, number ${p.number}` : ", no number yet"}` : p.error))}
          {(l.removed ?? []).map((x, i) => (x.gone ? row(`r${i}`, `${x.label} · taken off`, true, "No longer on the flight, read back") : row(`r${i}`, `${x.label} · should have been taken off`, false, x.error ?? "Still on the flight.")))}
          {l.people?.crew && row("crew", "Crew", !l.people.crew.error && (l.people.crew.assigned ?? 0) >= (l.people.crew.wanted ?? 0), l.people.crew.error ?? [`${l.people.crew.assigned ?? 0} of ${l.people.crew.wanted ?? 0} assigned`, l.people.crew.waiting ? `${l.people.crew.waiting} not put on the flight: no choice or no position` : null].filter(Boolean).join(" · "))}
          {l.people?.pax && row("pax", "Passengers", !l.people.pax.error && (l.people.pax.sent ?? 0) >= (l.people.pax.wanted ?? 0), l.people.pax.error ?? `${l.people.pax.sent ?? 0} of ${l.people.pax.wanted ?? 0} on the list`)}
          {(l.stays ?? []).map((x, i) => <div key={`st${i}`} style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textBody }}>{x.label} stays in Leon. {x.why}</div>)}
          {l.services.length + l.permits.length === 0 && <div style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>No service or permit was chosen for this leg.</div>}
          {l.notification && l.notification.state !== "sent" && <div style={{ padding: "8px 16px", borderTop: `1px solid ${cw.divider}`, color: cw.textMuted }}>New-flight e-mail: not sent by Leon for this flight. {l.notification.words}</div>}
        </div>
      ))}
    </section>
  );
}
