import { useEffect, useRef, useState } from 'react';
import Header, { FALLBACK_CLOCKS } from './components/Header';
import BoardGuard, { WallPart, WallPartFailed } from './components/DisplayGuards';
import ErrorBoundary from './components/ErrorBoundary';
import UpcomingTable from './components/UpcomingTable';
import FlightOverlay from './components/FlightOverlay';
import {
  fetchDisplayClocks,
  fetchDisplaySettings,
  fetchNotamCheckToday,
  fetchTimelineAircraft,
  reportDisplayEnv,
} from './services/timelineApi';
import { measureNowLine } from './services/nowLineProbe';
import { subscribeWallStream } from './services/wallStream';
import { WallColorsProvider } from './theme/WallColorsContext';
import { collectViewportEnv, defaultDeviceLabel, getDeviceId } from './services/device';
import useViewport from './hooks/useViewport';
import ResponsiveWall from './components/mobile/ResponsiveWall';
import VoiceReadout from './components/VoiceReadout';

import { WALL_FONT, applyWallFont } from './theme/wallFont';
import { WallDisplayProvider } from './theme/WallDisplayContext';
import { windowCheckLine } from './services/windowCheck';
import { errorText } from './services/errorText';
import { WALL_SIGN } from './theme/wallSign';
// Item 1 diagnostic: append ?debug=viewport to the wall URL to see the
// screen's real rendering environment without devtools. The same values are
// reported to /api/display/env either way (visible on console Settings).
function ViewportDebug() {
  const [env, setEnv] = useState(() => collectViewportEnv());
  useEffect(() => {
    const onResize = () => setEnv(collectViewportEnv());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const rows = [
    ['viewport (CSS px)', `${env.innerWidth} × ${env.innerHeight}`],
    ['devicePixelRatio', String(env.devicePixelRatio)],
    ['screen', `${env.screenWidth} × ${env.screenHeight}`],
    ['visualViewport scale', String(env.visualViewportScale ?? '—')],
    ['outer/inner ratio', String(env.zoomOuterRatio ?? '—')],
    ['root font size', `${env.rootFontSize}px`],
    ['device id', getDeviceId()],
  ];
  return (
    <div style={{ position: 'fixed', top: 8, right: 8, zIndex: 9999, background: 'rgba(8,12,22,.92)', border: '1px solid rgba(120,150,220,.5)', borderRadius: 8, padding: '10px 14px', fontFamily: WALL_FONT, fontSize: 12, color: '#cfe0ff', lineHeight: 1.7 }}>
      <div style={{ fontWeight: 700, marginBottom: 4, color: '#8fb3ff' }}>VIEWPORT DEBUG</div>
      {rows.map(([k, v]) => (
        <div key={k}><span style={{ color: '#7a8aab' }}>{k}: </span>{v}</div>
      ))}
    </div>
  );
}

// Daily NOTAM-check wall sign (view-only: the display just renders the state
// the backend pushes; acknowledgments happen in the Console). Removed 2026-11-10 (bug report 8, part 1F), back
// 2026-12-13 at ops' request (Bug Report 9), as it was.
function NotamSign({ sign, scale = 1 }) {
  const v = WALL_SIGN[sign];
  if (!v) return null;
  return (
    <>
      <style>{'@keyframes cwsignpulse{0%,100%{opacity:1}50%{opacity:.55}}'}</style>
      <div
        data-wall-notam-sign={sign}
        style={{
          fontFamily: WALL_FONT,
          fontSize: Math.round(14 * scale),
          fontWeight: 700,
          letterSpacing: '1px',
          color: v.text,
          background: v.bg,
          border: `1px solid ${v.border}`,
          borderRadius: 8,
          padding: '8px 14px',
          whiteSpace: 'nowrap',
          animation: v.pulse ? 'cwsignpulse 1.6s ease-in-out infinite' : 'none',
          boxShadow: `0 0 ${v.pulse ? 18 : 12}px ${v.glow}`,
        }}
      >
        {v.label}
      </div>
    </>
  );
}
const POLL_MS = 60_000;

// Captured at module evaluation — the router normalizes the URL (dropping
// the query) before components mount, so read it before that happens.
const DEBUG_VIEWPORT = /[?&#]debug/.test(window.location.href);

// The ops room display must never go blank from one error (2026-11-13). Every part below sits in its own boundary
// (components/DisplayGuards.jsx): a part that throws is replaced by a small message, tries again on its own, and the
// rest of the display keeps running. This outer one is for an error in the display's own body: it too tries again on
// its own (5 s, 15 s, 60 s, then every 60 s), so the screen comes back without anyone touching it.
// With no error the boundaries draw nothing: the display's elements and styles are what they were.
export default function DisplayApp() {
  return (
    <ErrorBoundary where="display" autoRetry fallback={(retry) => <WallPartFailed part="display" onRetry={retry} style={{ margin: 16 }} />}>
      <DisplayParts />
    </ErrorBoundary>
  );
}

function DisplayParts() {
  const [aircraft, setAircraft] = useState([]);
  const [windowStartUtc, setWindowStartUtc] = useState('');
  const [windowEndUtc, setWindowEndUtc] = useState('');
  const [error, setError] = useState('');
  // Flight-count check line (bug report 7 follow-up item 2): shown only when it is a warning or an error.
  const [countLine, setCountLine] = useState(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [limitations, setLimitations] = useState([]);
  const [clocks, setClocks] = useState(FALLBACK_CLOCKS);
  // Full NOTAM-check payload (per-airport checked state) — the phone's
  // Attention tab reads it; the desktop wall keeps using only the sign.
  const [notamState, setNotamState] = useState(null);
  const notamSign = notamState?.sign || 'NONE';   // the wall's top-right sign follows the same payload
  // Last successful timeline load — feeds the mobile staleness judgement.
  const [dataUpdatedAt, setDataUpdatedAt] = useState(0);
  const [scale, setScale] = useState(1.3); // display scale (ops-room legibility)
  const [timeZoom, setTimeZoom] = useState(1); // hour-gridline spacing (time-axis zoom)
  const [rowZoom, setRowZoom] = useState(1); // vertical size (row spacing)
  const [pillHeight, setPillHeight] = useState(1); // pill body thickness (Item 3)
  const [markerScale, setMarkerScale] = useState(1); // marker chip row size (Item 3)
  const [labelScale, setLabelScale] = useState(1); // ID / route / times text (Item 3)
  const [overlayScale, setOverlayScale] = useState(1.3); // side overlay, independent of the board
  const [sidebarScale, setSidebarScale] = useState(1.3); // legend/limitations panel
  const [headerScale, setHeaderScale] = useState(1.3); // top clock bar (own control)
  const [acColScale, setAcColScale] = useState(1); // left aircraft column (own control)
  const [autoFitRows, setAutoFitRows] = useState(false); // Item 2: fit all rows to the viewport
  const [mvtThresholdMin, setMvtThresholdMin] = useState(15); // MVT flash threshold
  const [mvtFlashSeconds, setMvtFlashSeconds] = useState(1); // MVT blink period
  const [unconfirmedOutline, setUnconfirmedOutline] = useState(true); // bug 6 item 2
  const [upcomingTable, setUpcomingTable] = useState({ enabled: false, side: 'right', scale: 1, widthPct: 30 });
  // Per-account wall colour overrides ({ tokenKey: "#rrggbb" }) — resolved
  // against the shipped defaults by WallColorsProvider. Arrives with the
  // same settings fetch as the sizing knobs, so the config.changed SSE
  // (section 'settings' → loadSettings) live-updates colours too.
  const [wallColorOverrides, setWallColorOverrides] = useState({});
  // Chip visibility + horizontal knobs (bug report 7 items 3 and 5): same fetch, same live route as the colours.
  const [displayOptions, setDisplayOptions] = useState({});
  // Before the first settings fetch answers, the wall renders in the default text font (the variable's fallback
  // is the same stack, so nothing flashes between fonts unless a different one is saved).
  useEffect(() => { applyWallFont(undefined); }, []);
  const loadingRef = useRef(false);
  const deviceIdRef = useRef(getDeviceId());
  const accountRef = useRef(''); // this screen's signed-in account (profile key)
  const debugViewport = DEBUG_VIEWPORT;
  // Responsive dispatch (design sections A/B/E): the ops-room wall keeps
  // today's rendering from 1920 up; anything narrower gets the phone/tablet
  // views. Data fetching stays HERE either way, so the visibility window,
  // per-account settings and SSE refresh are inherited unchanged.
  const vp = useViewport();

  async function loadTimeline({ refresh = true } = {}) {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const result = await fetchTimelineAircraft({ refresh });
      setAircraft(result.aircraft);
      setWindowStartUtc(result.windowStartUtc || '');
      setWindowEndUtc(result.windowEndUtc || '');
      setLimitations(result.limitations || []);
      setCountLine(windowCheckLine(result.windowCheck, { received: result.receivedFlights, drawn: result.drawnFlights }));
      setError('');
      setDataUpdatedAt(Date.now());
    } catch (err) {
      // Keep showing the last good board; surface the problem quietly.
      setError(errorText(err));
    } finally {
      setLoadedOnce(true);
      loadingRef.current = false;
    }
  }

  async function loadClocks() {
    try {
      const payload = await fetchDisplayClocks();
      if (Array.isArray(payload.clocks) && payload.clocks.length > 0) {
        setClocks(payload.clocks);
      }
    } catch {
      /* keep current clocks */
    }
  }

  async function loadSettings() {
    try {
      const payload = await fetchDisplaySettings();
      accountRef.current = String(payload.account || '').toLowerCase();
      const colors = payload.settings?.colors;
      setWallColorOverrides(colors && typeof colors === 'object' ? colors : {});
      // The text font travels with the same fetch as the colours and takes the same live route
      // (config.changed → loadSettings): one CSS variable on <html>, no reload.
      applyWallFont(payload.settings?.font, payload.settings?.zeroStyle);
      setDisplayOptions(payload.settings ?? {});
      setAutoFitRows(payload.settings?.autoFitRows === true);
      if (Number.isFinite(payload.settings?.mvtThresholdMin)) setMvtThresholdMin(payload.settings.mvtThresholdMin);
      if (Number.isFinite(payload.settings?.mvtFlashSeconds)) setMvtFlashSeconds(payload.settings.mvtFlashSeconds);
      setUnconfirmedOutline(payload.settings?.unconfirmedOutline !== false);
      setUpcomingTable({
        enabled: payload.settings?.upcomingTableEnabled === true,
        side: payload.settings?.upcomingTableSide === 'left' ? 'left' : 'right',
        scale: Number.isFinite(payload.settings?.upcomingTableScale) ? payload.settings.upcomingTableScale : 1,
        widthPct: Number.isFinite(payload.settings?.upcomingTableWidthPct) ? payload.settings.upcomingTableWidthPct : 30,
      });
      if (Number.isFinite(payload.settings?.scale)) setScale(payload.settings.scale);
      if (Number.isFinite(payload.settings?.timeZoom)) setTimeZoom(payload.settings.timeZoom);
      if (Number.isFinite(payload.settings?.rowZoom)) setRowZoom(payload.settings.rowZoom);
      if (Number.isFinite(payload.settings?.pillHeight)) setPillHeight(payload.settings.pillHeight);
      if (Number.isFinite(payload.settings?.markerScale)) setMarkerScale(payload.settings.markerScale);
      if (Number.isFinite(payload.settings?.labelScale)) setLabelScale(payload.settings.labelScale);
      if (Number.isFinite(payload.settings?.overlayScale)) setOverlayScale(payload.settings.overlayScale);
      if (Number.isFinite(payload.settings?.sidebarScale)) setSidebarScale(payload.settings.sidebarScale);
      if (Number.isFinite(payload.settings?.headerScale)) setHeaderScale(payload.settings.headerScale);
      if (Number.isFinite(payload.settings?.acColScale)) setAcColScale(payload.settings.acColScale);
    } catch {
      /* keep current scale */
    }
  }

  useEffect(() => {
    // refresh=false everywhere: the BACKEND owns Leon polling on its own
    // (staggered, backed-off) timer; the wall just reads the cache. The old
    // refresh=true poll forced an extra full sync cycle every 60s on top of
    // the backend's own, which helped trip Leon's rate protection.
    loadTimeline({ refresh: false });
    loadClocks();
    loadSettings();
    fetchNotamCheckToday().then((p) => setNotamState(p)).catch(() => {});
    const id = setInterval(() => loadTimeline({ refresh: false }), POLL_MS);
    // Item 1: report this screen's real rendering environment (and again on
    // resize) so the console shows what the wall actually has to work with.
    reportDisplayEnv({ deviceId: deviceIdRef.current, surface: 'wall', label: undefined, env: collectViewportEnv() });
    // Clock + now-line telemetry, every minute: the display's clock vs the server's, and the line's error on
    // screen. Read in the console (display devices) and by the operator — measurement only.
    const clockTimer = setInterval(() => {
      reportDisplayEnv({ deviceId: deviceIdRef.current, surface: 'wall', clock: { visibility: document.visibilityState, ...(measureNowLine() || {}) } });
    }, 60_000);
    let envTimer;
    const onResize = () => {
      clearTimeout(envTimer);
      envTimer = setTimeout(() => {
        reportDisplayEnv({ deviceId: deviceIdRef.current, surface: 'wall', env: collectViewportEnv() });
        loadSettings();
      }, 1500);
    };
    window.addEventListener('resize', onResize);
    return () => { clearInterval(id); clearInterval(clockTimer); clearTimeout(envTimer); window.removeEventListener('resize', onResize); };
  }, []);

  // Live pushes from the Console: limitations edits repaint the sidebar and
  // flight chips within a second or two; clock config changes swap the bar.
  useEffect(() => {
    const unsubscribers = [
      subscribeWallStream('limitations.changed', () => loadTimeline({ refresh: false })),
      // IMP entries and NTM/WX findings no longer render in the sidebar —
      // they only affect per-flight pill markers, so a cheap re-read of the
      // decorated flights is all these events need.
      subscribeWallStream('important.changed', () => loadTimeline({ refresh: false })),
      // CAA parity with IMPORTANT (bug report item 12): entry edits repaint
      // the matched flights' markers/overlay data within ~1-2s.
      subscribeWallStream('caa.changed', () => loadTimeline({ refresh: false })),
      subscribeWallStream('alerts.changed', () => loadTimeline({ refresh: false })),
      // Operator activated/deactivated or aircraft shown/hidden: lanes
      // appear/disappear within ~1-2s (cache read; whole-slice replace keeps
      // it idempotent with the 60s poll).
      subscribeWallStream('roster.changed', () => loadTimeline({ refresh: false })),
      // Flight data changed server-side (webhook re-pull or a sync cycle
      // that updated/evicted flights): re-read the decorated cache so new
      // ETD/ETA/ATD/ATA, delays and movement states show within ~1-2s.
      subscribeWallStream('flight.changed', () => loadTimeline({ refresh: false })),
      // CheckWX categories refreshed (rides with the daily check) — re-read
      // so the per-airport WX dots update.
      subscribeWallStream('weather.changed', () => loadTimeline({ refresh: false })),
      // Sign update AND a cheap re-read: acking an airport on the console
      // clears that airport's NTM/WX pill markers within ~1-2s (server-side
      // decoration drops findings for CHECKED airports).
      subscribeWallStream('notam-check.changed', () => {
        loadTimeline({ refresh: false });
        // Per-airport checked state for the mobile Attention tab.
        fetchNotamCheckToday().then((p) => setNotamState(p)).catch(() => {});
      }),
      subscribeWallStream('config.changed', (event) => {
        if (!event.section || event.section === 'clocks') loadClocks();
        if (!event.section || event.section === 'settings') {
          // Profile scoping: an edit aimed at ANOTHER account's profile
          // must not resize this screen (personal tuning vs the big wall).
          if (event.account && accountRef.current && event.account !== accountRef.current) return;
          loadSettings();
          // Visibility-window settings (upcoming horizon / post-landing)
          // filter flights SERVER-side — re-read the timeline so a changed
          // threshold takes effect immediately, not at the next poll.
          loadTimeline({ refresh: false });
        }
      }),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, []);

  return (
    <WallColorsProvider colors={wallColorOverrides}>
    <WallDisplayProvider settings={displayOptions}>
    {vp.isWallDesktop ? (
    <div style={s.shell}>
      {/* Clocks bar + wall sign scale with the SIDEBAR scale; the overlay
          with its own scale — the board scale moves neither (Item 2). */}
{/* The NOTAM CHECKED / CHECK NOTAM sign in the top right corner: back 2026-12-13 (see NotamSign). */}
      <WallPart where="display/header">
      <Header
        clocks={clocks}
        scale={headerScale}
        rightSlot={<NotamSign sign={notamSign} scale={sidebarScale} />}
      />
      </WallPart>
      {/* the overlay's own state and stream; the flight panel inside it has its own boundary (display/flight) */}
      <WallPart where="display/overlay" fallbackStyle={{ position: 'fixed', right: 0, top: Math.round(92 * headerScale), zIndex: 150 }}>
      <FlightOverlay topOffset={Math.round(92 * headerScale)} scale={overlayScale} />
      </WallPart>
      {/* Sidebar shows ONLY the manual text limitations from the Limitations
          page — NTM/WX/IMP markers live on the flight pills instead. */}
      <div style={s.boardRow}>
      {upcomingTable.enabled && upcomingTable.side === 'left' && (
        <WallPart where="display/upcoming">
        <UpcomingTable scale={upcomingTable.scale} widthPct={upcomingTable.widthPct} />
        </WallPart>
      )}
      {/* The timeline: Board, in the guard that keeps the last good picture and a "NOT LIVE" mark while it fails */}
      <BoardGuard
        aircraft={aircraft}
        limitations={limitations}
        windowStartUtc={windowStartUtc}
        windowEndUtc={windowEndUtc}
        scale={scale}
        timeZoom={timeZoom}
        rowZoom={rowZoom}
        pillHeight={pillHeight}
        markerScale={markerScale}
        labelScale={labelScale}
        sidebarScale={sidebarScale}
        acColScale={acColScale}
        mvtThresholdMin={mvtThresholdMin}
        mvtFlashSeconds={mvtFlashSeconds}
        showUnconfirmedRing={unconfirmedOutline}
        autoFitRows={autoFitRows}
        onAutoFitComputed={(computedFit) => {
          // Read-only readout for console Settings; debounced by the fact
          // that Board only calls this when the computed values CHANGE.
          reportDisplayEnv({ deviceId: deviceIdRef.current, surface: 'wall', env: collectViewportEnv(), computedFit });
        }}
      />
      {upcomingTable.enabled && upcomingTable.side === 'right' && (
        <WallPart where="display/upcoming">
        <UpcomingTable scale={upcomingTable.scale} widthPct={upcomingTable.widthPct} />
        </WallPart>
      )}
      </div>
      {/* Read-only voice readout (item 6): bottom centre, room wall only —
          the phone/tablet views are personal screens and don't show it. */}
      <WallPart where="display/voice" fallbackStyle={{ position: 'fixed', left: '50%', bottom: 10, transform: 'translateX(-50%)', zIndex: 200, margin: 0 }}>
      <VoiceReadout scale={sidebarScale} />
      </WallPart>
      {debugViewport && <WallPart where="display/debug" fallbackStyle={{ position: 'fixed', left: 12, top: 12, zIndex: 300, margin: 0 }}><ViewportDebug /></WallPart>}
      {!loadedOnce && <div style={s.notice}>Loading timeline…</div>}
      {error && <div style={{ ...s.notice, ...s.noticeError }}>Data unavailable: {error}</div>}
      {countLine && countLine.level !== 'ok' && (
        <div data-count-line={countLine.level} style={{ ...s.countLine, ...(countLine.level === 'error' ? s.countLineError : s.countLineWarn) }}>{countLine.text}</div>
      )}
    </div>
    ) : (
    <WallPart where="display/narrow" fallbackStyle={{ margin: 16 }}>
    <ResponsiveWall
      vp={vp}
      aircraft={aircraft}
      limitations={limitations}
      windowStartUtc={windowStartUtc}
      windowEndUtc={windowEndUtc}
      clocks={clocks}
      notamState={notamState}
      mvtThresholdMin={mvtThresholdMin}
      mvtFlashSeconds={mvtFlashSeconds}
      showUnconfirmedRing={unconfirmedOutline}
      displaySettings={displayOptions}
      loadedOnce={loadedOnce}
      error={error}
      dataUpdatedAt={dataUpdatedAt}
      onReload={() => {
        loadTimeline({ refresh: false });
        loadClocks();
        loadSettings();
        fetchNotamCheckToday().then((p) => setNotamState(p)).catch(() => {});
      }}
    />
    </WallPart>
    )}
    </WallDisplayProvider>
    </WallColorsProvider>
  );
}

const s = {
  shell: { height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', fontFamily: WALL_FONT },
  // Upcoming Flight Table sits beside the board; the board flexes to the rest.
  boardRow: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'row', overflow: 'hidden' },
  notice: {
    position: 'fixed',
    bottom: 10,
    right: 12,
    zIndex: 200,
    fontSize: 11,
    color: '#8090b8',
    background: 'rgba(21,26,39,.92)',
    border: '1px solid #222840',
    borderRadius: 6,
    padding: '5px 10px',
    maxWidth: 420,
  },
  noticeError: { color: '#ef9a9a', borderColor: 'rgba(239,106,106,.35)' },
  // Read from across the room: larger than the corner notices, bottom-left so it never covers the now-line labels.
  countLine: {
    position: 'fixed',
    left: 12,
    bottom: 10,
    zIndex: 210,
    maxWidth: '62vw',
    fontSize: 16,
    fontWeight: 700,
    lineHeight: 1.3,
    borderRadius: 6,
    padding: '6px 12px',
    border: '2px solid',
  },
  countLineError: { color: '#fff', background: 'rgba(150,28,28,.94)', borderColor: '#ef6a6a' },
  countLineWarn: { color: '#1a1300', background: 'rgba(240,180,40,.95)', borderColor: '#ffd36a' },
};
