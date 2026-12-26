// Airports (2026-12-26, Client Access Bug Report 2): a client with the Airport search switch searches any airport by
// ICAO, IATA or name and reads its weather (METAR and TAF as published), its NOTAMs in force and its own AD 2 PDF.
// The desk's twin of the phone's Airport info (phone/pages/airports.jsx + core/Airport.jsx), in the v3 client look.
// Everything comes from three client-scoped reads of the wall, each behind the switch (digital-wall/lib/client-scope.mjs):
// /api/airport-lookup, /api/airport-info and /api/aip-pdf. Nothing of ops is here: no NOTAM check, no limitations, no
// AIP library. The airports looked up last are kept on the account (/api/phone/prefs), so the phone has them too.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildApiUrl } from '../services/timelineApi';
import { Notams, Weather } from './ClientFlight';
import Icon from './clientIcons';

const OLD_AFTER_MS = 6 * 3_600_000;
const hm = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 16) : '');
async function getJson(path, init) {
  const r = await fetch(buildApiUrl(path), { credentials: 'same-origin', cache: 'no-store', ...init });
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.ok === false) throw Object.assign(new Error(j?.error || 'not read'), { status: r.status });
  return j;
}

/** One airport: its name, the AD 2 button, the weather and the NOTAMs. `onBack` (the flight panel) draws a way back. */
export function AirportView({ icao, known = null, onRead, onBack = null }) {
  const [st, setSt] = useState({ state: 'loading', data: null, error: '' });
  const [again, setAgain] = useState({ busy: false, said: '' });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(() => {
    setSt({ state: 'loading', data: null, error: '' }); setAgain({ busy: false, said: '' });
    getJson(`/api/airport-info?icao=${encodeURIComponent(icao)}`)
      .then((d) => { if (alive.current) { setSt({ state: 'ok', data: d, error: '' }); onRead?.(d); } })
      .catch((e) => { if (alive.current) setSt({ state: 'failed', data: null, error: e.status === 429 ? 'That is a lot of airports in a short time. Try again in a few minutes.' : `Weather and NOTAMs for ${icao} could not be read right now.` }); });
  }, [icao, onRead]);
  useEffect(() => { load(); }, [load]);
  const fetchAgain = async () => {
    setAgain({ busy: true, said: '' });
    try { const d = await getJson(`/api/airport-info?icao=${encodeURIComponent(icao)}&fresh=1`); if (alive.current) { setSt({ state: 'ok', data: d, error: '' }); setAgain({ busy: false, said: 'Asked again just now.' }); } }
    catch { if (alive.current) setAgain({ busy: false, said: 'They could not be fetched again. The list below is still the old one.' }); }
  };
  const d = st.data;
  const n = d?.notams?.data && typeof d.notams.data === 'object' ? d.notams.data : d?.notams;
  const at = Date.parse(n?.updatedAt || '');
  const old = Boolean(d?.notams?.ok) && (n?.stale === true || (Number.isFinite(at) && Date.now() - at > OLD_AFTER_MS));
  const hasAip = Boolean(d?.aip?.available && d?.aip?.cached);
  const name = d?.name || known?.name || ''; const country = d?.country || known?.country || ''; const iata = d?.iata || known?.iata || '';
  return (
    <div className="cwa-view cwc-body" data-airport-view={icao} data-state={st.state}>
      <div className="cwa-head">
        {onBack && <button type="button" className="cwd-btn" onClick={onBack} data-airport-back=""><Icon name="arrow-left" className="cwd-muted" />Back to the flight</button>}
        <div className="cwa-name">
          <span className="cwa-code"><b>{icao}</b>{iata && <span className="cwd-mono cwd-muted" data-airport-iata="">{iata}</span>}</span>
          <span className="cwd-sub">{[name, country].filter(Boolean).join(' · ') || 'No name on file'}</span>
        </div>
        {d && (hasAip
          ? <a className="cwd-btn" href={buildApiUrl(`/api/aip-pdf?icao=${encodeURIComponent(icao)}`)} target="_blank" rel="noopener noreferrer" data-aip-open={icao} aria-label={`Open the AD 2 PDF of ${icao} in a new tab`}>AIP · AD 2 PDF<Icon name="arrow-up-right" className="cwd-muted" /></a>
          : <span className="cwa-noaip" data-aip-none={icao}><button type="button" className="cwd-btn" disabled aria-disabled="true">No AIP PDF</button><span className="cwd-muted">Not in the AIP library yet</span></span>)}
      </div>
      {st.state === 'loading' && <p className="cwc-muted" aria-busy="true">Reading {icao}…</p>}
      {st.state === 'failed' && <div className="cwd-notlive" data-airport-failed=""><Icon name="triangle-alert" /><span><b>Couldn’t read this airport.</b> {st.error}</span><button type="button" className="cwd-btn" onClick={load}>Try again</button></div>}
      {st.state === 'ok' && d && (
        <>
          <section data-section="weather"><h3>Weather</h3><Weather icao={icao} role="" w={d.weather} /></section>
          <section data-section="notams"><h3>NOTAMs in force</h3>
            {old && (
              <div className="cwd-notlive" data-notams-old="">
                <Icon name="triangle-alert" />
                <span><b>This is an old list.</b> {Number.isFinite(at) ? <>Fetched at <span className="cwd-mono">{hm(at)}Z</span>. </> : null}Newer NOTAMs may be missing.{again.said ? ` ${again.said}` : ''}</span>
                <button type="button" className="cwd-btn" onClick={fetchAgain} disabled={again.busy} data-notams-again=""><Icon name="rotate-ccw" className="cwd-muted" />{again.busy ? 'Fetching…' : 'Fetch again'}</button>
              </div>
            )}
            <Notams icao={icao} payload={d.notams} />
          </section>
        </>
      )}
    </div>
  );
}

export default function ClientAirports() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState({ state: 'idle', rows: [] });
  const [open, setOpen] = useState(null);       // { icao, iata, name, country }
  const [recent, setRecent] = useState([]);      // ICAO codes, newest first (the account's)
  const [names, setNames] = useState({});
  const [said, setSaid] = useState('');
  const term = q.trim();

  useEffect(() => { getJson('/api/phone/prefs').then((d) => setRecent(Array.isArray(d?.prefs?.recentAirports) ? d.prefs.recentAirports : [])).catch(() => {}); }, []);
  useEffect(() => {
    if (term.length < 2) { setRes({ state: 'idle', rows: [] }); return undefined; }
    const ac = new AbortController();
    setRes((r) => ({ ...r, state: 'loading' }));
    const id = setTimeout(() => {
      getJson(`/api/airport-lookup?q=${encodeURIComponent(term)}&limit=20`, { signal: ac.signal })
        .then((d) => setRes({ state: 'ok', rows: Array.isArray(d.airports) ? d.airports : [] }))
        .catch((e) => { if (e?.name !== 'AbortError') setRes({ state: 'failed', rows: [] }); });
    }, 250);
    return () => { clearTimeout(id); ac.abort(); };
  }, [term]);
  const recentKey = recent.join(',');
  useEffect(() => {
    if (!recentKey) return undefined;
    const ac = new AbortController();
    getJson(`/api/airport-lookup?codes=${encodeURIComponent(recentKey)}`, { signal: ac.signal })
      .then((d) => setNames((cur) => ({ ...cur, ...Object.fromEntries((d.airports || []).map((a) => [a.icao, a])) }))).catch(() => {});
    return () => ac.abort();
  }, [recentKey]);
  // an airport that was read joins the recent list on the account (eight at most); said plainly when it was not kept
  const remember = useCallback((d) => {
    const icao = String(d?.icao || '').toUpperCase(); if (!icao) return;
    setRecent((cur) => {
      const next = [icao, ...cur.filter((x) => x !== icao)].slice(0, 8);
      if (next.join() === cur.join()) return cur;
      getJson('/api/phone/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefs: { recentAirports: next } }) })
        .then(() => setSaid('')).catch(() => setSaid('The recent list could not be saved on your account.'));
      return next;
    });
  }, []);
  const rows = useMemo(() => (term.length >= 2 ? res.rows : recent.map((icao) => names[icao] || { icao, iata: '', name: '', country: '' })), [term, res.rows, recent, names]);
  const rowOf = (a) => (
    <button type="button" key={a.icao} className={`cwa-row${open?.icao === a.icao ? ' is-on' : ''}`} onClick={() => setOpen(a)} data-airport-row={a.icao} aria-pressed={open?.icao === a.icao}>
      <span className="cwd-mono cwa-row-code">{a.icao}</span>
      <span className="cwa-row-main"><b>{a.name || a.icao}</b><small>{[a.iata, a.country].filter(Boolean).join(' · ') || (a.name ? '' : 'No name on file')}</small></span>
      <Icon name="chevron-right" className="cwd-muted" />
    </button>
  );
  return (
    <div className="cwd cwa" data-client-page="airports">
      <div className="cwd-titlerow"><div className="cwd-title"><h1>Airports</h1><span className="cwd-sub" data-page-sub="">Any airport: its weather, NOTAMs and AIP page.</span></div></div>
      <label className="cwd-search"><Icon name="search" className="cwd-muted" />
        <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ICAO, IATA or airport name" aria-label="Search airports" autoComplete="off" spellCheck={false} data-airport-search="" />
        {q && <button type="button" className="cwd-clear" onClick={() => setQ('')} aria-label="Clear search" data-airport-search-clear=""><Icon name="x" /></button>}
      </label>
      {said && <div className="cwd-notlive" role="alert" data-airports-said=""><Icon name="triangle-alert" /><span>{said}</span></div>}
      <div className="cwa-grid">
        <div className="cwd-card cwa-list" data-card="airports" data-airport-results={term.length >= 2 ? res.state : 'recent'}>
          <div className="cwd-fhead"><span>{term.length >= 2 ? `RESULTS${res.state === 'ok' ? ` · ${res.rows.length}` : ''}` : 'RECENT'}</span></div>
          {term.length >= 2 && res.state === 'failed' && <p className="cwa-line" data-airports-failed="">The search did not answer. Type again to retry.</p>}
          {term.length >= 2 && res.state === 'loading' && !rows.length && <p className="cwa-line" aria-busy="true">Searching…</p>}
          {term.length >= 2 && res.state === 'ok' && !rows.length && <p className="cwa-line" data-airports-none="">No airport matches “{term}”. Try the four-letter ICAO code, the three-letter IATA code or part of the name.</p>}
          {term.length < 2 && !rows.length && <p className="cwa-line" data-airports-empty="">Type two letters or more. The airports you open are kept here, and on your phone.</p>}
          {rows.map(rowOf)}
        </div>
        <div className="cwd-card cwa-detail" data-card="airport">
          {open ? <AirportView key={open.icao} icao={open.icao} known={open} onRead={remember} />
            : <p className="cwa-line" data-airport-none="">Choose an airport to see its weather, NOTAMs and AIP page.</p>}
        </div>
      </div>
    </div>
  );
}
