"use client";

// Flight Intake v2 (design "Flight Intake v2", 08 Dec 2026): the page's shared pieces. One control size: every
// button, input, picker and segmented control is 36 px tall. Colour is for status only: green done or matched, amber
// to choose or check, red wrong or blocking, violet (--cw-diff-*) for a difference against Leon.

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../ui/primitives";
import { Tooltip } from "./controls";
import { cw } from "@/lib/portal-tokens";

export const MONO = "'IBM Plex Mono', ui-monospace, monospace";
export const SECTION: CSSProperties = { border: `1px solid ${cw.border}`, borderRadius: 8, background: cw.bgSurface, position: "relative" };
export const HEADROW: CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: "0.08em", color: cw.textMuted, textTransform: "uppercase" };
export const TITLE: CSSProperties = { fontSize: 16, fontWeight: 600 };

type BtnProps = { children: ReactNode; onClick?: () => void; icon?: string; iconAfter?: string; variant?: "secondary" | "primary" | "danger-text" | "ghost" | "dashed"; disabled?: boolean; busy?: boolean; title?: string; ariaExpanded?: boolean; ariaHaspopup?: "dialog" | "listbox" | "menu"; style?: CSSProperties; "data-v2"?: string; autoFocus?: boolean };
/** The one button of the page: 36 px, 8 px corners, 13 px semibold. A disabled one says why in its title. */
export function Btn({ children, onClick, icon, iconAfter, variant = "secondary", disabled, busy, title, ariaExpanded, ariaHaspopup, style, autoFocus, ...rest }: BtnProps) {
  const off = disabled || busy;
  const look: CSSProperties = variant === "primary" ? { background: off ? cw.border : cw.primary, borderColor: off ? cw.border : cw.primary, color: off ? cw.textMuted : cw.textOnPrimary }
    : variant === "danger-text" ? { background: "transparent", borderColor: "transparent", color: cw.dangerText }
    : variant === "ghost" ? { background: "transparent", borderColor: "transparent", color: cw.textBody }
    : variant === "dashed" ? { background: "transparent", borderStyle: "dashed", borderColor: cw.borderStrong, color: cw.textBody }
    : { background: cw.bgSurface, borderColor: cw.borderControl, color: cw.text };
  const ic = variant === "primary" ? (off ? cw.textMuted : cw.textOnPrimary) : variant === "danger-text" ? cw.dangerText : cw.textMuted;
  const button = (described?: string) => (
    <button type="button" aria-describedby={described} className={`ag-focus v2-btn v2-btn-${variant}`} onClick={off ? undefined : onClick} disabled={off} aria-busy={busy || undefined} aria-expanded={ariaExpanded} aria-haspopup={ariaHaspopup} autoFocus={autoFocus} data-v2={rest["data-v2"]}
      style={{ fontFamily: "inherit", height: 36, padding: variant === "primary" ? "0 16px" : "0 12px", borderRadius: 8, borderWidth: 1, borderStyle: "solid", display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, cursor: off ? "not-allowed" : "pointer", whiteSpace: "nowrap", opacity: off && variant !== "primary" ? 0.6 : 1, ...look, ...style }}>
      {icon && <Icon name={icon} size={16} color={ic} />}{children}{iconAfter && <Icon name={iconAfter} size={16} color={ic} />}
    </button>
  );
  // why a button is off, in our own tip (never a native title: it hides from touch and keyboard)
  return title ? <Tooltip label={title}>{(h) => <span onMouseEnter={h.onMouseEnter} onMouseLeave={h.onMouseLeave} onFocus={h.onFocus} onBlur={h.onBlur} style={{ display: "inline-flex" }}>{button(h["aria-describedby"])}</span>}</Tooltip> : button();
}

/** A segmented choice, 36 px: Provide · To confirm · Decline, ADEP · ADES, Landing · Overflight. */
export function Seg<T extends string>({ options, value, onChange, label, disabled, warn, grow }: { options: { value: T; label: string; code?: string | null; tone?: string }[]; value: T | null; onChange: (v: T) => void; label: string; disabled?: boolean; warn?: boolean; grow?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} style={{ flex: grow ? 1 : "none", display: "flex", height: 36, borderRadius: 8, border: `1px solid ${warn ? cw.warning : cw.borderControl}`, overflow: "hidden", opacity: disabled ? 0.6 : 1 }}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} disabled={disabled} className="ag-focus v2-seg" onClick={() => onChange(o.value)}
            style={{ fontFamily: "inherit", flex: grow ? 1 : "none", padding: "0 12px", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, border: "none", borderLeft: i ? `1px solid ${cw.borderControl}` : "none", background: on ? cw.bgActive : "transparent", color: on ? (o.tone ?? cw.text) : cw.textMuted, fontSize: 13, fontWeight: on ? 700 : 500, cursor: disabled ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}>
            {o.label}{o.code ? <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, opacity: 0.8 }}>{o.code}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** A popup that closes on Escape and on a click outside it. */
export function Popup({ onClose, children, style, label }: { onClose: () => void; children: ReactNode; style?: CSSProperties; label: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    const t = setTimeout(() => document.addEventListener("mousedown", down), 0);
    document.addEventListener("keydown", key, true);
    return () => { clearTimeout(t); document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key, true); };
  }, [onClose]);
  return <div ref={ref} role="dialog" aria-label={label} style={{ position: "absolute", zIndex: 40, border: `1px solid ${cw.borderStrong}`, borderRadius: 8, background: cw.bgRaised, boxShadow: cw.shadowPop, ...style }}>{children}</div>;
}

/** A centred dialog over a scrim (the two steps before Leon). */
export function Modal({ onClose, children, width, label, accent }: { onClose: (() => void) | null; children: ReactNode; width: number; label: string; accent?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && onClose) { e.stopPropagation(); onClose(); } };
    document.addEventListener("keydown", key, true); return () => document.removeEventListener("keydown", key, true);
  }, [onClose]);
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
      <div onClick={onClose ?? undefined} style={{ position: "absolute", inset: 0, background: cw.bgScrim }} />
      <div role="dialog" aria-modal="true" aria-label={label} style={{ position: "relative", width, maxWidth: "100%", maxHeight: "100%", border: `1px solid ${accent ? cw.primaryTintBorder : cw.borderStrong}`, borderRadius: 8, background: cw.bgRaised, display: "flex", flexDirection: "column", fontSize: 13 }}>{children}</div>
    </div>
  );
}

/** The small word in front of a check: FROM LEON, MISMATCH, CONVERTED, EDITED. */
export function Word({ children, color }: { children: ReactNode; color: string }) {
  return <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", color }}>{children}</span>;
}

export const V2_CSS = `
  .v2-btn-secondary:hover:not(:disabled) { background: ${cw.bgHover} !important; }
  .v2-btn-primary:hover:not(:disabled) { background: ${cw.primaryHover} !important; }
  .v2-btn-danger-text:hover:not(:disabled) { background: ${cw.dangerTint} !important; }
  .v2-btn-ghost:hover:not(:disabled), .v2-btn-dashed:hover:not(:disabled) { background: ${cw.bgHover} !important; }
  .v2-seg:hover:not(:disabled):not([aria-checked="true"]) { background: ${cw.bgHover} !important; }
  .v2-row:hover { background: ${cw.bgHover}; }
  .v2-pick:hover { border-color: ${cw.borderStrong} !important; }
`;
