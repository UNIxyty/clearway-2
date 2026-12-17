// A flight's service status as the phone and the client view show it (2026-12-13; the look of the design "Mobile Open
// Flight v4", 2026-12-14): the SERVICES bar and the list of the sheet. Everything drawn here is the FILTERED result
// (shared/service-status.mjs, built on the server): a label, a status word from a fixed vocabulary, cleaned lines, and
// permits by country, number and status. No Leon group label, no request number, no note prefix, no hidden item.
// This file names NO colour and no token of its own: every colour and font comes in through `tone` (the phone's palette
// from phone/core/Flight.jsx; the client surface's portal tokens from client/ClientFlight.jsx). It is used by the
// client surface and the phone, never by the wall display, and imports nothing of the console.
//   tone = { text, body, muted, faint, line, ok, warn, bad, mono, font? }   (bad falls back to warn, faint to muted)
import { useEffect, useState } from 'react';
import { buildApiUrl } from '../services/timelineApi';

const tn = (tone) => ({ ...tone, bad: tone.bad || tone.warn, faint: tone.faint || tone.muted, font: tone.font || 'inherit' });
// the design's colours: in process is the alarming one, pending (and requested) the warning, confirmed the good one
const STATE_TONE = { confirmed: 'ok', pending: 'warn', in_process: 'bad' };
const STATE_WORD = { confirmed: 'Confirmed', pending: 'Pending', in_process: 'In process' };
const wordOf = (x) => x.word || STATE_WORD[x.state] || 'Pending';
const toneOf = (x, t) => (x.word === 'Acknowledged' ? t.body : t[STATE_TONE[x.state] || 'warn']);
/** "Handling ADES" on a flight to UTDD reads "Handling (UTDD)", as the design writes it. */
const nameOf = (i, route) => { const code = i.where === 'ADEP' ? route?.adep : i.where === 'ADES' ? route?.ades : null; return code ? `${i.label.replace(/\s*[-·(]?\s*\b(ADEP|ADES)\b\)?/i, '').trim()} (${code})` : i.label; };

/** Reads one flight's service status when `enabled` (a client: only with the Service status switch). */
export function useServiceStatus(flightNid, oprId, enabled = true) {
  const [st, setSt] = useState({ state: enabled ? 'loading' : 'off', services: null, at: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled || !flightNid) { setSt({ state: 'off', services: null, at: null }); return undefined; }
    let stop = false;
    setSt((x) => ({ ...x, state: 'loading' }));
    const q = new URLSearchParams({ flightNid: String(flightNid) }); if (oprId) q.set('oprId', oprId);
    fetch(buildApiUrl(`/api/flight-services?${q}`), { credentials: 'same-origin', cache: 'no-store' })
      .then(async (r) => { const j = await r.json().catch(() => null); if (!r.ok || j?.ok === false || !j?.filtered) throw new Error('services not read'); return j; })
      .then((j) => { if (!stop) setSt({ state: 'ok', services: j.filtered, at: j.readAt || null }); })
      .catch(() => { if (!stop) setSt({ state: 'failed', services: null, at: null }); });
    return () => { stop = true; };
  }, [flightNid, oprId, enabled, n]);
  return { ...st, reload: () => setN((x) => x + 1) };
}

/** The words of the bar: "2 In process · 1 Pending · 3 Confirmed" (zero counts left out), "✓ All confirmed", "No services". */
export function serviceBarParts(counts) {
  const c = counts || { confirmed: 0, pending: 0, inProcess: 0 };
  if (!c.confirmed && !c.pending && !c.inProcess) return [{ key: 'none', text: 'No services', state: null }];
  if (!c.pending && !c.inProcess) return [{ key: 'all', text: '✓ All confirmed', state: 'confirmed' }];
  return [[c.inProcess, 'in_process'], [c.pending, 'pending'], [c.confirmed, 'confirmed']].filter(([n]) => n).map(([n, k]) => ({ key: k, text: `${n} ${STATE_WORD[k]}`, state: k, n }));
}

/** The SERVICES bar. A button with a chevron when `onOpen` is given and there is something to open. `chevron` draws it. */
export function ServiceStatusBar({ counts, onOpen = null, tone, label = 'SERVICES', style = null, chevron = null }) {
  const t = tn(tone);
  const parts = serviceBarParts(counts);
  const has = parts[0].key !== 'none';
  const inner = (
    <>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 0' }}>
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.08em', color: t.muted }}>{label}</span>
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: '0 8px', fontSize: 13, lineHeight: 1.4 }}>
          {parts.map((p, i) => (
            <span key={p.key} style={{ display: 'flex', gap: 8, whiteSpace: 'nowrap' }}>
              {i > 0 && <span aria-hidden style={{ color: t.faint }}>·</span>}
              <span data-service-count={p.key} data-n={p.n ?? ''} style={{ fontWeight: p.state ? 600 : 400, color: p.state ? t[STATE_TONE[p.state]] : t.muted }}>{p.text}</span>
            </span>
          ))}
        </span>
      </span>
      {has && onOpen && chevron}
    </>
  );
  const box = { display: 'flex', alignItems: 'center', gap: 12, width: '100%', minHeight: 56, borderBottom: `1px solid ${t.line}`, textAlign: 'left', color: t.text, fontFamily: t.font, ...(style || {}) };
  return has && onOpen
    ? <button type="button" onClick={onOpen} data-service-bar="" aria-label={`Services: ${parts.map((p) => p.text.replace('✓ ', '')).join(', ')}`} style={{ ...box, background: 'none', borderTop: 0, borderLeft: 0, borderRight: 0, padding: 0, fontSize: 'inherit', cursor: 'pointer' }}>{inner}</button>
    : <div data-service-bar="" style={box}>{inner}</div>;
}

/** The list: each service with its word and lines, permits by country; "N not applicable · Show" at the end.
 *  `pad` is the side padding of a row (the phone sheet: 16, so the row lines run edge to edge); `big` is the phone's
 *  16 px service name (a desk panel keeps 13). */
export function ServiceStatusList({ services, tone, showRoute = false, pad = 0, big = false }) {
  const t = tn(tone);
  const [showNa, setShowNa] = useState(false);
  const items = services?.items ?? []; const na = services?.notApplicable ?? [];
  const r = services?.route;
  return (
    <div data-service-list="" style={{ display: 'flex', flexDirection: 'column', color: t.text, fontFamily: t.font }}>
      {showRoute && r?.adep && r?.ades && <div data-service-route="" style={{ font: `700 16px ${t.mono}`, padding: `0 ${pad}px 8px` }}>{r.adep} → {r.ades}</div>}
      {items.length === 0 && <p style={{ margin: 0, padding: `16px ${pad}px`, fontSize: 13, lineHeight: 1.5, color: t.muted }}>No services are listed for this flight yet.</p>}
      {items.map((i) => {
        const permits = Array.isArray(i.permits) ? i.permits : null;
        return (
          <div key={i.key} data-service-item={i.state} style={{ flex: 'none', padding: `12px ${pad}px`, borderBottom: `1px solid ${t.line}`, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ minWidth: 0, fontSize: big ? 16 : 13, fontWeight: big ? 400 : 600, lineHeight: 1.35 }}>{nameOf(i, r)}</span>
              {!permits?.length && <span data-service-word="" style={{ flex: 'none', fontSize: 13, fontWeight: 600, color: toneOf(i, t), whiteSpace: 'nowrap' }}>{wordOf(i)}</span>}
            </div>
            {!permits?.length && (i.lines ?? []).map((l, k) => <span key={k} data-service-line="" style={{ fontSize: 13, lineHeight: 1.5, color: t.muted, overflowWrap: 'anywhere' }}>{l}</span>)}
            {(permits ?? []).map((p, k) => (
              <div key={k} data-service-permit={p.state} style={{ marginTop: 4, paddingTop: 8, borderTop: `1px solid ${t.line}`, display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', columnGap: 12, rowGap: 4, alignItems: 'baseline' }}>
                <span style={{ fontSize: 13, lineHeight: 1.4 }}>{p.country || 'Country not given'}</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: toneOf(p, t), whiteSpace: 'nowrap' }}>{wordOf(p)}</span>
                <span style={{ gridColumn: '1 / -1', font: p.number ? `400 13px ${t.mono}` : `400 13px ${t.font}`, color: p.number ? t.muted : t.faint, overflowWrap: 'anywhere' }}>{p.number || 'No number yet'}</span>
              </div>
            ))}
          </div>
        );
      })}
      {na.length > 0 && (
        <>
          <button type="button" onClick={() => setShowNa((v) => !v)} aria-expanded={showNa} data-service-na="" style={{ flex: 'none', minHeight: 44, padding: `0 ${pad}px`, display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 0, font: 'inherit', fontSize: 13, color: t.muted, cursor: 'pointer', textAlign: 'left' }}>
            <span>{na.length} not applicable</span><span aria-hidden style={{ color: t.faint }}>·</span><span style={{ fontWeight: 600, color: t.body, textDecoration: 'underline', textUnderlineOffset: 3 }}>{showNa ? 'Hide' : 'Show'}</span>
          </button>
          {showNa && na.map((l, k) => (
            <div key={k} data-service-na-item="" style={{ flex: 'none', minHeight: 32, padding: `0 ${pad}px`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 13, color: t.muted }}>
              <span>{l}</span><span style={{ color: t.faint }}>Not applicable</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Bar and list together, read by itself: the client's desk flight panel. */
export default function ServiceStatus({ flightNid, oprId, enabled = true, tone }) {
  const s = useServiceStatus(flightNid, oprId, enabled);
  const t = tn(tone);
  if (s.state === 'off') return null;
  if (s.state === 'loading' && !s.services) return <p data-service-loading="" style={{ margin: 0, fontSize: 13, color: t.muted }}>Reading the service status…</p>;
  if (s.state === 'failed') return <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.muted }} data-service-failed="">The service status could not be read right now. <button type="button" onClick={s.reload} style={{ background: 'none', border: 0, padding: 0, font: 'inherit', fontWeight: 600, color: t.text, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}>Try again</button></p>;
  return (<><ServiceStatusBar counts={s.services.counts} tone={tone} /><ServiceStatusList services={s.services} tone={tone} /></>);
}
