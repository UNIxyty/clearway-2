// The Airport sheet (design "Mobile Airport Sheet v4", 2026-12-13): one airport's weather and NOTAMs. Opened by a tap
// on an airport of a flight (core/Flight.jsx) and from Airport info (pages/airports.jsx, staff). One scroll: the METAR
// and the TAF as published, then the NOTAMs in force: expired ones never (shared/notam-parse.mjs prepareNotams drops them), and an
// old list says so with "Fetch again". Staff, and a client with the Airport search switch, also get the airport's own
// AD 2 PDF from our cache ("AIP"); when we hold none the button is disabled and says so. Weather and NOTAM text carry ops' keyword colours (components/WxText).
// Both roles download this file: nothing staff-only is drawn unless `staff` says so, and `aip` is given only to those
// who may open the PDF (the wall answers a client without the switch 404).
import { useMemo } from 'react';
import { buildApiUrl } from '../../services/timelineApi';
import { validityText } from '../../../../shared/notam-parse.mjs';
import WxText from '../../components/WxText';
import { Icon } from '../icons';
import { Btn, MONO, Msg, Sheet, c } from '../kit';
import { agoText, hm, msOf } from './util';

const CAT = { VFR: 'ok', MVFR: 'warn', IFR: 'bad', LIFR: 'bad' };
const bad = (text) => <span style={{ color: c('bad') }}>{text}</span>;

const FIELD_KEYS = ['q', 'a', 'b', 'c', 'd', 'e', 'f', 'g'];

/** One NOTAM, one field per line (Q A B C D E F G). `isNew`: staff have not checked it yet today. */
export function NotamCard({ x, n, isNew, dark }) {
  const fl = x.fields || {};
  const id = fl.id || x.number || x.id || `#${n}`;
  const rows = FIELD_KEYS.filter((k) => fl[k]);
  return (
    <div data-notam={id} data-new={isNew ? '' : undefined} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, borderBottom: `1px solid ${c('l1')}` }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ ...MONO, fontSize: 13, fontWeight: 700, color: c('t1') }}>{id}</span>
        {isNew ? <span style={{ ...MONO, fontSize: 11, fontWeight: 700, color: c('warn') }}>NEW</span> : null}
        <span style={{ ...MONO, flex: 1, minWidth: 0, fontSize: 11, color: c('t3'), textAlign: 'right', overflowWrap: 'anywhere' }}>{validityText(fl)}</span>
      </div>
      {fl.parsed && rows.length ? (
        <div style={{ display: 'grid', gridTemplateColumns: '24px minmax(0,1fr)', rowGap: 4 }}>
          {rows.map((k) => [
            <span key={`${k}k`} style={{ ...MONO, fontSize: 11, lineHeight: k === 'e' ? '20.8px' : 1.6, color: c('t4') }}>{k.toUpperCase()})</span>,
            <span key={`${k}v`} data-notam-field={k.toUpperCase()} style={{ ...MONO, fontSize: k === 'e' ? 13 : 11, lineHeight: 1.6, color: k === 'e' ? c('t1') : k === 'q' ? c('t4') : c('t2'), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {k === 'e' ? <WxText text={fl[k]} kind="notam" dark={dark} /> : fl[k]}
            </span>,
          ])}
        </div>
      ) : <div style={{ ...MONO, fontSize: 13, lineHeight: 1.6, color: c('t1'), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><WxText text={fl.raw || x.condition || x.text || x.raw || ''} kind="notam" dark={dark} /></div>}
    </div>
  );
}

/** A section's head, as the pages have them: 32 px, the label left, a count or a mark right. */
const SecHead = ({ label, children }) => (
  <div style={{ flex: 'none', height: 32, padding: '0 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, background: c('bg2'), borderBottom: `1px solid ${c('l1')}` }}>
    <span style={LAB3}>{label}</span>{children}
  </div>
);
const LAB3 = { fontSize: 11, fontWeight: 600, letterSpacing: '.08em', color: c('t3'), whiteSpace: 'nowrap' };
const WHEN = { ...MONO, fontSize: 11, color: c('t4'), whiteSpace: 'nowrap' };
/** "issued 05:00Z" from the TAF's own issue group (ddhhmmZ), or "". */
const tafIssued = (text) => { const m = /\b\d{2}(\d{2})(\d{2})Z\b/.exec(String(text || '')); return m ? `issued ${m[1]}:${m[2]}Z` : ''; };

/**
 * code: ICAO. iata, name, country: what is known of the airport (any may be empty). loading / failed: the read's state
 * while there is nothing to show. weather: the wall's summary ({ rawText, tafText, category, observed, … } | { error }
 * | null). list: { ok, items, at, old } | null. wxOn / ntmOn: what this person may see. review: staff's NOTAM check
 * entry for this airport (which NOTAMs are new today). aip: staff only, { available, cached } | null (still reading) |
 * undefined (no AIP part at all: a client). again: { busy, said, at }, onAgain(code): "Fetch again". onRetry: read it
 * all again. notLive: { at } when the feed behind it is not live. dark: the phone's theme.
 */
export default function AirportSheet({ code, iata, name, country, loading, failed, weather, at, list, wxOn, ntmOn, staff, review, aip, nowMs, again, onAgain, onRetry, onClose, notLive, dark, z }) {
  const w = weather || null;
  const unreviewed = useMemo(() => new Set(staff && review && !review.checked ? (review.filtered || []).map((x) => x.number || x.id).filter(Boolean) : []), [staff, review]);
  const isNew = (x) => unreviewed.has(x.number) || unreviewed.has(x.id) || unreviewed.has(x.fields?.id);
  const checked = at ? `${hm(at)}Z` : '';
  const obs = msOf(w?.observed);
  const count = list?.ok ? list.items.length : null;
  const hasAip = Boolean(aip?.available && aip?.cached);
  const cat = wxOn && w?.category && CAT[w.category] ? w.category : '';

  let body;
  if (loading) {
    const line = (wd) => <span style={{ width: wd, height: 12, background: c('skel') }} />;
    body = (
      <div aria-busy="true" aria-label="Loading" data-skeleton="" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 24 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{line('30%')}{line('92%')}{line('70%')}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: 0.6 }}>{line('24%')}{line('88%')}{line('80%')}{line('56%')}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: 0.3 }}>{line('36%')}{line('90%')}</div>
      </div>
    );
  } else if (failed) body = <Msg data-airport-failed="" title={bad(`Couldn’t fetch weather or NOTAMs for ${code}`)} body="The flight system didn’t answer. Nothing is shown rather than old data." action="Try again" onAction={onRetry} primary />;
  else {
    const part = { padding: '12px 16px 16px', borderBottom: `1px solid ${c('l1')}`, display: 'flex', flexDirection: 'column', gap: 8 };
    const row = (kind, when) => <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}><span style={LAB3}>{kind}</span><span style={WHEN}>{when}</span></div>;
    const none = (words, mark) => <span {...mark} style={{ fontSize: 13, lineHeight: 1.5, color: c('t3') }}>{words}</span>;
    const raw = (text, kind, mark) => <div {...mark} style={{ ...MONO, fontSize: 13, lineHeight: 1.7, color: c('t1'), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><WxText text={text} kind={kind} dark={dark} /></div>;
    const wx = !wxOn ? null : (
      <div data-weather={code}>
        <SecHead label="WEATHER">
          {cat ? <span data-wx-cat={cat} style={{ ...MONO, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: c(CAT[cat]) }}><i style={{ width: 6, height: 6, borderRadius: '50%', background: c(CAT[cat]), display: 'block' }} />{cat}</span> : null}
        </SecHead>
        <div data-metar={code} style={part}>
          {row('METAR', Number.isFinite(obs) ? `${hm(obs)}Z · ${agoText(obs, nowMs)}` : checked ? `checked ${checked}` : '')}
          {w?.rawText ? raw(w.rawText, 'metar', { 'data-metar-raw': '' })
            : none(w?.error ? 'The METAR could not be read right now.' : `No METAR published for ${code}.`, { 'data-weather-none': '' })}
        </div>
        <div data-taf={code} style={part}>
          {row('TAF', w?.tafText ? tafIssued(w.tafText) : checked ? `checked ${checked}` : '')}
          {w?.tafText ? raw(w.tafText, 'taf', { 'data-taf-raw': '' })
            : none(w?.tafFailed ? 'The TAF could not be read right now.' : `No TAF published for ${code}. Some airports issue none outside opening hours.`, { 'data-taf-none': '' })}
        </div>
      </div>
    );
    let ntm = null;
    if (ntmOn) {
      let inner;
      if (!list?.ok) inner = <Msg data-notams-failed="" title={bad(`Couldn’t fetch NOTAMs for ${code}`)} body="The NOTAM service didn’t answer. Nothing is shown rather than an old list." action="Try again" onAction={onRetry} primary />;
      else if (list.items.length === 0) {
        inner = (
          <div data-notams-none="" style={{ padding: '24px 16px', borderBottom: `1px solid ${c('l1')}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: c('t1') }}>No NOTAMs in force at {code}</div>
            <div style={{ fontSize: 13, lineHeight: 1.5, color: c('t3') }}>{checked ? <>Checked <span style={MONO}>{checked}</span>. </> : null}New ones appear here and in notifications.</div>
          </div>
        );
      } else {
        inner = (
          <>
            {list.old ? (
              <div data-notams-old="" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, borderBottom: `1px solid ${c('l1')}` }}>
                <div role="status" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, lineHeight: 1.5, color: c('warn') }}>
                  <Icon name="triangle-alert" size={16} style={{ marginTop: 2, flex: 'none' }} />
                  <span>{Number.isFinite(list.at) ? <>These NOTAMs were fetched at <span style={MONO}>{hm(list.at)}Z</span>, {agoText(list.at, nowMs)}. Newer ones may be missing.</> : 'These NOTAMs are an old list. Newer ones may be missing.'}</span>
                </div>
                {again?.said ? <div role="alert" style={{ fontSize: 13, lineHeight: 1.45, color: c('bad') }}>{again.said}</div>
                  : again?.at ? <div role="status" style={{ fontSize: 13, lineHeight: 1.45, color: c('t3') }}>Asked again at {hm(again.at)}Z. No newer list came back yet.</div> : null}
                <Btn data-notams-again="" disabled={again?.busy} onClick={() => onAgain?.(code)}><Icon name="rotate-cw" size={16} />{again?.busy ? 'Fetching…' : 'Fetch again'}</Btn>
              </div>
            ) : null}
            <div style={{ opacity: list.old ? 0.6 : 1 }}>
              {list.items.map((x, i) => <NotamCard key={`${x.fields?.id || x.number || x.id || 'n'}-${i}`} x={x} n={i + 1} isNew={isNew(x)} dark={dark} />)}
            </div>
          </>
        );
      }
      ntm = <div data-notams={code}><SecHead label="NOTAMS IN FORCE"><span data-notams-count="" style={WHEN}>{count == null ? '' : count}</span></SecHead>{inner}</div>;
    }
    body = (
      <>
        {notLive ? (
          <div data-airport-not-live="" style={{ minHeight: 44, padding: '0 4px 0 16px', borderBottom: `1px solid ${c('l1')}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, lineHeight: 1.4, color: c('warn') }}>Not live. Weather and NOTAMs {at ? <>from <span style={MONO}>{hm(at)}Z</span>, {agoText(at, nowMs)}</> : 'may be old'}.</span>
            <button type="button" onClick={onRetry} style={{ flex: 'none', height: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: c('t1'), textDecoration: 'underline', textUnderlineOffset: 3 }}>Try again</button>
          </div>
        ) : null}
        <div style={{ opacity: notLive ? 0.55 : 1 }}>{wx}{ntm}</div>
      </>
    );
  }
  // staff: the airport's own AD 2 PDF, from our cache only (never a fetch that could start a scrape). The button keeps
  // its place when we hold none (dashed, grey, "No AIP PDF"), so the sheet does not jump between airports.
  const aipBar = aip !== undefined ? (
    <div style={{ flex: 'none', padding: '0 16px 12px', display: 'flex', alignItems: 'center', gap: 12 }}>
      {hasAip ? (
        <>
          <a data-aip-open={code} href={buildApiUrl(`/api/aip-pdf?icao=${encodeURIComponent(code)}`)} target="_blank" rel="noopener noreferrer" className="cw3-press" aria-label={`Open the AD 2 PDF of ${code} in a new tab`}
            style={{ flex: 'none', height: 44, padding: '0 16px', borderRadius: 8, border: `1px solid ${c('l2')}`, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: c('t1'), textDecoration: 'none' }}>
            AIP<Icon name="arrow-up-right" size={16} color={c('t3')} />
          </a>
          <span style={{ ...MONO, minWidth: 0, fontSize: 13, color: c('t3'), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>AD 2 {code} · PDF</span>
        </>
      ) : (
        <>
          <button type="button" data-aip-none={code} disabled aria-disabled="true" style={{ flex: 'none', height: 44, padding: '0 16px', borderRadius: 8, border: `1px dashed ${c('l2')}`, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: c('t4'), cursor: 'not-allowed' }}>
            <Icon name="file-x" size={16} />{aip === null ? 'AIP…' : 'No AIP PDF'}
          </button>
          <span style={{ minWidth: 0, fontSize: 13, color: c('t3') }}>{aip === null ? 'Looking in the AIP library' : 'Not in the AIP library yet'}</span>
        </>
      )}
    </div>
  ) : null;
  const title = (
    <span style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
      <span style={{ ...MONO, fontSize: 22, fontWeight: 700, lineHeight: 1 }}>{code}</span>
      {iata ? <span data-airport-iata="" style={{ ...MONO, fontSize: 13, fontWeight: 400, color: c('t3') }}>{iata}</span> : null}
    </span>
  );
  return (
    <Sheet name="airport" data-airport-sheet={code} title={title} sub={[name, country].filter(Boolean).join(' · ') || undefined} height="88%" onClose={onClose} z={z} top={aipBar}>
      {body}
    </Sheet>
  );
}
