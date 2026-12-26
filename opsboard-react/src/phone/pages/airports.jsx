// Airport info (v4, 2026-12-13; staff): any airport's weather and NOTAMs, on the schedule or not. Search by ICAO, IATA
// or name (the wall's /api/airport-lookup), the airports this person looked up last (kept on their account, so another
// phone has them too), and the same Airport sheet a flight opens (core/Airport.jsx), read from /api/airport-info.
// A client gets this file only with their Airport search switch (2026-12-26); the wall refuses both reads without it.
// Nothing here is staff's own: no NOTAM check marks, no limitations. The AD 2 button shows only a copy we hold.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildApiUrl } from '../../services/timelineApi';
import { prepareNotams } from '../../../../shared/notam-parse.mjs';
import AirportSheet from '../core/Airport';
import { MIN, msOf } from '../core/util';
import { Icon } from '../icons';
import { Group, MONO, Msg, Page, Row, SAFE_BOTTOM, c } from '../kit';

const OLD_AFTER_MS = 6 * 3_600_000;
const bad = (text) => <span style={{ color: c('bad') }}>{text}</span>;
async function getJson(path, signal) {
  const r = await fetch(buildApiUrl(path), { credentials: 'same-origin', cache: 'no-store', signal });
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.ok === false) throw new Error('not read');
  return j;
}

/** One airport, read and shown in the Airport sheet. */
export function InfoSheet({ icao, known, nowMs, dark, onClose, onRead, staff = false, z = 30 }) {
  const [st, setSt] = useState({ state: 'loading', data: null, at: 0 });
  const [again, setAgain] = useState({ busy: false, said: '', at: 0 });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(() => {
    setSt((x) => ({ ...x, state: 'loading' }));
    getJson(`/api/airport-info?icao=${encodeURIComponent(icao)}`)
      .then((d) => { if (alive.current) { setSt({ state: 'ok', data: d, at: Date.now() }); onRead?.(d); } })
      .catch(() => { if (alive.current) setSt({ state: 'failed', data: null, at: Date.now() }); });
  }, [icao, onRead]);
  useEffect(() => { load(); }, [load]);
  const fetchAgain = useCallback(async () => {
    setAgain({ busy: true, said: '', at: 0 });
    try {
      const d = await getJson(`/api/airport-info?icao=${encodeURIComponent(icao)}&fresh=1`);
      if (!alive.current) return;
      setSt({ state: 'ok', data: d, at: Date.now() });
      setAgain({ busy: false, said: '', at: Date.now() });
    } catch { if (alive.current) setAgain({ busy: false, said: 'Couldn’t fetch them again. The list below is still the old one.', at: 0 }); }
  }, [icao]);
  const minute = Math.floor(nowMs / MIN);
  const list = useMemo(() => {
    const raw = st.data?.notams;
    if (!raw) return null;
    const n = raw.data && typeof raw.data === 'object' ? { ...raw.data, ok: raw.ok } : raw;
    const at = msOf(n.updatedAt);
    return { ok: n.ok !== false && Array.isArray(n.notams), items: n.ok !== false ? prepareNotams(n.notams, minute * MIN).items : [], at, old: n.stale === true || (Number.isFinite(at) && minute * MIN - at > OLD_AFTER_MS) };
  }, [st.data, minute]);
  const d = st.data;
  return (
    <AirportSheet code={icao} iata={d?.iata || known?.iata || ''} name={d?.name || known?.name || ''} country={d?.country || known?.country || ''}
      loading={!d && st.state === 'loading'} failed={!d && st.state === 'failed'} weather={d?.weather || null} at={st.at} list={list}
      wxOn ntmOn staff={staff} aip={d ? d.aip || { available: false } : null} review={null} nowMs={nowMs} again={again} onAgain={fetchAgain} onRetry={load} onClose={onClose} dark={dark} z={z} />
  );
}

export default function AirportsPage({ ctx }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState({ state: 'idle', rows: [], for: '' });
  const [open, setOpen] = useState(null);   // the row opened: { icao, iata, name, country }
  const [said, setSaid] = useState('');
  const [names, setNames] = useState({});   // what is known of the recent airports, by ICAO
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNowMs(Date.now()), 30_000); return () => clearInterval(id); }, []);
  const recent = useMemo(() => (Array.isArray(ctx.account?.recentAirports) ? ctx.account.recentAirports : []), [ctx.account]);
  const term = q.trim();

  useEffect(() => {
    if (term.length < 2) { setRes({ state: 'idle', rows: [], for: '' }); return undefined; }
    const ac = new AbortController();
    setRes((r) => ({ ...r, state: 'loading' }));
    const id = setTimeout(() => {
      getJson(`/api/airport-lookup?q=${encodeURIComponent(term)}&limit=20`, ac.signal)
        .then((d) => setRes({ state: 'ok', rows: Array.isArray(d.airports) ? d.airports : [], for: term }))
        .catch((e) => { if (e?.name !== 'AbortError') setRes({ state: 'failed', rows: [], for: term }); });
    }, 250);
    return () => { clearTimeout(id); ac.abort(); };
  }, [term]);

  // the recent airports' names (the account keeps the codes only)
  const recentKey = recent.join(',');
  useEffect(() => {
    if (!recentKey) return undefined;
    const ac = new AbortController();
    getJson(`/api/airport-lookup?codes=${encodeURIComponent(recentKey)}`, ac.signal)
      .then((d) => setNames((cur) => ({ ...cur, ...Object.fromEntries((d.airports || []).map((a) => [a.icao, a])) })))
      .catch(() => {});
    return () => ac.abort();
  }, [recentKey]);

  // an airport that was read joins the person's recent list (newest first, eight at most), on their account
  const remember = useCallback((d) => {
    const icao = String(d?.icao || '').toUpperCase();
    if (!icao || typeof ctx.saveAccount !== 'function') return;
    const next = [icao, ...recent.filter((x) => x !== icao)].slice(0, 8);
    if (next.join() === recent.join()) return;
    setSaid('');
    ctx.saveAccount({ recentAirports: next }).catch(() => setSaid('The recent list could not be saved on your account.'));
  }, [ctx, recent]);

  // an airport on today's schedule shows its flight beside it: the next one that leaves from or arrives there
  const flightAt = useCallback((icao) => {
    const end = (Math.floor(nowMs / 86_400_000) + 1) * 86_400_000;
    const f = (ctx.flights || []).find((p) => p.status !== 'cancelled' && p.status !== 'arrived' && p.depMs < end && p.arrMs >= nowMs - 3_600_000 && (p.adep === icao || p.ades === icao));
    return f ? `${f.cs} · ${f.adep === icao ? `DEP ${f.depT}` : `ARR ${f.arrT}`}Z` : '';
  }, [ctx.flights, nowMs]);

  const rowOf = (a) => (
    <Row key={a.icao} data-airport-row={a.icao} tag={a.icao} label={a.name || a.icao} sub={[a.iata, a.country].filter(Boolean).join(' · ') || (a.name ? '' : 'No name on file')}
      right={flightAt(a.icao) ? <span data-airport-flight="" style={{ ...MONO, flex: 'none', maxWidth: '46%', fontSize: 11, color: c('t3'), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{flightAt(a.icao)}</span> : null}
      mono={false} chevron onClick={() => setOpen(a)} minHeight={52} />
  );
  return (
    <>
      <Page name="airports" title="Airport info" back="Wall" onBack={ctx.back}>
        <div style={{ padding: '8px 16px 12px', borderBottom: `1px solid ${c('l1')}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ height: 44, display: 'flex', alignItems: 'center', gap: 8, padding: '0 0 0 12px', borderRadius: 8, border: `1px solid ${c('l2')}`, background: c('s1') }}>
            <Icon name="search" size={16} color={c('t3')} />
            <input data-airport-search="" type="text" inputMode="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} aria-label="Search airports"
              placeholder="ICAO, IATA or airport name" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 0, height: 42, border: 0, background: 'transparent', fontSize: 16, padding: 0 }} />
            {q ? <button type="button" data-airport-search-clear="" aria-label="Clear search" onClick={() => setQ('')} style={{ width: 44, height: 44, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', color: c('t3') }}><Icon name="x" size={16} /></button> : <span style={{ width: 12, flex: 'none' }} />}
          </div>
          <span style={{ fontSize: 13, lineHeight: 1.5, color: c('t3') }}>Any airport, including ones not on the schedule.</span>
        </div>
        {said ? <div role="alert" data-airports-said="" style={{ padding: '12px 16px', fontSize: 13, lineHeight: 1.5, color: c('bad'), borderBottom: `1px solid ${c('l1')}` }}>{said}</div> : null}
        {term.length >= 2 ? (
          res.state === 'failed' ? <Msg data-airports-failed="" title={bad('Couldn’t search airports')} body="The wall service didn’t answer." action="Try again" onAction={() => setQ((x) => `${x} `)} primary />
            : res.state === 'ok' && res.rows.length === 0 ? <Msg data-airports-none="" title={`No airport matches “${term}”`} body="Try the four-letter ICAO code, the three-letter IATA code or part of the name." />
              : (
                <Group label="Results" count={res.state === 'ok' ? res.rows.length : undefined} data-airport-results={res.state}>
                  {res.rows.map(rowOf)}
                  {res.state === 'loading' && res.rows.length === 0 ? <div aria-busy="true" aria-label="Searching" style={{ padding: 16, fontSize: 13, color: c('t3') }}>Searching…</div> : null}
                </Group>
              )
        ) : recent.length ? (
          <Group label="Recent" data-airport-recent="">
            {recent.map((icao) => rowOf(names[icao] || { icao, iata: '', name: '', country: '' }))}
          </Group>
        ) : null}
        <div style={{ height: `calc(24px + ${SAFE_BOTTOM})` }} />
      </Page>
      {open ? <InfoSheet key={open.icao} icao={open.icao} known={open} nowMs={nowMs} dark={ctx.resolvedTheme !== 'light'} onClose={() => setOpen(null)} onRead={remember} staff={ctx.role === 'staff'} /> : null}
    </>
  );
}
