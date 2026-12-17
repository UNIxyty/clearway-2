// A flight's service status on the phone (design "Mobile Open Flight v4"): the Services row and the Service status
// sheet. What is drawn is the shared pair ServiceStatusBar / ServiceStatusList (components/ServiceStatus.jsx) in the
// phone's colours, from the server's FILTERED list (shared/service-status.mjs): the client's desk panel shows the same.
// No staff code here: a client's browser loads this file.
import { ServiceStatusBar, ServiceStatusList } from '../../components/ServiceStatus';
import { Icon } from '../icons';
import { MONO, Msg, Sheet, c } from '../kit';
import { hm, msOf } from './util';

export const SERVICE_TONE = { text: c('t1'), body: c('t2'), muted: c('t3'), faint: c('t4'), line: c('l1'), ok: c('ok'), warn: c('warn'), bad: c('bad'), mono: 'var(--c-mono)', font: 'var(--c-font)' };

/**
 * The Services row. state: 'loading' | 'failed' | 'ok'. It always stands in the same place so the flight keeps its
 * shape; with no services it has no chevron and opens nothing.
 */
export function ServicesRow({ state, filtered, onOpen, onRetry }) {
  if (state === 'ok') {
    const has = (filtered?.items || []).length + (filtered?.notApplicable || []).length > 0;
    return (
      <div data-open-services="" data-services-state={has ? 'ok' : 'none'}>
        <ServiceStatusBar counts={filtered?.counts} tone={SERVICE_TONE} onOpen={has ? onOpen : null} chevron={<Icon name="chevron-right" size={16} color={c('t4')} style={{ flex: 'none' }} />} />
      </div>
    );
  }
  const inner = (
    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 0' }}>
      <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.08em', color: c('t3') }}>SERVICES</span>
      <span style={{ fontSize: 13, lineHeight: 1.4, fontWeight: state === 'failed' ? 600 : 400, color: c(state === 'failed' ? 'bad' : 't3') }}>{state === 'failed' ? 'Couldn’t read · Try again' : 'Reading…'}</span>
    </span>
  );
  const style = { width: '100%', minHeight: 56, borderBottom: `1px solid ${c('l1')}`, display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left' };
  return state === 'failed'
    ? <button type="button" className="cw3-press" data-open-services="" data-services-state="failed" onClick={onRetry} style={style}>{inner}</button>
    : <div data-open-services="" data-services-state="loading" style={style}>{inner}</div>;
}

/** The Service status sheet: flight and route in the head, the filtered list, "N not applicable · Show" at the end. */
export function ServicesSheet({ p, filtered, at, failedAgain, onClose }) {
  const items = filtered?.items || [];
  const read = msOf(at);
  const sub = [`${items.length} ${items.length === 1 ? 'service' : 'services'}`, Number.isFinite(read) ? `read ${hm(read)}Z` : ''].filter(Boolean).join(' · ');
  const empty = items.length === 0 && !(filtered?.notApplicable || []).length;
  return (
    <Sheet name="services" title={<span data-services-route="" style={{ ...MONO, fontSize: 16, fontWeight: 700 }}>{p.cs} · {p.adep} → {p.ades}</span>} sub={sub} height="88%" onClose={onClose}>
      {failedAgain ? <div role="alert" style={{ padding: '12px 16px', fontSize: 13, lineHeight: 1.45, color: c('bad'), borderBottom: `1px solid ${c('l1')}` }}>Couldn’t read it again. This is the last answer.</div> : null}
      {empty ? <Msg data-services-none="" title="No services requested" body={`Nothing has been asked for on ${p.cs} yet.`} />
        : <ServiceStatusList services={{ ...filtered, route: { adep: p.adep, ades: p.ades } }} tone={SERVICE_TONE} pad={16} big />}
      <div style={{ height: 24 }} />
    </Sheet>
  );
}
