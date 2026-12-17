import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { p2, clamp } from '../data';
import FlightPill, { pillVerticalMetrics, horizontalMetrics, wallFloorsCss } from './FlightPill';
import { useWallDisplay } from '../theme/WallDisplayContext';
import FlightInfoTab from './FlightInfoTab';
import { useWallColors } from '../theme/WallColorsContext';
import {
  aogStylesFor,
  chromeFor,
  legendSwatchesFor,
  wxLegendSwatchesFor,
} from '../theme/wallColors';

import { WALL_FONT } from '../theme/wallFont';
// Pill fill semantics (Leon-derived — see digital-wall/LEON-PILL-MAPPING.md).
// Timeline agenda — the exact labels from the ops mockup, plus the two
// existing wall states (hollow Estimated, hatched AOG) that still exist.
// Swatch colours come from legendSwatchesFor(tokens): the shipped muted
// variants of the pill-fill tokens until a state token is overridden.
export function makeLegend(leg) {
  return [
    { status: 'scheduled', label: 'Not departed', color: leg.scheduled },
    { status: 'airborne',  label: 'Airborne',     color: leg.airborne },
    { status: 'delayed',   label: 'Delayed',      color: leg.delayed },
    { status: 'ctot',      label: 'CTOT',         color: leg.ctot },
    { status: 'arrived',   label: 'Arrived',      color: leg.arrived },
    { status: 'estimated', label: 'Estimated',    color: leg.estimatedOutline, fill: leg.estimatedFill, hollow: true },
    { status: 'aog',       label: 'AOG',          color: leg.aogFill, stripe: leg.aogStripe, border: `1px dashed ${leg.aogBorder}`, hatch: true },
  ];
}

// WX agenda — the SAME scheme that colours the airport codes on pills
// (bug report 2 items 1+6): one vocabulary, not two. Ops wrote
// "above/average/below average / no forecast"; these labels reconcile that
// wording with the real flight categories — a label-only change if they
// insist on their exact words. Swatches from wxLegendSwatchesFor(tokens).
export function makeWxLegend(wx) {
  return [
    { label: 'VFR — good',        color: wx.VFR },
    { label: 'MVFR — marginal',   color: wx.MVFR },
    { label: 'LIFR — worst',      color: wx.LIFR },
    { label: 'IFR / no forecast', color: wx.ifrFill, border: wx.ifrBorder },
  ];
}

// Idle time before the view glides back to "now" (Item 3).
const AUTO_RETURN_TO_NOW_MS = 10_000;

function nowFracUtc(nowMs, windowStartMs, windowDurationMs) {
  return clamp((nowMs - windowStartMs) / windowDurationMs);
}

function nowTimeStr(nowMs) {
  const n = new Date(nowMs);
  return `${p2(n.getUTCHours())}:${p2(n.getUTCMinutes())}Z`;
}

function SoftGrid({ hours, stroke }) {
  return (
    <svg
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      preserveAspectRatio="none"
    >
      <defs>
        <filter id="gblur"><feGaussianBlur stdDeviation="1.2" /></filter>
      </defs>
      {Array.from({ length: hours - 1 }, (_, i) => (
        <line
          key={i}
          x1={((i + 1) / hours * 100).toFixed(3) + '%'} y1="0"
          x2={((i + 1) / hours * 100).toFixed(3) + '%'} y2="100%"
          stroke={stroke} strokeWidth="1" filter="url(#gblur)"
        />
      ))}
    </svg>
  );
}

function toMs(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// Front text (LIM circles + callsign + gap) and below-pill text (route + times) widths in px — ONE definition
// used by the render path and by both auto-fits, so packing, fitting and drawing agree (bug report 7 item 3).
function frontPadPx(fl, V, H, scale) {
  const sz = (v) => Math.round(v * scale);
  const limCircle = Math.max(10, V.fonts.id + sz(3));
  const limW = ((fl.limitationIds || []).length) * (limCircle + sz(3));
  return limW + String(fl.fn ?? '').length * V.fonts.id * 0.62 + H.frontSlack;
}
function belowPadPx(fl, V, H) {
  const chars = String(fl.dep ?? '').length + String(fl.arr ?? '').length + 4
    + String(fl.depHm ?? '').length + String(fl.arrHm ?? '').length + 10;
  return chars * V.fonts.times * 0.62 + H.neighbourSafety;
}
/** Lanes per aircraft row for a given set of sizes — what both auto-fits measure. */
function laneCountsFor(aircraft, { windowStartMs, windowDurationMs, timelinePx, scale, labelScale, markerScale, horizontal }) {
  const V = pillVerticalMetrics(scale, 1, { labelScale, markerScale, callsignScale: horizontal.callsignScale, routeScale: horizontal.routeScale, floorTextPx: horizontal.floorTextPx });
  const H = horizontalMetrics(scale, horizontal, markerScale);
  return aircraft.map((ac) => {
    try {
      return assignFlightLanes(ac.flights || [], {
        windowStartMs, windowDurationMs, timelinePx, laneGapPx: H.laneGapPx, minVisualMs: H.minPillMs,
        frontPadFracOf: (fl) => (timelinePx > 0 ? frontPadPx(fl, V, H, scale) / timelinePx : 0),
        minWidthFracOf: (fl) => (timelinePx > 0 ? belowPadPx(fl, V, H) / timelinePx : 0),
      }).lanes || 1;
    } catch { return 1; }
  });
}

function assignFlightLanes(flights, { windowStartMs, windowDurationMs, timelinePx, frontPadFracOf = null, minWidthFracOf = null, laneGapPx = 14, minVisualMs = 45 * 60 * 1000 }) {
  // Reserved minimum length (shipped 45 min) and the breathing room between pills (shipped 14 px) are the
  // horizontal section's "Minimum pill length" and "Gap to next flight" (bug report 7 item 3).
  const MIN_VISUAL_DURATION_MS = minVisualMs;
  const LANE_GAP_PX = laneGapPx; // visual breathing room between rounded pills
  const frac = (ms) => clamp((ms - windowStartMs) / windowDurationMs);
  const gapFrac = timelinePx > 0 ? (LANE_GAP_PX / timelinePx) : 0;

  const sorted = [...(flights || [])]
    .map((flight) => {
      const startMs = toMs(flight.startUtcMs);
      const depCrossEndMs = Math.max(
        startMs,
        toMs(flight.delayedStartUtcMs, startMs + toMs(flight.depDelayMin, 0) * 60_000)
      );
      const schedArrMs = Math.max(depCrossEndMs, toMs(flight.scheduledEndUtcMs, depCrossEndMs));
      const arrCrossEndMs = Math.max(schedArrMs, toMs(flight.endUtcMs, schedArrMs));
      const endMs = Math.max(startMs + MIN_VISUAL_DURATION_MS, arrCrossEndMs);
      const startFrac = frac(startMs);
      // Route/times below the pill are ALWAYS visible (bug report 2 item
      // 3): reserve their width in the lane so nothing can sit on them —
      // flights that would collide wrap to a new lane instead.
      const minWidthFrac = typeof minWidthFracOf === 'function' ? Math.max(0, minWidthFracOf(flight)) : 0;
      return {
        ...flight,
        __startFrac: startFrac,
        __endFrac: Math.max(frac(endMs), startFrac + minWidthFrac),
        // Callsign-in-front (old-wall layout): the front text occupies real
        // horizontal space BEFORE the pill — reserve it during packing so
        // a callsign can never print over the previous pill in the lane.
        __frontPadFrac: typeof frontPadFracOf === 'function' ? Math.max(0, frontPadFracOf(flight)) : 0,
      };
    })
    .sort((a, b) => a.__startFrac - b.__startFrac);

  const laneEnds = [];
  const withLanes = [];

  for (const flight of sorted) {
    const startFrac = flight.__startFrac - flight.__frontPadFrac;
    const endFrac = flight.__endFrac;
    let lane = laneEnds.findIndex((laneEndFrac) => startFrac >= laneEndFrac);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(endFrac + gapFrac);
    } else {
      laneEnds[lane] = endFrac + gapFrac;
    }
    withLanes.push({ ...flight, __lane: lane, __laneStartFrac: startFrac, __endFrac: undefined });
  }

  // Neighbour awareness (1B/2A): each flight learns how far away the NEXT
  // flight in its own lane starts, so marker rows and below-pill text can
  // budget their width against the neighbour instead of printing over it.
  const byLane = new Map();
  for (const flight of withLanes) {
    if (!byLane.has(flight.__lane)) byLane.set(flight.__lane, []);
    byLane.get(flight.__lane).push(flight);
  }
  for (const laneFlights of byLane.values()) {
    laneFlights.sort((a, b) => a.__laneStartFrac - b.__laneStartFrac);
    for (let i = 0; i < laneFlights.length; i += 1) {
      const next = laneFlights[i + 1];
      // The usable gap ends where the NEXT flight's front text begins.
      laneFlights[i].__nextGapFrac = next
        ? (next.__laneStartFrac - (next.__frontPadFrac || 0)) - laneFlights[i].__laneStartFrac
        : null;
      laneFlights[i].__laneStartFrac = undefined;
    }
  }

  return {
    flights: withLanes,
    lanes: Math.max(1, laneEnds.length),
  };
}

export default function Board({ aircraft = [], limitations = [], windowStartUtc, windowEndUtc, scale = 1, timeZoom = 1, rowZoom = 1, pillHeight = 1, markerScale = 1, labelScale = 1, sidebarScale = 1.3, acColScale = 1, mvtThresholdMin = 15, mvtFlashSeconds = 1, autoFitRows = false, onAutoFitComputed = null, horizontalOverride = null,
  bodyContent = 'icao', bodyRight = null, belowText = null,
  showUnconfirmedRing = true,
  // ── Mobile/tablet additive props — every default reproduces today's
  // ops-room wall EXACTLY (the ≥1920 render never passes any of these). ──
  hideSidebar = false,          // skip the left legend/limitations panel
  rowHeightPx = null,           // fixed aircraft-row height (grows for extra lanes)
  viewportHoursOverride = null, // hours visible at once (2 phone / 3 tablet / 6 / 24)
  maxMarkers = null,            // cap marker chips at N + "+N" (IMP > NTM > CAA > WX)
  forceMarkerMode = null,       // e.g. 'dots' for the phone mini timeline
  markersInside = false,        // dots inside the pill body (with forceMarkerMode='dots')
  staleMode = false,            // stale feed: dashed neutral pills, now-line HIDDEN
  onPillTap = null,             // tap → detail sheet (replaces the desktop info tab)
  touchHitMinPx = null,         // pad each pill's hit area to ≥N px per axis
  autoReturnToNow = true,       // the ops wall drifts back to "now" when idle; a client browsing another day must not be dragged back (2026-11-10)
  scrollToMs = null,            // client day switching (2026-11-10): when this changes, the view scrolls so this instant sits where "now" normally does
  onViewRange = null,           // reports the visible time range on every scroll ({ startMs, endMs }), for a parent's day label
  showWxLegend = true,          // the sidebar's WX AGENDA legend; a client without the Weather switch gets no weather colours, so no legend for them (2026-11-15)
  showLimitations = true,       // the sidebar's "PERMANENT:" limitations list (back on the ops wall 2026-12-13, ops' Bug Report 9); a client never sees it: ClientTimeline turns it off
}) {
  // Resolved wall colour tokens — every colour on the board derives from
  // these (chromeFor/legend*/aogStylesFor bridge the shipped odd shades).
  const wallColors = useWallColors();
  const chrome = chromeFor(wallColors);
  const aog = aogStylesFor(wallColors);
  const LEGEND = makeLegend(legendSwatchesFor(wallColors));
  const WX_LEGEND = makeWxLegend(wxLegendSwatchesFor(wallColors));
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Retractable info tab (bug report item 1): one open at a time so the
  // board stays clean; auto-collapses after 3 min of being left open.
  const [openInfoId, setOpenInfoId] = useState(null);
  // Bug report 3 item 2: sidebar limitation rows expand their description
  // in place (retractable, collapsed by default).
  const [openLimId, setOpenLimId] = useState(null);
  useEffect(() => {
    if (!openInfoId) return undefined;
    const timer = setTimeout(() => setOpenInfoId(null), 180_000);
    return () => clearTimeout(timer);
  }, [openInfoId]);
  const [visibleTimelineWidth, setVisibleTimelineWidth] = useState(720);
  const boardRef = useRef(null);
  const headerScrollRef = useRef(null);
  const bodyScrollRef = useRef(null);
  const hasCenteredInitiallyRef = useRef(false);
  const autoReturnRef = useRef(autoReturnToNow);
  autoReturnRef.current = autoReturnToNow;
  // Ops-room legibility: all metrics scale with the display scale setting;
  // a larger scale also shows fewer hours per viewport, so pills get wider
  // and their bigger labels still fit.
  const sz = (v) => Math.round(v * scale);
  // The left panel (legend + limitations) sizes with its OWN scale setting —
  // the board scale no longer moves it (Item 2).
  const szSide = (v) => Math.round(v * sidebarScale);
  // The left aircraft column shrinks/grows with its OWN control so it never
  // eats space needed for rows (fonts floor at 7px for legibility).
  // Bug report 4 item 4: tighter column, more timeline. 118px base keeps a
  // 6-char registration + operator name legible at ops-room distance; the
  // floor drops with the wider acColScale range (0.2 min server-side).
  const AC_LABEL_W = Math.max(26, Math.round(118 * scale * acColScale));
  const acFont = (v) => Math.max(7, Math.round(v * scale * acColScale));
  const s = makeStyles(sz, szSide, { AC_LABEL_W, acFont, chrome, aog });
  const END_PAD_PX = sz(260);
  // timeZoom stretches/squeezes the hour axis independently of text scale:
  // 2 = hour gridlines twice as far apart (fewer hours visible), 0.5 = twice
  // as many hours on screen. Everything downstream (pxPerHour, gridlines,
  // pills, labels, now-line) derives from these two numbers.
  const VIEWPORT_HOURS = viewportHoursOverride ?? (10 / scale / timeZoom);
  const BEFORE_NOW_HOURS = viewportHoursOverride != null ? viewportHoursOverride * 0.3 : 3 / scale / timeZoom;
  // ── Auto-fit (Item 2): measure the rows viewport, count rows/lanes, and
  // scale the four vertical knobs so EVERY aircraft row fits on screen.
  // The manual slider values stay authoritative when autoFitRows is off,
  // and act as the shape/ratio baseline when it is on (each knob is the
  // slider value × a common fit factor, clamped to the slider ranges whose
  // minimums embed the absolute legibility floors in pillVerticalMetrics).
  // If all rows can't fit even at the floors, rows render AT the floors and
  // the board scrolls vertically — never illegible, never clipped.
  const [rowsViewportH, setRowsViewportH] = useState(0);
  useEffect(() => {
    const el = bodyScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let timer;
    const measure = () => setRowsViewportH(el.clientHeight);
    measure();
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 150); // debounce — no thrash on drag-resize
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(timer); };
  }, []);

  // ── Horizontal auto-fit (bug report 7 item 3) ─────────────────────────────────────────────────────────
  // Labels never print over each other on this wall: a flight whose callsign / route / reserved length would
  // collide with the previous one in its row drops to a NEW LANE, and extra lanes are what push rows off the
  // screen. Auto-fit shrinks the horizontal knobs together (each = the manual value × one factor, clamped to its
  // floor) to the LARGEST factor at which the board needs no more lanes than it would with every knob at its
  // floor — i.e. labels stop forcing extra lanes, and stay as large as that allows. The time axis is not an input.
  const display = useWallDisplay();
  const hBase = horizontalOverride ?? display.horizontal;
  const hFit = useMemo(() => {
    if (!hBase.autoFitHorizontal || aircraft.length === 0) return { active: false, knobs: hBase };
    const clampTo = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    // Text never shrinks below the wall's text minimum — or below the size the manual slider gives, if that is
    // smaller (auto-fit only ever shrinks). Same base sizes as pillVerticalMetrics.
    const { textCss } = wallFloorsCss(hBase);
    const textKnob = (manual, base, f) => Math.max(Math.min(manual, textCss / base), clampTo(manual * f, 0.5, 1.5));
    const knobsFor = (f) => ({
      ...hBase,
      callsignScale: textKnob(hBase.callsignScale, 12.5 * scale * labelScale, f),
      routeScale: textKnob(hBase.routeScale, 11 * scale * labelScale, f),
      chipSpacing: clampTo(hBase.chipSpacing * f, 0.25, 2),
      pillPadding: clampTo(hBase.pillPadding * f, 0.2, 2),
      laneGap: clampTo(hBase.laneGap * f, 0.15, 2),
      minPillMinutes: Math.round(clampTo(5 + (hBase.minPillMinutes - 5) * f, 5, 45)),
    });
    const ws = new Date(windowStartUtc || '').getTime();
    const we = new Date(windowEndUtc || '').getTime();
    const wStart = Number.isFinite(ws) ? ws : Date.now() - 6 * 3600_000;
    const wDur = Number.isFinite(we) && we > wStart ? we - wStart : 24 * 3600_000;
    const tPx = (wDur / 3600_000) * (visibleTimelineWidth / (10 / scale / timeZoom));
    const counts = (f) => laneCountsFor(aircraft, { windowStartMs: wStart, windowDurationMs: wDur, timelinePx: tPx, scale, labelScale, markerScale, horizontal: knobsFor(f) });
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    // The BUSIEST row (most lanes at the manual sizes) decides: the largest factor at which its labels no longer
    // force a lane beyond what its flights' own times need (its lane count at the floors). No further shrinking.
    const manual = counts(1);
    const busiest = manual.indexOf(Math.max(...manual));
    const floorBusiest = counts(0.1)[busiest];
    if (manual[busiest] <= floorBusiest) return { active: true, knobs: knobsFor(1), factor: 1, lanes: sum(manual), manualLanes: sum(manual), busiest: { row: aircraft[busiest]?.registration, lanes: manual[busiest], floor: floorBusiest } };
    // Lane counts are NOT monotone in the factor (fonts round to whole px), so scan down in 0.01 steps: the first
    // factor that reaches the target is the largest one.
    let factor = 0.1;
    for (let f = 0.99; f >= 0.1; f = Math.round((f - 0.01) * 100) / 100) { if (counts(f)[busiest] <= floorBusiest) { factor = f; break; } }
    const fitted = counts(factor);
    return { active: true, knobs: knobsFor(factor), factor, lanes: sum(fitted), manualLanes: sum(manual), busiest: { row: aircraft[busiest]?.registration, lanes: fitted[busiest], manualLanes: manual[busiest], floor: floorBusiest } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hBase, aircraft, scale, labelScale, markerScale, timeZoom, visibleTimelineWidth, windowStartUtc, windowEndUtc]);
  const effHorizontal = hFit.knobs;

  const fit = useMemo(() => {
    const clampTo = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const knobsFor = (f) => ({
      rowZoom: clampTo(rowZoom * f, 0.02, 1.4),
      pillHeight: clampTo(pillHeight * f, 0.4, 1.4),
      markerScale: clampTo(markerScale * f, 0.5, 1.3),
      labelScale: clampTo(labelScale * f, 0.5, 1.3),
    });
    if (!autoFitRows || rowsViewportH <= 0 || aircraft.length === 0) {
      return { active: false, knobs: knobsFor(1 / Math.max(1e-6, 1)), factor: 1, fits: true };
    }
    const szl = (v) => Math.round(v * scale);
    // Same window + timeline-width derivation as the render below — lane
    // counts must match what actually draws (the lane gap is a fraction of
    // timelinePx, so a fake width would over/under-count lanes).
    const ws = new Date(windowStartUtc || '').getTime();
    const we = new Date(windowEndUtc || '').getTime();
    const fitWindowStartMs = Number.isFinite(ws) ? ws : Date.now() - 6 * 3600_000;
    const fitWindowDurationMs = Number.isFinite(we) && we > fitWindowStartMs ? we - fitWindowStartMs : 24 * 3600_000;
    const fitTimelinePx = (fitWindowDurationMs / 3600_000) * (visibleTimelineWidth / (10 / scale / timeZoom));
    // Lane counts are horizontal-overlap facts — independent of vertical
    // sizing, so they can be computed once per aircraft per window.
    const laneCounts = laneCountsFor(aircraft, { windowStartMs: fitWindowStartMs, windowDurationMs: fitWindowDurationMs, timelinePx: fitTimelinePx, scale, labelScale, markerScale, horizontal: effHorizontal });
    const totalFor = (f) => {
      const k = knobsFor(f);
      const V = pillVerticalMetrics(scale, k.rowZoom, { pillHeight: k.pillHeight, markerScale: k.markerScale, labelScale: k.labelScale });
      const step = V.total + Math.max(2, Math.round(12 * scale * k.rowZoom));
      return laneCounts.reduce(
        (sum, lanes) => sum + Math.max(step + szl(24), szl(20) + lanes * step) + 1, // +1 row border
        0
      );
    };
    // Monotone in f → binary search the largest factor that still fits
    // (grows on tall viewports, shrinks on cramped ones).
    let lo = 0.25, hi = 1.6;
    if (totalFor(lo) > rowsViewportH) {
      const k = knobsFor(lo);
      return { active: true, knobs: k, factor: lo, fits: false, requiredPx: totalFor(lo), availPx: rowsViewportH };
    }
    for (let i = 0; i < 22; i += 1) {
      const mid = (lo + hi) / 2;
      if (totalFor(mid) <= rowsViewportH) lo = mid;
      else hi = mid;
    }
    const factor = Math.round(lo * 100) / 100;
    return { active: true, knobs: knobsFor(factor), factor, fits: true, requiredPx: totalFor(factor), availPx: rowsViewportH };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFitRows, rowsViewportH, aircraft, rowZoom, pillHeight, markerScale, labelScale, scale, timeZoom, visibleTimelineWidth, windowStartUtc, windowEndUtc, effHorizontal]);

  const effRowZoom = fit.active ? fit.knobs.rowZoom : rowZoom;
  const effPillHeight = fit.active ? fit.knobs.pillHeight : pillHeight;
  const effMarkerScale = fit.active ? fit.knobs.markerScale : markerScale;
  const effLabelScale = fit.active ? fit.knobs.labelScale : labelScale;

  // Read-only readout for the console — only when the numbers change.
  const lastComputedRef = useRef('');
  useEffect(() => {
    if (!onAutoFitComputed) return;
    const payload = fit.active
      ? { factor: fit.factor, fits: fit.fits, ...fit.knobs, availPx: fit.availPx ?? null, requiredPx: fit.requiredPx ?? null, at: new Date().toISOString() }
      : null;
    const key = JSON.stringify(payload && { ...payload, at: null });
    if (key !== lastComputedRef.current) {
      lastComputedRef.current = key;
      onAutoFitComputed(payload);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit]);

  // rowZoom (vertical size slider) thins lane/pill HEIGHTS only — text stays
  // on the display scale. Metrics come from the pill so lane maths and the
  // rendered pill can never drift apart.
  const pillV = pillVerticalMetrics(scale, effRowZoom, { pillHeight: effPillHeight, markerScale: effMarkerScale, labelScale: effLabelScale, callsignScale: effHorizontal.callsignScale, routeScale: effHorizontal.routeScale, floorTextPx: effHorizontal.floorTextPx });
  const FLIGHT_PILL_HEIGHT = pillV.total;
  const FLIGHT_LANE_GAP = Math.max(2, Math.round(12 * scale * effRowZoom));
  const FLIGHT_LANE_STEP = FLIGHT_PILL_HEIGHT + FLIGHT_LANE_GAP;
  // Width of the LIM circles + callsign in front of a pill, as a fraction
  // of the timeline — mirrors FlightPill's own metrics so packing and
  // render agree.
  const hMetrics = horizontalMetrics(scale, effHorizontal, effMarkerScale);
  const frontPadFrac = (fl) => (timelinePx > 0 ? frontPadPx(fl, pillV, hMetrics, scale) / timelinePx : 0);
  // Below-text reservation (route + times + delta suffixes) so the always-
  // visible line has guaranteed room — mirrors FlightPill's formatting.
  const belowPadFrac = (fl) => (timelinePx > 0 ? belowPadPx(fl, pillV, hMetrics) / timelinePx : 0);
  const parsedStartMs = new Date(windowStartUtc || '').getTime();
  const parsedEndMs = new Date(windowEndUtc || '').getTime();
  const fallbackStart = Date.now() - 6 * 60 * 60 * 1000;
  const windowStartMs = Number.isFinite(parsedStartMs) ? parsedStartMs : fallbackStart;
  const windowEndMs = Number.isFinite(parsedEndMs) && parsedEndMs > windowStartMs
    ? parsedEndMs
    : windowStartMs + 24 * 60 * 60 * 1000;
  const windowDurationMs = Math.max(60 * 60 * 1000, windowEndMs - windowStartMs);
  const timelineHours = Math.max(1, Math.ceil(windowDurationMs / (60 * 60 * 1000)));
  const pxPerHour = visibleTimelineWidth / VIEWPORT_HOURS;
  // Hour labels rotate when their column is too narrow (old-wall trick);
  // the header strip must then be tall enough to hold the vertical text.
  const tickFont = Math.max(9, sz(12));
  // Rotate as soon as the column gets CRAMPED (under ~1.6x the label
  // width), not only at the point of literal overlap — the vertical labels
  // are the old-wall look ops expect whenever the axis is dense. Defaults
  // (wide columns) stay horizontal.
  const tickLabelW = tickFont * 5 * 0.62;
  const ticksRotated = pxPerHour < tickLabelW * 2.2;
  const timeHeaderH = ticksRotated ? Math.max(sz(42), Math.round(tickLabelW) + 14) : sz(42);
  const timelinePx = timelineHours * pxPerHour;
  const nowStr = nowTimeStr(nowMs);
  const nowX = nowFracUtc(nowMs, windowStartMs, windowDurationMs) * timelinePx;
  // The now-line is anchored to the TIMELINE, not to the screen. It used to sit at a fixed screen x
  // (AC_LABEL_W + BEFORE_NOW_HOURS * pxPerHour) and rely on the scroll to bring "now" under it — and the
  // follow only corrected when it was 40 px off, so the line read up to ~30 min behind real time on the ops
  // wall (82 px/h), then jumped. Now its screen x is derived every tick and every scroll from the wall clock
  // and the actual scroll position: whatever the view is doing, the line marks the real time.
  const nowGeomRef = useRef({ nowX: 0, acW: 0, viewW: 0 });
  const nowLineRef = useRef(null);
  const nowPinRef = useRef(null);
  const placeNowLine = useCallback(() => {
    const body = bodyScrollRef.current; const g = nowGeomRef.current;
    const x = g.acW + g.nowX - (body ? body.scrollLeft : 0);
    const inView = x >= g.acW - 1 && x <= g.acW + g.viewW + 1;
    for (const el of [nowLineRef.current, nowPinRef.current]) {
      if (!el) continue;
      el.style.left = `${x}px`;               // fractional px: the line moves smoothly, not in whole-pixel jumps
      el.style.visibility = inView ? 'visible' : 'hidden';
    }
  }, []);
  // Before paint, after every render: the geometry for this render, then the line from the live scroll.
  useLayoutEffect(() => { nowGeomRef.current = { nowX, acW: AC_LABEL_W, viewW: visibleTimelineWidth }; placeNowLine(); });
  const nowMarkerLeft = AC_LABEL_W + BEFORE_NOW_HOURS * pxPerHour; // first-paint estimate; corrected before paint

  // ONE ticking source: the wall clock, read fresh each tick (never an accumulated offset). 1 s ticks keep the
  // label's minute exact; the line itself moves by (px/h ÷ 3600) px per tick — sub-pixel, drawn fractionally.
  // A hidden tab's timers are throttled or stopped, so waking (visibility, focus) re-reads the clock at once,
  // and the watchdog in the follow monitor below forces a tick if this one has stalled.
  const lastTickRef = useRef(0);
  const tickNow = useCallback(() => { lastTickRef.current = Date.now(); setNowMs(lastTickRef.current); }, []);
  useEffect(() => {
    lastTickRef.current = Date.now();
    const id = setInterval(tickNow, 1000);
    const onWake = () => { if (document.visibilityState === 'visible') tickNow(); };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('pageshow', onWake);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onWake); window.removeEventListener('focus', onWake); window.removeEventListener('pageshow', onWake); };
  }, [tickNow]);

  useEffect(() => {
    const body = bodyScrollRef.current;
    if (!body) return;

    const updateSize = () => {
      const next = Math.max(200, body.clientWidth - AC_LABEL_W);
      setVisibleTimelineWidth(next);
    };
    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(body);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale]);

  useEffect(() => {
    hasCenteredInitiallyRef.current = false;
  }, [windowStartUtc, windowEndUtc]);

  useEffect(() => {
    const header = headerScrollRef.current;
    const body = bodyScrollRef.current;
    if (!header || !body) return;

    // The hour header and the rows scroll together. The echo guard used to be a flag cleared in a
    // requestAnimationFrame callback — the same trap as the scroll latch (bug report 6): when a blanked or
    // occluded kiosk never runs that frame, the flag stays set and the header stops following the rows for
    // good, so the hours on top no longer match the flights (and the now-line) below. Comparing positions
    // needs no flag: writing an equal scrollLeft fires no event, so the echo ends by itself.
    const syncFromHeader = () => { if (body.scrollLeft !== header.scrollLeft) body.scrollLeft = header.scrollLeft; };
    const syncFromBody = () => { if (header.scrollLeft !== body.scrollLeft) header.scrollLeft = body.scrollLeft; };

    header.addEventListener('scroll', syncFromHeader, { passive: true });
    body.addEventListener('scroll', syncFromBody, { passive: true });
    return () => {
      header.removeEventListener('scroll', syncFromHeader);
      body.removeEventListener('scroll', syncFromBody);
    };
  }, []);

  function centerNowInView() {
    const header = headerScrollRef.current;
    const body = bodyScrollRef.current;
    if (!header || !body) return;
    const width = Math.max(0, body.clientWidth - AC_LABEL_W);
    const maxScroll = Math.max(0, (timelinePx + END_PAD_PX) - width);
    const nextScroll = Math.max(0, Math.min(maxScroll, nowX - BEFORE_NOW_HOURS * pxPerHour));
    body.scrollLeft = nextScroll;
    header.scrollLeft = nextScroll;
  }

  // ── Auto-return to "now" (Item 3) ─────────────────────────────────────────
  // After AUTO_RETURN_TO_NOW_MS with no user interaction while scrolled away
  // from "now", smooth-scroll back. The timer arms only on USER interaction
  // (wheel/touch/pointer or a scroll that we didn't initiate), so it never
  // fights the initial jump-centering above or the data refresh.
  const nowScrollRef = useRef({ target: 0 });
  nowScrollRef.current.target = (() => {
    const body = bodyScrollRef.current;
    const width = body ? Math.max(0, body.clientWidth - AC_LABEL_W) : visibleTimelineWidth;
    const maxScroll = Math.max(0, (timelinePx + END_PAD_PX) - width);
    return Math.max(0, Math.min(maxScroll, nowX - BEFORE_NOW_HOURS * pxPerHour));
  })();

  useEffect(() => {
    const body = bodyScrollRef.current;
    const header = headerScrollRef.current;
    if (!body || !header) return;

    // CONTINUOUS idle monitor, not a gesture-armed timer. The old version
    // only armed its 10s timer on a user gesture — so the common wall case
    // (nobody touches anything, "now" slowly drifts out of view over hours,
    // or a one-off programmatic scroll) never triggered a return. This
    // 1s monitor owns the whole decision: away from "now" AND idle for
    // AUTO_RETURN_TO_NOW_MS → smooth return. Repeats forever; any
    // interaction (wheel/touch/pointer/scroll we didn't initiate) resets
    // the idle clock; our own animation is ignored via the flag.
    let lastInteractionAt = 0; // epoch 0 => an untouched wall still corrects drift
    let autoScrolling = false;
    let animationFrame = null;
    let settleTimer = null;

    // Own rAF animation instead of native scrollTo({behavior:'smooth'}):
    // any direct scrollLeft write (e.g. the header<->body sync echo) CANCELS
    // a native smooth scroll mid-flight, which chopped long returns into
    // stuttering 10s-apart segments. Writing the position ourselves every
    // frame is uncancellable and completes as ONE fast sweep.
    const RETURN_ANIMATION_MS = 600;
    const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
    // Bug report 6 item 3 (THIRD report of "stuck flights"): rAF is fully
    // suspended while the window is hidden/occluded (a blanked kiosk screen,
    // a backgrounded console tab). The old animation then never ran its first
    // frame, `autoScrolling` stayed true FOREVER, and every future monitor
    // tick bailed on it — the board never re-centred again until a refresh.
    // Three guards: hidden windows snap instantly (nobody sees an animation),
    // the monitor force-finishes any animation that has stalled past its
    // duration, and regaining visibility snaps to now immediately.
    let animStartedAt = 0;
    // Our own scroll writes move the header too, directly: scroll EVENTS are dispatched with rendering, so a
    // page that is not painting (blanked, occluded) may not deliver them until it paints again.
    const setScroll = (x) => { body.scrollLeft = x; header.scrollLeft = x; };
    const snapTo = (target) => {
      autoScrolling = true; // suppress the scroll-echo → not user interaction
      setScroll(target);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { autoScrolling = false; }, 150);
    };
    const animateReturn = (target) => {
      if (document.visibilityState === 'hidden') { snapTo(target); return; }
      const from = body.scrollLeft;
      const startedAt = performance.now();
      animStartedAt = Date.now();
      autoScrolling = true;
      const step = (now) => {
        if (!autoScrolling) return; // user gesture aborted the return
        const t = Math.min(1, (now - startedAt) / RETURN_ANIMATION_MS);
        setScroll(from + (target - from) * easeInOutCubic(t));
        if (t < 1) {
          animationFrame = requestAnimationFrame(step);
        } else {
          setScroll(target);
          // brief settle so the trailing scroll/sync events don't read as
          // user interaction, then hand control back to the monitor.
          clearTimeout(settleTimer);
          settleTimer = setTimeout(() => { autoScrolling = false; }, 150);
        }
      };
      animationFrame = requestAnimationFrame(step);
    };

    const onUserInput = () => {
      autoScrolling = false; // a real gesture cancels an in-flight return
      cancelAnimationFrame(animationFrame);
      lastInteractionAt = Date.now();
    };
    const onScroll = () => {
      placeNowLine(); // the line follows the timeline as it scrolls
      if (autoScrolling) return; // our own animation — not user interaction
      lastInteractionAt = Date.now();
    };

    const monitor = setInterval(() => {
      // Tick watchdog (same monitor as the scroll-latch fix): if the clock tick has stalled for more than 5 s
      // — throttled or suspended timers — read the clock now instead of waiting for it.
      if (lastTickRef.current && Date.now() - lastTickRef.current > 5000) tickNow();
      // Header/rows watchdog: whatever happened to the scroll events, the hours on top must match the rows
      // underneath, and the line must sit where "now" is — re-assert both every second.
      if (header.scrollLeft !== body.scrollLeft) header.scrollLeft = body.scrollLeft;
      placeNowLine();
      if (autoScrolling) {
        // Stall watchdog: an animation that outlived its duration (rAF was
        // suspended mid-flight) finishes instantly instead of latching.
        if (animStartedAt && Date.now() - animStartedAt > RETURN_ANIMATION_MS + 2000) {
          animStartedAt = 0;
          cancelAnimationFrame(animationFrame);
          snapTo(nowScrollRef.current.target);
        }
        return;
      }
      if (!autoReturnRef.current) return; // a client keeps the day they chose (2026-11-10)
      if (Date.now() - lastInteractionAt < AUTO_RETURN_TO_NOW_MS) return;
      const target = nowScrollRef.current.target;
      // Follow "now" continuously: the view keeps it at the same place on screen, re-aligned whenever it is a
      // pixel or more off (at 82 px/h that is a 1 px step every ~45 s, too small to see). Big differences — a
      // return after the user scrolled away — still animate. (The old 40 px dead-band let the view, and the
      // screen-fixed line with it, run up to ~30 min behind before one visible jump.)
      const diff = Math.abs(body.scrollLeft - target);
      if (diff < 1) return;
      if (diff < 40) { snapTo(target); return; }
      animateReturn(target);
    }, 1000);

    // Coming back to visible (tab refocus, screen unblanked): correct any
    // drift accumulated while frames were suspended, immediately and without
    // animation — the user is looking at a board that must be right NOW.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      animStartedAt = 0;
      cancelAnimationFrame(animationFrame);
      tickNow(); // the clock first, so the target below is computed from the real time, not the last tick
      const target = nowScrollRef.current.target;
      if (autoReturnRef.current && Math.abs(body.scrollLeft - target) >= 1 && Date.now() - lastInteractionAt >= AUTO_RETURN_TO_NOW_MS) {
        snapTo(target);
      } else {
        autoScrolling = false; // clear any latch either way
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    for (const el of [body, header]) {
      el.addEventListener('wheel', onUserInput, { passive: true });
      el.addEventListener('touchstart', onUserInput, { passive: true });
      el.addEventListener('pointerdown', onUserInput, { passive: true });
      el.addEventListener('scroll', onScroll, { passive: true });
    }
    return () => {
      clearInterval(monitor);
      cancelAnimationFrame(animationFrame);
      clearTimeout(settleTimer);
      document.removeEventListener('visibilitychange', onVisible);
      for (const el of [body, header]) {
        el.removeEventListener('wheel', onUserInput);
        el.removeEventListener('touchstart', onUserInput);
        el.removeEventListener('pointerdown', onUserInput);
        el.removeEventListener('scroll', onScroll);
      }
    };
  }, [placeNowLine, tickNow]); // both stable (useCallback with no deps): the monitor is set up once

  useEffect(() => {
    const header = headerScrollRef.current;
    const body = bodyScrollRef.current;
    if (!header || !body || hasCenteredInitiallyRef.current) return;
    centerNowInView();
    hasCenteredInitiallyRef.current = true;
  }, [timelinePx, END_PAD_PX, windowStartMs, windowDurationMs, nowX]);

  // Client day switching (2026-11-10): a parent asks for an instant; the view scrolls so it sits where "now" sits on
  // first paint. Null asks for nothing; "now" itself goes through centerNowInView so the two agree to the pixel.
  useEffect(() => {
    if (scrollToMs == null) return;
    const header = headerScrollRef.current;
    const body = bodyScrollRef.current;
    if (!header || !body) return;
    if (Math.abs(scrollToMs - Date.now()) < 60_000) { centerNowInView(); return; }
    const width = Math.max(0, body.clientWidth - AC_LABEL_W);
    const maxScroll = Math.max(0, (timelinePx + END_PAD_PX) - width);
    const x = nowFracUtc(scrollToMs, windowStartMs, windowDurationMs) * timelinePx;
    const next = Math.max(0, Math.min(maxScroll, x - BEFORE_NOW_HOURS * pxPerHour));
    body.scrollLeft = next;
    header.scrollLeft = next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToMs, timelinePx]);

  // The visible range, for a parent's day label (client timeline, 2026-11-10).
  useEffect(() => {
    if (!onViewRange) return;
    const body = bodyScrollRef.current;
    if (!body) return;
    const report = () => {
      const width = Math.max(0, body.clientWidth - AC_LABEL_W);
      const startMs = windowStartMs + (body.scrollLeft / Math.max(1, timelinePx)) * windowDurationMs;
      const endMs = startMs + (width / Math.max(1, pxPerHour)) * 3600_000;
      onViewRange({ startMs, endMs });
    };
    report();
    body.addEventListener('scroll', report, { passive: true });
    return () => body.removeEventListener('scroll', report);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onViewRange, windowStartMs, windowDurationMs, timelinePx, pxPerHour]);

  // Sidebar list = the manual text limitations only (NTM/WX/IMP are pill
  // markers, not sidebar entries). Numbers link sidebar cards to pill badges.
  const allLims = Array.isArray(limitations) ? limitations : [];
  const limIndexMap = {};
  allLims.forEach((l, i) => {
    limIndexMap[l.id] = i + 1;
  });

  // Stale feed (design A5/B2): the now-line is HIDDEN rather than drawn at a
  // time the data can no longer vouch for.
  const showNow = !staleMode;

  return (
    <div style={s.outer}>
      {/* Transparent limitations scrollbar (bug report 2 item 9): subtle
          translucent thumb, no solid track. */}
      <style>{`
        .cw-lim-scroll::-webkit-scrollbar{width:7px;background:transparent}
        .cw-lim-scroll::-webkit-scrollbar-track{background:transparent}
        .cw-lim-scroll::-webkit-scrollbar-thumb{background:${chrome.scrollThumb};border-radius:8px}
        .cw-lim-scroll{scrollbar-width:thin;scrollbar-color:${chrome.scrollThumb} transparent}
        @keyframes cwmvtblink{0%,49%{opacity:1}50%,100%{opacity:0}}
      `}</style>

      {/* ── LEFT PANEL: STATUS LEGEND + LIMITATIONS (view-only, readable at
             distance: full text always visible, no click-to-expand) ── */}
      {!hideSidebar && (
      <div style={s.leftPanel}>
        {/* Mockup order: date, WX agenda, timeline agenda, permanent lims */}
        <div style={s.sidebarDate}>
          {(() => { const d = new Date(nowMs); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`; })()}
        </div>

        {showWxLegend && <div style={s.panelTitle}>WX AGENDA</div>}
        {showWxLegend && (
        <div style={s.legendGrid}>
          {WX_LEGEND.map((w) => (
            <div key={w.label} style={s.legendItem}>
              <div style={{ ...s.legendSwatch, background: w.color, border: w.border || 'none' }} />
              <span style={s.legendLabel}>{w.label}</span>
            </div>
          ))}
        </div>
        )}

        <div style={showWxLegend ? { ...s.panelTitle, marginTop: 18 } : s.panelTitle}>TIMELINE AGENDA</div>
        <div style={s.legendGrid}>
          {LEGEND.map(l => (
            <div key={l.status} style={s.legendItem}>
              <div style={{
                ...s.legendSwatch,
                background: l.hatch
                  ? `repeating-linear-gradient(-45deg,${l.color} 0,${l.color} 3px,${l.stripe} 3px,${l.stripe} 8px)`
                  : l.hollow
                    ? l.fill
                    : l.color,
                border: l.hatch ? l.border : l.hollow ? `2px solid ${l.color}` : 'none',
              }} />
              <span style={s.legendLabel}>{l.label}</span>
            </div>
          ))}
        </div>

{/* The "PERMANENT:" limitations list: removed on 2026-11-10 (bug report 8, part 1F), back on 2026-12-13 at ops'
            request (Bug Report 9), as it was. Ops only (showLimitations). */}
        {showLimitations && <div style={{ ...s.panelTitle, marginTop: 18 }}>PERMANENT:</div>}
        {showLimitations && (
        <div className="cw-lim-scroll" style={s.limList} data-wall-limitations="">
          {allLims.length === 0 && <div style={s.limEmpty}>None active</div>}
          {/* Titles ONLY (bug report 2 item 5) — the full description lives
              in the flight's retractable tab. */}
          {allLims.map((l, i) => (
            <div key={l.id}>
              <div
                style={{ ...s.limTitleRow, cursor: 'pointer' }}
                onClick={() => setOpenLimId((prev) => (prev === l.id ? null : l.id))}
                title="Show description"
              >
                <span style={{ ...s.limBadgeNum, borderColor: chrome.limNumBorder, color: chrome.limNum }}>{i + 1}</span>
                <span style={s.limTitle}>{l.title}</span>
                <span style={{ marginLeft: 'auto', color: chrome.sidebarMuted, fontSize: szSide(11) }}>{openLimId === l.id ? '▴' : '▾'}</span>
              </div>
              {openLimId === l.id && (l.description || l.body) && (
                <div style={s.limDescTab}>{l.description || l.body}</div>
              )}
            </div>
          ))}
        </div>
        )}
      </div>
      )}

      {/* ── MAIN BOARD ── */}
      <div style={s.main}>

        {/* Timeline tick header */}
        <div style={{ ...s.timeHeader, height: timeHeaderH }}>
          <div style={s.acSpacer} />
          <div className="timeline-scroll timeline-scroll--header" data-window-start={windowStartMs} style={s.timeScroll} ref={headerScrollRef}>
            <div style={{ ...s.timeInner, width: timelinePx + END_PAD_PX }}>
              {Array.from({ length: timelineHours }, (_, i) => {
                const tick = new Date(windowStartMs + i * 60 * 60 * 1000);
                const hour = `${p2(tick.getUTCHours())}:00`;
                // Old-wall trick: when an hour column is too narrow for the
                // horizontal label, rotate it 90° instead of overlapping.
                // The label font floors at 9px (legibility), and the
                // rotation threshold derives from that floored size.
                return (
                  <div key={i} data-hour-ms={tick.getTime()} style={{ ...s.tick, width: pxPerHour, fontSize: tickFont, height: timeHeaderH, ...(ticksRotated ? { paddingLeft: 0, justifyContent: 'center' } : {}) }}>
                    <span style={ticksRotated ? { transform: 'rotate(-90deg)', fontSize: Math.min(tickFont, 10), letterSpacing: 0, whiteSpace: 'nowrap' } : undefined}>{hour}</span>
                  </div>
                );
              })}
              <div style={{ width: END_PAD_PX, flexShrink: 0 }} />
            </div>
          </div>
          {showNow && (
            <div ref={nowPinRef} data-now-pin style={{ ...s.nowHeaderPin, left: nowMarkerLeft }}>
              <div style={s.nowTimeLabel}>{nowStr}</div>
              <div style={s.nowTriangle} />
            </div>
          )}
          {/* The wall is strictly view-only: no interactive controls. The
              view auto-centers on "now" whenever the window changes. */}
        </div>

        <div className="timeline-scroll timeline-scroll--body" style={s.rowsWrap} ref={bodyScrollRef}>
          <div style={{ width: AC_LABEL_W + timelinePx + END_PAD_PX, position: 'relative' }}>
            <div style={s.board} ref={boardRef} data-board-rows="" data-hfit={JSON.stringify(hFit.active ? { factor: hFit.factor, lanes: hFit.lanes, manualLanes: hFit.manualLanes, busiest: hFit.busiest, knobs: hFit.knobs } : null)}>
              {aircraft.map((ac, acIndex) => {
                const laneData = assignFlightLanes(ac.flights || [], {
                  frontPadFracOf: frontPadFrac,
                  minWidthFracOf: belowPadFrac,
                  windowStartMs,
                  windowDurationMs,
                  timelinePx,
                  laneGapPx: hMetrics.laneGapPx,
                  minVisualMs: hMetrics.minPillMs,
                });
                const openFlight = openInfoId ? laneData.flights.find((fl) => fl.id === openInfoId) : null;
                const INFO_TAB_H = 210;
                // Fixed row height (phone 60 / tablet 152) still GROWS when a
                // row needs extra lanes — content is never clipped.
                const lanesHeight = rowHeightPx != null
                  ? Math.max(rowHeightPx, sz(6) + laneData.lanes * FLIGHT_LANE_STEP)
                  : Math.max(FLIGHT_LANE_STEP + sz(24), sz(20) + laneData.lanes * FLIGHT_LANE_STEP);
                // The row GROWS to hold the tab — in-place expansion never
                // obscures other flights or rows.
                const rowHeight = lanesHeight + (openFlight ? INFO_TAB_H + 10 : 0);
                // Touch overlays (touchHitMinPx): per-lane free space before/
                // after each pill's VISUAL span, so overlays can split gaps at
                // the midpoint instead of stealing a neighbour's tap.
                const touchGaps = new Map();
                if (touchHitMinPx != null) {
                  const visSpan = (fl) => {
                    const sMs = toMs(fl.startUtcMs);
                    const dce = Math.max(sMs, toMs(fl.delayedStartUtcMs, sMs));
                    const sae = Math.max(dce, toMs(fl.scheduledEndUtcMs, dce));
                    const ace = Math.max(sae, toMs(fl.endUtcMs, sae));
                    return [
                      clamp((sMs - windowStartMs) / windowDurationMs) * timelinePx,
                      clamp((ace - windowStartMs) / windowDurationMs) * timelinePx,
                    ];
                  };
                  const byLane = new Map();
                  for (const fl of laneData.flights) {
                    const lane = fl.__lane || 0;
                    if (!byLane.has(lane)) byLane.set(lane, []);
                    byLane.get(lane).push(fl);
                  }
                  for (const laneFlights of byLane.values()) {
                    const spans = laneFlights
                      .map((fl) => ({ fl, span: visSpan(fl) }))
                      .sort((a, b) => a.span[0] - b.span[0]);
                    for (let i = 0; i < spans.length; i += 1) {
                      const prev = spans[i - 1];
                      const next = spans[i + 1];
                      touchGaps.set(spans[i].fl.id, {
                        prevPx: prev ? Math.max(0, spans[i].span[0] - prev.span[1]) : null,
                        nextPx: next ? Math.max(0, next.span[0] - spans[i].span[1]) : null,
                      });
                    }
                  }
                }
                return (
                <div key={ac.id || ac.reg} style={{ ...s.row, height: rowHeight, background: acIndex % 2 === 1 ? chrome.rowAlt : 'transparent' }}>

                  {/* AC label */}
                  <div style={s.acLabel}>
                    <span style={s.reg}>{ac.reg}</span>
                    {/* ≤64px rows (phone mini/landscape): the operator line
                        cannot fit under the reg without colliding with the
                        below-pill times — design A6 shows reg only there. */}
                    {!(rowHeightPx && rowHeightPx <= 64) && <span style={s.acType}>{ac.type}</span>}
                  </div>

                  {/* Timeline track */}
                  <div style={{ display: 'flex', width: timelinePx + END_PAD_PX }}>
                  <div style={{ ...s.timeline, width: timelinePx }}>
                    <SoftGrid hours={timelineHours} stroke={chrome.softGrid} />

                    {/* AOG band */}
                    {ac.aog && laneData.flights[0] && (() => {
                      const fl = laneData.flights[0];
                      const x1 = clamp((toMs(fl.startUtcMs, windowStartMs) - windowStartMs) / windowDurationMs);
                      const x2 = clamp((toMs(fl.endUtcMs, windowStartMs) - windowStartMs) / windowDurationMs);
                      return (
                        <div style={{
                          position: 'absolute', top: 0, bottom: 0,
                          left: (x1 * 100).toFixed(2) + '%',
                          width: ((x2 - x1) * 100).toFixed(2) + '%',
                          background: aog.band,
                          borderLeft: `1px dashed ${aog.border}`,
                          borderRight: `1px dashed ${aog.border}`,
                        }}>
                          <span style={s.aogLabel}>AOG</span>
                          {Array.isArray(fl.limitationIds) && limIndexMap[fl.limitationIds[0]] && (
                            <div
                              style={{
                                position: 'absolute', top: '50%', right: 8,
                                transform: 'translateY(-50%)',
                                ...s.limBadgeInline,
                                background: chrome.amberBg,
                              }}
                            >
                              {limIndexMap[fl.limitationIds[0]]}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Flight pills */}
                    {!ac.aog && openFlight && (() => {
                      const startF = clamp((toMs(openFlight.startUtcMs, windowStartMs) - windowStartMs) / windowDurationMs);
                      const tabW = Math.min(460, Math.max(320, timelinePx * 0.25));
                      const tabLeft = Math.max(4, Math.min(startF * timelinePx, timelinePx - tabW - 8));
                      return (
                        <FlightInfoTab
                          flight={openFlight}
                          left={tabLeft}
                          top={lanesHeight + 2}
                          width={tabW}
                          height={INFO_TAB_H}
                          onClose={() => setOpenInfoId(null)}
                        />
                      );
                    })()}
                    {!ac.aog && laneData.flights.map(fl => (
                      <FlightPill
                        key={fl.id}
                        flight={fl}
                        lane={fl.__lane || 0}
                        neighborGapPx={fl.__nextGapFrac != null ? fl.__nextGapFrac * timelinePx : null}
                        laneStep={FLIGHT_LANE_STEP}
                        windowStartMs={windowStartMs}
                        windowDurationMs={windowDurationMs}
                        timelinePx={timelinePx}
                        scale={scale}
                        rowZoom={effRowZoom}
                        pillHeight={effPillHeight}
                        markerScale={effMarkerScale}
                        labelScale={effLabelScale}
                        horizontal={effHorizontal}
                        limIndices={(fl.limitationIds || []).map((id) => limIndexMap[id]).filter(Boolean)}
                        stickyLeftPx={AC_LABEL_W + (rowHeightPx ? 12 : 6)}
                        showUnconfirmedRing={showUnconfirmedRing}
                        bodyContent={bodyContent}
                        bodyRight={bodyRight}
                        belowText={belowText}
                        nowMs={nowMs}
                        viewportPx={visibleTimelineWidth}
                        mvtThresholdMin={mvtThresholdMin}
                        mvtFlashSeconds={mvtFlashSeconds}
                        infoOpen={fl.id === openInfoId}
                        onToggleInfo={onPillTap ? null : () => setOpenInfoId((prev) => (prev === fl.id ? null : fl.id))}
                        forceMarkerMode={forceMarkerMode}
                        markersInside={markersInside}
                        maxMarkers={maxMarkers}
                        stale={staleMode}
                        onTap={onPillTap}
                        touchHitMinPx={touchHitMinPx}
                        touchGapPrevPx={touchGaps.get(fl.id)?.prevPx ?? null}
                        touchGapNextPx={touchGaps.get(fl.id)?.nextPx ?? null}
                      />
                    ))}
                  </div>
                  <div style={s.timelineEndPad} />
                  </div>
                </div>
              )})}
            </div>
          </div>
          {aircraft.length === 0 && (
            <div style={s.emptyState}>No flights available for the selected period.</div>
          )}
        </div>
        {showNow && <div ref={nowLineRef} data-now-line style={{ ...s.nowFixedLine, left: nowMarkerLeft, transform: 'translateX(-1px)' }} />}
      </div>
    </div>
  );
}

function makeStyles(sz, szSide = sz, { AC_LABEL_W = sz(150), acFont = sz, chrome, aog } = {}) {
  return {
  outer: {
    display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0, minWidth: 0,
  },

  // Left panel — sized for reading the full limitation text from across the
  // ops room; the panel scrolls when entries exceed the height. Everything
  // here uses szSide (the independent sidebar scale), not the board scale.
  leftPanel: {
    width: szSide(330), flexShrink: 0, background: chrome.panelBg,
    borderRight: `1px solid ${chrome.gridLine}`,
    display: 'flex', flexDirection: 'column',
    padding: '14px 0', overflowY: 'auto',
  },
  panelTitle: {
    fontSize: szSide(11), fontWeight: 700, letterSpacing: '2.5px',
    color: chrome.sidebarMuted, padding: `0 ${szSide(16)}px`, marginBottom: szSide(10),
  },
  legendGrid: {
    display: 'grid', gridTemplateColumns: '1fr 1fr', gap: `${szSide(3)}px ${szSide(8)}px`,
    padding: `0 ${szSide(12)}px`, marginBottom: szSide(4),
  },
  legendItem: { display: 'flex', alignItems: 'center', gap: szSide(8), padding: `${szSide(3)}px ${szSide(4)}px` },
  legendSwatch: { width: szSide(24), height: szSide(11), borderRadius: 3, flexShrink: 0 },
  legendLabel: { fontSize: szSide(12.5), color: chrome.legendLabel, whiteSpace: 'nowrap' },
  sidebarDate: {
    fontFamily: WALL_FONT, fontSize: szSide(20), fontWeight: 700,
    color: chrome.sidebarHeading, letterSpacing: '1px', padding: `${szSide(14)}px ${szSide(12)}px ${szSide(6)}px`,
  },
  limTitleRow: { display: 'flex', alignItems: 'center', gap: szSide(9), padding: `${szSide(3)}px 0` },
  limDescTab: {
    margin: `${szSide(2)}px 0 ${szSide(6)}px ${szSide(26)}px`,
    padding: `${szSide(8)}px ${szSide(10)}px`,
    background: chrome.insetBg, borderRadius: 9, borderLeft: `3px solid ${chrome.amberBorder}`,
    fontSize: szSide(12.5), lineHeight: 1.5, color: chrome.sidebarText, whiteSpace: 'pre-wrap',
  },
  limList: { display: 'flex', flexDirection: 'column', gap: szSide(6), padding: `0 ${szSide(12)}px ${szSide(14)}px`, overflowY: 'auto', minHeight: 0 },
  limEmpty: { fontSize: szSide(14), color: chrome.sidebarMuted, padding: '6px 4px' },
  limBadgeNum: {
    width: szSide(24), height: szSide(24), borderRadius: '50%', flexShrink: 0,
    border: '1px solid',
    background: chrome.ghost,
    fontSize: szSide(13), fontWeight: 700,
    fontFamily: WALL_FONT,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  limTitle: {
    fontSize: szSide(21), fontWeight: 800, color: chrome.limTitle,
    lineHeight: 1.2, marginBottom: 7,
  },

  // Main
  main: { display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', position: 'relative' },

  timeHeader: {
    display: 'flex', height: sz(42), flexShrink: 0,
    borderBottom: `1px solid ${chrome.gridLine}`, background: chrome.headerBg,
    position: 'relative',
  },
  acSpacer: { width: AC_LABEL_W, flexShrink: 0, borderRight: `1px solid ${chrome.gridLine}` },
  timeScroll: { flex: 1, overflowX: 'auto', overflowY: 'hidden' },
  timeInner: { position: 'relative', display: 'flex', minWidth: '100%' },
  tick: {
    width: 72, flexShrink: 0, display: 'flex', alignItems: 'center', paddingLeft: 6,
    borderRight: `1px solid ${chrome.gridLine}`,
    fontFamily: WALL_FONT, fontSize: sz(12), fontWeight: 700, color: chrome.tickText,
  },

  // NOW header marker
  nowHeaderPin: {
    position: 'absolute', top: 0, bottom: 0,
    transform: 'translateX(-50%)',
    display: 'flex', flexDirection: 'column',
    alignItems: 'center', justifyContent: 'center',
    zIndex: 40, pointerEvents: 'none',
  },
  // WHITE now marker (bug report 2 item 8): blue collided with the
  // Airborne pill state. Drawn ABOVE the pills with a 1px dark edge each
  // side + slight transparency, so it stays visible crossing white bodies.
  nowTimeLabel: {
    fontFamily: WALL_FONT, fontSize: sz(11.5), fontWeight: 700,
    color: chrome.nowBadgeText, letterSpacing: '.5px',
    background: chrome.nowBadgeBg, padding: '1px 5px', borderRadius: 3,
    border: `1px solid ${chrome.nowBadgeBorder}`,
  },
  nowTriangle: {
    width: 0, height: 0, marginTop: 2,
    borderLeft: '4px solid transparent',
    borderRight: '4px solid transparent',
    borderTop: `5px solid ${chrome.nowTriangle}`,
  },
  nowFixedLine: {
    position: 'absolute',
    top: sz(42),
    bottom: 0,
    width: 2,
    background: chrome.nowLineGradient,
    boxShadow: chrome.nowLineShadow,
    zIndex: 95,
    pointerEvents: 'none',
  },

  // Board rows
  rowsWrap: { flex: 1, position: 'relative', overflow: 'auto' },
  board: { minHeight: '100%' },
  row: { display: 'flex', height: 64, borderBottom: `1px solid ${chrome.rowBorder}` },
  acLabel: {
    width: AC_LABEL_W, flexShrink: 0,
    position: 'sticky',
    left: 0,
    zIndex: 35,
    background: chrome.sidebarBg,
    display: 'flex', flexDirection: 'column', justifyContent: 'center',
    padding: '0 9px', borderRight: `1px solid ${chrome.gridLine}`,
  },
  reg:    { fontSize: acFont(15), fontWeight: 800, letterSpacing: '.3px', color: chrome.reg },
  acType: { fontSize: acFont(11.5), color: chrome.operator, marginTop: 2 },
  // 'clip' (not 'hidden'): identical clipping, but hidden would make this a
  // scroll container and swallow the pills' position:sticky labels (bug
  // report 3 item 4) — clip lets them stick to the real scroller instead.
  timeline: { flex: 1, position: 'relative', overflow: 'clip' },
  timelineEndPad: { width: sz(260), flexShrink: 0 },
  aogLabel: {
    position: 'absolute', top: '50%', transform: 'translateY(-50%)',
    left: 10, fontSize: sz(12), color: aog.label,
    whiteSpace: 'nowrap', pointerEvents: 'none',
  },
  limBadgeInline: {
    width: 16, height: 16, borderRadius: '50%',
    border: `1px solid ${chrome.amberBorder}`,
    color: chrome.amber, fontSize: 9, fontWeight: 700,
    fontFamily: WALL_FONT,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer', transition: 'background .15s',
  },
  emptyState: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: chrome.emptyText,
    fontSize: sz(15),
    background: chrome.emptyBg,
    zIndex: 5,
    pointerEvents: 'none',
  },
};
}
