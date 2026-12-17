import { useEffect, useState } from 'react';
import {
  ackNotamCheck,
  fetchAlertRules,
  fetchNotamCheckToday,
  resyncNotamCheckAirport,
  runNotamCheck,
} from '../../services/timelineApi';
import { subscribeWallStream } from '../../services/wallStream';
import { buildHighlightGroups } from '../NotamText';
import NotamCard, { NotamCardStyles } from '../NotamCard';
import useViewport from '../../hooks/useViewport';
import { MOBILE } from './mobile';
import Icon from './icons';
import { Button, ErrorBanner, HelpBanner, PageHeader, Spinner, SkeletonCards, t, useLoadPhase, useToast, useCan, VIEW_ONLY_TITLE } from './ui';
import { errorText } from '../../services/errorText';

// NOTAM Check — visual treatment from Claude Design "NOTAM Check.dc.html"
// applied to the functional page. Endpoints and SSE are unchanged
// (/api/notam-check/*, notam-check.changed); ack() toggles, so the design's
// Undo button maps straight onto it.

function zTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
}

/** 6-digit hex + alpha suffix for category chip tints; safe fallback. */
function tint(hex, alpha = '22') {
  return /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? `${hex}${alpha}` : t.segment;
}

const mono = { fontFamily: t.mono };

// The one NOTAM card (2026-11-10): shared/notam-card.mjs through components/NotamCard.jsx. The raw block with its
// |#14|----- ruler and header line is gone; the fields come parsed from the server (digital-wall/lib/notam-check.mjs).
function NotamRecord({ notam, groups, muted = false }) {
  return <NotamCard notam={notam} groups={groups} muted={muted} />;
}

function SignBanner({ sign, done, total, ranAt, running, onRun }) {
  const checked = sign === 'CHECKED';
  const v = checked
    ? {
        border: t.greenBorder, bg: t.greenTint, icon: 'shield-check', iconBg: t.greenTint, iconColor: t.greenDeep,
        sub: t.greenDeep, detail: `All ${total} airports reviewed today · the wall is showing the green all-clear sign`,
      }
    : {
        border: t.redBorder, bg: t.redTint, icon: 'alert-triangle', iconBg: t.redTint, iconColor: t.red,
        sub: t.redDeep, detail: `${total - done} airport${total - done === 1 ? '' : 's'} still to review · the wall is showing the attention sign`,
      };
  return (
    <div style={{ border: `1px solid ${v.border}`, background: v.bg, borderRadius: 15, padding: '16px 20px', marginBottom: 18, display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
      <div style={{ width: 46, height: 46, borderRadius: 12, background: v.iconBg, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
        <Icon name={v.icon} size={22} color={v.iconColor} />
      </div>
      <div style={{ flex: 1, minWidth: 220 }}>
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.14em', color: t.faint, marginBottom: 7 }}>TODAY'S CHECK</div>
        {/* The wall no longer shows a NOTAM sign (2026-11-10, bug report 8 part 1F); the state lives on this page. */}
        <div style={{ fontSize: 18, fontWeight: 800, color: v.iconColor }}>{checked ? 'NOTAMs checked' : 'NOTAMs to check'}</div>
        <div style={{ fontSize: 13, color: v.sub, marginTop: 6 }}>{v.detail}</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flex: 'none' }}>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: t.faint }}>LAST RUN</div>
          <div style={{ ...mono, fontSize: 15, fontWeight: 600, color: t.body, marginTop: 2 }}>{zTime(ranAt)}</div>
        </div>
        {/* A manual run sends the daily notification email: its own permission (Admin → Permissions). */}
        <Button icon={running ? 'loader' : 'refresh-cw'} spin={running} action="wall.notam.run" onClick={onRun}>
          {running ? 'Running…' : 'Run check now'}
        </Button>
      </div>
    </div>
  );
}

function ProgressCard({ done, total, legend }) {
  const allChecked = done === total;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const color = allChecked ? t.green : done > 0 ? t.blue : t.red;
  return (
    <div style={{ background: t.card, border: `1px solid ${t.border}`, borderRadius: 14, padding: '16px 20px', marginBottom: 20, boxShadow: t.shadow }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span style={{ fontSize: 17, fontWeight: 800 }}>{done} of {total} airports checked</span>
          <span style={{ fontSize: 13, color: t.faint }}>{allChecked ? 'complete' : `· ${total - done} remaining`}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {legend.map((g) => (
            <span key={g.group} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: t.muted }}>
              <span style={{ width: 11, height: 11, borderRadius: 3, background: g.color }} />{g.group}
            </span>
          ))}
        </div>
      </div>
      <div style={{ height: 9, borderRadius: 999, background: t.segment, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: 999, transition: 'width .3s ease' }} />
      </div>
    </div>
  );
}

const FOOT_BTN = { height: 36, padding: '0 12px', borderRadius: 8, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' };
// "RT" of "Rig Tester" or of an address's name part: the header mark's short form of who checked
const initialsOf = (by) => String(by || '').split('@')[0].split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

function AirportCard({ airport, groups, expanded, onToggleAll, onAck, ackBusy, onResync, resyncBusy }) {
  const checked = Boolean(airport.checked);
  const noneFlagged = airport.filtered.length === 0;
  // "All clear" is only as good as the data's age (2026-11-03): green when the NOTAMs were fetched in the last 12 hours
  const asOfMs = airport.notamsAsOf ? Date.parse(airport.notamsAsOf) : NaN;
  const ageH = Number.isFinite(asOfMs) ? (Date.now() - asOfMs) / 3600e3 : null;
  const asOfLabel = ageH === null ? null : ageH < 1 ? `${new Date(asOfMs).toISOString().slice(11, 16)}Z` : `${Math.round(ageH)} h old`;
  const clearFresh = ageH !== null && ageH <= 12;
  const fetchedWhen = ageH === null ? null : ageH < 1 ? `at ${new Date(asOfMs).toISOString().slice(11, 16)}Z` : `${Math.round(ageH)} h ago`;
  const visible = expanded ? airport.all : airport.filtered;
  // what ends at the footer, so it is clear nothing is left below: every NOTAM, or the flagged ones of all
  const footLine = airport.all.length === 0 ? `End of ${airport.icao}`
    : expanded ? `End of ${airport.icao} · ${airport.all.length} of ${airport.all.length} NOTAMs`
      : `End of ${airport.icao} · ${airport.filtered.length} flagged of ${airport.all.length} NOTAMs`;
  const c = checked
    ? { border: t.greenBorder, headBg: t.greenTint, headBorder: t.greenBorder, iconBg: t.greenTint, iconColor: t.greenDeep }
    : noneFlagged
      ? { border: t.border, headBg: t.subtle, headBorder: t.borderInner, iconBg: t.neutralTint, iconColor: t.muted }
      : { border: t.amberBorder, headBg: t.amberWash, headBorder: t.amberBorder, iconBg: t.orangeTint, iconColor: t.orangeText };
  return (
    <div style={{ border: `1px solid ${c.border}`, borderRadius: 15, overflow: 'hidden', background: t.card, boxShadow: t.shadow }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '15px 18px', background: c.headBg, borderBottom: `1px solid ${c.headBorder}`, flexWrap: 'wrap' }}>
        <div style={{ width: 44, height: 44, borderRadius: 11, background: c.iconBg, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
          <Icon name="plane" size={20} color={c.iconColor} />
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ ...mono, fontSize: 19, fontWeight: 700, letterSpacing: '0.02em' }}>{airport.icao}</span>
            <span style={{ fontSize: 15, color: t.muted }}>{airport.name}</span>
          </div>
          {airport.flights?.length > 0 && (
            <div style={{ fontSize: 12.5, color: t.faint, marginTop: 2 }}>{airport.flights.join(' · ')}</div>
          )}
        </div>
        <div style={{ flex: 1 }} />
        <span
          style={{
            fontSize: 12, fontWeight: 700, letterSpacing: '0.02em', padding: '6px 12px', borderRadius: 999,
            display: 'inline-flex', alignItems: 'center', gap: 7,
            color: airport.error ? t.redDeep : noneFlagged ? (clearFresh ? t.greenDeep : t.amber) : t.amber,
            background: airport.error ? t.redTint : noneFlagged ? (clearFresh ? t.greenTint : t.amberTint) : t.amberTint,
          }}
        >
          <Icon name={airport.error ? 'wifi-off' : noneFlagged ? 'check' : 'flag'} size={14} />
          {airport.error ? 'Fetch failed' : noneFlagged ? (clearFresh ? `All clear · data ${asOfLabel}` : `No flags · ${asOfLabel ? `data ${asOfLabel}` : 'data age unknown'}`) : `${airport.filtered.length} flagged`}
        </span>
        {/* The header keeps only a small mark (design "Ops Changes Dec", 01): amber "Not checked", green "Checked · DS 14:21Z".
            "Mark checked" and Undo stand in the footer under the airport's last NOTAM since 2026-12-14 (ops, Bug Report 9):
            the person reads the list first, then marks it. The marking itself is unchanged. */}
        <span data-airport-mark={checked ? 'checked' : 'not-checked'} title={checked ? `Checked by ${airport.checked.by}` : undefined} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: checked ? t.greenDeep : t.amber, whiteSpace: 'nowrap' }}>
          <Icon name={checked ? 'circle-check' : 'circle-dashed'} size={16} />
          {checked ? `Checked · ${initialsOf(airport.checked.by)} ${zTime(airport.checked.at)}` : 'Not checked'}
        </span>
      </div>
      <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 9 }}>
        {airport.error && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, background: t.redTint, border: `1px solid ${t.redBorder}`, borderRadius: 10, padding: '10px 13px' }}>
            <Icon name="wifi-off" size={16} color={t.red} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, fontSize: 13, color: t.redDeep, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
              Fetch failed: {airport.error}
            </span>
            {/* Retry lives ONLY on failed airports — successful ones keep their cached fetch. */}
            <Button size="sm" icon="rotate-cw" spin={resyncBusy} disabled={resyncBusy} action="wall.notam.resync" onClick={onResync}>
              {resyncBusy ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        )}
        {!airport.error && ageH !== null && ageH > 6 && (
          <div data-old-data="" style={{ display: 'flex', alignItems: 'center', gap: 12, background: t.amberTint, border: `1px solid ${t.amberBorder}`, borderRadius: 10, padding: '10px 13px' }}>
            <Icon name="clock" size={16} color={t.amber} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, fontSize: 13, color: t.amber, lineHeight: 1.45 }}>These NOTAMs were fetched {fetchedWhen}. Fetch them again before marking the airport checked.</span>
            <Button size="sm" icon="rotate-cw" spin={resyncBusy} disabled={resyncBusy} action="wall.notam.resync" onClick={onResync} data-fetch-again="">{resyncBusy ? 'Fetching…' : 'Fetch again'}</Button>
          </div>
        )}
        {airport.counts?.expired > 0 && <div style={{ fontSize: 12, color: t.faint }}>{airport.counts.expired} expired NOTAM{airport.counts.expired === 1 ? '' : 's'} not shown.{airport.counts.unparsed ? ` ${airport.counts.unparsed} shown as received.` : ''}</div>}
        {!expanded && noneFlagged && !airport.error && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, color: clearFresh ? t.greenDeep : t.amber, background: clearFresh ? t.greenTint : t.amberTint, border: `1px solid ${clearFresh ? t.greenBorder : t.amberBorder}`, borderRadius: 10, padding: '11px 14px' }}>
            <Icon name={clearFresh ? 'shield-check' : 'clock'} size={16} />No keyword-flagged NOTAMs for today{fetchedWhen ? ` in the NOTAMs fetched ${fetchedWhen}` : ' (when these NOTAMs were fetched is not known)'}{clearFresh ? '' : ' — fetch them again before relying on this'}. Full list available below.
          </div>
        )}
        {expanded && visible.length === 0 && (
          <div style={{ fontSize: 12.5, color: t.faint }}>No NOTAMs on file for this airport.</div>
        )}
        {visible.map((notam, index) => (
          <NotamRecord
            key={`${notam.number || index}`}
            notam={notam}
            groups={groups}
            muted={expanded && (notam.matches.length === 0 || !notam.inWindow || notam.status === 'expired')}
          />
        ))}
        <button
          type="button"
          onClick={onToggleAll}
          style={{ fontFamily: 'inherit', alignSelf: 'flex-start', fontSize: 13, fontWeight: 600, color: t.blue, background: 'transparent', border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 7, padding: '6px 2px' }}
        >
          {expanded ? 'Show flagged only' : `Show all NOTAMs (${airport.all.length})`}
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={15} />
        </button>
      </div>
      {/* the footer, after the airport's last NOTAM (design "Ops Changes Dec", 01): what ends here, and the one button */}
      <div data-airport-foot={airport.icao} style={{ padding: '12px 16px', borderTop: `1px solid ${t.border}`, background: t.subtle, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span data-foot-line="" style={{ flex: 1, minWidth: 160, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: checked ? 600 : 400, color: checked ? t.greenDeep : t.muted }}>
          {checked && <Icon name="circle-check" size={16} />}
          {checked ? `Checked by ${airport.checked.by} at ${zTime(airport.checked.at)}` : footLine}
        </span>
        {checked ? (
          <Button variant="secondary" size="sm" spin={ackBusy} action="wall.notam.ack" onClick={onAck} style={FOOT_BTN} data-undo-checked="">Undo</Button>
        ) : (
          <Button variant="primary" size="sm" spin={ackBusy} disabled={Boolean(airport.error) || (ageH !== null && ageH > 6)} title={ageH !== null && ageH > 6 ? 'Fetch the NOTAMs again first: these are more than six hours old.' : undefined} style={FOOT_BTN} action="wall.notam.ack" onClick={onAck} data-mark-checked="">
            Mark {airport.icao} checked<span aria-hidden style={{ fontFamily: t.mono, fontSize: 11, fontWeight: 500, opacity: 0.8 }}>M</span>
          </Button>
        )}
      </div>
    </div>
  );
}

/** Status strip above the state cards (loading / error / empty variants). */
function StateStrip({ tone, title, body, spinner = false, icon }) {
  const tones = {
    blue: { border: t.blueBorder, accent: t.blue, bg: t.blueWash, title: t.blueDeep, body: t.blueInk },
    red: { border: t.redBorder, accent: t.red, bg: t.redTint, title: t.redDeep, body: t.redDeep },
    gray: { border: t.border, accent: t.faint, bg: t.subtle, title: t.body, body: t.muted },
  };
  const v = tones[tone];
  return (
    <div style={{ border: `1px solid ${v.border}`, borderLeft: `5px solid ${v.accent}`, background: v.bg, borderRadius: 15, padding: '18px 22px', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 16 }}>
      {spinner ? (
        <span style={{ width: 20, height: 20, borderRadius: '50%', border: `2.5px solid ${t.blueBorder}`, borderTopColor: t.blue, animation: 'cwspin .7s linear infinite', flex: 'none' }} />
      ) : (
        <Icon name={icon} size={22} color={v.accent} style={{ flexShrink: 0 }} />
      )}
      <div>
        <div style={{ ...mono, fontSize: 18, fontWeight: 600, color: v.title }}>{title}</div>
        <div style={{ fontSize: 13.5, color: v.body, marginTop: 4 }}>{body}</div>
      </div>
    </div>
  );
}


// ── Phone (<768) — design C4: one airport expanded at a time ─────────────────

function stateChipOf(airport) {
  if (airport.checked) {
    return { label: 'CHECKED', h: 26, color: t.greenDeep, bg: t.greenTint, border: t.greenBorder };
  }
  if (!airport.error && airport.all.length === 0) {
    return { label: 'NO DATA', h: 26, color: t.muted, bg: t.segment, border: t.border };
  }
  return {
    label: 'UNCHECKED',
    h: 36,
    color: MOBILE.amberChipText,
    bg: MOBILE.amberChipBg,
    border: MOBILE.amberChipBorder,
  };
}

function StateChip({ airport }) {
  const c = stateChipOf(airport);
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: c.h,
        padding: '0 10px',
        borderRadius: 8,
        background: c.bg,
        color: c.color,
        border: `1px solid ${c.border}`,
        fontFamily: t.mono,
        fontSize: 10.5,
        fontWeight: 800,
        letterSpacing: '0.05em',
        flex: 'none',
      }}
    >
      {c.label}
    </span>
  );
}

function airportSub(airport) {
  if (airport.error) return { text: 'Fetch failed', color: t.redDeep };
  if (airport.checked) return { text: `Checked ${zTime(airport.checked.at)} by ${airport.checked.by}`, color: t.faint };
  if (airport.all.length === 0) return { text: 'No NOTAMs returned', color: t.faint };
  return {
    text: `${airport.all.length} NOTAM${airport.all.length === 1 ? '' : 's'} · ${airport.filtered.length} flagged`,
    color: airport.filtered.length > 0 ? MOBILE.amberChipText : t.faint,
  };
}

function PhoneNotamRecord({ notam, groups, muted = false }) {
  return <NotamCard notam={notam} groups={groups} muted={muted} />;
}

function PhoneAirportCard({ airport, groups, expanded, onExpand, onCollapse, onAck, ackBusy, onResync, resyncBusy, onReport }) {
  const [showMore, setShowMore] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const canAck = useCan()('wall.notam.ack');
  const checked = Boolean(airport.checked);
  const sub = airportSub(airport);

  if (!expanded) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={onExpand}
        onKeyDown={(e) => e.key === 'Enter' && onExpand()}
        style={{
          background: t.card,
          border: `1px solid ${t.border}`,
          borderRadius: 13,
          padding: 13,
          display: 'flex',
          alignItems: 'center',
          gap: 11,
          minHeight: 64,
          boxSizing: 'border-box',
          cursor: 'pointer',
        }}
      >
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontFamily: t.mono, fontSize: 16, fontWeight: 700, color: t.ink }}>{airport.icao}</span>
            <span style={{ fontSize: 12, color: t.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {airport.name}
            </span>
          </div>
          <span style={{ fontSize: 12.5, color: sub.color }}>{sub.text}</span>
        </div>
        <StateChip airport={airport} />
      </div>
    );
  }

  const list = showAll ? airport.all : airport.filtered;
  const visible = showMore ? list : list.slice(0, 2);
  const hiddenCount = list.length - visible.length;

  return (
    <div
      style={{
        background: t.card,
        border: `1px solid ${checked ? t.greenBorder : airport.error ? t.redBorder : MOBILE.amberChipBorder}`,
        borderRadius: 13,
        overflow: 'hidden',
      }}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={onCollapse}
        onKeyDown={(e) => e.key === 'Enter' && onCollapse()}
        style={{ padding: 13, display: 'flex', alignItems: 'flex-start', gap: 11, borderBottom: `1px solid ${t.rowLine}`, cursor: 'pointer' }}
      >
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 9 }}>
            <span style={{ fontFamily: t.mono, fontSize: 19, fontWeight: 700, color: t.ink }}>{airport.icao}</span>
            <span style={{ fontSize: 12.5, color: t.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {airport.name}
            </span>
          </div>
          <span style={{ fontSize: 12.5, fontWeight: airport.filtered.length > 0 && !checked ? 600 : 400, color: sub.color }}>{sub.text}</span>
          {airport.flights?.length > 0 && (
            <span style={{ fontSize: 11.5, color: t.faint }}>{airport.flights.join(' · ')}</span>
          )}
        </div>
        <StateChip airport={airport} />
      </div>

      {airport.error ? (
        /* C10: the error scoped to THIS card — source, code and time stay in
           the message; the other airports remain actionable. */
        <div style={{ padding: 13, display: 'flex', flexDirection: 'column', gap: 7, background: t.redTint }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <span
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                background: t.red,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                fontWeight: 800,
                color: t.onPrimary,
                flex: 'none',
              }}
            >
              !
            </span>
            <span style={{ fontSize: 13.5, fontWeight: 700, color: t.redDeep }}>Could not load NOTAMs for {airport.icao}</span>
          </div>
          <div style={{ fontFamily: t.mono, fontSize: 11.5, lineHeight: 1.55, color: t.redDeep, overflowWrap: 'anywhere' }}>
            {airport.error}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
            <Button variant="danger" spin={resyncBusy} disabled={resyncBusy} action="wall.notam.resync" onClick={onResync} style={{ height: 40 }}>
              {resyncBusy ? 'Retrying…' : 'Retry'}
            </Button>
            {onReport && (
              <Button variant="secondary" onClick={onReport} style={{ height: 40, color: t.redDeep, borderColor: t.redBorder }}>
                Report
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div style={{ padding: '12px 13px', display: 'flex', flexDirection: 'column', gap: 9, background: checked ? t.card : t.amberWash }}>
          {list.length === 0 && (
            <span style={{ fontSize: 12.5, color: t.faint }}>
              {airport.all.length === 0 ? 'No NOTAMs on file for this airport.' : 'No keyword-flagged NOTAMs for today. Full list available below.'}
            </span>
          )}
          {visible.map((notam, index) => (
            <div key={`${notam.number || index}`} style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {index > 0 && <div style={{ height: 1, background: t.rowLine }} />}
              <PhoneNotamRecord
                notam={notam}
                groups={groups}
                muted={showAll && (notam.matches.length === 0 || !notam.inWindow || notam.status === 'expired')}
              />
            </div>
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowMore(true)}
              style={{
                fontFamily: 'inherit',
                border: 'none',
                background: 'transparent',
                textAlign: 'left',
                padding: '6px 0',
                fontSize: 12.5,
                fontWeight: 700,
                color: t.blue,
                cursor: 'pointer',
              }}
            >
              Show {hiddenCount} more
            </button>
          )}
        </div>
      )}

      {/* CHECKED sits directly under the raw text — where reading ends. */}
      <div style={{ padding: '12px 13px', borderTop: `1px solid ${t.rowLine}`, display: 'flex', gap: 10 }}>
        <button
          type="button"
          disabled={Boolean(airport.error) || ackBusy || !canAck}
          title={canAck ? undefined : VIEW_ONLY_TITLE}
          onClick={onAck}
          style={{
            fontFamily: t.mono,
            flex: 1,
            height: 48,
            borderRadius: 11,
            border: 'none',
            background: checked ? t.segment : t.green,
            color: checked ? t.body : t.onPrimary,
            fontSize: 13,
            fontWeight: 800,
            letterSpacing: '0.06em',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            cursor: airport.error || ackBusy ? 'default' : 'pointer',
            opacity: airport.error ? 0.5 : 1,
          }}
        >
          {ackBusy ? <Spinner size={15} track={t.greenBorder} color={t.onPrimary} /> : null}
          {checked ? 'Undo' : 'CHECKED'}
        </button>
        <button
          type="button"
          title={showAll ? 'Show flagged only' : `Show all NOTAMs (${airport.all.length})`}
          onClick={() => {
            setShowAll((v) => !v);
            setShowMore(true);
          }}
          style={{
            width: 48,
            height: 48,
            borderRadius: 11,
            border: `1px solid ${t.border}`,
            background: showAll ? t.blueTint : t.card,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: showAll ? t.blueDeep : t.muted,
            cursor: 'pointer',
            flex: 'none',
          }}
        >
          <Icon name="external-link" size={16} />
        </button>
      </div>
    </div>
  );
}

export default function NotamCheckPage({ navigate }) {
  const canRun = useCan()('wall.notam.run');
  const [state, setState] = useState(null);
  const [groups, setGroups] = useState([]);
  const [legend, setLegend] = useState([]);
  const [showAll, setShowAll] = useState({});
  const [running, setRunning] = useState(false);
  const [ackBusy, setAckBusy] = useState('');
  const [resyncBusy, setResyncBusy] = useState('');
  const [error, setError] = useState('');
  const flash = useToast();
  // C4 phone layout: one airport expanded at a time; null = auto (the first
  // unchecked airport), '' = all collapsed.
  const { width } = useViewport();
  const isPhone = width < 768;
  const [expandedIcao, setExpandedIcao] = useState(null);

  async function load() {
    try {
      setState(await fetchNotamCheckToday());
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  useEffect(() => {
    load();
    fetchAlertRules()
      .then((payload) => {
        const raw = payload.rules?.notamGroups || [];
        setGroups(buildHighlightGroups(raw));
        setLegend(raw.map((g) => ({ group: g.group, color: g.color })));
      })
      .catch(() => {});
    return subscribeWallStream('notam-check.changed', load, { surface: 'console' });
  }, []);

  async function runNow() {
    if (running) return;
    setRunning(true);
    setError('');
    try {
      const payload = await runNotamCheck();
      setState(payload);
      flash(`NOTAM check complete · ${payload.total} airports, notification ${payload.emailedTo ? `handed to the mail service for ${payload.emailedTo}` : 'not sent'}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRunning(false);
    }
  }

  async function resync(icao) {
    if (resyncBusy) return; // one in-flight retry at a time; button is disabled too
    setResyncBusy(icao);
    try {
      const payload = await resyncNotamCheckAirport(icao);
      setState(payload);
      const airport = payload.airports.find((a) => a.icao === icao);
      if (airport && !airport.error) flash(`${icao} resynced · ${airport.filtered.length} flagged`);
      else flash(`${icao} still failing`, t.red);
    } catch (err) {
      flash(errorText(err), t.red);
    } finally {
      setResyncBusy('');
    }
  }

  // M marks the airport in view (design "Ops Changes Dec", 01): the first footer on screen whose Mark button is live.
  // It presses that button, so the button's own rules (permission, old data, a fetch that failed) decide.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'm' && e.key !== 'M') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const el = e.target;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const btn = [...document.querySelectorAll('[data-airport-foot] [data-mark-checked]')].find((b) => {
        if (b.disabled) return false;
        const r = b.getBoundingClientRect();
        return r.bottom > 0 && r.top < window.innerHeight;
      });
      if (btn) { e.preventDefault(); btn.click(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function ack(icao) {
    setAckBusy(icao);
    setError('');
    try {
      const wasChecked = Boolean(state?.airports?.find((a) => a.icao === icao)?.checked);
      const payload = await ackNotamCheck(icao);
      setState(payload);
      if (payload.sign === 'CHECKED') flash('All airports checked — wall sign flipped to NOTAM CHECKED');
      else if (wasChecked) flash(`${icao} unchecked`, t.red);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAckBusy('');
    }
  }

  const airports = state?.airports || [];
  const loading = state === null && !error;
  const busy = loading || running;
  const phase = useLoadPhase(busy);

  return (
    <div>
      <NotamCardStyles />
      {!isPhone && (
      <PageHeader
        title="NOTAM Check"
        desc={
          <>
            The daily NOTAM triage for today's airports. Review the keyword-flagged notices per airport and press
            CHECKED — the wall sign flips to <strong style={{ color: t.ink, fontWeight: 600 }}>NOTAM CHECKED</strong> once
            every airport is done.
          </>
        }
        descMax={640}
      />
      )}

      {!isPhone && (
      <HelpBanner
        title="How this check works"
        items={[
          {
            title: 'Airports for today',
            body: `every departure and arrival across today's flights, deduplicated to one card per airport. It runs automatically at ${state?.checkHour ?? 10}:00 ${state?.timeZone || 'Europe/Riga'} and sends a notification email — no NOTAM content leaves this page.`,
          },
          {
            title: 'Flagged NOTAMs',
            body: 'notices matching the keyword filter and valid now → +24 h (PERM included) are shown first, with matched words highlighted in their category colour. Use Show all NOTAMs to read the full unfiltered list.',
          },
          {
            title: 'CHECKED',
            body: 'press per airport once reviewed; your name and time are recorded. When all airports are checked the wall sign turns green. Undo is there for mis-clicks.',
          },
        ]}
      />
      )}

      {phase === 'skeleton' && (
        <div className="cw-fade">
          <StateStrip
            tone="blue"
            spinner
            title="FETCHING NOTAMS…"
            body="Pulling today's airports from the flight schedule and querying the NOTAM source."
          />
          <SkeletonCards />
        </div>
      )}

      {phase === 'content' && error && (
        <div className="cw-fade">
          <StateStrip
            tone="red"
            icon="wifi-off"
            title="CHECK UNAVAILABLE"
            body="The NOTAM source did not respond. Today's flagged notices can't be verified — the wall sign stays on CHECK NOTAM until this clears."
          />
          <div style={{ background: t.card, border: `1px solid ${t.border}`, borderRadius: 16, padding: '36px 24px', textAlign: 'center', boxShadow: t.shadow, marginBottom: 20 }}>
            <div style={{ width: 56, height: 56, borderRadius: 14, background: t.redTint, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <Icon name="server-off" size={26} color={t.red} />
            </div>
            <div style={{ fontSize: 17, fontWeight: 800, marginBottom: 6 }}>Couldn't reach the NOTAM source</div>
            <div style={{ fontSize: 14, color: t.muted, maxWidth: 440, margin: '0 auto 8px', lineHeight: 1.55 }}>
              {state?.ranAt ? <>Last successful run was <strong style={{ color: t.ink }}>{zTime(state.ranAt)}</strong>. </> : null}
              This is usually a transient upstream timeout — retry the check.
            </div>
            <div style={{ ...mono, fontSize: 12, color: t.redDeep, background: t.redTint, border: `1px solid ${t.redBorder}`, borderRadius: 8, padding: '8px 12px', display: 'inline-block', marginBottom: 20, maxWidth: '100%', overflowWrap: 'anywhere' }}>
              {error}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              <Button variant="primary" icon="rotate-cw" action="wall.notam.run" onClick={runNow}>Retry check</Button>
            </div>
          </div>
        </div>
      )}

      {phase === 'content' && state && !state.day && !error && (
        <div className="cw-fade">
          <StateStrip
            tone="gray"
            icon="calendar-check-2"
            title="NO CHECK YET TODAY"
            body={`It runs automatically at ${state.checkHour}:00 ${state.timeZone} — or run it now.`}
          />
          <div style={{ background: t.card, border: `1.5px dashed ${t.borderInput}`, borderRadius: 16, padding: '48px 24px', textAlign: 'center' }}>
            <div style={{ width: 58, height: 58, borderRadius: 15, background: t.wash, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <Icon name="clipboard-check" size={27} color={t.ghost} />
            </div>
            <div style={{ fontSize: 17, fontWeight: 800, marginBottom: 6 }}>No check has run today yet</div>
            <div style={{ fontSize: 14, color: t.muted, maxWidth: 430, margin: '0 auto 20px', lineHeight: 1.55 }}>
              The daily run collects today's airports, filters the NOTAMs and raises the wall sign. You can start it
              manually without waiting for the schedule.
            </div>
            <Button icon="refresh-cw" action="wall.notam.run" onClick={runNow}>Run check now</Button>
          </div>
        </div>
      )}

      {phase === 'content' && state && state.day && airports.length === 0 && !error && (
        <div className="cw-fade">
          <StateStrip
            tone="gray"
            icon="calendar-check-2"
            title="NOTHING TO CHECK"
            body="No flights are scheduled for today, so there are no airports to review."
          />
          <div style={{ background: t.card, border: `1.5px dashed ${t.borderInput}`, borderRadius: 16, padding: '48px 24px', textAlign: 'center' }}>
            <div style={{ width: 58, height: 58, borderRadius: 15, background: t.wash, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <Icon name="plane-takeoff" size={27} color={t.ghost} />
            </div>
            <div style={{ fontSize: 17, fontWeight: 800, marginBottom: 6 }}>No airports for today</div>
            <div style={{ fontSize: 14, color: t.muted, maxWidth: 430, margin: '0 auto 20px', lineHeight: 1.55 }}>
              The check populates automatically from the day's departures and arrivals. When the first flight is
              scheduled, its airports appear here for triage.
            </div>
            {navigate && (
              <Button variant="ghost" icon="plane" onClick={() => navigate({ surface: 'console', page: 'flights' })}>
                Go to Flights
              </Button>
            )}
          </div>
        </div>
      )}

      {/* ── Phone (C4): progress header, one airport expanded at a time ── */}
      {phase === 'content' && state && state.day && airports.length > 0 && isPhone && (
        <div className="cw-fade">
          {error && <ErrorBanner>{error}</ErrorBanner>}
          {state.lastRunError && <ErrorBanner>Last scheduled run failed: {state.lastRunError}</ErrorBanner>}
          <div
            style={{
              background: t.card,
              border: `1px solid ${t.border}`,
              borderRadius: 13,
              padding: '12px 14px',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              marginBottom: 10,
            }}
          >
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: t.ink }}>
                {state.done} of {state.total} checked
              </span>
              <div style={{ height: 6, borderRadius: 3, background: t.rowLine, overflow: 'hidden' }}>
                <span
                  style={{
                    display: 'block',
                    width: `${state.total > 0 ? Math.round((state.done / state.total) * 100) : 0}%`,
                    height: 6,
                    background: t.green,
                    transition: 'width .3s ease',
                  }}
                />
              </div>
            </div>
            <span style={{ fontFamily: t.mono, fontSize: 11.5, color: t.faint, flex: 'none' }}>{zTime(state.ranAt)}</span>
            <button
              type="button"
              title={!canRun ? VIEW_ONLY_TITLE : running ? 'Running…' : 'Run check now'}
              disabled={!canRun}
              onClick={runNow}
              style={{
                width: 44,
                height: 44,
                borderRadius: 11,
                border: `1px solid ${t.border}`,
                background: t.card,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: t.muted,
                cursor: 'pointer',
                flex: 'none',
              }}
            >
              {running ? <Spinner size={16} /> : <Icon name="refresh-cw" size={16} />}
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {(() => {
              const firstUnchecked = airports.find((a) => !a.checked)?.icao ?? '';
              const openIcao = expandedIcao === null ? firstUnchecked : expandedIcao;
              return airports.map((airport) => (
                <PhoneAirportCard
                  key={airport.icao}
                  airport={airport}
                  groups={groups}
                  expanded={airport.icao === openIcao}
                  onExpand={() => setExpandedIcao(airport.icao)}
                  onCollapse={() => setExpandedIcao('')}
                  onAck={() => ack(airport.icao)}
                  ackBusy={ackBusy === airport.icao}
                  onResync={() => resync(airport.icao)}
                  resyncBusy={resyncBusy === airport.icao}
                  onReport={navigate ? () => navigate({ surface: 'console', page: 'reports' }) : null}
                />
              ));
            })()}
          </div>
          <div style={{ fontSize: 12.5, color: t.faint, marginTop: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {state.emailedTo && (
              <span>Notification email handed to the mail service for {state.emailedTo}{state.emailedAt ? ` at ${zTime(state.emailedAt)}` : ''}</span>
            )}
            {state.emailError && (
              <span style={{ color: t.redDeep, fontWeight: 600 }}>Email problem: {state.emailError}</span>
            )}
          </div>
        </div>
      )}

      {phase === 'content' && state && state.day && airports.length > 0 && !isPhone && (
        <div className="cw-fade">
          {error && <ErrorBanner>{error}</ErrorBanner>}
          {state.lastRunError && <ErrorBanner>Last scheduled run failed: {state.lastRunError}</ErrorBanner>}
          <SignBanner
            sign={state.sign}
            done={state.done}
            total={state.total}
            ranAt={state.ranAt}
            running={running}
            onRun={runNow}
          />
          <ProgressCard done={state.done} total={state.total} legend={legend} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {airports.map((airport) => (
              <AirportCard
                key={airport.icao}
                airport={airport}
                groups={groups}
                expanded={Boolean(showAll[airport.icao])}
                onToggleAll={() => setShowAll((prev) => ({ ...prev, [airport.icao]: !prev[airport.icao] }))}
                onAck={() => ack(airport.icao)}
                ackBusy={ackBusy === airport.icao}
                onResync={() => resync(airport.icao)}
                resyncBusy={resyncBusy === airport.icao}
              />
            ))}
          </div>
          <div style={{ fontSize: 12.5, color: t.faint, marginTop: 14, textAlign: 'right', display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
            {state.emailedTo && (
              <span>Notification email handed to the mail service for {state.emailedTo}{state.emailedAt ? ` at ${zTime(state.emailedAt)}` : ''}</span>
            )}
            {state.remindersSent > 0 && (
              <span>
                {state.remindersSent} reminder{state.remindersSent === 1 ? '' : 's'} sent
                {state.lastReminderAt ? ` · last at ${zTime(state.lastReminderAt)}` : ''} · every {state.reminderIntervalMin} min until all checked
              </span>
            )}
            {state.emailError && (
              <span style={{ color: t.redDeep, fontWeight: 600 }}>Email problem: {state.emailError}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
