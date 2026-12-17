"use client";

// Admin › Clients · "Add aircraft" (design "Ops Changes Dec" 03, 2026-12-14): the whole Leon fleet of each operator this
// client has, including aircraft with no flights today, grouped by operator, searchable by registration (with or
// without the hyphen), ICAO type code and type name. Aircraft already granted are ticked, greyed and cannot be picked
// again. The list is the catalogue's (lib/clients/catalogue.ts: the wall's /api/fleet), so only aircraft that exist.
import { useMemo, useState } from "react";
import { Button, Modal } from "@/components/kit";
import MaskIcon from "@/components/portal/Icon";

export type FleetAircraft = { registration: string; oprId: string; operatorName: string; type: string; code?: string };
type ScopeEntry = { kind: "operator" | "registration" | "trip"; value: string };
const bare = (r: string) => String(r ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The operators whose fleets the picker lists: the client's operator grants and the operators of its granted aircraft;
 *  every operator when the client has neither yet (a new request). */
export function pickerOperators(scope: ScopeEntry[], fleet: FleetAircraft[]): Set<string> {
  const ops = new Set<string>();
  for (const e of scope) {
    if (e.kind === "operator") ops.add(e.value.toLowerCase());
    if (e.kind === "registration") { const a = fleet.find((x) => bare(x.registration) === bare(e.value)); if (a) ops.add(a.oprId.toLowerCase()); }
  }
  if (!ops.size) for (const a of fleet) ops.add(a.oprId.toLowerCase());
  return ops;
}

export function FleetPicker({ open, company, fleet, scope, loading, unavailable, onAdd, onClose }: {
  open: boolean; company: string; fleet: FleetAircraft[]; scope: ScopeEntry[]; loading: boolean; unavailable: string | null;
  onAdd: (registrations: string[]) => void; onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const granted = useMemo(() => new Set(scope.filter((e) => e.kind === "registration").map((e) => bare(e.value))), [scope]);
  const wholeOps = useMemo(() => new Set(scope.filter((e) => e.kind === "operator").map((e) => e.value.toLowerCase())), [scope]);
  const ops = useMemo(() => pickerOperators(scope, fleet), [scope, fleet]);
  const mine = useMemo(() => fleet.filter((a) => ops.has(a.oprId.toLowerCase())), [fleet, ops]);
  const needle = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const by = new Map<string, { op: string; oprId: string; all: FleetAircraft[] }>();
    for (const a of mine) { const g = by.get(a.oprId) ?? { op: a.operatorName || a.oprId, oprId: a.oprId, all: [] }; g.all.push(a); by.set(a.oprId, g); }
    const hit = (a: FleetAircraft) => !needle || bare(a.registration).toLowerCase().includes(needle.replace(/-/g, "")) || (a.code ?? "").toLowerCase().includes(needle) || a.type.toLowerCase().includes(needle);
    return [...by.values()].sort((x, y) => x.op.localeCompare(y.op)).map((g) => {
      const added = (a: FleetAircraft) => granted.has(bare(a.registration)) || wholeOps.has(g.oprId.toLowerCase());
      return { ...g, addedN: g.all.filter(added).length, rows: g.all.filter(hit).sort((x, y) => x.registration.localeCompare(y.registration)).map((a) => ({ a, added: added(a), whole: wholeOps.has(g.oprId.toLowerCase()) })) };
    }).filter((g) => g.rows.length);
  }, [mine, needle, granted, wholeOps]);
  const hitN = groups.reduce((n, g) => n + g.rows.length, 0);
  const chosen = Object.keys(sel).filter((r) => sel[r]);
  const close = () => { setQ(""); setSel({}); onClose(); };
  return (
    <Modal open={open} onClose={close} title={`Add aircraft for ${company}`} width={600}
      actions={<>
        <span className="mr-auto self-center text-[13px] text-cw-text-muted" data-fleet-selected="">{chosen.length ? `${chosen.length} selected` : "Nothing selected"}</span>
        <Button variant="secondary" onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={!chosen.length} onClick={() => { onAdd(chosen); close(); }} data-fleet-add="">{chosen.length ? `Add ${chosen.length} aircraft` : "Add aircraft"}</Button>
      </>}>
      <div className="flex flex-col gap-3" data-fleet-picker="">
        <span className="text-[13px] leading-normal text-cw-text-body">The whole Leon fleet of each operator this client has, including aircraft with no flights today.</span>
        <label className="flex h-9 items-center gap-2 rounded-[8px] border border-cw-border-control bg-cw-bg-surface px-3 focus-within:border-cw-focus">
          <MaskIcon name="search" size={16} className="text-cw-text-muted" />
          <input data-autofocus data-fleet-search="" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Registration or type" aria-label="Search the fleet by registration or type" className="h-[34px] min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-cw-text outline-none placeholder:text-cw-text-placeholder" />
          <span className="font-mono text-[11px] font-medium text-cw-text-muted" data-fleet-count="">{hitN} of {mine.length}</span>
        </label>
        <div className="-mx-6 max-h-[min(520px,50vh)] overflow-auto border-y border-cw-border" role="group" aria-label="Aircraft">
          {loading && <div className="p-6 text-[13px] text-cw-text-body">Reading the fleets…</div>}
          {!loading && unavailable && <div className="p-6 text-[13px] text-cw-text-body" role="status">{unavailable}</div>}
          {!loading && !unavailable && groups.map((g) => (
            <div key={g.oprId} data-fleet-group={g.oprId}>
              <div className="flex h-8 items-center justify-between gap-3 border-b border-cw-divider bg-cw-bg-sunken px-6">
                <span className="min-w-0 truncate text-[11px] font-bold uppercase tracking-[.08em] text-cw-text-muted">{g.op}</span>
                <span className="flex-none font-mono text-[11px] font-medium text-cw-text-muted">LEON FLEET · {g.all.length} · {g.addedN} ADDED</span>
              </div>
              {g.rows.map(({ a, added, whole }) => { const on = Boolean(sel[a.registration]); return (
                <button type="button" key={a.registration} role="checkbox" aria-checked={added || on} disabled={added} data-fleet-row={a.registration} data-added={added ? "1" : "0"}
                  onClick={() => setSel((s) => ({ ...s, [a.registration]: !on }))}
                  className={`grid min-h-[44px] w-full grid-cols-[24px_112px_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-cw-divider px-6 py-1 text-left text-[13px] ${on ? "bg-cw-bg-selected" : ""} ${added ? "cursor-default text-cw-text-muted" : "text-cw-text hover:bg-cw-bg-hover"}`}>
                  <span aria-hidden className={`flex h-4 w-4 items-center justify-center rounded-[4px] border ${added ? "border-cw-border-strong bg-cw-border-strong" : on ? "border-cw-primary bg-cw-primary" : "border-cw-border-strong"} text-cw-text-on-primary`}>{(added || on) && <MaskIcon name="check" size={12} />}</span>
                  <span className="font-mono font-semibold">{a.registration}</span>
                  <span className="min-w-0 truncate">{a.code && a.code !== a.type ? <><span className="font-mono">{a.code}</span> · {a.type}</> : <span className="font-mono">{a.type || a.code || ""}</span>}</span>
                  <span className="whitespace-nowrap text-cw-text-muted">{added ? (whole ? "Operator granted" : "Already added") : ""}</span>
                </button>); })}
            </div>
          ))}
          {!loading && !unavailable && hitN === 0 && <div className="p-6 text-[13px] text-cw-text-body" data-fleet-none="">{needle ? <>No aircraft in these fleets match “{q.trim()}”.</> : "Leon lists no aircraft for these operators."}</div>}
        </div>
      </div>
    </Modal>
  );
}
