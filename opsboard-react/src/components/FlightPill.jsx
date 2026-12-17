import { clamp } from '../data';
import Icon from './console/icons';
import { useWallColors } from '../theme/WallColorsContext';
import {
  PILL_SHIPPED,
  chromeFor,
  markerChipsFor,
  markerLightFor,
  resolveWallColors,
  statusThemesFor,
  tokenOr,
  withAlpha,
  wxBrightFor,
  wxCategoryColorsFor,
  wxDarkFor,
  wxLightFor,
  limStylesFor,
} from '../theme/wallColors';

import { WALL_FONT } from '../theme/wallFont';
import { markerKeysOf, mvtOverdue } from '../../../shared/wall-facts.mjs';
import { useWallDisplay } from '../theme/WallDisplayContext';
// Static resolved defaults — for module-level exports and the shared
// components when they render OUTSIDE the wall's WallColorsProvider (console
// lists). Inside the provider every colour comes from useWallColors().
const DEFAULT_COLORS = resolveWallColors({});

// Pill body fill = flight state, derived from real Leon semantics
// (digital-wall/LEON-PILL-MAPPING.md):
//   white  = scheduled (not flying, on time)     yellow = delayed, not departed
//   purple = active CTOT/slot, not yet airborne  blue   = flying
//   pink   = arrived (landed / block-on)
// The fills/texts are the wall colour tokens (theme/wallColors.js) — the
// shipped defaults are the post-bug-report-4 palette; ops tune them from the
// console Colours tab. Per-state dark inks come from stateTextFor (shipped
// values while the fill is default, auto-contrast once overridden).

// Leon checklist colors can be arbitrary; on the dark board a too-dark ID
// would vanish. NEVER discard the hue (a red = unfinished checklist is the
// most important signal in the room — cwy-cwy returns FF0000): instead mix
// the color toward white until it clears the legibility threshold.
function readableIdColor(hex, fallback) {
  // Bug report 4 item 1: the old version mixed toward WHITE until bright
  // enough — Leon's FF0000 became washed-out pink (#ff9e9e), the exact
  // "letters wash out on the panel" complaint. Brighten in HSL instead:
  // floor the lightness AND keep the chroma, so red stays RED and Leon's
  // olive green becomes the vivid green ops point to on the old wall.
  const raw = String(hex || '').trim().replace('#', '');
  const expanded = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const m = /^([0-9a-f]{6})$/i.exec(expanded);
  if (!m) return fallback;
  // (achromatic greys fall back to the near-white callsign token below)
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  const d = max - min;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  const l0 = (max + min) / 2;
  const s0 = d === 0 ? 0 : d / (1 - Math.abs(2 * l0 - 1));
  if (s0 < 0.18) return fallback; // achromatic (greys) -> near-white token
  const sat = Math.max(s0, 0.85);
  const lig = Math.min(Math.max(l0, 0.6), 0.74);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
  const mm = lig - c / 2;
  const seg = Math.floor(h * 6) % 6;
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg];
  const toHex = (v) => Math.round((v + mm) * 255).toString(16).padStart(2, '0');
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

// Auto-derived per-flight markers (Feature 6 alerts). These render as small
// type badges ABOVE the pill — they are NOT sidebar entries. WX markers
// (per-airport CheckWX categories) share the same row and chip treatment.
// Chip colours come from markerChipsFor(tokens); this set gates which alert
// types render at all.
const ALERT_MARK_TYPES = new Set(['NTM']);

// CheckWX flight_category → marker colour. STANDARD aviation mapping (green =
// good), deliberately NOT the inverted mapping from the original request:
// painting good weather red is unsafe at a glance. LIFR gets a deep magenta
// so "worst" is distinguishable from plain IFR red. Hues are the wx* tokens.
// Static default map kept for consumers outside the provider (overlay/info
// tab); the wall pill reads the live tokens via useWallColors().
export const WX_CATEGORY_COLORS = wxCategoryColorsFor(DEFAULT_COLORS);

// Bug report 2 item 1: weather colours the AIRPORT CODE itself.
// VFR green, MVFR amber, LIFR red, IFR = default colour (deliberate — the
// sidebar WX agenda explains the scheme, so an uncoloured code reads as
// IFR/no-forecast, not as a rendering failure). Two variants: dark tones
// for light pill fills, bright tones for text on the dark board.
export const WX_ICAO_DARK = wxDarkFor(DEFAULT_COLORS);
export const WX_ICAO_BRIGHT = wxBrightFor(DEFAULT_COLORS);

/**
 * Vertical metrics shared by the Board (lane maths) and the pill itself.
 * rowZoom thins/thickens the whole band; Item 3 adds independent knobs —
 * pillHeight (body thickness), markerScale (chip row), labelScale (ID /
 * ICAO / times fonts). Every band still floors at its content's size —
 * fonts never drop below 7px, marker chips below 10px — so the extreme
 * slider positions can't clip text or the marker chips; the floors now
 * FOLLOW labelScale/markerScale, which is what actually lets rows get
 * meaningfully thinner than before.
 */
export function pillVerticalMetrics(scale, rowZoom = 1, opts = {}) {
  const pillHeight = Number.isFinite(opts.pillHeight) ? opts.pillHeight : 1;
  const markerScale = Number.isFinite(opts.markerScale) ? opts.markerScale : 1;
  const labelScale = Number.isFinite(opts.labelScale) ? opts.labelScale : 1;
  // Bug report 7 item 3: the horizontal section's callsign and route/time sizes multiply on top of the label size.
  const callsignScale = Number.isFinite(opts.callsignScale) ? opts.callsignScale : 1;
  const routeScale = Number.isFinite(opts.routeScale) ? opts.routeScale : 1;
  const sz = (v) => Math.round(v * scale);
  const vz = (v, floor) => Math.max(floor, Math.round(v * scale * rowZoom));
  // The horizontal text knobs shrink only down to the wall's text minimum (device px, see wallFloorsCss); a text
  // already below it at knob 1 is left as it is — the knobs never ENLARGE text below 1.
  const { textCss } = wallFloorsCss(opts);
  const shrink = (base, k) => (k >= 1 ? Math.round(base * k) : Math.max(Math.round(base * k), Math.min(Math.round(base), textCss)));
  const id = Math.max(7, shrink(12.5 * scale * labelScale, callsignScale));
  const icao = Math.max(7, Math.round(12 * scale * labelScale));
  const times = Math.max(7, shrink(11 * scale * labelScale, routeScale));
  const markerH = Math.max(10, Math.round(16 * scale * markerScale));
  const body = Math.max(icao + sz(4), Math.round(30 * scale * rowZoom * pillHeight));
  // Old-DigitalWall layout: the callsign (+ LIM circles) sits IN FRONT of
  // the pill and the markers AFTER it — one band instead of a label row
  // above, which is the main vertical saving. The band floors at whatever
  // is tallest on the line.
  const band = Math.max(body, id + 2, markerH);
  const timesRow = vz(17, times + sz(3));
  // top offset 4 + band + 2 + times row (see render)
  const total = band + sz(2) + timesRow;
  return { band, body, timesRow, total, fonts: { id, icao, times }, markerH };
}

/**
 * The wall's minimums for the horizontal knobs (bug report 7 follow-up item 3), stored per account in REAL PANEL
 * pixels — floorTextPx for the callsign and route/time text, floorGapPx for every gap and padding — and turned into
 * CSS px with the screen's devicePixelRatio, so a wall at 90 % browser zoom gets the same panel pixels as one at
 * 100 %. Shipped values (10 / 3) are PROVISIONAL until someone checks them at the wall's viewing distance (Settings
 * → Horizontal sizing → Minimums): 10 device px is the ops wall's time label at 100 % zoom; below it every zero's
 * hole is under 2.7 px wide (measured on the served fonts).
 */
export const DEFAULT_WALL_FLOORS = { floorTextPx: 10, floorGapPx: 3 };
export function wallFloorsCss(h = {}) {
  const dpr = typeof window !== 'undefined' && Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 1;
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    textCss: num(h?.floorTextPx, DEFAULT_WALL_FLOORS.floorTextPx) / dpr,
    gapCss: num(h?.floorGapPx, DEFAULT_WALL_FLOORS.floorGapPx) / dpr,
  };
}

/**
 * Horizontal metrics (bug report 7 item 3), shared by the Board's lane packer and the pill so packing and
 * drawing can never disagree. NOTHING here touches the time axis: a flight's start x is always
 * (start − windowStart) × pxPerHour; these size only what sits BESIDE a pill on its lane. Every value at the
 * default knobs equals the constant the wall used before. A knob below 1 shrinks a gap only down to the wall's
 * spacing minimum (wallFloorsCss); one already below it at knob 1 stays as shipped. Minimum pill length never
 * below the pill's own height (and never under 6 px).
 */
export function horizontalMetrics(scale = 1, h = {}, markerScale = 1) {
  const k = (name, d) => (Number.isFinite(Number(h?.[name])) ? Number(h[name]) : d);
  const chip = k('chipSpacing', 1), pad = k('pillPadding', 1), gap = k('laneGap', 1);
  const { gapCss } = wallFloorsCss(h);
  // base = the shipped value (knob 1); the knob shrinks it to the minimum at most.
  const fit = (base, knob, hardFloor) => {
    const shipped = Math.max(hardFloor, Math.round(base));
    const v = Math.max(hardFloor, Math.round(base * knob));
    return knob >= 1 ? v : Math.max(v, Math.min(shipped, Math.round(gapCss)));
  };
  return {
    chipGap: fit(4, chip, 1),
    chipLead: fit(6 * scale, chip, 1),
    chipPadX: fit(4 * scale * markerScale, chip, 1),
    pillPadX: fit(9 * scale, pad, 2),
    callsignGap: fit(6 * scale, gap, 2),
    frontSlack: fit(12 * scale, gap, 2),
    laneGapPx: fit(14, gap, 2),
    neighbourSafety: fit(10 * scale, gap, 2),
    minPillMs: Math.max(1, k('minPillMinutes', 45)) * 60_000,
  };
}

/**
 * Per-airport weather marker ABOVE the pill (Item 6) — same row, size and
 * chip treatment as the NTM marker, coloured by that airport's
 * flight_category. ADEP chip renders before the ADES chip, and each carries
 * a departure/arrival glyph so it's clear which airport it refers to.
 */
function WxMark({ category, icao, side, sz, variant = 'wall', iconOnly = false }) {
  const c = useWallColors();
  const color = wxCategoryColorsFor(c)[category];
  if (!color) return null;
  const light = variant === 'light' ? wxLightFor(c)[category] : null;
  const isDep = side === 'dep';
  // Wall declutter (Item 2): plain coloured TEXT instead of a chip —
  // "IFR: EGGW" full form, bare "IFR" when degraded to icon width. Less
  // visual weight, still colour-coded and readable at distance.
  if (variant === 'wall') {
    return (
      <span
        title={`${icao} ${category} (CheckWX, ${isDep ? 'departure' : 'arrival'})`}
        style={{
          fontFamily: WALL_FONT,
          fontSize: sz(10),
          fontWeight: 700,
          letterSpacing: '.4px',
          color,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        {iconOnly ? category : `${category}: ${icao}`}
      </span>
    );
  }
  return (
    <span
      title={`${icao} ${category} (CheckWX, ${isDep ? 'departure' : 'arrival'})`}
      style={{
        fontFamily: WALL_FONT,
        fontSize: sz(9.5),
        fontWeight: 700,
        border: '1px solid',
        borderRadius: 4,
        padding: `1px ${sz(4)}px`,
        lineHeight: `${sz(12)}px`,
        letterSpacing: '.5px',
        color: light ? light.text : color,
        borderColor: light ? light.border : withAlpha(color, 0.55),
        background: light ? light.bg : withAlpha(color, 0.16),
        display: 'inline-flex',
        alignItems: 'center',
        gap: sz(3),
      }}
    >
      <Icon name={isDep ? 'plane-takeoff' : 'plane-landing'} size={sz(10)} strokeWidth={2.4} />
      {iconOnly ? null : 'WX'}
    </span>
  );
}

function hmUtc(ms) {
  const dt = new Date(ms);
  if (!Number.isFinite(dt.getTime())) return '--:--';
  const h = String(dt.getUTCHours()).padStart(2, '0');
  const m = String(dt.getUTCMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * The flight's marker row — IMP, CAA, WX (dep/arr with category colours and
 * takeoff/landing glyphs) and NTM — shared by the wall pill and the console
 * flight lists so both surfaces always agree. State rules live in the
 * DECORATION (NTM only while unreviewed, WX only for today's flights, CAA
 * per its flags): this component just renders what the flight carries.
 */
/** The markers a flight carries, as data — shared by renderer and budgeter. */
// Fixed severity order for capped marker rows (mobile/tablet views):
// IMP > NTM > CAA > WX — the drop is predictable when a "+N" chip appears.
const MARKER_ORDER = { IMP: 0, NTM: 1, CAA: 2, WXD: 3, WXA: 4 };

/** markerListOf, re-sorted into the fixed IMP > NTM > CAA > WX order. */
export function orderedMarkersOf(flight, { wx = true, colors = DEFAULT_COLORS, show = null } = {}) {
  return markerListOf(flight, { wx, colors, show })
    .slice()
    .sort((a, b) => (MARKER_ORDER[a.key] ?? 9) - (MARKER_ORDER[b.key] ?? 9));
}

/**
 * MVT-overdue predicate, shared by the wall timeline (blink ring), the phone/tablet lists (static red badge) and the
 * portal's phone wall — ONE definition, in shared/wall-facts.mjs (mvtOverdue), re-exported here.
 */
export function mvtOverdueOf(flight, nowMs, thresholdMin = 15) {
  return mvtOverdue(flight, nowMs, thresholdMin);
}

export function markerListOf(flight, { wx = true, colors = DEFAULT_COLORS, show = null } = {}) {
  const chips = markerChipsFor(colors);
  const wxColors = wxCategoryColorsFor(colors);
  // Which markers the flight carries is the wall's rule, shared with the phone (shared/wall-facts.mjs markerKeysOf);
  // this list adds the per-account chip toggles (bug report 7 item 5: a hidden chip is simply not in the list, so
  // the row closes up) and the wall's colours.
  const has = markerKeysOf(flight);
  const on = (key) => show == null || show[key] !== false;
  const list = [];
  if (on('IMP') && has.IMP) list.push({ key: 'IMP', color: chips.IMP.text, label: 'Important' });
  if (on('CAA') && has.CAA) list.push({ key: 'CAA', color: chips.CAA.text, label: 'CAA details' });
  if (on('WX') && wx && has.WXD && wxColors[has.WXD]) list.push({ key: 'WXD', color: wxColors[has.WXD], label: `Departure WX ${has.WXD}` });
  if (on('WX') && wx && has.WXA && wxColors[has.WXA]) list.push({ key: 'WXA', color: wxColors[has.WXA], label: `Arrival WX ${has.WXA}` });
  if (on('NTM') && has.NTM) list.push({ key: 'NTM', color: chips.NTM.text, label: 'Unreviewed NOTAM' });
  return list;
}

/**
 * Estimated pixel widths per degradation mode (design 1B) — mono-font
 * heuristics consistent with the pill's other width maths.
 */
export function markerRowWidthEstimate(flight, sz, mode, extraMarkers = [], { wx = true, show = null, gap = 4 } = {}) {
  const markers = [...markerListOf(flight, { wx, show }), ...extraMarkers];
  if (markers.length === 0) return 0;
  if (mode === 'dots') return markers.length * (sz(8) + gap);
  if (mode === 'count') return sz(26);
  const per = (m) => {
    if (mode === 'icons') {
      // WX degraded = bare category text ("LIFR" worst case ~4 chars)
      return m.key === 'IMP' ? sz(16) : m.key.startsWith('WX') ? sz(28) : sz(16);
    }
    // full forms
    if (m.key === 'IMP') return sz(16);
    if (m.key === 'CAA') return sz(30);
    // WX text "MVFR: EGGW" ~10 mono chars at sz(10)
    if (m.key.startsWith('WX')) return sz(64);
    return sz(32); // NTM
  };
  return markers.reduce((total, m) => total + per(m) + gap, 0);
}

/**
 * ICAO flight-type letter (Leon enum IcaoType, the "ICAO type" field OPS set
 * on the Aircraft tab; each flight carries its own value inheriting that
 * default). Informational and deliberately neutral — never alarm styling.
 * On the WALL pill it gets a RESERVED slot beside the flight ID, outside the
 * alert-marker degradation ladder, so it survives even when alert chips
 * degrade to dots/+N. In console lists it rides at the end of the marker row
 * (no width budget there).
 */
export const ICAO_TYPE_MEANING = {
  S: 'Scheduled air service',
  N: 'Non-scheduled air service',
  G: 'General aviation',
  M: 'Military',
  X: 'Other',
};

export function IcaoTypeChip({ letter, size = 12, variant = 'wall' }) {
  const code = String(letter || '').toUpperCase();
  if (!code) return null;
  const light = variant === 'light';
  const font = Math.max(7, Math.round(size));
  const chip = PILL_SHIPPED.icaoChip;
  return (
    <span
      title={`ICAO type ${code} — ${ICAO_TYPE_MEANING[code] || 'Unknown'}`}
      style={{
        fontFamily: WALL_FONT,
        fontSize: font,
        fontWeight: 800,
        // Solid slate fill with dark ink: neutral (clearly not an alarm
        // colour) but high-contrast against the dark board — the old faint
        // tint blended into the background.
        border: light ? chip.lightBorder : chip.darkBorder,
        borderRadius: 3,
        padding: `0px ${Math.max(2, Math.round(font * 0.4))}px`,
        lineHeight: `${font + 3}px`,
        letterSpacing: 0,
        color: light ? chip.lightText : chip.darkText,
        background: light ? chip.lightBg : chip.darkBg,
        flexShrink: 0,
      }}
    >
      {code}
    </span>
  );
}

export function FlightMarkers({ flight, sz = (v) => Math.round(v), wrap = false, variant = 'wall', mode = 'full', extraMarkers = [], icaoType = null, max = null, gap = 4, padX = null }) {
  const c = useWallColors();
  // Chip visibility (bug report 7 item 5) applies on the wall surfaces only; console lists keep every chip.
  const display = useWallDisplay();
  const show = variant === 'wall' ? display.chips : null;
  const on = (key) => show == null || show[key] !== false;
  const px = padX ?? sz(4);
  const chips = markerChipsFor(c);
  const lightChips = markerLightFor(c);
  const light = variant === 'light';
  // Capped marker row (mobile/tablet, design B1): fixed IMP > NTM > CAA > WX
  // order, at most `max` chips, everything else folded into one "+N" chip.
  // New gated branch — desktop never passes `max`, so nothing changes there.
  if (variant === 'wall' && max != null && mode !== 'dots' && mode !== 'count') {
    const ordered = orderedMarkersOf(flight, { wx: true, colors: c, show });
    if (ordered.length === 0) return null;
    const shown = ordered.slice(0, max);
    const hiddenCount = ordered.length - shown.length;
    const chipBase = {
      fontFamily: WALL_FONT,
      fontSize: sz(9.5),
      fontWeight: 800,
      border: '1px solid',
      borderRadius: 4,
      padding: `1px ${px}px`,
      lineHeight: `${sz(12)}px`,
      letterSpacing: '.5px',
      flexShrink: 0,
    };
    const chipStyleOf = (m) => {
      if (m.key === 'IMP') return { color: chips.IMP.text, borderColor: chips.IMP.border, background: chips.IMP.bg };
      if (m.key === 'CAA') return { color: chips.CAA.text, borderColor: chips.CAA.border, background: chips.CAA.bg };
      if (m.key === 'WXD' || m.key === 'WXA') return { color: m.color, borderColor: withAlpha(m.color, 0.55), background: withAlpha(m.color, 0.16) };
      return { color: chips.NTM.text, borderColor: chips.NTM.border, background: chips.NTM.bg };
    };
    const labelOf = (m) => (m.key === 'WXD' || m.key === 'WXA' ? 'WX' : m.key);
    return (
      <span style={{ display: 'inline-flex', gap, alignItems: 'center', flexShrink: 0 }}>
        {shown.map((m, i) => (
          <span key={`${m.key}-${i}`} title={m.label} style={{ ...chipBase, ...chipStyleOf(m) }}>
            {labelOf(m)}
          </span>
        ))}
        {hiddenCount > 0 && (
          <span
            title={ordered.slice(max).map((m) => m.label).join(' · ')}
            style={{ ...chipBase, fontWeight: 800, color: c.textTimes, borderColor: PILL_SHIPPED.countBorder, background: 'transparent' }}
          >
            +{hiddenCount}
          </span>
        )}
      </span>
    );
  }
  // Degraded wall modes (1B): icons drop chip text, dots collapse each
  // marker to a coloured dot, count folds everything into one +N chip.
  // Colour meaning survives at every level.
  if (variant === 'wall' && (mode === 'dots' || mode === 'count')) {
    const markers = [...markerListOf(flight, { wx: false, colors: c, show }), ...(extraMarkers || [])];
    if (markers.length === 0) return null;
    if (mode === 'count') {
      return (
        <span
          title={markers.map((m) => m.label).join(' · ')}
          style={{
            fontFamily: WALL_FONT,
            fontSize: sz(9.5),
            fontWeight: 800,
            color: c.textTimes,
            border: `1px solid ${PILL_SHIPPED.countBorder}`,
            borderRadius: 4,
            padding: `1px ${px}px`,
            lineHeight: `${sz(12)}px`,
            flexShrink: 0,
          }}
        >
          +{markers.length}
        </span>
      );
    }
    return (
      <span style={{ display: 'inline-flex', gap, alignItems: 'center', flexShrink: 0 }}>
        {markers.map((m) => (
          <span
            key={m.key}
            title={m.label}
            style={{ width: sz(8), height: sz(8), borderRadius: '50%', background: m.color, flexShrink: 0, boxShadow: PILL_SHIPPED.dotEdge }}
          />
        ))}
      </span>
    );
  }
  const iconsOnly = variant === 'wall' && mode === 'icons';
  const alertTypes = [
    ...new Set(
      (flight.limitations || [])
        .filter((lim) => on('NTM') && lim.source === 'alert' && ALERT_MARK_TYPES.has(lim.type))
        .map((lim) => lim.type)
    ),
  ];
  const hasImp = on('IMP') && (flight.limitations || []).some((lim) => lim.type === 'IMP');
  const hasCaa = on('CAA') && (flight.limitations || []).some((lim) => lim.type === 'CAA');
  const dep = flight.adep?.icao ?? flight.dep ?? 'UNK';
  const arr = flight.ades?.icao ?? flight.arr ?? 'UNK';
  return (
    <span style={{ display: 'inline-flex', gap, alignItems: 'center', ...(wrap ? { flexWrap: 'wrap', rowGap: 3 } : {}) }}>
      {hasImp && (
        <span
          title="Important limitation — details in the Console"
          style={{
            width: sz(16),
            height: sz(16),
            borderRadius: 4,
            background: light ? lightChips.IMP.bg : chips.IMP.bg,
            border: `1px solid ${light ? lightChips.IMP.border : chips.IMP.border}`,
            color: light ? lightChips.IMP.text : chips.IMP.text,
            fontSize: sz(11),
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: 1,
            flexShrink: 0,
          }}
        >
          !
        </span>
      )}
      {hasCaa && (
        <span
          title="CAA authority details apply — contact block in the flight overlay"
          style={{
            fontFamily: WALL_FONT,
            fontSize: sz(9.5),
            fontWeight: 800,
            border: `1px solid ${light ? lightChips.CAA.border : chips.CAA.border}`,
            borderRadius: 4,
            padding: `1px ${px}px`,
            lineHeight: `${sz(12)}px`,
            letterSpacing: '.5px',
            color: light ? lightChips.CAA.text : chips.CAA.text,
            background: light ? lightChips.CAA.bg : chips.CAA.bg,
            flexShrink: 0,
          }}
        >
          {iconsOnly ? 'C' : 'CAA'}
        </span>
      )}
      {variant !== 'wall' && on('WX') && <WxMark category={flight.wxDep} icao={dep} side="dep" sz={sz} variant={variant} iconOnly={iconsOnly} />}
      {variant !== 'wall' && on('WX') && <WxMark category={flight.wxArr} icao={arr} side="arr" sz={sz} variant={variant} iconOnly={iconsOnly} />}
      {alertTypes.map((type) => (
        <span
          key={type}
          title={type === 'NTM' ? 'NOTAM alert' : 'Weather alert'}
          style={{
            fontFamily: WALL_FONT,
            fontSize: sz(9.5),
            fontWeight: 700,
            border: '1px solid',
            borderRadius: 4,
            padding: `1px ${px}px`,
            lineHeight: `${sz(12)}px`,
            letterSpacing: '.5px',
            color: light ? lightChips.NTM.text : chips.NTM.text,
            borderColor: light ? lightChips.NTM.border : chips.NTM.border,
            background: light ? lightChips.NTM.bg : chips.NTM.bg,
            flexShrink: 0,
          }}
        >
          {iconsOnly ? type.slice(0, 1) : type}
        </span>
      ))}
      <IcaoTypeChip letter={icaoType} size={sz(9.5)} variant={variant} />
    </span>
  );
}

export default function FlightPill({
  flight,
  limIndices = [],
  windowStartMs,
  windowDurationMs,
  timelinePx = 0,
  lane = 0,
  laneStep = 42,
  scale = 1,
  rowZoom = 1,
  pillHeight = 1,
  markerScale = 1,
  labelScale = 1,
  neighborGapPx = null,
  stickyLeftPx = 0,
  nowMs = 0,
  viewportPx = 0,
  mvtThresholdMin = 15,
  mvtFlashSeconds = 1,
  infoOpen = false,
  onToggleInfo = null,
  // ── Mobile/tablet additive props (defaults = today's wall, exactly) ──────
  forceMarkerMode = null, // 'full' | 'icons' | 'dots' | 'count' — bypass width heuristics
  markersInside = false,  // dots render INSIDE the pill body (phone mini timeline)
  maxMarkers = null,      // cap the marker row at N + "+N", order IMP > NTM > CAA > WX
  stale = false,          // feed stale: dashed outline, no state colour, no blink
  showUnconfirmedRing = true, // bug 6 item 2: static red ring on unconfirmed trips
  onTap = null,           // tap anywhere on the pill (opens the detail sheet)
  touchHitMinPx = null,   // transparent overlay padded to ≥N px per axis
  touchGapPrevPx = null,  // free px before this pill in its lane (overlay split)
  touchGapNextPx = null,  // free px after this pill in its lane (overlay split)
  // Design A4/A6/B1: mini + reduced pills carry the CALLSIGN inside the body
  // ('icao' = today's wall, untouched). 'callsign' = one row (fn + bodyRight),
  // 'callsign-route' = two lines (fn+dots / route) for the 42px phone pill.
  bodyContent = 'icao',
  bodyRight = null,       // 'times' | 'duration' — right-hand text in callsign mode
  belowText = null,       // null = today's auto | 'combined' | 'none'
  horizontal = null,      // bug report 7 item 3: effective horizontal knobs (Board passes the auto-fitted ones)
}) {
  const { fn, dep, arr, etd, eta, depDelayMin = 0, arrDelayMin = 0, depDeltaMin = 0, arrDeltaMin = 0, depKind = 'STD', arrKind = 'STA', depHm, arrHm, status } = flight;
  // Resolved wall colour tokens (per-account overrides over the shipped
  // defaults) — every colour below derives from these.
  const c = useWallColors();
  const STATUS = statusThemesFor(c);
  const WX_BRIGHT = wxBrightFor(c);
  const WX_DARK = wxDarkFor(c);
  const lim = limStylesFor(c);
  const chrome = chromeFor(c);
  // Info tab (bug report item 1): a flight with IMP/NOTAM/WX/CAA content is
  // click-expandable — click again (or ✕) collapses. No hover involved.
  const hasInfoContent = (flight.limitations || []).length > 0 || Boolean(flight.wxDep || flight.wxArr);
  const clickable = hasInfoContent && typeof onToggleInfo === 'function';
  // Ops-room legibility: every metric scales with the display scale setting.
  // Heights additionally follow rowZoom/pillHeight, marker chips follow
  // markerScale, and the ID/ICAO/times fonts follow labelScale — all via
  // pillVerticalMetrics so lane maths and render can't drift apart.
  const sz = (v) => Math.round(v * scale);
  // Marker-row sizing: everything inside <FlightMarkers> (and the LIM chip,
  // which sits in the same row) draws through this scaled helper.
  const szm = (v) => Math.max(1, Math.round(v * scale * markerScale));
  const display = useWallDisplay();
  const hz = horizontal ?? display.horizontal;
  const H = horizontalMetrics(scale, hz, markerScale);
  const V = pillVerticalMetrics(scale, rowZoom, { pillHeight, markerScale, labelScale, callsignScale: hz.callsignScale, routeScale: hz.routeScale, floorTextPx: hz.floorTextPx });
  const F = {
    id: V.fonts.id,
    times: V.fonts.times,
    icao: V.fonts.icao,
    body: V.body,
    band: V.band,
    timesRow: V.timesRow,
  };

  // The unconfirmed ring's thickness (2026-12-13, Bug Report 9): it was a fixed 2 px, a hairline on the ops room wall,
  // whose pills are 18 px tall and read from across the room (ops: "the ring doesn't show"). Now it grows with the pill,
  // never under 3 px, and carries a glow of its own colour.
  const ringW = Math.max(3, Math.round(F.body * 0.16));

  // NTM/WX/IMP/CAA markers render via the shared <FlightMarkers> row.

  // The fill comes straight from the Leon-derived movement state — a delayed
  // AIRBORNE flight is blue (the leading dashed segment still shows the
  // delay); "delayed" (yellow) means delayed and not yet departed.
  // Stale feed (mobile/tablet, design A5/B2): the pill LOSES its state colour
  // (a state chip claims freshness the data no longer has) and goes dashed.
  // Neutral fill derives from the cancelled-state token — never a literal.
  const staleTheme = { bg: withAlpha(c.stateCancelled, 0.45), text: c.textCancelled };
  const theme = stale ? staleTheme : (STATUS[status] || STATUS.scheduled);
  // Estimated states (clock-derived, no flight-watch data) render HOLLOW:
  // outline + faint fill in the state's colour. Solid = confirmed by real
  // Leon data; hollow = presumed from the schedule. Drawn with an inset
  // ring (not a border) so geometry — and the overlap audit — is unchanged.
  const hollow = !stale && flight.estimated === true && (status === 'airborne' || status === 'arrived');
  // MVT flash (bug report 3 item 7): no T/O `mvtThresholdMin` past the
  // expected departure — see mvtOverdueOf (the ONE shared predicate).
  // Only the CONTOUR blinks; stops the moment a T/O arrives. Suppressed on a
  // stale feed (a blink claims a live judgement the data can't back).
  const mvtFlashing = !stale && mvtOverdueOf(flight, nowMs, mvtThresholdMin);
  const hollowRing = Math.max(2, Math.round(2 * scale));

  // WX colour for an ICAO: dark tones on solid light fills, bright tones on
  // hollow pills (dark background shows through). null = default colour.
  // WX switched off (bug report 7 item 5): on the wall the ICAO codes ARE the weather marking, so they go plain.
  const wxIcaoColor = (cat) => (stale || !cat || !display.chips.WX ? null : (hollow ? WX_BRIGHT[cat] : WX_DARK[cat]) ?? null);

  const depMs = Number(flight.startUtcMs) || 0;
  const schedArrMs = Number(flight.scheduledEndUtcMs) || depMs;
  const actualDepMs = Number(flight.delayedStartUtcMs) || (depMs + depDelayMin * 60_000);
  const actualArrMs = Number(flight.endUtcMs) || (schedArrMs + arrDelayMin * 60_000);

  const depCrossEndMs = Math.max(depMs, actualDepMs);
  const arrCrossStartMs = Math.max(depCrossEndMs, schedArrMs);
  const arrCrossEndMs = Math.max(arrCrossStartMs, actualArrMs);
  const renderEndMs = arrCrossEndMs;

  const frac = (ms) => (ms - windowStartMs) / windowDurationMs;
  const depF = clamp(frac(depMs));
  const depCrossF = clamp(frac(depCrossEndMs));
  const arrCrossStartF = clamp(frac(arrCrossStartMs));
  const arrCrossEndF = clamp(frac(arrCrossEndMs));

  // Minimum DRAWN length: the shipped 0.5 % of the window, or the "Minimum pill length" knob when shorter; never
  // below the pill's own height (a rounded pill can't be narrower than it is tall). Only the END moves: depF —
  // where the flight sits against the hour ruler — is untouched by every knob.
  const knobMinF = H.minPillMs / windowDurationMs;
  const minDrawF = knobMinF >= 0.005 ? 0.005 : Math.max(knobMinF, timelinePx > 0 ? Math.max(6, F.body) / timelinePx : 0);
  const totalF = Math.max(arrCrossEndF - depF, minDrawF);
  // Wider than the viewport => both ends can't be on screen at once.
  const pillClipped = viewportPx > 0 && totalF * timelinePx > viewportPx;
  const depCrossSectionF = depDeltaMin > 0 ? Math.max(depCrossF - depF, 0) : 0;
  const mainSectionF = Math.max(arrCrossStartF - depCrossF, 0.003);
  const arrCrossSectionF = arrDeltaMin !== 0 ? Math.max(arrCrossEndF - arrCrossStartF, 0) : 0;

  const depCrossPct = ((depCrossSectionF / totalF) * 100).toFixed(2) + '%';
  const mainPct = ((mainSectionF / totalF) * 100).toFixed(2) + '%';
  const arrCrossPct = ((arrCrossSectionF / totalF) * 100).toFixed(2) + '%';

  // Delay renders as a DIAGONAL-HATCH segment sized to the delay magnitude:
  // the span between the scheduled time and the actual/estimated departure
  // (or between STA and the delayed arrival on the trailing side). Parallel
  // 45° lines over the muted state colour (reference-image treatment) so the
  // delay reads as "this pill, not yet solid".
  // Bug report 3 item 1: WHITE & BLACK stripes (old-DigitalWall), not the
  // state-tinted hatch — the schedule→actual gap reads the same on every
  // pill colour.
  const hatchA = withAlpha(c.hatchLight, 0.9);
  const hatchB = withAlpha(c.hatchDark, 0.9);
  const delayDashBg = `repeating-linear-gradient(
    45deg,
    ${hatchA} 0px, ${hatchA} ${sz(6)}px,
    ${hatchB} ${sz(6)}px, ${hatchB} ${sz(10)}px
  )`;

  // ID text: Leon checklist color (contrast-guarded on the dark board),
  // italic when the trip is not CONFIRMED (Option/Opportunity).
  const idColor = readableIdColor(flight.checklistColor, c.textCallsign);
  const idStyle = flight.isConfirmed === false ? 'italic' : 'normal';

  // ── Ops timing rules (bug report 7-9) — exact precedence ───────────────
  // Departure label: T/O overrides everything; else the LATER of CTOT/ETD;
  // plain STD time otherwise. Arrival label: LDG once landed, ETA once
  // airborne (or estimated), plain STA time otherwise. BLOFF never shows.
  // The SIGNED delta vs the initial schedule (STD/STA) rides on the labels
  // (+late amber / −early green) so any difference — including EARLY — is
  // explicit, not just the yellow fill; the striped segment marks the same
  // difference on the pill itself.
  // Bug report 6 item 1: prefixes (T/O, ETA, LDG, CTOT, ETD) removed from the
  // pill face at ops' request — just the times and the signed delta remain.
  // NOTE this reverses reports 3-4: an actual (T/O 07:55) and an estimate
  // (ETD 07:55) are now indistinguishable on the pill; the kind still exists
  // on the data (depKind/arrKind) and in the info tab, so it can come back
  // with a one-line change here if ops regret the trade.
  const depPrefix = '';
  const arrPrefix = '';
  const startLabel = `${depHm ?? etd}`;
  const endLabel = `${arrHm ?? eta}`;
  const deltaTag = (deltaMin) =>
    deltaMin === 0 ? null : (
      <span style={{ color: deltaMin > 0 ? c.textDeltaLate : c.textDeltaEarly, fontWeight: 800 }}>
        {' '}{deltaMin > 0 ? '+' : '\u2212'}{Math.abs(deltaMin)}
      </span>
    );

  // ── Pixel-aware layout (anti-overlap) ──────────────────────────────────
  // Narrow pills switch layout instead of letting text collide. All
  // thresholds scale with the type size: a "00:00" label is ~3.1× the times
  // font wide; tagged labels ("ATD 00:00") are ~1.8× wider, so clearances
  // derive from the widest label actually in play.
  const pillPx = totalF * timelinePx;
  const mainPx = (mainSectionF / totalF) * pillPx;
  const plainLabelW = F.times * 3.2;
  const tagged = Boolean(depPrefix || arrPrefix || depDeltaMin !== 0 || arrDeltaMin !== 0);
  const labelW = tagged ? plainLabelW * 2 : plainLabelW;

  // ── Degradation priority (Item 10): ICAOs beat timings ────────────────────
  // When space is tight the pill drops content in this order:
  //   1. inside badges (LIM circles) — they yield before the second ICAO,
  //   2. the times row below the pill (timings drop FIRST among text),
  //   3. the arrival ICAO (both → dep-only),
  //   4. the departure ICAO (dep-only → none) — only when truly no room.
  // A missing ICAO in the DATA ('UNK') is a data gap, rendered dimmed — it is
  // never dropped because a timing is missing, and vice versa.
  // Only two endpoint labels exist now (boundary labels are gone), so the
  // compact threshold is just "both endpoint labels can't clear each other".
  // On TOUCH timelines (touchHitMinPx set — phone/tablet only) the combined
  // single sticky label is ALWAYS used: at 2-3h windows pills scroll half-off
  // screen constantly and the two anchored end labels would stack.
  const compactTimes = touchHitMinPx != null || (timelinePx > 0 && pillPx < labelW * 2.3);
  // Bug report 4 item 6 (third report of "LI…"): the old gate reserved
  // icaoW*2 + sz(22) but the row actually needs the outer padding
  // (2×sz(9)), TWO 8px flex gaps, the 1px divider and the .5px/char
  // letter-spacing on top of the glyph advances — ~13px more at defaults.
  // Pills in that band passed the gate and ellipsized. Reserve the EXACT
  // layout cost (+6px safety); the rule is: both codes fit completely or
  // nothing renders inside — the route below the pill is authoritative.
  const icaoCodePx = (code) => String(code).length * (F.icao * 0.62 + 0.5);
  const inPillIcaoNeedPx = icaoCodePx(dep) + icaoCodePx(arr) + 1 + 2 * 8 + 2 * H.pillPadX + sz(6);
  const showFull = timelinePx > 0
    ? mainPx >= inPillIcaoNeedPx
    : (mainSectionF / totalF) > 0.14;
  // Timings drop before ICAOs: on a pill too narrow for even the compact
  // combined label, render no times row at all (details live in the overlay).
  const showTimes = true; // timings always visible (bug report 2 item 3)

  // ── Neighbour-aware width budget (1B/2A) ──────────────────────────────
  // Everything anchored at this pill's left edge (marker row, below-pill
  // text) may extend past the pill into EMPTY space — but never into the
  // next flight's content. The budget is the distance to the next flight's
  // start in this lane (minus a safety gap), or effectively unlimited when
  // there is no neighbour.
  const budgetPx = Number.isFinite(neighborGapPx)
    ? Math.max(pillPx, neighborGapPx) - H.neighbourSafety
    : Number.POSITIVE_INFINITY;

  // Marker row degradation (design 1B): full chips → icon-only chips →
  // coloured dots → one "+N" cluster, chosen against the space left after
  // the flight ID. Colour meaning survives at every level; +N counts ALL
  // hidden markers (incl. the LIM cluster, folded in as an amber marker).
  const monoW = (chars, size) => chars * size * 0.62;
  // Limitations render as numbered circles IN FRONT of the callsign (old-
  // DigitalWall style) — always visible, never part of marker degradation.
  // The lane assigner reserves the front-text width, so the group can never
  // sit on top of the previous pill.
  const hasLim = Array.isArray(limIndices) && limIndices.length > 0;
  const limCircle = Math.max(10, F.id + sz(3));
  // Markers live AFTER the pill: their budget is the gap between this
  // pill's end and the next flight's front text. 'none' hides them when
  // even a +N cluster can't fit (details stay in the overlay/console).
  const afterGapPx = Number.isFinite(neighborGapPx)
    ? neighborGapPx - pillPx - H.neighbourSafety - H.chipLead
    : Number.POSITIVE_INFINITY;
  const markerMode = forceMarkerMode ?? (() => {
    const est = { wx: false, show: display.chips, gap: H.chipGap };
    if (markerRowWidthEstimate(flight, szm, 'full', [], est) <= afterGapPx) return 'full';
    if (markerRowWidthEstimate(flight, szm, 'icons', [], est) <= afterGapPx) return 'icons';
    if (markerRowWidthEstimate(flight, szm, 'dots', [], est) <= afterGapPx) return 'dots';
    if (szm(26) <= afterGapPx) return 'count';
    return 'none';
  })();
  // Phone mini timeline (design A4): markers collapse to 6px squares INSIDE
  // the pill body (the after-pill row is suppressed), colours via the same
  // marker/wx token bridges, capped at maxMarkers in IMP > NTM > CAA > WX
  // order. Dots carry presence, the detail sheet carries the words.
  const insideDots = markersInside && markerMode === 'dots'
    ? orderedMarkersOf(flight, { wx: true, colors: c, show: display.chips }).slice(0, maxMarkers ?? 3)
    : null;
  const markersAfterPill = markerMode !== 'none' && !insideDots;

  // Route below the pill (design 2A): when both ICAOs don't fully fit
  // INSIDE the pill, the pill stays clean and the route renders below with
  // the times — never truncated. Budgeted like the marker row; when tight,
  // the times drop FIRST and the route survives (route > times).
  const routeText = `${dep}→${arr}`;
  const timesText = `${depHm ?? etd}\u2013${arrHm ?? eta}`;
  // Bug report 2 item 3: airport codes and timings are ALWAYS visible.
  // The lane assigner reserves each flight's below-text width, so the
  // combined route+times line always has room — no drop modes.
  const durMin = Math.max(0, Math.round(((flight.endUtcMs ?? 0) - (flight.startUtcMs ?? 0)) / 60000));
  const durText = `${Math.floor(durMin / 60)}h ${String(durMin % 60).padStart(2, '0')}m`;
  const belowMode = belowText != null ? belowText : (showFull ? 'anchored' : 'combined');
  const belowBudget = budgetPx - sz(4); // still used by the compact-label fit check


  const timeStyle = {
    position: 'absolute',
    // (anchored mode overrides position to sticky — see below)
    fontFamily: WALL_FONT,
    fontSize: F.times,
    fontWeight: 700,
    color: c.textTimes,
    lineHeight: `${F.timesRow}px`,
    transform: 'translateX(-50%)',
    whiteSpace: 'nowrap',
  };

  return (
    <div data-fid={flight.id} data-start={depMs} style={{
      position: 'absolute',
      left: (depF * 100).toFixed(3) + '%',
      width: (totalF * 100).toFixed(3) + '%',
      top: sz(4) + lane * laneStep,
      transform: 'none',
      minHeight: F.band + F.timesRow,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'stretch',
    }}>
      <div style={{ position: 'relative', height: F.band }}>
        {/* Front group: LIM circles + callsign, on the SAME line as the
            pill (old-DigitalWall) — anchored just before the pill start. */}
        <span style={{ position: 'absolute', right: '100%', marginRight: H.callsignGap, top: '50%', transform: 'translateY(-50%)', display: 'inline-flex', alignItems: 'center', gap: sz(4), whiteSpace: 'nowrap' }}>
          {hasLim && limIndices.map((indexValue, idx) => {
            // Checked limitations stay VISIBLE but muted: outlined circle,
            // dim number (chosen visual) — solid amber = needs attention.
            const done = Boolean(flight.checks?.lim);
            return (
              <span
                key={`lim-${indexValue}-${idx}`}
                title={done ? `Limitation ${indexValue} — checked` : `Limitation ${indexValue} — see sidebar list`}
                style={{
                  width: limCircle,
                  height: limCircle,
                  borderRadius: '50%',
                  background: done ? 'transparent' : lim.uncheckedBg,
                  border: done ? `1.5px solid ${lim.checkedBorder}` : 'none',
                  color: done ? lim.checkedText : lim.uncheckedText,
                  fontSize: Math.max(7, Math.round(limCircle * 0.62)),
                  fontWeight: 800,
                  fontFamily: WALL_FONT,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  lineHeight: 1,
                  flexShrink: 0,
                }}
              >
                {indexValue}
              </span>
            );
          })}
          {bodyContent === 'icao' && (
          <span
            style={{
              fontFamily: WALL_FONT,
              fontSize: F.id,
              color: idColor,
              fontStyle: idStyle,
              fontWeight: 700,
              letterSpacing: '.4px',
              whiteSpace: 'nowrap',
            }}
          >
            {fn}
          </span>
          )}
        </span>
        {markersAfterPill && (
          <span style={{ position: 'absolute', left: '100%', marginLeft: H.chipLead, top: '50%', transform: 'translateY(-50%)', display: 'inline-flex', gap: H.chipGap, alignItems: 'center', whiteSpace: 'nowrap' }}>
            <FlightMarkers flight={flight} sz={szm} mode={markerMode} max={maxMarkers} gap={H.chipGap} padX={H.chipPadX} />
          </span>
        )}

      {/* Bug report 6 item 2: STATIC outline for unconfirmed trips (Leon trip
          status !== CONFIRMED — the same predicate as the italic callsign).
          Distinct from the MVT ring by being steady; when MVT is flashing it
          takes precedence (one ring at a time — blink communicates urgency,
          the italics still say unconfirmed). Cancelled flights are excluded. */}
      {/* The unconfirmed ring (bug report 8 item 2.1, 2026-11-10): steady, and no longer hidden by the MVT flash — an
          unconfirmed flight that is also overdue keeps its ring (the blinking MVT ring sits outside it, 3 px further
          out) so the signal never disappears exactly when a dispatcher looks. data-unconfirmed lets a check read it. */}
      {showUnconfirmedRing && flight.isConfirmed === false && !flight.isCnl && status !== 'cancelled' && !stale && (
        <div
          data-unconfirmed-ring=""
          style={{
            position: 'absolute',
            left: -ringW,
            right: -ringW,
            top: Math.max(0, Math.round((F.band - F.body) / 2)) - ringW,
            height: F.body + ringW * 2,
            borderRadius: 99,
            border: `${ringW}px solid ${c.unconfirmedRing}`,
            boxShadow: `0 0 ${ringW * 2}px ${withAlpha(c.unconfirmedRing, 0.85)}`,
            pointerEvents: 'none',
            zIndex: 2,
          }}
        />
      )}
      {mvtFlashing && (
        <div
          data-mvt-ring=""
          style={{
            position: 'absolute',
            left: flight.isConfirmed === false ? -(ringW + 3) : -2,
            right: flight.isConfirmed === false ? -(ringW + 3) : -2,
            top: Math.max(0, Math.round((F.band - F.body) / 2)) - (flight.isConfirmed === false ? ringW + 3 : 2),
            height: F.body + (flight.isConfirmed === false ? (ringW + 3) * 2 : 4),
            borderRadius: 99,
            border: `2px solid ${c.mvtRing}`,
            pointerEvents: 'none',
            zIndex: 3,
            animation: `cwmvtblink ${mvtFlashSeconds}s step-start infinite`,
          }}
        />
      )}
      <div
        onClick={onTap ? () => onTap(flight) : clickable ? onToggleInfo : undefined}
        title={onTap ? undefined : clickable ? 'Show limitations / NOTAM / WX / CAA for this flight' : undefined}
        style={{ position: 'absolute', left: 0, right: 0, top: Math.max(0, Math.round((F.band - F.body) / 2)), height: F.body, borderRadius: 99, overflow: 'hidden', cursor: onTap || clickable ? 'pointer' : 'default', ...(infoOpen ? { outline: `2px solid ${chrome.accent}`, outlineOffset: 1 } : {}), ...(hollow ? { boxShadow: `inset 0 0 0 ${hollowRing}px ${theme.bg}` } : {}), ...(stale ? { outline: `1px dashed ${withAlpha(c.textOperator, 0.55)}`, outlineOffset: -1 } : {}) }}
      >
        <div style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', overflow: 'hidden' }}>
          {depDeltaMin > 0 && depCrossSectionF > 0 && (
            <div
              style={{
                width: depCrossPct,
                height: '100%',
                flexShrink: 0,
                borderRadius: '99px 0 0 99px',
                background: delayDashBg,
                boxShadow: PILL_SHIPPED.hatchEdge,
                overflow: 'hidden',
              }}
            />
          )}

          <div
            style={{
              width: mainPct,
              height: '100%',
              flexShrink: 0,
              borderRadius:
                depDeltaMin > 0 && depCrossSectionF > 0
                  ? (arrCrossSectionF > 0 ? '0' : '0 99px 99px 0')
                  : (arrCrossSectionF > 0 ? '99px 0 0 99px' : '99px'),
              background: hollow ? withAlpha(theme.bg, 0.14) : theme.bg,
              boxShadow: hollow ? 'none' : PILL_SHIPPED.edgeInset,
              display: 'flex',
              alignItems: 'center',
              padding: `0 ${H.pillPadX}px`,
              position: 'relative',
              cursor: 'default',
              gap: 8,
              overflow: 'hidden',
            }}
          >
            {/* Design 2A: ICAOs render inside ONLY when both fit completely;
                a pill too narrow stays clean and the route moves below —
                never a truncated "L…". */}
            {bodyContent === 'icao' ? (
            <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flex: 1, overflow: 'hidden', justifyContent: 'space-between' }}>
              {showFull && (
                <>
                  <span style={{ ...icaoStyle(F.icao), color: wxIcaoColor(flight.wxDep) ?? (hollow ? theme.bg : theme.text), opacity: dep === 'UNK' ? 0.55 : 1 }}>{dep}</span>
                  <span style={{ width: 1, background: hollow ? withAlpha(theme.bg, 0.45) : PILL_SHIPPED.divider, height: F.icao + 2, flexShrink: 0 }} />
                  <span style={{ ...icaoStyle(F.icao), color: wxIcaoColor(flight.wxArr) ?? (hollow ? theme.bg : theme.text), opacity: arr === 'UNK' ? 0.55 : 1 }}>{arr}</span>
                </>
              )}
            </div>
            ) : bodyContent === 'callsign-route' ? (
            // A4: two lines inside the 42px pill — callsign (+dots handled
            // beside), route beneath, both sticky-clamped by the flex parent.
            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 1, flex: 1, overflow: 'hidden' }}>
              <span style={{ fontFamily: WALL_FONT, fontSize: Math.max(10.5, F.icao - 2), fontWeight: 700, fontStyle: idStyle, color: hollow ? theme.bg : theme.text, whiteSpace: 'nowrap', overflow: 'hidden' }}>{fn}</span>
              <span style={{ fontFamily: WALL_FONT, fontSize: Math.max(9, F.icao - 5), color: hollow ? withAlpha(theme.bg, 0.8) : withAlpha(theme.text, 0.72), whiteSpace: 'nowrap', overflow: 'hidden' }}>{dep}-{arr}</span>
            </div>
            ) : (
            // A6/B1: callsign left, times or duration right.
            <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flex: 1, overflow: 'hidden', justifyContent: 'space-between' }}>
              <span style={{ fontFamily: WALL_FONT, fontSize: Math.max(11, F.icao - 1), fontWeight: 700, fontStyle: idStyle, color: hollow ? theme.bg : theme.text, whiteSpace: 'nowrap', overflow: 'hidden' }}>{fn}</span>
              {pillPx >= 120 && (
                <span style={{ fontFamily: WALL_FONT, fontSize: Math.max(9.5, F.icao - 4), color: hollow ? withAlpha(theme.bg, 0.8) : withAlpha(theme.text, 0.72), whiteSpace: 'nowrap', flexShrink: 0 }}>
                  {bodyRight === 'duration' ? durText : `${depHm ?? etd}–${arrHm ?? eta}`}
                </span>
              )}
            </div>
            )}
            {insideDots && insideDots.length > 0 && (
              <span style={{ display: 'inline-flex', gap: 3, alignItems: 'center', flexShrink: 0 }}>
                {insideDots.map((m, i) => (
                  <span key={`${m.key}-${i}`} title={m.label} style={{ width: 6, height: 6, borderRadius: 2, background: m.color, flexShrink: 0, display: 'block' }} />
                ))}
              </span>
            )}

          </div>

          {arrDeltaMin !== 0 && arrCrossSectionF > 0 && (
            <div
              style={{
                width: arrCrossPct,
                height: '100%',
                flexShrink: 0,
                borderRadius: '0 99px 99px 0',
                background: delayDashBg,
                boxShadow: PILL_SHIPPED.hatchEdge,
                overflow: 'hidden',
              }}
            />
          )}
        </div>
      </div>
      {touchHitMinPx != null && onTap && (() => {
        // Touch hit target (design B1 note): the pill keeps its computed
        // width; a TRANSPARENT overlay pads the hit area to ≥touchHitMinPx
        // per axis, extending symmetrically past the visual edge. Where two
        // pills sit closer than the overlay needs, the gap is SPLIT at the
        // midpoint (each neighbour may claim half) — the nearer edge wins
        // and a short flight never becomes untappable.
        const needX = Math.max(0, touchHitMinPx - pillPx);
        const availL = touchGapPrevPx == null ? Number.POSITIVE_INFINITY : Math.max(0, touchGapPrevPx / 2);
        const availR = touchGapNextPx == null ? Number.POSITIVE_INFINITY : Math.max(0, touchGapNextPx / 2);
        let extendR = Math.min(needX / 2, availR);
        let extendL = Math.min(needX - extendR, availL);
        extendR = Math.min(needX - extendL, availR);
        const needY = Math.max(0, touchHitMinPx - F.body);
        const bodyTop = Math.max(0, Math.round((F.band - F.body) / 2));
        const finite = (v) => (Number.isFinite(v) ? v : needX / 2);
        return (
          <div
            onClick={() => onTap(flight)}
            style={{
              position: 'absolute',
              left: -finite(extendL),
              width: pillPx + finite(extendL) + finite(extendR),
              top: bodyTop - needY / 2,
              height: F.body + needY,
              zIndex: 6,
              cursor: 'pointer',
              background: 'transparent',
            }}
          />
        );
      })()}
      </div>

      {belowMode === 'combined' || belowMode === 'route-only' ? (
        // Design 2A: route lives BELOW the pill (with the times when they
        // fit) so pill width never truncates an ICAO. Budgeted against the
        // neighbour; overflows the pill into safe empty space only.
        <div
          style={{
            height: F.timesRow,
            marginTop: sz(2),
            fontFamily: WALL_FONT,
            fontSize: F.times,
            fontWeight: 700,
            color: c.textTimes,
            lineHeight: `${F.timesRow}px`,
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ position: 'sticky', left: stickyLeftPx, display: 'inline-block' }}>
            <span style={{ fontWeight: 700 }}>
              <span style={{ color: (flight.wxDep && WX_BRIGHT[flight.wxDep]) || c.textIcao }}>{dep}</span>
              <span style={{ color: c.textIcao }}>→</span>
              <span style={{ color: (flight.wxArr && WX_BRIGHT[flight.wxArr]) || c.textIcao }}>{arr}</span>
            </span>
            {belowMode === 'combined' && <span> · {timesText}</span>}
          </span>
        </div>
      ) : belowMode === 'none' ? (
        <div style={{ height: F.timesRow, marginTop: sz(2) }} />
      ) : !showTimes ? (
        <div style={{ height: F.timesRow, marginTop: sz(2) }} />
      ) : compactTimes ? (
        // Narrow pill: one combined label instead of colliding absolute ones.
        <div
          style={{
            height: F.timesRow,
            marginTop: sz(2),
            fontFamily: WALL_FONT,
            fontSize: F.times,
            fontWeight: 700,
            color: c.textTimes,
            lineHeight: `${F.timesRow}px`,
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ position: 'sticky', left: stickyLeftPx, display: 'inline-block' }}>
            {monoW(startLabel.length + endLabel.length + 9, F.times) <= belowBudget ? (
              <>
                {startLabel}{deltaTag(depDeltaMin)}<span>–</span>{endLabel}{deltaTag(arrDeltaMin)}
              </>
            ) : (
              <>{depHm ?? etd}–{arrHm ?? eta}</>
            )}
          </span>
        </div>
      ) : (
        // Anchored labels ride the pill's ends — but a pill WIDER than the
        // viewport scrolls them (and its in-body ICAOs) out of sight (bug
        // report 3 item 4). Sticky flex children clamp each label into the
        // visible run of the pill; when clipped, the labels also carry the
        // ICAO codes so the route stays readable mid-flight.
        <div style={{ display: 'flex', justifyContent: 'space-between', height: F.timesRow, marginTop: sz(2), width: `${((arrCrossStartF - depF) / totalF) * 100}%` }}>
          <span style={{ ...timeStyle, position: 'sticky', left: stickyLeftPx, transform: 'none' }}>
            {pillClipped && <span style={{ fontWeight: 700, color: (flight.wxDep && WX_BRIGHT[flight.wxDep]) || c.textIcao }}>{dep} </span>}
            {startLabel}{deltaTag(depDeltaMin)}
          </span>
          <span style={{ ...timeStyle, position: 'sticky', right: sz(8), transform: 'none' }}>
            {endLabel}{deltaTag(arrDeltaMin)}
            {pillClipped && <span style={{ fontWeight: 700, color: (flight.wxArr && WX_BRIGHT[flight.wxArr]) || tokenOr(c, 'textIcao', PILL_SHIPPED.clippedArrIcao) }}> {arr}</span>}
          </span>
        </div>
      )}
    </div>
  );
}

function icaoStyle(fontSize) {
  return {
    fontFamily: WALL_FONT,
    fontSize,
    fontWeight: 700,
    letterSpacing: '.5px',
    whiteSpace: 'nowrap',
    // NEVER ellipsize an ICAO (bug report 4 item 6): the fit gate reserves
    // the exact width, and a code that can't fit simply doesn't render.
    flexShrink: 0,
    lineHeight: 1,
  };
}
