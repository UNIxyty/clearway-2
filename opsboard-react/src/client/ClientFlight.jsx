// A flight, as a client reads it (design "Client Portal v3" › flight panel, 2026-11-13: hairline rows, no boxes). The ops
// overlay without the ops parts: status in plain words, the route, the times, weather at both ends, the NOTAMs for the
// flight (read-only, the one NOTAM card), and passengers only when the passengers switch is on. No limitations, no
// important notices, no authority contacts (2026-11-15). There is no checklist, no notes, no names of who checked what, and nothing to edit. Everything comes
// from /api/flight-info, which the wall backend cut to this client before answering.
import { useEffect, useMemo, useState } from 'react';
import { fetchFlightInfo } from '../services/timelineApi';
import { errorText } from '../services/errorText';
import { STATUS_WORD, statusSentence, fetchPassengers } from './clientApi';
import { prepareNotams } from '../../../shared/notam-parse.mjs';
import { notamCardHtml } from '../../../shared/notam-card.mjs';
import '../../../shared/notam-card.css';
import '../../../shared/wx-keywords.css';
import { wxHtml } from '../../../shared/wx-keywords.mjs';
import WxText from '../components/WxText';
import ServiceStatus from '../components/ServiceStatus';
import Icon from './clientIcons';

const SW = { scheduled: 'var(--tl-scheduled)', delayed: 'var(--tl-delayed)', ctot: 'var(--tl-ctot)', airborne: 'var(--tl-flying)', arrived: 'var(--tl-arrived)', cancelled: 'transparent' };

export function StatusChip({ status, word }) {
  return <span className="cwc-status"><span className="cwc-sw" data-status={status} style={{ background: SW[status] || SW.scheduled }} />{word || STATUS_WORD[status] || status}</span>;
}

/** The flight's own facts: route, times (scheduled / estimated / actual), from the pill's record. */
export function useFlightInfo(p) {
  const [info, setInfo] = useState({ state: 'loading', data: null, error: '' });
  useEffect(() => {
    if (!p?.flightNid) { setInfo({ state: 'ok', data: null, error: '' }); return undefined; }
    let stop = false;
    setInfo({ state: 'loading', data: null, error: '' });
    fetchFlightInfo({ flightNid: p.flightNid, oprId: p.oprId })
      .then((d) => { if (!stop) setInfo({ state: 'ok', data: d, error: '' }); })
      .catch((e) => { if (!stop) setInfo({ state: 'failed', data: null, error: errorText(e) }); });
    return () => { stop = true; };
  }, [p?.flightNid, p?.oprId]);
  return info;
}

function TimesTable({ p }) {
  const rows = [
    ['Scheduled', p.etd, p.eta],
    [p.status === 'ctot' ? 'Slot' : 'Estimated', p.depKind !== 'STD' && p.depKind !== 'T/O' ? p.depHm : null, p.arrKind !== 'STA' && p.arrKind !== 'LDG' ? p.arrHm : null],
    ['Actual', p.atdHm, p.ataHm],
  ];
  const canc = p.status === 'cancelled';
  return (
    <div className="cwc-times" data-card="times">
      <div className="cwc-times-head"><span /><span>DEPARTURE</span><span>ARRIVAL</span></div>
      {rows.map(([k, a, b], i) => (
        <div key={k} className={`cwc-times-row${i === 2 ? ' is-actual' : ''}${canc ? ' is-cancelled' : ''}`}><span className="cwc-k">{k}</span><span className={a ? '' : 'is-none'}>{a ? `${a}` : '—'}</span><span className={b ? '' : 'is-none'}>{b ? `${b}` : '—'}</span></div>
      ))}
    </div>
  );
}

const CAT_TOKEN = { VFR: 'success', MVFR: 'info', IFR: 'danger', LIFR: 'danger' };
export function Weather({ icao, role, w }) {
  if (!w || w.error) return <div className="cwc-wx" data-card="weather"><div className="cwc-wx-head"><span className="cwc-icao">{icao}</span><span className="cwc-role">{role}</span></div><p className="cwc-muted">{w?.error || 'No weather on file for this airport right now.'}</p></div>;
  const rows = [
    ['Wind', w.windDegrees != null ? `${String(w.windDegrees).padStart(3, '0')}° ${w.windSpeedKts ?? '—'} kt${w.windGustKts ? ` G${w.windGustKts}` : ''}` : '—'],
    ['Visibility', w.visibilityMeters != null ? (w.visibilityMeters >= 9999 ? '10 km+' : `${Math.round(w.visibilityMeters)} m`) : '—'],
    ['Ceiling', w.ceilingFeet != null ? `${w.ceilingFeet} ft` : 'None'],
    ['Temp / Dew', w.temperatureC != null ? `${w.temperatureC}° / ${w.dewpointC ?? '—'}°` : '—'],
    ['QNH', w.qnhHpa != null ? `${w.qnhHpa} hPa` : '—'],
  ];
  const obs = w.observed ? String(w.observed).slice(11, 16) : '';
  return (
    <div className="cwc-wx" data-card="weather">
      <div className="cwc-wx-head"><span className="cwc-icao">{icao}</span>{w.category && <span className={`cwc-cat is-${CAT_TOKEN[w.category] || 'neutral'}`}>{w.category}</span>}<span className="cwc-role">{role}</span>{obs && <span className="cwc-obs">obs {obs}Z</span>}</div>
      <div className="cwc-wx-grid">{rows.map(([k, val]) => <span key={k}><span className="cwc-k">{k}</span><span className="cwc-v">{k === 'Wind' ? <WxText text={val} /> : val}</span></span>)}</div>
      {/* the METAR and the TAF as published, with ops' keyword colours (design "Ops Changes Dec" 02, 2026-12-13) */}
      {[['METAR', w.rawText, 'metar'], ['TAF', w.tafText, 'taf']].filter(([, text]) => text).map(([label, text, kind]) => (
        <div key={label} className="cwc-wx-raw" data-wx-raw={kind}><span className="cwc-wx-raw-k">{label}</span><WxText text={text} kind={kind} className="cwc-wx-raw-v" /></div>
      ))}
    </div>
  );
}

// ops' keyword colours on the NOTAM text: trigger words in the alert categories' shipped colours (a client cannot read
// ops' live rules), weather words in the weather colours (shared/wx-keywords.mjs)
const NOTAM_COLOURS = (text) => wxHtml(text, { kind: 'notam' });
export function Notams({ icao, payload }) {
  const prepared = useMemo(() => (payload?.ok ? prepareNotams(payload.data?.notams || payload.notams || []) : null), [payload]);
  if (!payload) return null;
  if (!payload.ok) return <p className="cwc-muted">NOTAMs for {icao} could not be read right now.</p>;
  if (!prepared.items.length) return <p className="cwc-muted">No NOTAMs in force at {icao}.</p>;
  return <div className="cwc-notams" data-notams={icao} dangerouslySetInnerHTML={{ __html: prepared.items.map((it) => notamCardHtml(it.fields, { highlight: NOTAM_COLOURS })).join('') + (prepared.unparsed ? `<p class="cw-nc-note">${prepared.unparsed} shown as received.</p>` : '') }} />;
}

function Passengers({ p }) {
  const [st, setSt] = useState({ state: 'loading', rows: [], error: '' });
  useEffect(() => {
    let stop = false;
    fetchPassengers(p.flightNid, p.oprId).then((d) => { if (!stop) setSt({ state: 'ok', rows: d.passengers || [], error: '' }); }).catch((e) => { console.error('[passengers]', e); if (!stop) setSt({ state: 'failed', rows: [], error: 'The passenger list could not be read right now.' }); });
    return () => { stop = true; };
  }, [p.flightNid, p.oprId]);
  if (st.state === 'loading') return <p className="cwc-muted">Reading the passenger list…</p>;
  if (st.state === 'failed') return <p className="cwc-muted">{st.error || 'The passenger list could not be read.'}</p>;
  if (!st.rows.length) return <p className="cwc-muted">No passengers entered for this flight.</p>;
  return (
    <div className="cwc-pax" data-card="passengers">
      {st.rows.map((r, i) => <div key={r.id || i} className="cwc-pax-row"><span className="cwc-k">{i + 1}</span><span>{r.name}</span></div>)}
      <p className="cwc-muted cwc-pax-foot">Names as shared by Clearway ops.</p>
    </div>
  );
}

// the client surface's colours for the shared service status piece (it names none of its own): the portal's tokens
const SERVICE_TONE = { text: 'var(--cw-text)', body: 'var(--cw-text-body)', muted: 'var(--cw-text-muted)', faint: 'var(--cw-text-muted)', line: 'var(--cw-divider)', ok: 'var(--cw-success-text)', warn: 'var(--cw-warning-text)', bad: 'var(--cw-danger-text)', mono: "'IBM Plex Mono', monospace" };

/** The body: the same sections on a desk panel and a phone page. `p` is the pill's flight record (timelineApi.mapFlight). */
export default function ClientFlightBody({ p, me, names = {}, info, extraTop = null, afterTop = null, onAirport = null }) {
  const sw = me?.switches || [];
  const on = (k) => sw.includes(k);
  const canc = p.status === 'cancelled';
  const paxOn = (me?.passengerLevel && me.passengerLevel !== 'off') && !canc;
  // No limitations, important notices or authority contacts here (2026-11-15): a client never sees them, and the
  // server no longer sends them. What is left: status, route, times, weather, NOTAMs, the map and passenger names.
  return (
    <div className="cwc-body">
      <div className="cwc-top">
        <StatusChip status={p.status} />
        <p className="cwc-sentence">{statusSentence(p, names)}</p>
        <span className="cwc-muted">Operated by {p.__operator || p.oprId}</span>
      </div>
      {extraTop}
      {afterTop}
      {canc && <div className="cwc-note is-cancelled" data-card="cancelled"><Icon name="circle-slash" className="cwc-note-icon" /><span>This flight was cancelled. It stays here for 7 days so you can see what was planned.</span></div>}
      <div className="cwc-route" data-card="route">
        {/* with the Airport search switch the two codes open the airport (2026-12-26); without it they are words */}
        <span>{onAirport && on('airports') && p.dep ? <button type="button" className="cwc-ap" onClick={() => onAirport(p.dep)} data-open-airport={p.dep} aria-label={`Weather, NOTAMs and AIP page of ${p.dep}`}><b>{p.dep}</b></button> : <b>{p.dep}</b>}<small>{names[p.dep] || ''}</small></span>
        <span className="cwc-arrow" aria-hidden><Icon name="arrow-right" /></span>
        <span className="is-right">{onAirport && on('airports') && p.arr ? <button type="button" className="cwc-ap" onClick={() => onAirport(p.arr)} data-open-airport={p.arr} aria-label={`Weather, NOTAMs and AIP page of ${p.arr}`}><b>{p.arr}</b></button> : <b>{p.arr}</b>}<small>{names[p.arr] || ''}</small></span>
      </div>
      <section><h3>Times (UTC)</h3><TimesTable p={p} /></section>
      {!canc && on('weather') && (
        <section data-section="weather"><h3>Weather</h3>
          {info.state === 'loading' && <p className="cwc-muted">Reading…</p>}
          {info.state === 'failed' && <p className="cwc-muted">{info.error}</p>}
          {info.state === 'ok' && <><Weather icao={p.dep} role="Departure" w={info.data?.weather?.dep} /><Weather icao={p.arr} role="Arrival" w={info.data?.weather?.arr} /></>}
        </section>
      )}
      {!canc && on('notams') && info.state === 'ok' && (
        <section data-section="notams"><h3>NOTAMs for this flight</h3><Notams icao={p.dep} payload={info.data?.notams?.dep} /><Notams icao={p.arr} payload={info.data?.notams?.arr} /></section>
      )}
      {/* Service status (2026-12-13): only with the client's Service status switch, and only the server's filtered list */}
      {!canc && on('services') && <section data-section="services"><h3>Service status</h3><ServiceStatus flightNid={p.flightNid} oprId={p.oprId} tone={SERVICE_TONE} /></section>}
      {paxOn && <section data-section="passengers"><h3>Passengers{Number.isFinite(p.passengerCount) ? ` · ${p.passengerCount}` : ''}</h3><Passengers p={p} /></section>}
    </div>
  );
}
