import http from "node:http";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LeonTimelineService } from "./leon-sync.mjs";
import { OperatorsStore } from "./operators-store.mjs";
import { SseHub } from "./lib/sse.mjs";
import {
  normaliseVoiceReadout,
  VoiceReadoutStore,
  voiceEventsSecretConfigured,
  voiceEventsSecretMatches,
} from "./lib/voice-readout.mjs";
import { authenticateRequest, authEnabled, authMisconfigured, describeAuthPosture, MOCK_USER } from "./lib/auth.mjs";
import { scopeFor } from "../lib/clients/scope.mjs";
import { filterServiceItems } from "../shared/service-status.mjs";
import { clientAip, clientReadRefusal, scopePayload, flightInfoForClient, clientStreamFilter, clientFlight, clientRow, clientWeather, NOT_ON_ACCOUNT, CLIENT_WRITES } from "./lib/client-scope.mjs";
import { assertRigSafe } from "./lib/rig-guard.mjs";
import { resolveRoleKey } from "./lib/roles.mjs";
import { endpointFor, isWriteMethod } from "../lib/permissions/catalogue.mjs";
import { can, grantsFor, REFUSED } from "../lib/permissions/grants.mjs";
import { checkCatalogue, checkCodeRoutes, checkMetadataReads } from "../lib/permissions/check.mjs";
assertRigSafe("digital-wall");
import {
  announceDevice,
  approveDevice,
  deviceState,
  listDevices,
  revokeDevice,
  validateDeviceToken,
} from "./lib/devices.mjs";
import { JsonFileStore, PORTAL_SHARED } from "./lib/json-store.mjs";
import { searchAirports, airportsByCode, iataOf, tidyPhonePrefs } from "./lib/airport-info.mjs";
import { ImportantStore } from "./lib/important-store.mjs";
import { CaaStore } from "./lib/caa-store.mjs";
import { getNotams, portalConfigured, resolveAipPdf, streamAipPdf } from "./lib/portal-client.mjs";
import { CheckwxWeatherService, checkwxConfigured } from "./lib/checkwx.mjs";
import { AlertsService } from "./lib/alerts.mjs";
import { NotamCheckService, getDigestConfig, loadDigestConfig, saveDigestConfig } from "./lib/notam-check.mjs";
import { AipSendService } from "./lib/aip-send.mjs";
import { LeonWebhookService, WEBHOOK_EVENTS } from "./lib/leon-webhooks.mjs";
import { CHECK_TYPES, FlightChecksStore } from "./lib/flight-checks.mjs";
import { FLIGHT_RECORD_VERSION, dayBounds, filterFlightRecords, flightRecordsFromTimeline, notamCheckState, sortFlightRecords } from "./lib/flight-record.mjs";
import { ReportsStore, REPORT_STATUS_LABELS } from "./lib/reports-store.mjs";
import { mailerConfigured, sendEmail } from "./lib/mailer.mjs";
import { buildEmail } from "../shared/email/templates.mjs";
import { fmtZ } from "../shared/email/layout.mjs";
import {
  deleteAttachmentBytes,
  MAX_ATTACHMENT_BYTES,
  newAttachmentId,
  readAttachmentBytes,
  sanitizeFilename,
  saveAttachmentBytes,
  validateAttachment,
  assertSafeIds,
} from "./lib/attachment-store.mjs";
import { errorDetail, isPublicError, logFailure, PublicError, REASONS, shownReason } from "./lib/public-error.mjs";
import { startSmokeWatch } from "./lib/agent-smoke-watch.mjs";

// Permissions startup check (docs/permissions.md): every write route below must be in lib/permissions/catalogue.mjs,
// and every wall entry there must still exist here. Refuse to start rather than serve a route nobody decided on.
{
  const problems = [...checkCatalogue(), ...checkMetadataReads([["server.mjs", new URL(import.meta.url)], ["lib/auth.mjs", new URL("./lib/auth.mjs", import.meta.url)], ["lib/roles.mjs", new URL("./lib/roles.mjs", import.meta.url)]].map(([file, u]) => ({ file, text: fsSync.readFileSync(u, "utf8") }))), ...checkCodeRoutes("wall", [fsSync.readFileSync(new URL(import.meta.url), "utf8")])];
  if (problems.length) {
    console.error(`REFUSING TO START: permissions check failed\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
}

const port = Number(process.env.PORT || 5173);
const cwd = process.cwd();

// Portal foundations 4.2: the old copied timeline site (once served here, then read only as a startup flight seed)
// is gone. The wall starts from its own cache (data/timeline-cache.json) or empty, and Leon fills it.

const operatorsStore = new OperatorsStore();
const importantStore = new ImportantStore();
await importantStore.load();
// CAA Details (Item 4): authority contact records + match flags.
const caaStore = new CaaStore();
await caaStore.load();
process.stdout.write(`CAA store: ${caaStore.entries.length} authorities loaded\n`);
const timelineService = new LeonTimelineService({ operatorsStore, importantStore });
timelineService.caaStore = caaStore;
await timelineService.bootstrap();

const sseHub = new SseHub();
process.stdout.write(`Digital Wall auth: ${describeAuthPosture()}\n`);
// Any sync cycle that changed flights pushes the wall to re-read the cache
// immediately — updated timings/movement land in ~1-2s, not at the next poll.
// The airports with flights in the next 7 days, for the AIP refresh's order (scripts/aip-refresh.mjs): written to
// data/portal/ — the only part of the wall's data another container may read — on every change and at start. ICAO
// codes and a time, nothing else of a flight.
const upcomingAirportsStore = new JsonFileStore(`${PORTAL_SHARED}/upcoming-airports.json`, { updatedAt: null, airports: [] });
async function writeUpcomingAirports() {
  try {
    const now = Date.now(); const set = new Set();
    for (const [, f] of timelineService.flightsByNid.entries()) {
      const t = Date.parse(f?.startTimeUTC ?? ""); if (!Number.isFinite(t) || t < now - 86_400_000 || t > now + 7 * 86_400_000 || f?.isCnl) continue;
      for (const i of [f?.adep?.icao, f?.ades?.icao]) if (i) set.add(String(i).toUpperCase());
    }
    await upcomingAirportsStore.write({ updatedAt: new Date().toISOString(), airports: [...set].sort() });
  } catch (e) { console.error("[wall] upcoming-airports.json not written:", e instanceof Error ? e.message : e); }
}
timelineService.onFlightsChanged = ({ updated, deleted }) => {
  sseHub.broadcast({ type: "flight.changed", via: "sync", updated, deleted });
  void writeUpcomingAirports();
};
void writeUpcomingAirports();

const alertsService = new AlertsService({ timelineService, sseHub });
await alertsService.load();
timelineService.alertsStore = alertsService;
// No continuous scanning: the NTM/WX scan runs once per day, driven by the
// daily NOTAM check (and on demand via POST /api/alerts/scan).

// CheckWX weather (acknowledgment-only): per-airport flight_category for the
// pill markers + decoded summaries for the overlay. Refreshed alongside the
// daily NOTAM check; no page, no emails, no acking.
const weatherService = new CheckwxWeatherService({ sseHub });
await weatherService.load();
timelineService.weatherLookup = (icao) => weatherService.categoryOf(icao);
// WX markers attach to flights of TODAY and TOMORROW (UTC) — the same
// two-day span the daily 00:01 UTC weather pull covers (flights sync two
// days ahead; each day's run overwrites what yesterday fetched).
timelineService.weatherEligible = (flight) => {
  const start = Date.parse(flight?.startTimeUTC ?? "");
  if (!Number.isFinite(start)) return false;
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  return start >= dayStart.getTime() && start < dayStart.getTime() + 2 * 86_400_000;
};
process.stdout.write(`CheckWX weather: ${checkwxConfigured() ? "configured" : "idle (set CHECKWX_API_KEY)"}\n`);

// Daily flight-weather pull (00:01 UTC): collect every dep/arr airport of
// flights from today 00:01 UTC through the END of tomorrow and refresh
// their decoded METARs once per UTC day, overwriting yesterday's entries.
const listUpcomingWeatherIcaos = async () => {
  const from = new Date();
  from.setUTCHours(0, 1, 0, 0);
  const to = new Date(from.getTime());
  to.setUTCDate(to.getUTCDate() + 2);
  to.setUTCHours(0, 0, 0, 0);
  const payload = await timelineService.getFlights({
    from: from.toISOString(),
    to: to.toISOString(),
    allOperators: true,
    applyTimeWindow: false,
  });
  const icaos = [];
  for (const group of payload.aircraft ?? []) {
    for (const flight of group.flights ?? []) {
      if (flight?.adep?.icao) icaos.push(flight.adep.icao);
      if (flight?.ades?.icao) icaos.push(flight.ades.icao);
    }
  }
  return icaos;
};
weatherService.startDailyFlightScheduler(listUpcomingWeatherIcaos);

// Item 9: getFlights filters by the adjustable upcoming-horizon /
// post-landing window; thresholds live with the display settings.
timelineService.getVisibilitySettings = async () => {
  // Bug report 3 items 5+8: the visible window is GLOBAL — one wall
  // reality. It reads ONLY the shared default (the Visibility card writes
  // there); per-account profiles carry stale copies of the window keys
  // from full-object saves (the main wall's seeded 17h/2h silently
  // overrode every later edit — flights >13h out never appeared and
  // landed flights vanished after ~2h no matter what ops configured).
  const shape = await readDisplayProfiles();
  return { ...DEFAULT_DISPLAY_SETTINGS, ...shape.default };
};

// Console Reports (bug report item 13) — internal issue tracker + routing.
const reportsStore = new ReportsStore();
await reportsStore.load();

// Per-flight "Checked" acks (timeline info tab) — reset each check cycle.
const flightChecksStore = new FlightChecksStore();
await flightChecksStore.load();
timelineService.flightChecksStore = flightChecksStore;

await loadDigestConfig(); // console overrides for recipients/hour/reminder
const notamCheck = new NotamCheckService({ timelineService, alertsService, sseHub, weatherService });
await notamCheck.load();
notamCheck.startScheduler();
// NTM/WX pill/overlay markers mean "unreviewed": flight decoration drops a
// finding once its airport carries today's CHECKED ack (Part 3).
timelineService.notamCheckedLookup = (icao) => notamCheck.isAirportCheckedToday(icao);

const aipSend = new AipSendService({ sseHub });

// Leon webhooks (Phase 2): JWT-verified push events -> re-pull triggers.
const leonWebhooks = new LeonWebhookService({ timelineService, sseHub });
// Voice readout (item 6): sanitised by the agent service, one per console
// session, TTL'd in memory, pushed to display streams only.
const voiceReadouts = new VoiceReadoutStore({ broadcast: (event) => sseHub.broadcastToDisplays(event) });
await leonWebhooks.load();
if (process.env.LEON_WEBHOOK_AUTOREGISTER === "true") {
  // Optional boot reconciliation (idempotent by label; safe re: the 10-cap
  // because our labels are deterministic and re-register deletes first).
  (async () => {
    try {
      const operators = await timelineService.listConfiguredOperators();
      for (const operator of operators) {
        await leonWebhooks.reRegisterAll(operator.oprId);
      }
      console.log(`[leon-webhooks] boot re-registration done for ${operators.length} operator(s)`);
    } catch (error) {
      console.error("[leon-webhooks] boot re-registration failed:", error?.message || error);
    }
  })();
}
process.stdout.write(
  `Alert scanner: ${portalConfigured() ? "active (portal proxy configured)" : "idle (set PORTAL_BASE_URL to enable)"}\n`
);

// ── Display configuration: city clocks shown above the timeline ─────────────
const DEFAULT_CLOCKS = [
  { label: "Riga", timeZone: "Europe/Riga", home: true },
  { label: "Paris", timeZone: "Europe/Paris" },
  { label: "New York", timeZone: "America/New_York" },
  { label: "Istanbul", timeZone: "Europe/Istanbul" },
  { label: "UTC", timeZone: "UTC" },
];
const clocksStore = new JsonFileStore("display-clocks.json", { clocks: DEFAULT_CLOCKS });
// One person's phone settings that follow the account (2026-12-13): { byAccount: { "<email>": { listSpan, recentAirports } } }.
// Read and written only as the signed-in person's own entry (GET/PUT /api/phone/prefs), for staff and for clients.
const phonePrefsStore = new JsonFileStore("phone-prefs.json", { byAccount: {} });
const phonePrefsOwner = (requestUser) => (requestUser?.device ? "" : String(requestUser?.email || "").toLowerCase());
async function phonePrefsRead(res, requestUser) {
  const own = phonePrefsOwner(requestUser);
  if (!own) { sendJson(res, { ok: false, error: "Not found" }, 404); return; }
  const all = await phonePrefsStore.read();
  sendJson(res, { ok: true, prefs: tidyPhonePrefs(all?.byAccount?.[own]) });
}
async function phonePrefsWrite(req, res, requestUser) {
  const own = phonePrefsOwner(requestUser);
  if (!own) { sendJson(res, { ok: false, error: "Not found" }, 404); return; }
  let body;
  try { body = await readJsonBody(req); } catch { sendJson(res, { ok: false, error: "Couldn't read what was sent. Nothing was saved." }, 400); return; }
  const sent = body?.prefs && typeof body.prefs === "object" ? body.prefs : {};
  const all = await phonePrefsStore.read();
  const mine = tidyPhonePrefs(all?.byAccount?.[own]);
  const next = tidyPhonePrefs({ ...mine, ...("listSpan" in sent ? { listSpan: sent.listSpan } : null), ...("recentAirports" in sent ? { recentAirports: sent.recentAirports } : null) });
  try {
    await phonePrefsStore.update((cur) => ({ ...cur, byAccount: { ...(cur?.byAccount ?? {}), [own]: next }, updatedAt: new Date().toISOString() }));
  } catch (error) { sendFailure(res, 500, "Couldn't save the setting. Try again in a minute.", "phone-prefs", error); return; }
  sendJson(res, { ok: true, prefs: next });
}
// Bug report 7 item 2: which clock is LOCAL is picked in Settings (the clock's "Set local"), never inferred from
// the browser or the server's own zone — a wall moved, or a server in another zone, must not change what is
// highlighted. Until someone has picked (the saved list has never recorded a choice), the clock in the station's
// zone is local: WALL_STATION_TIME_ZONE, default Europe/Riga (EVRA). A saved choice, including "no local clock",
// always wins over the default.
const STATION_TIME_ZONE = String(process.env.WALL_STATION_TIME_ZONE || "Europe/Riga").trim();
// data/airport-coords.json (2147 airports, lat/lon), mounted read-only as shared-data: loaded once, kept for the process.
let airportCoordsCache = null;
async function airportCoords() {
  if (airportCoordsCache) return airportCoordsCache;
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [path.resolve(here, "shared-data", "airport-coords.json"), path.resolve(here, "..", "data", "airport-coords.json"), path.resolve(process.cwd(), "shared-data", "airport-coords.json")]) {
    try { airportCoordsCache = JSON.parse(await fs.readFile(file, "utf8")); return airportCoordsCache; } catch { /* next */ }
  }
  airportCoordsCache = {};
  return airportCoordsCache;
}

function clocksWithLocal(stored) {
  if (stored?.localChosen === true) {
    const clocks = (stored.clocks ?? DEFAULT_CLOCKS).map((c) => ({ ...c, local: c.local === true || c.home === true }));
    return { clocks, localSource: clocks.some((c) => c.local) ? "set" : "none" };
  }
  // No choice recorded yet. A legacy `home` flag is NOT a choice of local clock: it was written by the old "Home"
  // button before "local" meant a highlight (production's saved list had home:true on UTC from 16 Sep, so the wall
  // treated UTC as local, UTC's colour won, and only one clock was ever coloured — bug report 7 item 2). Until
  // someone presses Set local, the station's zone is local.
  const clocks = (stored?.clocks ?? DEFAULT_CLOCKS).map((c) => ({ ...c, local: false, home: false }));
  const i = clocks.findIndex((c) => c.timeZone === STATION_TIME_ZONE);
  if (i >= 0) clocks[i] = { ...clocks[i], local: true, home: true };
  return { clocks, localSource: i >= 0 ? "station-default" : "none", stationTimeZone: STATION_TIME_ZONE };
}

// Display settings — global scale/density for ops-room legibility. The wall
// multiplies its typography and pill metrics by `scale`, so the room can
// dial text size up without a rebuild.
const DEFAULT_DISPLAY_SETTINGS = { scale: 1.3, timeZoom: 1, rowZoom: 1, pillHeight: 1, markerScale: 1, labelScale: 1, autoFitRows: false, overlayScale: 1.3, sidebarScale: 1.3, headerScale: 1.3, acColScale: 1, upcomingHorizonHours: 17, postLandingHours: 2, mvtThresholdMin: 15, mvtFlashSeconds: 1, unconfirmedOutline: true, upcomingTableEnabled: false, upcomingTableSide: "right", upcomingTableScale: 1, upcomingTableWidthPct: 30, colors: {}, font: "nunito", zeroStyle: "dotted",
  // Bug report 7 item 5: per-chip visibility on the pills (IMP "!", CAA, NOTAM, WX), default all on.
  chipImp: true, chipCaa: true, chipNtm: true, chipWx: true,
  // Bug report 7 item 3: HORIZONTAL sizing. None of these touches the time axis (px per hour): they size the
  // things that sit beside a pill on its lane. Every default (1 / 45 min) reproduces today's wall exactly.
  callsignScale: 1, routeScale: 1, chipSpacing: 1, minPillMinutes: 45, pillPadding: 1, laneGap: 1, autoFitHorizontal: false,
  // Bug report 7 follow-up item 3: the knobs' MINIMUMS, in real panel pixels (the wall divides by its
  // devicePixelRatio). Provisional until a person checks them at the wall's viewing distance and records it here.
  floorTextPx: 10, floorGapPx: 3, floorsDistanceM: null, floorsCheckedAt: null };
// Horizontal knob ranges [min, max]. The minimums the knobs can reach are floorTextPx (callsign, route/time text)
// and floorGapPx (every gap and padding) — see wallFloorsCss / horizontalMetrics in FlightPill.
const HORIZONTAL_RANGES = { callsignScale: [0.5, 1.5], routeScale: [0.5, 1.5], chipSpacing: [0.25, 2], minPillMinutes: [5, 45], pillPadding: [0.2, 2], laneGap: [0.15, 2] };
const FLOOR_RANGES = { floorTextPx: [6, 40], floorGapPx: [1, 20] };
const displaySettingsStore = new JsonFileStore("display-settings.json", DEFAULT_DISPLAY_SETTINGS);

// Per-ACCOUNT settings profiles (bug report item 3). File shape v3:
//   { default: {settings}, accounts: { <email>: {settings} } }
// The main ops-room wall signs in as MAIN_WALL_ACCOUNT — its profile IS the
// big screen. Personal accounts get their own profile on first save; until
// then they follow `default`. Migration: a legacy flat file becomes
// `default`; the short-lived per-DEVICE shape (v2) migrates its default
// into the main-wall account (device profiles are dropped — they existed
// for days and the requirement is account-keyed). Any signed-in console
// user may edit the main wall (console access is the privilege gate);
// personal profiles are writable only by their own account.
const MAIN_WALL_ACCOUNT = "ops@clearway.aero";

function migrateSettingsShape(stored) {
  if (stored && typeof stored === "object" && stored.accounts && typeof stored.accounts === "object") {
    return { default: stored.default ?? {}, accounts: stored.accounts };
  }
  if (stored && typeof stored === "object" && stored.default && typeof stored.default === "object") {
    // v2 (device-keyed): seed the main wall from the shared default so the
    // big screen looks unchanged after deploy.
    return {
      default: stored.default,
      accounts: { [MAIN_WALL_ACCOUNT]: { ...DEFAULT_DISPLAY_SETTINGS, ...stored.default } },
    };
  }
  const { updatedAt, ...legacy } = stored || {};
  const base = { ...DEFAULT_DISPLAY_SETTINGS, ...legacy };
  return { default: base, accounts: { [MAIN_WALL_ACCOUNT]: base } };
}

async function readDisplayProfiles() {
  const stored = await displaySettingsStore.read().catch(() => null);
  return migrateSettingsShape(stored);
}

// The two visibility-window keys are GLOBAL (one wall reality) — they
// resolve from the shared default even when an account profile carries a
// stale copy from the pre-report-4 full-object saves.
const GLOBAL_SETTING_KEYS = ["upcomingHorizonHours", "postLandingHours"];
// What a client may set about their own timeline's look (2026-11-11): the ops wall's sizing, spacing, colours and font
// knobs. Since 2026-11-15 the client's Timeline is the ops timeline page (header with the clocks, sidebar with the
// legend), so the sidebar and header scales are theirs too. Left out on purpose: the visibility window (global, data),
// the movement-overdue flash and the unconfirmed ring (ops alerts), the Upcoming Flight Table (it is coloured by the
// OPS checklist and the handling services), the overlay scale (the ops overlay is not drawn for a client), the chip
// switches (IMP, CAA, NOTAM and WX chips are ops' notes and review marks: a client's pills carry none, so there is
// nothing to switch), and the wall's physical text floors.
const CLIENT_VIEW_KEYS = ["scale", "timeZoom", "rowZoom", "pillHeight", "markerScale", "labelScale", "autoFitRows", "acColScale",
  "sidebarScale", "headerScale",
  "callsignScale", "routeScale", "chipSpacing", "minPillMinutes", "pillPadding", "laneGap", "autoFitHorizontal",
  "colors", "font", "zeroStyle"];

function resolveDisplaySettings(shape, account) {
  const globalBase = { ...DEFAULT_DISPLAY_SETTINGS, ...shape.default };
  const globals = Object.fromEntries(GLOBAL_SETTING_KEYS.map((k) => [k, globalBase[k]]));
  const key = String(account || "").trim().toLowerCase();
  if (key && shape.accounts[key]) {
    const acct = shape.accounts[key];
    return {
      settings: {
        ...globalBase,
        ...acct,
        ...globals,
        colors: { ...(globalBase.colors ?? {}), ...(acct.colors ?? {}) },
      },
      source: "account",
    };
  }
  return { settings: globalBase, source: "default" };
}

// Registered display devices (viewport diagnostics + profile labels).
const displayDevicesStore = new JsonFileStore("display-devices.json", { devices: {} });

function sanitizeDisplaySettings(input = {}) {
  const scale = Number(input.scale);
  // Density push (wall declutter): floors low enough for a physically huge
  // screen to pack many rows; absolute legibility floors live in
  // pillVerticalMetrics (fonts never below 7px).
  if (!Number.isFinite(scale) || scale < 0.1 || scale > 2) {
    throw new PublicError("scale must be a number between 0.1 and 2.0.");
  }
  // Time-axis zoom: horizontal distance between hour gridlines. 1 = default;
  // 0.5 fits twice the hours on screen, 2.5 spreads them 2.5x wider.
  const timeZoom = input.timeZoom === undefined ? DEFAULT_DISPLAY_SETTINGS.timeZoom : Number(input.timeZoom);
  // Bug 6 item 5 (third compression report): floor lowered 0.5 -> 0.15.
  // Verified legible at 0.15 x default scale on a 1920 wall: ~35 px/hour,
  // rotated hour labels, ICAOs/times on the below-pill line via the
  // neighbour-budget lane packing. Below ~0.12 the rotated ruler labels
  // start touching, so 0.15 is the honest floor for uniform compression.
  if (!Number.isFinite(timeZoom) || timeZoom < 0.15 || timeZoom > 2.5) {
    throw new PublicError("timeZoom must be a number between 0.15 and 2.5.");
  }
  // Vertical size: lane/pill height multiplier. <1 thins the timeline so
  // more registrations fit on screen; text keeps the display scale.
  const rowZoom = input.rowZoom === undefined ? DEFAULT_DISPLAY_SETTINGS.rowZoom : Number(input.rowZoom);
  if (!Number.isFinite(rowZoom) || rowZoom < 0.02 || rowZoom > 1.4) {
    throw new PublicError("rowZoom must be a number between 0.02 and 1.4.");
  }
  // Item 3: finer vertical sizing — pill body thickness, marker-row size and
  // label (ID / route / times) size adjust independently of row spacing.
  // Hard floors live in pillVerticalMetrics (fonts never drop below 7px,
  // marker chips below 10px) so nothing clips even at slider minimums.
  const pillHeight = input.pillHeight === undefined ? DEFAULT_DISPLAY_SETTINGS.pillHeight : Number(input.pillHeight);
  if (!Number.isFinite(pillHeight) || pillHeight < 0.4 || pillHeight > 1.4) {
    throw new PublicError("pillHeight must be a number between 0.4 and 1.4.");
  }
  const markerScale = input.markerScale === undefined ? DEFAULT_DISPLAY_SETTINGS.markerScale : Number(input.markerScale);
  if (!Number.isFinite(markerScale) || markerScale < 0.5 || markerScale > 1.3) {
    throw new PublicError("markerScale must be a number between 0.5 and 1.3.");
  }
  const labelScale = input.labelScale === undefined ? DEFAULT_DISPLAY_SETTINGS.labelScale : Number(input.labelScale);
  if (!Number.isFinite(labelScale) || labelScale < 0.5 || labelScale > 1.3) {
    throw new PublicError("labelScale must be a number between 0.5 and 1.3.");
  }
  // Independent scales (Item 2): the side overlay and the sidebars (clocks
  // bar + legend/limitations panel) size on their own — the main display
  // scale no longer moves them.
  const overlayScale = input.overlayScale === undefined ? DEFAULT_DISPLAY_SETTINGS.overlayScale : Number(input.overlayScale);
  if (!Number.isFinite(overlayScale) || overlayScale < 1 || overlayScale > 2) {
    throw new PublicError("overlayScale must be a number between 1.0 and 2.0.");
  }
  const sidebarScale = input.sidebarScale === undefined ? DEFAULT_DISPLAY_SETTINGS.sidebarScale : Number(input.sidebarScale);
  if (!Number.isFinite(sidebarScale) || sidebarScale < 0.3 || sidebarScale > 2) {
    throw new PublicError("sidebarScale must be a number between 0.3 and 2.0.");
  }
  // Shrinkable chrome (wall declutter): the top clock bar and the left
  // aircraft column size independently so they don't eat row space.
  const headerScale = input.headerScale === undefined ? DEFAULT_DISPLAY_SETTINGS.headerScale : Number(input.headerScale);
  if (!Number.isFinite(headerScale) || headerScale < 0.3 || headerScale > 2) {
    throw new PublicError("headerScale must be a number between 0.3 and 2.0.");
  }
  const acColScale = input.acColScale === undefined ? DEFAULT_DISPLAY_SETTINGS.acColScale : Number(input.acColScale);
  if (!Number.isFinite(acColScale) || acColScale < 0.2 || acColScale > 1.5) {
    throw new PublicError("acColScale must be a number between 0.2 and 1.5.");
  }
  // MVT flash (bug report 3 item 7): missing T/O past threshold blinks the
  // pill outline. Reference = CTOT/ETD when present, else STD.
  const mvtThresholdMin = input.mvtThresholdMin === undefined ? DEFAULT_DISPLAY_SETTINGS.mvtThresholdMin : Number(input.mvtThresholdMin);
  if (!Number.isFinite(mvtThresholdMin) || mvtThresholdMin < 5 || mvtThresholdMin > 60) {
    throw new PublicError("mvtThresholdMin must be a number between 5 and 60.");
  }
  const mvtFlashSeconds = input.mvtFlashSeconds === undefined ? DEFAULT_DISPLAY_SETTINGS.mvtFlashSeconds : Number(input.mvtFlashSeconds);
  if (!Number.isFinite(mvtFlashSeconds) || mvtFlashSeconds < 0.4 || mvtFlashSeconds > 4) {
    throw new PublicError("mvtFlashSeconds must be a number between 0.4 and 4.");
  }
  // Bug report 6 item 2: static red outline on unconfirmed trips (Leon trip
  // status not CONFIRMED). Per-account toggle, default on.
  const unconfirmedOutline = input.unconfirmedOutline === undefined
    ? DEFAULT_DISPLAY_SETTINGS.unconfirmedOutline
    : input.unconfirmedOutline === true;
  // Upcoming Flight Table (bug report 3 item 10).
  const upcomingTableEnabled = input.upcomingTableEnabled === undefined
    ? DEFAULT_DISPLAY_SETTINGS.upcomingTableEnabled
    : input.upcomingTableEnabled === true;
  const upcomingTableSide = input.upcomingTableSide === undefined
    ? DEFAULT_DISPLAY_SETTINGS.upcomingTableSide
    : String(input.upcomingTableSide);
  if (!["left", "right"].includes(upcomingTableSide)) {
    throw new PublicError("upcomingTableSide must be 'left' or 'right'.");
  }
  const upcomingTableScale = input.upcomingTableScale === undefined ? DEFAULT_DISPLAY_SETTINGS.upcomingTableScale : Number(input.upcomingTableScale);
  if (!Number.isFinite(upcomingTableScale) || upcomingTableScale < 0.5 || upcomingTableScale > 2) {
    throw new PublicError("upcomingTableScale must be a number between 0.5 and 2.");
  }
  const upcomingTableWidthPct = input.upcomingTableWidthPct === undefined ? DEFAULT_DISPLAY_SETTINGS.upcomingTableWidthPct : Number(input.upcomingTableWidthPct);
  if (!Number.isFinite(upcomingTableWidthPct) || upcomingTableWidthPct < 15 || upcomingTableWidthPct > 60) {
    throw new PublicError("upcomingTableWidthPct must be a number between 15 and 60.");
  }
  // Colours tab: overrides for the wall's colour tokens. Only #rrggbb hex
  // values survive; null/"" clears an override (Reset). The KEY list lives
  // client-side (theme/wallColors.js) — the server just stores a hex map,
  // capped so a bad client can't grow the file unboundedly.
  let colors = input.colors === undefined ? {} : input.colors;
  if (colors === null || typeof colors !== "object" || Array.isArray(colors)) colors = {};
  const cleanColors = {};
  for (const [key, value] of Object.entries(colors)) {
    if (Object.keys(cleanColors).length >= 120) break;
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(key)) continue;
    if (value === null || value === "") continue; // cleared override
    const hex = String(value).trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(hex)) {
      throw new PublicError(`colors.${key} must be a #rrggbb hex value.`);
    }
    cleanColors[key] = hex;
  }
  // Font tab: the wall's text font, one id from the client-side registry (theme/wallFont.js), per account like
  // the colours. The server stores a slug; the display resolves an unknown one to the default (dotted Nunito).
  const font = input.font === undefined || input.font === null || input.font === "" ? DEFAULT_DISPLAY_SETTINGS.font : String(input.font).trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(font)) throw new PublicError("font must be a short font id (letters, digits, dashes).");
  // Bug report 7 item 4b: the zero on the fonts the wall builds (Nunito, Roboto, Public Sans).
  const zeroStyle = input.zeroStyle === undefined || input.zeroStyle === null || input.zeroStyle === "" ? DEFAULT_DISPLAY_SETTINGS.zeroStyle : String(input.zeroStyle);
  if (!["dotted", "slashed", "plain"].includes(zeroStyle)) throw new PublicError("zeroStyle must be dotted, slashed or plain.");
  // Bug report 7 item 5: chip visibility. A missing key keeps the chip (default on); only an explicit false hides it.
  const chips = Object.fromEntries(["chipImp", "chipCaa", "chipNtm", "chipWx"].map((k) => [k, input[k] === undefined ? DEFAULT_DISPLAY_SETTINGS[k] : input[k] !== false]));
  // Bug report 7 item 3: horizontal knobs, each clamped-or-refused against HORIZONTAL_RANGES.
  const horizontal = {};
  for (const [k, [lo, hi]] of Object.entries(HORIZONTAL_RANGES)) {
    const v = input[k] === undefined ? DEFAULT_DISPLAY_SETTINGS[k] : Number(input[k]);
    if (!Number.isFinite(v) || v < lo || v > hi) throw new PublicError(`${k} must be a number between ${lo} and ${hi}.`);
    horizontal[k] = k === "minPillMinutes" ? Math.round(v) : Math.round(v * 100) / 100;
  }
  const autoFitHorizontal = input.autoFitHorizontal === true;
  const floors = {};
  for (const [k, [lo, hi]] of Object.entries(FLOOR_RANGES)) {
    const v = input[k] === undefined || input[k] === null ? DEFAULT_DISPLAY_SETTINGS[k] : Number(input[k]);
    if (!Number.isFinite(v) || v < lo || v > hi) throw new PublicError(`${k} must be a number of pixels between ${lo} and ${hi}.`);
    floors[k] = Math.round(v * 2) / 2;
  }
  // The wall check that set them: viewing distance (metres) and when. Both null = provisional.
  const floorsDistanceM = input.floorsDistanceM === undefined || input.floorsDistanceM === null || input.floorsDistanceM === "" ? null : Number(input.floorsDistanceM);
  if (floorsDistanceM !== null && (!Number.isFinite(floorsDistanceM) || floorsDistanceM < 0.5 || floorsDistanceM > 40)) throw new PublicError("floorsDistanceM must be a distance in metres between 0.5 and 40.");
  const floorsCheckedAt = input.floorsCheckedAt === undefined || input.floorsCheckedAt === null || input.floorsCheckedAt === "" ? null : String(input.floorsCheckedAt);
  if (floorsCheckedAt !== null && !Number.isFinite(Date.parse(floorsCheckedAt))) throw new PublicError("floorsCheckedAt must be a date.");
  // Item 9: time-window visibility thresholds (hours).
  const upcomingHorizonHours = input.upcomingHorizonHours === undefined
    ? DEFAULT_DISPLAY_SETTINGS.upcomingHorizonHours
    : Number(input.upcomingHorizonHours);
  if (!Number.isFinite(upcomingHorizonHours) || upcomingHorizonHours < 1 || upcomingHorizonHours > 72) {
    throw new PublicError("upcomingHorizonHours must be a number between 1 and 72.");
  }
  const postLandingHours = input.postLandingHours === undefined
    ? DEFAULT_DISPLAY_SETTINGS.postLandingHours
    : Number(input.postLandingHours);
  if (!Number.isFinite(postLandingHours) || postLandingHours < 0 || postLandingHours > 24) {
    throw new PublicError("postLandingHours must be a number between 0 and 24.");
  }
  return {
    // Item 2 (wall sizing): wall computes vertical knobs itself to fit all
    // aircraft rows; the sliders become the ceiling values.
    autoFitRows: input.autoFitRows === true,
    scale: Math.round(scale * 100) / 100,
    timeZoom: Math.round(timeZoom * 100) / 100,
    rowZoom: Math.round(rowZoom * 100) / 100,
    pillHeight: Math.round(pillHeight * 100) / 100,
    markerScale: Math.round(markerScale * 100) / 100,
    labelScale: Math.round(labelScale * 100) / 100,
    overlayScale: Math.round(overlayScale * 100) / 100,
    sidebarScale: Math.round(sidebarScale * 100) / 100,
    headerScale: Math.round(headerScale * 100) / 100,
    acColScale: Math.round(acColScale * 100) / 100,
    mvtThresholdMin: Math.round(mvtThresholdMin),
    mvtFlashSeconds: Math.round(mvtFlashSeconds * 10) / 10,
    upcomingTableEnabled,
    upcomingTableSide,
    upcomingTableScale: Math.round(upcomingTableScale * 100) / 100,
    upcomingTableWidthPct: Math.round(upcomingTableWidthPct),
    colors: cleanColors,
    font,
    zeroStyle,
    ...chips,
    ...horizontal,
    autoFitHorizontal,
    ...floors,
    floorsDistanceM: floorsDistanceM === null ? null : Math.round(floorsDistanceM * 10) / 10,
    floorsCheckedAt: floorsCheckedAt === null ? null : new Date(floorsCheckedAt).toISOString(),
    upcomingHorizonHours: Math.round(upcomingHorizonHours * 10) / 10,
    postLandingHours: Math.round(postLandingHours * 10) / 10,
  };
}

// Current wall overlay — appliance-style shared state (one overlay for all
// connected displays; deliberately in-memory, resets on restart).
let overlayState = { open: false };

function isValidTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: String(timeZone) });
    return true;
  } catch {
    return false;
  }
}

function sanitizeClocks(input) {
  if (!Array.isArray(input)) {
    throw new PublicError("Add at least one clock.");
  }
  if (input.length === 0 || input.length > 12) {
    throw new PublicError("Configure between 1 and 12 clocks.");
  }
  let localTaken = false; // exactly one local clock at most: the first one flagged
  return input.map((row) => {
    const label = String(row?.label || "").trim().slice(0, 40);
    const timeZone = String(row?.timeZone || "").trim();
    if (!label) throw new PublicError("Every clock needs a label.");
    if (!isValidTimeZone(timeZone)) {
      throw new PublicError(`Unknown time zone: ${timeZone || "(empty)"}. Pick a zone from the list.`);
    }
    const local = !localTaken && (row?.local === true || row?.home === true);
    if (local) localTaken = true;
    // `home` kept in the payload for any cached older bundle; `local` is the
    // meaningful flag (bug 6 item 4 — the station-local clock highlight).
    return { label, timeZone, local, home: local };
  });
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

const mockAuthPayload = {
  accessToken: "local-dev-access-token",
  accessTokenExpirationTime: "2099-12-31T23:59:59.000Z",
  refreshToken: "local-dev-refresh-token",
  refreshTokenExpirationTime: "2099-12-31T23:59:59.000Z",
  user: {
    userId: "local-user-id",
    email: "local@clearway.aero",
    firstname: "Local",
    lastname: "Operator",
    role: "ADMIN",
  },
};

// Read-only endpoints the wall DISPLAY needs to keep rendering (audit §8.1:
// the ops-room wall must never go dark). All serve the server's OWN cached
// data (Leon cache, JSON stores) — no auth decision, no role, no writes.
// Consulted while auth is MISCONFIGURED (Supabase env missing without the
// testing bypass), and as the scope of registered DEVICE tokens (bug 6
// item 7) — a device can reach exactly these, GET/HEAD only, nothing else.
const DISPLAY_READ_PATHS = new Set([
  "/api/stream",
  "/api/display/overlay",
  "/api/display/settings",
  "/api/display/clocks",
  "/api/aircraft/visibility",
  "/api/timeline/flights",
  "/api/timeline/aircraft",
  "/api/timeline/limitations",
  "/api/timeline/sync-status",
  "/api/flights/data",
  "/api/limitations",
  // The display's panels (bug 6 item 7 follow-up — a device-authed wall
  // 401'd on these, so the info side tab showed "sign in" while flights
  // rendered): flight info tab/overlay, Upcoming table, NOTAM day-check
  // strip, presence pills. All GET, all server-cached, no user input.
  "/api/flight-info",
  "/api/upcoming/flights",
  "/api/notam-check/today",
  "/api/presence",
]);

function isDisplayReadPath(pathname, method) {
  if (method !== "GET" && method !== "HEAD") return false;
  return DISPLAY_READ_PATHS.has(pathname);
}

function safeJoin(root, requestPath) {
  const sanitized = requestPath.replace(/^\/+/, "");
  const resolved = path.resolve(root, sanitized);
  // The separator matters: "/app/guide-old" starts with "/app/guide" (portal foundations 1.5).
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return null;
  }
  return resolved;
}

async function readMaybe(filePath) {
  try {
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
}

// A client's request registers a sender here (the gate in the request handler): every JSON the handlers send for
// that response is cut down to the client's scope first (Stage 5). Staff requests have no entry and go straight through.
const scopedSenders = new WeakMap();
const clientAirportReads = new Map();   // a client's airport reads of the last ten minutes, by account (the limits in the client block)
function sendJson(res, payload, status = 200) {
  const scoped = scopedSenders.get(res);
  if (scoped) { scopedSenders.delete(res); return scoped(payload, status); }
  return rawSendJson(res, payload, status);
}
function rawSendJson(res, payload, status = 200) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

/**
 * A request that failed. The person gets `message` — what happened and what to do, in our words — unless the error
 * is a PublicError (our own wording on purpose, e.g. "Every clock needs a label."), which is passed through. The
 * detail (exception, Leon/Supabase/portal/Resend body, stack) goes to the log under `tag`, never to a screen.
 */
function sendFailure(res, status, message, tag, error) {
  if (isPublicError(error)) {
    console.warn(`[${tag}] refused: ${error.message}`);
    sendJson(res, { ok: false, error: error.message }, status); // public-error-ok: a PublicError is our own wording
    return;
  }
  logFailure(tag, message, error);
  sendJson(res, { ok: false, error: message }, status);
}

/** Last alert-scan result with its reason as a screen may show it. */
function shownScan(scan) {
  if (!scan || typeof scan !== "object" || !scan.error) return scan;
  return { ...scan, error: shownReason(scan.error, REASONS.scanFailed()) };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

// ── A render error in the wall app's own pages (2026-11-13) ──
// When an error boundary in the wall app catches a render error it shows the person a small "This part failed"
// message and posts what broke here (opsboard-react/src/services/uiError.js), so it can be found in this log. The
// report is text a browser sent: it is cut to size, cleaned of control characters, written as ONE log line plus the
// top of the stack, and never stored, sent on, or answered with anything (204, no body). Who sent it is logged as a
// kind only — staff, client or device — never a name or an address.
const UI_ERROR_MAX_BYTES = 8 * 1024;
const UI_ERROR_LIMIT = 30;                 // reports per sender…
const UI_ERROR_WINDOW_MS = 10 * 60 * 1000; // …in ten minutes; the rest are dropped without a word
const uiErrorCounts = new Map();           // sender (account or screen id, else the address) → { since, count }

/** The request body as text if it is at most `max` bytes, else null. Never holds more than `max` in memory. */
async function readSmallBody(req, max) {
  if (Number(req.headers["content-length"] || 0) > max) { req.resume(); return null; }
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) { req.resume(); return null; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

/** May this sender log one more report now? Counts it when it may. */
function uiErrorAllowed(sender, now = Date.now()) {
  if (uiErrorCounts.size > 2000) for (const [k, v] of uiErrorCounts) if (now - v.since >= UI_ERROR_WINDOW_MS) uiErrorCounts.delete(k);
  if (uiErrorCounts.size > 2000) return false;   // a flood of senders: log nothing more until the window clears
  const row = uiErrorCounts.get(sender);
  if (!row || now - row.since >= UI_ERROR_WINDOW_MS) { uiErrorCounts.set(sender, { since: now, count: 1 }); return true; }
  if (row.count >= UI_ERROR_LIMIT) return false;
  row.count += 1;
  return true;
}

/** One field of a report: a single line of plain text, cut to `max`. */
const uiErrorField = (value, max) => String(typeof value === "string" ? value : "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max);
/** A stack: the same, but its lines kept (at most `lines`), each one indented so none can pass for a log line of its own. */
const uiErrorLines = (value, max, lines) => String(typeof value === "string" ? value : "").slice(0, max).split(/\r?\n/).map((l) => uiErrorField(l, 300)).filter(Boolean).slice(0, lines).map((l) => `    ${l}`).join("\n");

/** Writes the log line for one report. `who` is "staff", "client" or "device". */
function logUiError(raw, who) {
  let body = null;
  try { body = JSON.parse(raw); } catch { return; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const where = uiErrorField(body.where, 80), name = uiErrorField(body.name, 60), message = uiErrorField(body.message, 300);
  // the page's path, never a query value (a link can carry a token)
  const pagePath = uiErrorField(body.path, 200).replace(/=[^&#]*/g, "");
  if (!where && !name && !message) return;
  const stack = uiErrorLines(body.stack, 1600, 10), component = uiErrorLines(body.component, 800, 6);
  console.error(`[ui-error] where=${JSON.stringify(where)} path=${JSON.stringify(pagePath)} name=${JSON.stringify(name)} message=${JSON.stringify(message)} who=${who}${stack ? `\n${stack}` : ""}${component ? `\n  in:\n${component}` : ""}`);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/") {
      res.writeHead(302, { location: "/timeline" });
      res.end();
      return;
    }

    // ── Health probe (platform audit §6.4) ──────────────────────────────
    // Deliberately BEFORE the /api/* auth gate: internal uptime checkers
    // have no Supabase session. A distinctive body is required because the
    // unknown-/api/* fallback below answers ANY path with an empty {} 200 —
    // checkers must validate service === "digital-wall", not just HTTP 200.
    // The `leon` summary lets a checker without a session still judge the
    // Leon feed (the full /api/timeline/sync-status stays session-gated).
    if (pathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")) {
      const leonStatus = timelineService.getStatus();
      sendJson(res, {
        ok: true,
        service: "digital-wall",
        time: new Date().toISOString(),
        leon: {
          configured: Boolean(leonStatus.configured),
          healthy: leonStatus.healthy === true,   // not good by default (2026-11-03)
          verdict: leonStatus.verdict ?? "unknown",
          operatorsOk: leonStatus.operatorsOk ?? null,
          operatorsTotal: leonStatus.operatorsTotal ?? null,
          lastSuccessAt: leonStatus.lastSuccessAt ?? null,
          lastSyncTimestamp: leonStatus.lastSyncTimestamp ?? null,
          lastRunAt: leonStatus.lastRunAt ?? null,
          lastError: leonStatus.lastError ?? null,
        },
      });
      return;
    }

    // ── Voice readout relay (item 6; docs/agent-wall-voice-readout.md) ──
    // Server-to-server only: the agent service POSTs already-sanitised voice
    // activity with the dedicated AGENT_WALL_EVENTS_SECRET. Not under /api/,
    // so no user session is involved; the public gateway also refuses
    // /digital-wall/internal/* (deploy/digital-wall/nginx-gateway.conf).
    // Unset secret = the route does not exist.
    if (pathname === "/internal/voice-activity") {
      if (!voiceEventsSecretConfigured()) {
        sendJson(res, { ok: false, error: "Not found." }, 404);
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, { ok: false, error: "Method not allowed." }, 405);
        return;
      }
      if (!voiceEventsSecretMatches(req.headers["x-agent-events-secret"])) {
        sendJson(res, { ok: false, error: "Unauthorized." }, 401);
        return;
      }
      if (Number(req.headers["content-length"] || 0) > 16 * 1024) {
        sendJson(res, { ok: false, error: "Too large." }, 413);
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, { ok: false, error: "Invalid JSON." }, 400);
        return;
      }
      const readout = normaliseVoiceReadout(body);
      if (!readout) {
        sendJson(res, { ok: false, error: "Not a voice readout." }, 400);
        return;
      }
      voiceReadouts.upsert(readout);
      sendJson(res, { ok: true });
      return;
    }

    // ── Retired legacy admin pages (audit §1.8) ─────────────────────────
    // /backend-test, /operators(.html) and /aircrafts(.html) used to render
    // with no access control above the login gate. Retired: explicit 404 so
    // the requests cannot fall through to the SPA fallback below (which
    // answers unknown paths with timeline.html and a 200).
    if (
      pathname === "/backend-test" ||
      pathname === "/backend-test.html" ||
      pathname === "/operators" ||
      pathname === "/operators.html" ||
      pathname === "/aircrafts" ||
      pathname === "/aircrafts.html"
    ) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found.");
      return;
    }

    // ── Leon webhook receiver (Phase 2) ─────────────────────────────────
    // Public (Leon calls it), NOT Supabase-gated — authenticated by the
    // RS512 JWT Leon signs, verified against the tenant's published key.
    // Fail-closed; events are triggers only (re-pull through the normal
    // pipeline), the payload never writes state directly.
    {
      const webhookMatch = pathname.match(/^\/leon\/webhook\/([a-z0-9-]+)$/i);
      if (webhookMatch && req.method === "POST") {
        const oprId = webhookMatch[1];
        const verification = await leonWebhooks.verifyRequest(oprId, req.headers.authorization);
        if (!verification.ok) {
          console.warn(`[leon-webhooks] rejected call for ${oprId}: ${verification.error}`);
          sendJson(res, { ok: false, error: "verification failed" }, 401);
          return;
        }
        let payload = {};
        try {
          payload = await readJsonBody(req);
        } catch {
          payload = {};
        }
        // ACK fast, process async — Leon shouldn't wait on our re-pull.
        sendJson(res, { ok: true });
        leonWebhooks.handleEvent(oprId, payload).catch((error) => {
          console.error(`[leon-webhooks] async handling failed for ${oprId}:`, error?.message || error);
        });
        return;
      }
    }

    // ── Instruction guide (Item: guide page) ────────────────────────────
    // The finished Claude-Design guide served VERBATIM as static files from
    // digital-wall/guide/ (html + support.js runtime + assets + screenshots).
    // Auth-gated like the console: no session -> portal sign-in and back.
    if (pathname === "/guide") {
      res.writeHead(302, { location: "/digital-wall/guide/" });
      res.end();
      return;
    }
    if (pathname === "/guide/" || pathname.startsWith("/guide/")) {
      const guideUser = await authenticateRequest(req);
      if (!guideUser) {
        res.writeHead(302, {
          location: `/login?next=${encodeURIComponent("/digital-wall/guide/")}`,
        });
        res.end();
        return;
      }
      // Staff only, by name (2026-11-02): the guide ran before the client gate, so an approved client — or a role nobody
      // planned for — could read the staff guide and its screenshots. Devices have their own pages.
      const guideRole = guideUser.device ? null : await resolveRoleKey(guideUser);
      if (!["user", "admin", "developer"].includes(String(guideRole))) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found.");
        return;
      }
      const rel = pathname === "/guide/" ? "index.html" : pathname.slice("/guide/".length);
      const guideRoot = path.resolve(cwd, "guide");
      const filePath = safeJoin(guideRoot, rel);
      const fileBuffer = filePath ? await readMaybe(filePath) : null;
      if (!fileBuffer) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Guide file not found.");
        return;
      }
      const guideTypes = { ...contentTypes, ".svg": "image/svg+xml", ".png": "image/png", ".md": "text/markdown; charset=utf-8" };
      res.writeHead(200, {
        "content-type": guideTypes[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "public, max-age=300",
      });
      res.end(fileBuffer);
      return;
    }

    // ── Device registration (bug report 6 item 7) ───────────────────────
    // These two endpoints are PUBLIC by design: an unregistered wall has no
    // session and no token yet — announcing yourself and polling your own
    // approval state is all they allow. Approval itself happens on the
    // console (authenticated, below), and the payloads here leak nothing
    // beyond the pairing code the display is already showing on screen.
    if (pathname === "/api/device/announce" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const out = await announceDevice(body.deviceId, { userAgent: req.headers["user-agent"] });
        if (out.status === "pending") {
          sseHub.broadcast({ type: "devices.changed", action: "announce" });
        }
        sendJson(res, { ok: true, ...out });
      } catch (error) {
        sendFailure(res, 400, "Couldn't register this screen. Try again in a few minutes. If it keeps failing, report it from Help & support.", "devices", error);
      }
      return;
    }
    if (pathname === "/api/device/state" && req.method === "GET") {
      sendJson(res, { ok: true, ...(await deviceState(String(url.searchParams.get("deviceId") || ""))) });
      return;
    }

    // ── Authentication gate ─────────────────────────────────────────────
    // Every /api/* endpoint requires a Supabase session (verified from the
    // portal's cookies through the shared gateway). When auth is disabled
    // for local dev (DISABLE_AUTH_FOR_TESTING), authenticateRequest()
    // returns the mock ADMIN user.
    //
    // Auth fails CLOSED (audit §8.3): a missing Supabase env denies instead
    // of granting mock admin. One deliberate carve-out keeps the ops-room
    // DISPLAY alive during such a misconfiguration: the read-only display
    // endpoints in DISPLAY_READ_PATHS (server-cached data, no role/write
    // decisions) are still served, with requestUser = null.
    //
    // Registered DEVICES (item 7) authenticate with x-device-token (or
    // ?device_token= — EventSource cannot set headers). A device identity is
    // minted ONLY for GET/HEAD paths in DISPLAY_READ_PATHS: everything else
    // sees requestUser = null and falls through to the 401. Devices carry no
    // user permissions — settings resolution pins them to the main wall
    // profile, and requestUser.device gates them out of console endpoints.
    let requestUser = null;
    let clientScope = null;   // the client's scope when the request is a client's (set in the client block below; read by the flights route)
    // The one thing a registered screen may POST: its own render-error report (answered below with 204, one log line).
    const uiErrorReport = pathname === "/api/ui-error" && req.method === "POST";
    if (pathname.startsWith("/api/")) {
      requestUser = await authenticateRequest(req);
      if (!requestUser && (isDisplayReadPath(pathname, req.method) || uiErrorReport)) {
        const deviceToken =
          req.headers["x-device-token"] || url.searchParams.get("device_token") || null;
        const device = deviceToken ? await validateDeviceToken(deviceToken) : null;
        if (device) {
          requestUser = {
            userId: `device:${device.deviceId}`,
            email: MAIN_WALL_ACCOUNT,
            name: device.name || "Wall display",
            initials: "TV",
            role: "user",
            device: true,
            deviceId: device.deviceId,
          };
        }
      }
      if (!requestUser && !(authMisconfigured() && isDisplayReadPath(pathname, req.method))) {
        sendJson(
          res,
          { ok: false, error: "Unauthorized. Sign in through the Clearway portal first." },
          401
        );
        return;
      }
      // ── Who may write (docs/permissions.md) ──
      // Every write must be in lib/permissions/catalogue.mjs and the person's role must hold its action (Admin →
      // Permissions in the portal). An endpoint nobody listed is refused. Enforced here, before any handler, so a
      // hidden console button is never the only guard.
      if (requestUser) requestUser = { ...requestUser, permRole: await resolveRoleKey(requestUser) };
      // An unknown role gets nothing (2026-11-02): not the plain reads every signed-in person gets, not the User role.
      // permRole is null only for a person whose role marker nobody planned for (devices are handled by their own gate).
      if (requestUser && !requestUser.device && !requestUser.permRole) { sendJson(res, { ok: false, error: "Not found" }, 404); return; }
      // a production check account (scripts/check-accounts.mjs) reads, never writes — refused before any permission
      if (requestUser?.appMetadata?.check_account === true && !["GET", "HEAD", "OPTIONS"].includes(req.method)) { sendJson(res, { ok: false, error: "A check account is read-only. Nothing was changed." }, 403); return; }
      // ── Client access (Stage 5, 2026-10-25): a client's world is their scope and their switches, decided HERE for
      // every request. Anything else — another operator's flight by id, a write, a console or display endpoint — is
      // 404: it does not exist for them. Reads that list flights are cut down to their flights before they are sent
      // (digital-wall/lib/client-scope.mjs); the handlers below run unchanged. ──
      if (requestUser && !requestUser.device && requestUser.permRole === "client") {
        clientScope = await scopeFor(requestUser);
        if (clientScope.nobody) { sendJson(res, { ok: false, error: "Unauthorized. Sign in through the Clearway portal first." }, 401); return; }
        // A client's view settings (2026-11-11): the look of THEIR timeline — the same knobs the ops wall's display
        // settings hold (CLIENT_VIEW_KEYS: sizing, spacing, chips, colours, font), on their own account's profile in
        // the same file, read and written here only. Never the big screen, never another profile, never the window.
        if (pathname === "/api/phone/prefs" && req.method === "GET") { await phonePrefsRead(res, requestUser); return; }
        if (pathname === "/api/phone/prefs" && req.method === "PUT") { await phonePrefsWrite(req, res, requestUser); return; }
        if (pathname === "/api/client/view") {
          const own = String(requestUser?.email || "").toLowerCase();
          if (!own) { sendJson(res, NOT_ON_ACCOUNT, 404); return; }
          const shape = await readDisplayProfiles();
          const pick = (settings) => Object.fromEntries(CLIENT_VIEW_KEYS.map((k) => [k, settings[k]]));
          if (req.method === "GET") { const r = resolveDisplaySettings(shape, own); sendJson(res, { ok: true, settings: pick(r.settings), source: r.source, account: own, defaults: pick({ ...DEFAULT_DISPLAY_SETTINGS, ...shape.default }) }); return; }
          if (req.method === "PUT") {
            const body = await readJsonBody(req);
            const patch = body.settings ?? body;
            const base = { ...DEFAULT_DISPLAY_SETTINGS, ...shape.default, ...(shape.accounts[own] ?? {}) };
            let settings;
            try {
              const allowed = Object.fromEntries(Object.entries(patch ?? {}).filter(([k]) => CLIENT_VIEW_KEYS.includes(k)));
              settings = sanitizeDisplaySettings({ ...base, ...allowed, colors: { ...(base.colors ?? {}), ...(allowed.colors ?? {}) } });
            } catch (error) { sendFailure(res, 400, "Couldn't save the view settings. Try again in a few minutes. If it keeps failing, write to the ops team.", "display", error); return; }
            for (const k of GLOBAL_SETTING_KEYS) delete settings[k];
            shape.accounts[own] = settings;
            await displaySettingsStore.write({ ...shape, updatedAt: new Date().toISOString() });
            sseHub.broadcast({ type: "config.changed", section: "settings", account: own });
            sendJson(res, { ok: true, settings: pick(resolveDisplaySettings(shape, own).settings), account: own });
            return;
          }
          if (req.method === "DELETE") {
            delete shape.accounts[own];
            await displaySettingsStore.write({ ...shape, updatedAt: new Date().toISOString() });
            sseHub.broadcast({ type: "config.changed", section: "settings", account: own });
            sendJson(res, { ok: true, settings: pick(resolveDisplaySettings(shape, own).settings), account: own, source: "default" });
            return;
          }
          sendJson(res, NOT_ON_ACCOUNT, 404); return;
        }
        // The other write on a client's list (CLIENT_WRITES): the render-error report of their own page. It reads
        // nothing and changes nothing (one log line, 204), so it passes here and is answered after the write gate.
        const clientsOwnReport = uiErrorReport && Boolean(CLIENT_WRITES[pathname]?.includes(req.method));
        if (!clientsOwnReport && clientReadRefusal(clientScope, req.method, pathname)) { sendJson(res, NOT_ON_ACCOUNT, 404); return; }
        if (pathname === "/api/flight-info") {
          const found = timelineService.getFlightByNid(url.searchParams.get("flightNid"), url.searchParams.get("oprId") || "");
          const pieces = flightInfoForClient(found, clientScope);
          if (!pieces) { sendJson(res, NOT_ON_ACCOUNT, 404); return; }
          requestUser = { ...requestUser, clientPieces: pieces };
        }
        // Airport search (2026-12-26, behind the client's switch, checked above). A client's read never starts a scrape
        // or a download: the AD 2 PDF only when we hold a copy, "Fetch again" at most once per airport in ten minutes,
        // and no more than 60 airports in ten minutes per account (each new airport is a weather read we pay for).
        if (pathname === "/api/aip-pdf") {
          const a = await resolveAipPdf(url.searchParams.get("icao") || "").catch(() => null);
          if (!a?.available || !a?.cached) { sendJson(res, NOT_ON_ACCOUNT, 404); return; }
        }
        if (pathname === "/api/airport-info") {
          const who = String(requestUser?.email || "").toLowerCase(); const icao = String(url.searchParams.get("icao") || "").toUpperCase(); const now = Date.now();
          const seen = (clientAirportReads.get(who) ?? []).filter((x) => now - x.at < 600_000);
          if (!seen.some((x) => x.icao === icao) && new Set(seen.map((x) => x.icao)).size >= 60) { sendJson(res, { ok: false, error: "That is a lot of airports in a short time. Try again in a few minutes." }, 429); return; }
          if (url.searchParams.get("fresh") === "1") { if (seen.some((x) => x.icao === icao && x.fresh)) url.searchParams.delete("fresh"); }
          seen.push({ icao, at: now, fresh: url.searchParams.get("fresh") === "1" }); clientAirportReads.set(who, seen.slice(-400));
        }
        if (pathname === "/api/stream") requestUser = { ...requestUser, streamFilter: clientStreamFilter(clientScope, timelineService, requestUser?.email) };
        if (pathname === "/api/flight-services") {
          // one of THEIR flights only, and only the filtered list (scopePayload): outside scope the flight does not exist
          const found = timelineService.getFlightByNid(url.searchParams.get("flightNid"), url.searchParams.get("oprId") || "");
          if (!found || !flightInfoForClient(found, clientScope)) { sendJson(res, NOT_ON_ACCOUNT, 404); return; }
        }
        if (pathname === "/api/flight-passengers") {
          // one of THEIR flights only: outside scope the flight does not exist (404), as /api/flight-info answers
          const found = timelineService.getFlightByNid(url.searchParams.get("flightNid"), url.searchParams.get("oprId") || "");
          if (!found || !flightInfoForClient(found, clientScope)) { sendJson(res, NOT_ON_ACCOUNT, 404); return; }
        }
        scopedSenders.set(res, (payload, status = 200) => {
          if (status !== 200) return rawSendJson(res, payload, status);
          let out = scopePayload({ pathname, payload, scope: clientScope, timelineService });
          // never silently empty (2026-11-12): a client WITH a grant whose feed comes out empty is logged with counts,
          // so an ops hide, a missing operator or an empty window is found in the log, not by the client
          if (pathname === "/api/timeline/flights" && Array.isArray(out?.aircraft) && out.aircraft.length === 0) {
            const g = clientScope.scope ?? {}; const granted = (g.operators?.size ?? 0) + (g.registrations?.size ?? 0) + (g.trips?.size ?? 0);
            if (granted > 0) console.warn(`[client-scope] empty feed for a client with ${granted} grant(s): the uncut feed had ${(payload?.aircraft ?? []).length} aircraft groups over ${[...new Set((payload?.aircraft ?? []).map((a) => a.oprId))].length} operators`);
          }
          if (pathname === "/api/flight-info" && out && typeof out === "object") {
            const p = requestUser.clientPieces;
            const drop = (keys) => { for (const k of keys) delete out[k]; };
            out = { ...out };
            if (!p.notams) drop(["notams", "depNotams", "arrNotams"]);
            if (!p.weather) drop(["weather", "depWeather", "arrWeather"]);
            // with the Weather switch: each airport's weather as a client's, a list of fields (the METAR and the TAF as
            // published among them, 2026-12-14); without it, nothing of the weather at all (dropped above)
            else if (out.weather && typeof out.weather === "object") out.weather = { dep: clientWeather(out.weather.dep), arr: clientWeather(out.weather.arr) };
            if (!p.aip) drop(["aip", "depAip", "arrAip"]);
            else if (out.aip && typeof out.aip === "object") out.aip = { dep: clientAip(out.aip.dep), arr: clientAip(out.aip.arr) };
            if (!p.radar) drop(["radar", "position", "track"]);
            drop(["checks", "limitations", "important"]);
            // the flight itself as a client's (2026-11-09): a list of fields, no notes (2026-11-15), no ops marks; and of
            // the aircraft, what names it
            if (out.flight) out.flight = clientFlight(out.flight, clientScope);
            if (out.aircraft && typeof out.aircraft === "object") out.aircraft = clientRow(out.aircraft);
            delete out.portalConfigured;
          }
          return rawSendJson(res, out, status);
        });
      }
      if (isWriteMethod(req.method)) {
        const entry = endpointFor("wall", req.method, pathname);
        if (!entry) {
          sendJson(res, { ok: false, error: "This endpoint is not in the permissions list, so it is refused.", permission: null }, 403);
          return;
        }
        if (!entry.public && !(await can(requestUser?.permRole, entry.action))) {
          sendJson(res, { ok: false, error: REFUSED, permission: entry.action }, 403);
          return;
        }
      } else {
        // A read with an entry (one that changes something) is held to its action too.
        const entry = endpointFor("wall", req.method, pathname);
        if (entry && !entry.public && !entry.read) {
          const actions = entry.any ?? [entry.action];
          let allowed = false;
          for (const a of actions) if (await can(requestUser?.permRole, a)) { allowed = true; break; }
          if (!allowed) { sendJson(res, { ok: false, error: REFUSED, permission: entry.action ?? entry.any }, 403); return; }
        }
      }
    }

    // A render-error report from the wall app (see logUiError above). Past the gate, so the sender is a signed-in
    // person, a client or a registered screen; signed out it was answered 401 above. Always 204 and no body: not for a
    // report that is too big, not JSON, or over the sender's limit — those are dropped and the answer is the same.
    if (pathname === "/api/ui-error" && req.method === "POST") {
      const who = requestUser?.device ? "device" : requestUser?.permRole === "client" ? "client" : "staff";
      const sender = requestUser?.userId ? `id:${requestUser.userId}` : `at:${req.socket?.remoteAddress ?? ""}`;
      let raw = null;
      try { raw = await readSmallBody(req, UI_ERROR_MAX_BYTES); } catch { raw = null; }
      if (raw && uiErrorAllowed(sender)) logUiError(raw, who);
      res.writeHead(204);
      res.end();
      return;
    }

    // Who is acting — used for the added-by / confirmed-by / deleted-by audit
    // trail. Resolved once, here, because the reports handlers above the
    // Important ones also stamp it now; a `const` further down would be in its
    // temporal dead zone for them. Falls back to the mock user when auth is
    // disabled locally.
    const actorName = requestUser ? (requestUser.name || requestUser.email || null) : (MOCK_USER.name ?? null);

    if (pathname.startsWith("/api/auth/")) {
      if (authEnabled()) {
        sendJson(res, {
          ...mockAuthPayload,
          user: {
            userId: requestUser.userId,
            email: requestUser.email,
            firstname: requestUser.name.split(" ")[0] ?? "",
            lastname: requestUser.name.split(" ").slice(1).join(" "),
            role: requestUser.role,
            permRole: requestUser.permRole ?? null,
            can: await grantsFor(requestUser.permRole, "wall"),
          },
        });
        return;
      }
      sendJson(res, mockAuthPayload);
      return;
    }

    if (pathname === "/api/stream" && req.method === "GET") {
      const surface = url.searchParams.get("surface") === "console" ? "console" : "display";
      sseHub.addClient({
        req,
        res,
        user: requestUser?.device ? null : requestUser,
        surface,
        deviceId: requestUser?.device ? requestUser.deviceId : null,
        filter: requestUser?.streamFilter ?? null, // a client's stream carries only their flights (Stage 5)
      });
      return;
    }

    // ── Device management (console Settings → Devices) ──────────────────
    // Requires a real signed-in user; a device token never reaches here
    // (devices only mint an identity for DISPLAY_READ_PATHS). Follows the
    // console's convention — any authenticated portal user manages devices;
    // the audit trail records exactly who approved or revoked what.
    if (pathname === "/api/device/list" && req.method === "GET") {
      if (!requestUser || requestUser.device) {
        sendJson(res, { ok: false, error: "Sign-in required." }, 403);
        return;
      }
      sendJson(res, { ok: true, ...(await listDevices()) });
      return;
    }
    if (pathname === "/api/device/approve" && req.method === "POST") {
      if (!requestUser || requestUser.device) {
        sendJson(res, { ok: false, error: "Sign-in required." }, 403);
        return;
      }
      const body = await readJsonBody(req);
      try {
        const device = await approveDevice(body.deviceId, body.name, requestUser.email);
        sseHub.broadcast({ type: "devices.changed", action: "approve", deviceId: device.deviceId });
        sendJson(res, { ok: true, device });
      } catch (error) {
        sendFailure(res, 400, "Couldn't approve the screen. Try again in a few minutes. If it keeps failing, report it from Help & support.", "devices", error);
      }
      return;
    }
    if (pathname === "/api/device/revoke" && req.method === "POST") {
      if (!requestUser || requestUser.device) {
        sendJson(res, { ok: false, error: "Sign-in required." }, 403);
        return;
      }
      const body = await readJsonBody(req);
      try {
        const device = await revokeDevice(body.deviceId, requestUser.email);
        // Kill the display's live streams first, then tell consoles.
        sseHub.closeDevice(device.deviceId);
        sseHub.broadcast({ type: "devices.changed", action: "revoke", deviceId: device.deviceId });
        sendJson(res, { ok: true, device });
      } catch (error) {
        sendFailure(res, 400, "Couldn't remove the screen. Try again in a few minutes. If it keeps failing, report it from Help & support.", "devices", error);
      }
      return;
    }

    if (pathname === "/api/presence" && req.method === "GET") {
      sendJson(res, { ok: true, users: sseHub.presenceUsers() });
      return;
    }

    // ── Shared-appliance overlay: one authoritative state, pushed to walls ──
    if (pathname === "/api/display/overlay" && req.method === "GET") {
      sendJson(res, { ok: true, overlay: overlayState });
      return;
    }

    if (pathname === "/api/display/overlay" && req.method === "POST") {
      const body = await readJsonBody(req);
      const action = String(body.action || "").toLowerCase();
      if (action === "open") {
        const found = timelineService.getFlightByNid(body.flightNid, body.oprId);
        if (!found) {
          sendJson(res, { ok: false, error: `Flight ${body.flightNid} not found in the cache.` }, 404);
          return;
        }
        overlayState = {
          open: true,
          flightNid: String(found.flight.flightNid),
          oprId: found.aircraft?.oprId ?? String(body.oprId || "") ?? null,
          by: requestUser ? { userId: requestUser.userId, name: requestUser.name } : null,
          openedAt: new Date().toISOString(),
        };
        sseHub.broadcast({ type: "display.command", command: "overlay.open", overlay: overlayState });
        sendJson(res, { ok: true, overlay: overlayState });
        return;
      }
      if (action === "close") {
        overlayState = { open: false };
        sseHub.broadcast({ type: "display.command", command: "overlay.close", overlay: overlayState });
        sendJson(res, { ok: true, overlay: overlayState });
        return;
      }
      sendJson(res, { ok: false, error: 'action must be "open" or "close".' }, 400);
      return;
    }

    // ── Console Reports (bug report item 13) ──
    if (pathname === "/api/reports" && req.method === "GET") {
      if (url.searchParams.get("deleted") === "true") {
        sendJson(res, { ok: true, reports: reportsStore.listDeleted() });
        return;
      }
      const reports = reportsStore.list({
        status: url.searchParams.get("status") || "",
        category: url.searchParams.get("category") || "",
        q: url.searchParams.get("q") || "",
      });
      sendJson(res, {
        ok: true,
        reports,
        categories: reportsStore.categories,
        presets: reportsStore.presets,
        mailerConfigured: mailerConfigured(),
      });
      return;
    }

    if (pathname === "/api/reports" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const report = await reportsStore.upsert(body, requestUser?.email ?? null);
        sseHub.broadcast({ type: "reports.changed", action: "upsert", id: report.id });
        sendJson(res, { ok: true, report });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the report. Try again in a few minutes. If it keeps failing, report it from Help & support.", "reports", error);
      }
      return;
    }

    if (pathname === "/api/reports/config" && req.method === "GET") {
      sendJson(res, {
        ok: true,
        categories: reportsStore.categories,
        presets: reportsStore.presets,
        mailerConfigured: mailerConfigured(),
      });
      return;
    }

    if (pathname === "/api/reports/config" && req.method === "PUT") {
      const body = await readJsonBody(req);
      try {
        const config = await reportsStore.saveConfig(body);
        sseHub.broadcast({ type: "reports.changed", action: "config" });
        sendJson(res, { ok: true, ...config });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the report settings. Try again in a few minutes. If it keeps failing, report it from Help & support.", "reports", error);
      }
      return;
    }

    // Send a report to specific recipients through the branded template.
    // Failures are LOUD: a non-ok mailer result becomes a 502 and the page
    // says the email was not sent (this system was bitten by silent email
    // failures before). The provider's answer goes to the log, not the page.
    if (/^\/api\/reports\/[^/]+\/send$/.test(pathname) && req.method === "POST") {
      const id = decodeURIComponent(pathname.split("/")[3]);
      const body = await readJsonBody(req);
      const to = (Array.isArray(body.to) ? body.to : [body.to])
        .map((v) => String(v || "").trim())
        .filter((v) => /.+@.+\..+/.test(v));
      if (to.length === 0) {
        sendJson(res, { ok: false, error: "At least one valid recipient email is required." }, 400);
        return;
      }
      const report = reportsStore.reports.find((r) => r.id === id);
      if (!report) {
        sendJson(res, { ok: false, error: "Report not found." }, 404);
        return;
      }
      const base = String(process.env.DIGITAL_WALL_PUBLIC_URL || "https://clearway.verxyl.com/digital-wall")
        .trim()
        .replace(/\/+$/, "");
      const subject = `[REPORT · ${report.category}] ${report.title}`;
      // the generic notice of the one master layout (shared/email/templates.mjs, 2026-11-10)
      const mail = buildEmail("19-notice", { portalUrl: base.replace(/\/digital-wall$/, ""), supportEmail: "", subject, preheader: `${report.category}: ${report.title}`, eyebrow: `Report · ${report.category}`, headline: report.title,
        body: report.body || "(no description)", details: [["Status", REPORT_STATUS_LABELS[report.status] ?? report.status], ["Raised by", report.createdBy || "console"], ["Raised", fmtZ(report.createdAt), { mono: true }]], buttonLabel: "Open the report", link: `${base}/console/reports?report=${encodeURIComponent(report.id)}`, reason: "a report was sent to you from the Digital Wall console" });
      const html = mail.html;
      const result = await sendEmail({ to, subject, html, text: mail.text, record: { kind: "wall-report", ref: id } });
      if (!result.ok) {
        console.error(`[reports] send FAILED for ${id} -> ${to.join(", ")}: ${result.error}`);
        sendJson(res, { ok: false, error: "Couldn't send the email. Try again in a few minutes. If it keeps failing, report it from Help & support.", code: "email_not_sent" }, 500); // a failed email is not a gateway, and Cloudflare swaps 502 bodies
        return;
      }
      const updated = await reportsStore.recordSend(id, { to, by: requestUser?.email ?? null, resendId: result.id });
      sseHub.broadcast({ type: "reports.changed", action: "sent", id });
      sendJson(res, { ok: true, report: updated, resendId: result.id });
      return;
    }

    if (/^\/api\/reports\/[^/]+$/.test(pathname) && req.method === "GET") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const report = reportsStore.list().find((r) => r.id === id) ?? null;
      if (!report) {
        sendJson(res, { ok: false, error: "Report not found." }, 404);
        return;
      }
      sendJson(res, { ok: true, report });
      return;
    }

    if (/^\/api\/reports\/[^/]+\/restore$/.test(pathname) && req.method === "POST") {
      const id = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      try {
        const report = await reportsStore.restore(id, { actor: actorName });
        sseHub.broadcast({ type: "reports.changed", action: "restore", id });
        sendJson(res, { ok: true, report });
      } catch (error) {
        sendFailure(res, 404, "Couldn't restore the report. Try again in a few minutes. If it keeps failing, report it from Help & support.", "reports", error);
      }
      return;
    }

    if (/^\/api\/reports\/[^/]+\/purge$/.test(pathname) && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      try {
        const report = await reportsStore.purge(id);
        sendJson(res, { ok: true, id, report });
      } catch (error) {
        sendFailure(res, 404, "Couldn't remove the report permanently. Try again in a few minutes. If it keeps failing, report it from Help & support.", "reports", error);
      }
      return;
    }

    if (pathname.startsWith("/api/reports/") && req.method === "PATCH") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const body = await readJsonBody(req);
      try {
        const report = await reportsStore.patch(id, body, requestUser?.email ?? null);
        sseHub.broadcast({ type: "reports.changed", action: "upsert", id });
        sendJson(res, { ok: true, report });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the report. Try again in a few minutes. If it keeps failing, report it from Help & support.", "reports", error);
      }
      return;
    }

    if (pathname.startsWith("/api/reports/") && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").pop());
      try {
        const report = await reportsStore.remove(id, { actor: actorName });
        sseHub.broadcast({ type: "reports.changed", action: "delete", id });
        sendJson(res, { ok: true, id, report });
      } catch (error) {
        sendFailure(res, 400, "Couldn't delete the report. Try again in a few minutes. If it keeps failing, report it from Help & support.", "reports", error);
      }
      return;
    }

    // ── Per-flight Checked acks (timeline info tab) ──
    if (pathname === "/api/flight-checks" && req.method === "POST") {
      const body = await readJsonBody(req);
      const oprId = String(body.oprId || "").trim();
      const flightNid = String(body.flightNid || "").trim();
      if (!oprId || !flightNid) {
        sendJson(res, { ok: false, error: "oprId and flightNid are required." }, 400);
        return;
      }
      const types = body.types === "all" ? [...CHECK_TYPES] : body.types;
      try {
        const checks = await flightChecksStore.setChecked(`${oprId}:${flightNid}`, types, {
          actor: requestUser?.email ?? null,
          checked: body.checked !== false,
        });
        // Everything reads the decorated payload, so one broadcast updates
        // the wall pill markers, console rows and the tab within ~1-2s.
        sseHub.broadcast({ type: "flight.changed", via: "flight-checks", oprId, flightNids: [flightNid] });
        sendJson(res, { ok: true, checks });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the check. Try again in a few minutes. If it keeps failing, report it from Help & support.", "flight-checks", error);
      }
      return;
    }

    // Read one flight's current-cycle acks (P4: the store was write-only over
    // HTTP; readers had to decode the timeline payload).
    if (pathname === "/api/flight-checks" && req.method === "GET") {
      const oprId = String(url.searchParams.get("oprId") || "").trim();
      const flightNid = String(url.searchParams.get("flightNid") || "").trim();
      if (!oprId || !flightNid) {
        sendJson(res, { ok: false, error: "oprId and flightNid are required." }, 400);
        return;
      }
      sendJson(res, { ok: true, oprId, flightNid, checks: flightChecksStore.statusFor(`${oprId}:${flightNid}`) });
      return;
    }

    // ── Flight info fan-out: timings + NOTAMs + weather + AIP availability ──
    // A flight's services from Leon, for the phone wall's Service status sheet (2026-10-27). Staff only: a client's
    // reads are an allow-list (lib/client-scope.mjs) and this is not on it.
    // ── Passenger names of one flight (2026-11-10): the client surface's list (names only; the agent's passenger
    // viewer keeps documents for staff). Staff reach it too. Read from Leon with the operator's token; the log
    // carries the flight and the count, never a name. ──
    if (pathname === "/api/flight-passengers" && req.method === "GET") {
      const found = timelineService.getFlightByNid(url.searchParams.get("flightNid"), url.searchParams.get("oprId") || "");
      if (!found) { sendJson(res, { ok: false, error: "That flight is not on the wall any more." }, 404); return; }
      const oprId = found.aircraft?.oprId || url.searchParams.get("oprId") || undefined;
      try {
        const out = await timelineService.getFlightPassengerNames(found.flight.flightNid ?? url.searchParams.get("flightNid"), oprId);
        console.log(`[passengers] names read: flight ${found.flight.flightNid} count=${out.passengers.length} by=${requestUser?.permRole || "?"}`);
        sendJson(res, { ok: true, count: out.count, passengers: out.passengers, readAt: new Date().toISOString() });
      } catch (error) {
        sendFailure(res, 502, "Couldn't read this flight's passengers from Leon. Try again in a minute.", "flight-passengers", error);
      }
      return;
    }

    // ── The phone's own settings that follow the account (2026-12-13); a client's are answered in the client block. ──
    if (pathname === "/api/phone/prefs" && req.method === "GET") { await phonePrefsRead(res, requestUser); return; }
    if (pathname === "/api/phone/prefs" && req.method === "PUT") { await phonePrefsWrite(req, res, requestUser); return; }

    // ── Airport info (the phone's rail, 2026-12-13): any airport, on the schedule or not. Staff only: neither path is
    // on a client's list (lib/client-scope.mjs CLIENT_READS), so a client is answered 404 before this. ──
    if (pathname === "/api/airport-lookup" && req.method === "GET") {
      const q = url.searchParams.get("q") || "";
      // ?codes=EVRA,LOWI: those airports by code, in that order (the page's recent list)
      const codes = url.searchParams.get("codes");
      if (codes !== null) { sendJson(res, { ok: true, airports: await airportsByCode(timelineService.airportDirectoryByIcao, codes.split(",")) }); return; }
      const airports = await searchAirports([...timelineService.airportDirectoryByIcao.values()], q, url.searchParams.get("limit") || 20);
      sendJson(res, { ok: true, q, airports });
      return;
    }
    if (pathname === "/api/airport-info" && req.method === "GET") {
      const icao = String(url.searchParams.get("icao") || "").trim().toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(icao)) { sendJson(res, { ok: false, error: "An airport is four letters or digits, like EVRA." }, 400); return; }
      // fresh=1 is the sheet's "Fetch again": the NOTAMs are scraped now and the weather asked again
      const fresh = url.searchParams.get("fresh") === "1";
      const row = timelineService.airportDirectoryByIcao.get(icao) ?? null;
      const [notams, aip, weather, iata] = await Promise.all([getNotams(icao, { fresh }), resolveAipPdf(icao), weatherService.lookup(icao, { fresh }).catch(() => null), iataOf(icao)]);
      sendJson(res, { ok: true, icao, iata, name: row?.name ?? "", country: row?.country ?? "", notams, weather, aip: { available: Boolean(aip?.available), cached: Boolean(aip?.cached) }, readAt: new Date().toISOString() });
      return;
    }

    // ── Airport coordinates (2026-11-10): lat/lon for the flight map, from data/airport-coords.json (shared-data). ──
    if (pathname === "/api/geo/coords" && req.method === "GET") {
      const asked = String(url.searchParams.get("icao") || "").toUpperCase().split(",").map((x) => x.trim()).filter((x) => /^[A-Z0-9]{4}$/.test(x)).slice(0, 12);
      const table = await airportCoords();
      const coords = {};
      for (const i of asked) if (table[i]) coords[i] = { lat: Number(table[i].lat), lon: Number(table[i].lon) };
      sendJson(res, { ok: true, coords, missing: asked.filter((i) => !coords[i]) });
      return;
    }

    // ── Every active operator's whole Leon fleet (2026-12-13): Admin › Clients' aircraft picker. Staff only: the path
    // is on no client's list (lib/client-scope.mjs CLIENT_READS). ──
    if (pathname === "/api/fleet" && req.method === "GET") {
      const operators = await operatorsStore.listOperators({ includeInactive: false });
      const names = new Map(operators.map((o) => [String(o.oprId), o.name ?? o.oprId]));
      const fleet = await timelineService.getFleet([...names.keys()]);
      sendJson(res, { ok: true, aircraft: fleet.map((a) => ({ ...a, operatorName: names.get(String(a.oprId)) ?? a.oprId })) });
      return;
    }

    if (pathname === "/api/flight-services" && req.method === "GET") {
      const found = timelineService.getFlightByNid(url.searchParams.get("flightNid"), url.searchParams.get("oprId") || "");
      if (!found) { sendJson(res, { ok: false, error: "That flight is not on the wall any more." }, 404); return; }
      const oprId = found.aircraft?.oprId || url.searchParams.get("oprId") || undefined;
      try {
        const nid = found.flight.flightNid ?? url.searchParams.get("flightNid");
        const [items, permits] = await Promise.all([timelineService.getFlightServices(nid, oprId), timelineService.getFlightPermits(nid, oprId)]);
        // `filtered` is the filtered list (not named "services": that key is on the never-list of a client's flight) (shared/service-status.mjs): the phone's Service status and the ONLY part a
        // client is ever sent (lib/client-scope.mjs cuts `items`, Leon's raw rows, from a client's answer)
        const filtered = { ...filterServiceItems(items, { permits }), route: { adep: found.flight.adep ?? null, ades: found.flight.ades ?? null } };
        sendJson(res, { ok: true, items, filtered, readAt: new Date().toISOString() });
      } catch (error) {
        sendFailure(res, 502, "Couldn't read this flight's services from Leon. Try again in a minute.", "flight-services", error);
      }
      return;
    }

    if (pathname === "/api/flight-info" && req.method === "GET") {
      const flightNid = url.searchParams.get("flightNid");
      const oprId = url.searchParams.get("oprId") || "";
      const found = timelineService.getFlightByNid(flightNid, oprId);
      if (!found) {
        sendJson(res, { ok: false, error: `Flight ${flightNid} not found.` }, 404);
        return;
      }
      const flight = timelineService.decorateFlightWithLimitations(found.flight, {
        oprId: found.aircraft?.oprId,
        registration: found.aircraft?.registration,
      });
      const depIcao = flight.adep?.icao ?? null;
      const arrIcao = flight.ades?.icao ?? null;
      const [depNotams, arrNotams, depAip, arrAip] = await Promise.all([
        depIcao ? getNotams(depIcao) : { ok: false, error: "No departure ICAO." },
        arrIcao ? getNotams(arrIcao) : { ok: false, error: "No arrival ICAO." },
        depIcao ? resolveAipPdf(depIcao) : { available: false },
        arrIcao ? resolveAipPdf(arrIcao) : { available: false },
      ]);
      // Decoded CheckWX summaries from the wall's weather state. Still NO
      // on-demand CheckWX fetches — the 00:01 UTC daily pull (today through
      // end of tomorrow) plus the 10:00 NOTAM-check refresh and manual
      // resync keep the cache warm; the tab serves whatever is cached, for
      // the same two-day span the pills use.
      const wxToday = timelineService.weatherEligible(found.flight);
      // an entry stored before the TAF was read (2026-12-13) is asked for again once, so the sheet has the TAF the same
      // day; after that the stored entry is served as before
      const wxOf = async (icao) => { const have = weatherService.summaryOf(icao); return have && !("tafText" in have) ? weatherService.lookup(icao).catch(() => have) : have; };
      const [depWx, arrWx] = await Promise.all([wxToday && depIcao ? wxOf(depIcao) : null, wxToday && arrIcao ? wxOf(arrIcao) : null]);
      sendJson(res, {
        ok: true,
        portalConfigured: portalConfigured(),
        flight,
        aircraft: found.aircraft,
        notams: { dep: depNotams, arr: arrNotams },
        weather: {
          dep: depWx,
          arr: arrWx,
        },
        aip: { dep: depAip, arr: arrAip },
      });
      return;
    }

    // ── AIP PDF proxy (resolves USA/EAD/scraper/ASECNA per ICAO) ──
    if (pathname === "/api/aip-pdf" && (req.method === "GET" || req.method === "HEAD")) {
      const icao = url.searchParams.get("icao") || "";
      const inline = url.searchParams.get("inline") !== "0";
      await streamAipPdf(icao, res, { inline });
      return;
    }

    // ── Console-initiated AIP/GEN send: emailed to the signed-in user ──
    if (pathname === "/api/aip/send" && req.method === "POST") {
      const body = await readJsonBody(req);
      const found = timelineService.getFlightByNid(body.flightNid, body.oprId);
      if (!found) {
        sendJson(res, { ok: false, error: `Flight ${body.flightNid} not found.` }, 404);
        return;
      }
      const airports = (Array.isArray(body.airports) ? body.airports : []).filter((a) => a === "dep" || a === "arr");
      const docs = (Array.isArray(body.docs) ? body.docs : []).filter((d) => d === "aip" || d === "gen");
      const requests = [];
      for (const role of airports) {
        const icao = String((role === "dep" ? found.flight.adep?.icao : found.flight.ades?.icao) || "").toUpperCase();
        if (!/^[A-Z0-9]{4}$/.test(icao)) continue;
        for (const doc of docs) requests.push({ icao, role, doc });
      }
      try {
        const jobId = aipSend.start({ flight: found.flight, requests, user: requestUser });
        sendJson(res, { ok: true, jobId, job: aipSend.publicJob(aipSend.getJob(jobId)) });
      } catch (error) {
        sendFailure(res, 400, "Couldn't start sending the documents. Try again in a few minutes. If it keeps failing, report it from Help & support.", "aip-send", error);
      }
      return;
    }

    if (pathname.startsWith("/api/aip/send/") && req.method === "GET") {
      const jobId = pathname.split("/").pop();
      const job = aipSend.getJob(jobId);
      if (!job) {
        sendJson(res, { ok: false, error: "Job not found." }, 404);
        return;
      }
      sendJson(res, { ok: true, job: aipSend.publicJob(job) });
      return;
    }

    // ── Alert scanner (NTM / WX findings + rules) ──
    if (pathname === "/api/alerts/rules" && req.method === "GET") {
      sendJson(res, { ok: true, rules: await alertsService.getRules() });
      return;
    }

    if (pathname === "/api/alerts/rules" && req.method === "PUT") {
      const body = await readJsonBody(req);
      try {
        const rules = await alertsService.setRules(body.rules ?? body);
        sendJson(res, { ok: true, rules });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the NOTAM rules. Try again in a few minutes. If it keeps failing, report it from Help & support.", "alerts", error);
      }
      return;
    }

    if (pathname === "/api/alerts/findings" && req.method === "GET") {
      const includeInactive = url.searchParams.get("includeInactive") === "true";
      sendJson(res, {
        ok: true,
        lastScan: shownScan(alertsService.lastScan),
        findings: alertsService.listFindings({ includeInactive }),
      });
      return;
    }

    // ── Daily NOTAM check (wall sign + per-airport acknowledgments) ──
    // One-shot admin purge of the cached flights (auth-gated like all
    // /api/* routes). Flights only — config stores are untouched.
    if (pathname === "/api/notam-check/digest-config" && req.method === "GET") {
      sendJson(res, { ok: true, config: getDigestConfig() });
      return;
    }

    if (pathname === "/api/notam-check/digest-config" && req.method === "PUT") {
      // Console-editable digest: recipients, daily check hour, reminder
      // cadence. Null/empty field = fall back to the env default.
      try {
        const body = await readJsonBody(req);
        await saveDigestConfig(body);
        // A changed hour/cadence must re-arm the pending reminder loop.
        notamCheck.armReminder();
        notamCheck.broadcast();
        sendJson(res, { ok: true, config: getDigestConfig() });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the NOTAM email settings. Try again in a few minutes. If it keeps failing, report it from Help & support.", "notam-check", error);
      }
      return;
    }

    if (pathname === "/api/admin/refresh-flight-weather" && req.method === "POST") {
      // Manual trigger of the daily 00:01 UTC flight-weather pull (testing /
      // catch-up). Same code path as the scheduler.
      const result = await weatherService.runDailyFlightRefresh(listUpcomingWeatherIcaos, { reason: "manual" });
      const lastRun = weatherService.lastDailyRun;
      sendJson(res, {
        ok: result.ok === true,
        refreshed: result.refreshed ?? 0,
        lastRun: lastRun?.error ? { ...lastRun, error: shownReason(lastRun.error, REASONS.weatherUnavailable()) } : lastRun,
      });
      return;
    }

    if (pathname === "/api/admin/clear-flight-cache" && req.method === "POST") {
      try {
        const cleared = await timelineService.clearFlightCache();
        sseHub.broadcast({ type: "roster.changed", reason: "flight-cache-cleared" });
        sendJson(res, { ok: true, cleared });
      } catch (error) {
        sendFailure(res, 500, "Couldn't clear the flight cache. Try again in a few minutes. If it keeps failing, report it from Help & support.", "admin", error);
      }
      return;
    }

    if (pathname === "/api/notam-check/today" && req.method === "GET") {
      sendJson(res, { ok: true, ...notamCheck.publicState() });
      return;
    }

    if (pathname === "/api/notam-check/ack" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const state = await notamCheck.ack(body.icao, requestUser);
        sendJson(res, { ok: true, ...state });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the check for this airport. Try again in a few minutes. If it keeps failing, report it from Help & support.", "notam-check", error);
      }
      return;
    }

    if (pathname === "/api/notam-check/resync" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const state = await notamCheck.resyncAirport(body.icao);
        sendJson(res, { ok: true, ...state });
      } catch (error) {
        sendFailure(res, 400, "Couldn't resync this airport. Try again in a few minutes. If it keeps failing, report it from Help & support.", "notam-check", error);
      }
      return;
    }

    if (pathname === "/api/notam-check/run" && req.method === "POST") {
      try {
        const state = await notamCheck.runDailyCheck({ reason: "manual" });
        sendJson(res, { ok: true, ...state });
      } catch (error) {
        sendFailure(res, 500, REASONS.notamCheckFailed(), "notam-check", error);
      }
      return;
    }

    if (pathname === "/api/alerts/scan" && req.method === "POST") {
      try {
        const result = await alertsService.runScan();
        sendJson(res, { ok: result?.ok !== false, lastScan: shownScan(result) });
      } catch (error) {
        sendFailure(res, 500, REASONS.scanFailed(), "alerts", error);
      }
      return;
    }

    if (pathname === "/api/display/settings" && req.method === "GET") {
      const shape = await readDisplayProfiles();
      const own = String(requestUser?.email || "").toLowerCase();
      const requested = String(url.searchParams.get("account") || "").toLowerCase();
      // Explicit targets: your own profile or the main wall. Anything else
      // falls back to your own view.
      const account = requested === MAIN_WALL_ACCOUNT || requested === own ? requested : own;
      const resolved = resolveDisplaySettings(shape, account);
      sendJson(res, {
        ok: true,
        settings: resolved.settings,
        source: resolved.source,
        account,
        mainWallAccount: MAIN_WALL_ACCOUNT,
        isMainWall: account === MAIN_WALL_ACCOUNT,
      });
      return;
    }

    if (pathname === "/api/display/settings" && req.method === "PUT") {
      const body = await readJsonBody(req);
      const own = String(requestUser?.email || "").toLowerCase();
      const requested = String(body.account || "").trim().toLowerCase();
      // Writable targets: your OWN profile (default) or the MAIN WALL.
      // Another user's personal profile is never writable.
      const account = requested === MAIN_WALL_ACCOUNT ? MAIN_WALL_ACCOUNT : own;
      // The big screen's profile is an admin's to change (1.1); everyone else edits only their own view.
      // The big screen's profile is its own permission; everyone else edits only their own view (wall.myview).
      if (account === MAIN_WALL_ACCOUNT && !(await can(requestUser?.permRole, "wall.bigscreen.settings"))) {
        sendJson(res, { ok: false, error: `${REFUSED} (Changing the big screen's settings.) Your own view is under My view.`, permission: "wall.bigscreen.settings" }, 403);
        return;
      }
      let settings;
      const shape = await readDisplayProfiles();
      try {
        // Merge over the target profile so a partial PUT (e.g. only scale)
        // never silently resets the other knobs. First save copies the
        // resolved view into the account's own profile.
        const base = { ...DEFAULT_DISPLAY_SETTINGS, ...shape.default, ...(shape.accounts[account] ?? {}) };
        const patch = body.settings ?? body;
        // Colours are a nested map — merge per KEY (a single-colour patch
        // must not wipe the other overrides; null clears one override).
        settings = sanitizeDisplaySettings({
          ...base,
          ...patch,
          colors: { ...(base.colors ?? {}), ...(patch?.colors ?? {}) },
        });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the display settings. Try again in a few minutes. If it keeps failing, report it from Help & support.", "display", error);
        return;
      }
      // Bug report 4 item 2 — the ACTUAL cause of the recurring ">13h
      // flights invisible": report 3 made the wall's window gate read ONLY
      // shape.default, but this route kept writing the sliders into
      // shape.accounts[account] — reads and writes never met, so the wall
      // stayed at whatever the default held (13h/1.5h on prod) no matter
      // what ops configured. The window keys are GLOBAL: persist them into
      // the default and keep them OUT of account profiles.
      const windowTouched = GLOBAL_SETTING_KEYS.some((k) => (body.settings ?? body ?? {})[k] !== undefined);
      // The visibility window is global (every wall), so it is the big screen's setting too: a non-admin's save may
      // carry the current values back unchanged, but may not change them. (Compared after the same sanitising.)
      let currentGlobals = {};
      try {
        currentGlobals = sanitizeDisplaySettings({ ...DEFAULT_DISPLAY_SETTINGS, ...(shape.default ?? {}) });
      } catch {
        currentGlobals = { ...DEFAULT_DISPLAY_SETTINGS, ...(shape.default ?? {}) };
      }
      if (GLOBAL_SETTING_KEYS.some((k) => settings[k] !== currentGlobals[k]) && !(await can(requestUser?.permRole, "wall.window"))) {
        sendJson(res, { ok: false, error: `${REFUSED} (The visibility window applies to every wall.)`, permission: "wall.window" }, 403);
        return;
      }
      shape.default = shape.default && typeof shape.default === "object" ? shape.default : {};
      for (const k of GLOBAL_SETTING_KEYS) {
        shape.default[k] = settings[k];
        delete settings[k]; // never store a per-account copy again
      }
      shape.accounts[account] = settings;
      // Hygiene: stale window copies in OTHER profiles are inert (resolution
      // forces the default) but confusing in the file — purge them all.
      for (const profile of Object.values(shape.accounts)) {
        for (const k of GLOBAL_SETTING_KEYS) delete profile[k];
      }
      await displaySettingsStore.write({ ...shape, updatedAt: new Date().toISOString() });
      // The account in the event lets each surface ignore edits aimed at a
      // DIFFERENT profile (personal tuning must not resize the big screen).
      sseHub.broadcast({ type: "config.changed", section: "settings", account });
      if (windowTouched) {
        // The window gate lives server-side in the flights payload — nudge
        // every wall to re-pull immediately so the change is visible now,
        // not on the next natural refetch.
        sseHub.broadcast({ type: "flight.changed", reason: "visibility-window" });
      }
      sendJson(res, { ok: true, settings: resolveDisplaySettings(shape, account).settings, account });
      return;
    }

    // Forget an account's own profile (falls back to default). Same access
    // rule as PUT: your own, or the main wall.
    if (pathname.startsWith("/api/display/settings/profile/") && req.method === "DELETE") {
      const own = String(requestUser?.email || "").toLowerCase();
      const requested = decodeURIComponent(pathname.split("/").pop()).toLowerCase();
      const account = requested === MAIN_WALL_ACCOUNT ? MAIN_WALL_ACCOUNT : own;
      if (account === MAIN_WALL_ACCOUNT && !(await can(requestUser?.permRole, "wall.bigscreen.settings"))) {
        sendJson(res, { ok: false, error: `${REFUSED} (Resetting the big screen's settings.)`, permission: "wall.bigscreen.settings" }, 403);
        return;
      }
      const shape = await readDisplayProfiles();
      if (shape.accounts[account]) {
        delete shape.accounts[account];
        await displaySettingsStore.write({ ...shape, updatedAt: new Date().toISOString() });
        sseHub.broadcast({ type: "config.changed", section: "settings", account });
      }
      sendJson(res, { ok: true });
      return;
    }

    // Item 1 diagnostic + device registry: every wall/console surface
    // reports its rendering environment (viewport, DPR, zoom, root font)
    // so sizing decisions rest on real numbers, not guesses. Auto-fit also
    // reports its computed knobs here for the read-only console readout.
    if (pathname === "/api/display/env" && req.method === "POST") {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || "").trim();
      if (!deviceId) {
        sendJson(res, { ok: false, error: "deviceId is required" }, 400);
        return;
      }
      const receivedAt = Date.now();
      const c = body.clock && typeof body.clock === "object" ? body.clock : null;
      const clockSample = c && Number.isFinite(Number(c.sentAt)) ? {
        at: new Date(receivedAt).toISOString(),
        offsetMs: Math.round(Number(c.sentAt) + (Number.isFinite(Number(c.rttMs)) ? Number(c.rttMs) / 2 : 0) - receivedAt),
        rttMs: Number.isFinite(Number(c.rttMs)) ? Number(c.rttMs) : null,
        lineErrorMin: Number.isFinite(Number(c.lineErrorMin)) ? Number(c.lineErrorMin) : null,
        pxPerHour: Number.isFinite(Number(c.pxPerHour)) ? Number(c.pxPerHour) : null,
        visibility: typeof c.visibility === "string" ? c.visibility.slice(0, 12) : null,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 160),
      } : null;
      const stored = await displayDevicesStore.read();
      const devices = stored.devices && typeof stored.devices === "object" ? stored.devices : {};
      const existing = devices[deviceId] ?? {};
      devices[deviceId] = {
        ...existing,
        label: typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : existing.label ?? null,
        surface: typeof body.surface === "string" ? body.surface.slice(0, 20) : existing.surface ?? null,
        env: body.env && typeof body.env === "object" ? body.env : existing.env ?? null,
        computedFit: body.computedFit && typeof body.computedFit === "object" ? body.computedFit : existing.computedFit ?? null,
        // Clock telemetry (now-line investigation): the display's clock vs this server's, and the now-line's
        // error as the display measures it on screen. offsetMs > 0 = the display's clock is AHEAD of the server.
        ...(clockSample ? { clock: clockSample, clockSamples: [...(Array.isArray(existing.clockSamples) ? existing.clockSamples : []), clockSample].slice(-720) } : {}),
        firstSeenAt: existing.firstSeenAt ?? new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      };
      await displayDevicesStore.write({ devices });
      sendJson(res, { ok: true });
      return;
    }

    if (pathname === "/api/display/devices" && req.method === "GET") {
      const stored = await displayDevicesStore.read();
      const devices = Object.entries(stored.devices ?? {}).map(([id, device]) => ({
        deviceId: id,
        ...device,
      }));
      devices.sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
      sendJson(res, { ok: true, devices });
      return;
    }

    if (pathname.startsWith("/api/display/devices/") && req.method === "PATCH") {
      const deviceId = decodeURIComponent(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const stored = await displayDevicesStore.read();
      if (!stored.devices?.[deviceId]) {
        sendJson(res, { ok: false, error: "Unknown device" }, 404);
        return;
      }
      if (typeof body.label === "string") stored.devices[deviceId].label = body.label.trim().slice(0, 60) || null;
      await displayDevicesStore.write(stored);
      sendJson(res, { ok: true, device: { deviceId, ...stored.devices[deviceId] } });
      return;
    }

    if (pathname.startsWith("/api/display/devices/") && req.method === "DELETE") {
      const deviceId = decodeURIComponent(pathname.split("/").pop());
      const stored = await displayDevicesStore.read();
      if (!stored.devices?.[deviceId]) {
        sendJson(res, { ok: false, error: "Unknown device" }, 404);
        return;
      }
      delete stored.devices[deviceId];
      await displayDevicesStore.write(stored);
      sendJson(res, { ok: true, deviceId });
      return;
    }

    if (pathname === "/api/display/clocks" && req.method === "GET") {
      const stored = await clocksStore.read();
      sendJson(res, { ok: true, ...clocksWithLocal(stored) });
      return;
    }

    if (pathname === "/api/display/clocks" && req.method === "PUT") {
      const body = await readJsonBody(req);
      let clocks;
      try {
        clocks = sanitizeClocks(body.clocks);
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the clocks. Try again in a few minutes. If it keeps failing, report it from Help & support.", "display", error);
        return;
      }
      // Saving the list IS a choice of local clock (or of none): the station default stops applying.
      await clocksStore.write({ clocks, localChosen: true, updatedAt: new Date().toISOString() });
      sseHub.broadcast({ type: "config.changed", section: "clocks" });
      sendJson(res, { ok: true, ...clocksWithLocal({ clocks, localChosen: true }) });
      return;
    }

    if (pathname === "/api/operators" && req.method === "GET") {
      const includeInactive = url.searchParams.get("includeInactive") === "true";
      try {
        const operators = await operatorsStore.listOperators({ includeInactive });
        sendJson(res, { ok: true, storage: operatorsStore.storageMode(), operators });
      } catch (error) {
        sendFailure(res, 500, "Couldn't load the operators. Try again in a few minutes. If it keeps failing, report it from Help & support.", "operators", error);
      }
      return;
    }

    if (pathname === "/api/operators" && req.method === "POST") {
      const body = await readJsonBody(req);
      let operator;
      try {
        operator = await operatorsStore.upsertOperator(body);
      } catch (error) {
        sendFailure(res, 500, "Couldn't save the operator. Try again in a few minutes. If it keeps failing, report it from Help & support.", "operators", error);
        return;
      }
      await timelineService.refreshNow().catch(() => {});
      sseHub.broadcast({ type: "roster.changed", action: "operator-upsert", oprId: operator.oprId });
      sendJson(res, { ok: true, operator });
      return;
    }

    if (/^\/api\/operators\/[^/]+$/.test(pathname) && req.method === "GET") {
      const id = decodeURIComponent(pathname.split("/").pop());
      try {
        const operators = await operatorsStore.listOperators({ includeInactive: true });
        const operator = operators.find((o) => String(o.id) === id || String(o.oprId) === id) ?? null;
        if (!operator) {
          sendJson(res, { ok: false, error: "Operator not found." }, 404);
          return;
        }
        sendJson(res, { ok: true, operator });
      } catch (error) {
        sendFailure(res, 400, "Couldn't load the operator. Try again in a few minutes. If it keeps failing, report it from Help & support.", "operators", error);
      }
      return;
    }

    if (pathname.startsWith("/api/operators/") && req.method === "PATCH") {
      const id = pathname.split("/").pop();
      const body = await readJsonBody(req);
      // Field edit (name / oprId / write-only token) vs. the active toggle —
      // the toggle keeps its original shape ({isActive} only).
      const isFieldEdit =
        body.name !== undefined || body.oprId !== undefined || body.refreshToken !== undefined;
      if (isFieldEdit) {
        try {
          const result = await operatorsStore.updateOperator(id, body);
          // A changed oprId points at a different Leon tenant — cached
          // flights under the old prefix are no longer this operator's.
          if (result.oprIdChanged) {
            await timelineService.purgeOperator(result.previousOprId).catch(() => {});
          }
          if (result.tokenChanged || result.oprIdChanged) {
            timelineService.invalidateOperatorCredentials(result.operator.oprId);
          }
          await timelineService.refreshNow().catch(() => {});
          sseHub.broadcast({ type: "roster.changed", action: "operator-update", oprId: result.operator.oprId });
          sendJson(res, {
            ok: true,
            operator: result.operator,
            oprIdChanged: result.oprIdChanged,
            tokenChanged: result.tokenChanged,
            // Leon webhook registrations are bound to the refresh token (and
            // the tenant) — after a rotation or prefix change they must be
            // re-registered from the Webhooks page.
            webhooksNeedReregister: result.oprIdChanged || result.tokenChanged,
          });
        } catch (error) {
          sendFailure(res, 400, "Couldn't save the operator. Try again in a few minutes. If it keeps failing, report it from Help & support.", "operators", error);
        }
        return;
      }
      let operator;
      try {
        operator = await operatorsStore.setOperatorActive(id, Boolean(body.isActive));
      } catch (error) {
        sendFailure(res, 500, "Couldn't switch the operator on or off. Try again in a few minutes. If it keeps failing, report it from Help & support.", "operators", error);
        return;
      }
      // Toggle must be INSTANT: getFlights already filters by the active
      // operator set, so the wall drops/readds this operator's flights on
      // the very next fetch — broadcast now, never behind a Leon sync cycle
      // (awaiting refreshNow here once made disable take ~30s).
      if (body.isActive) {
        // Re-enable: the incremental modified-list never re-delivers
        // untouched flights (flight-watch writes don't mark them modified),
        // so resuming from the old checkpoint would leave past-departure
        // flights white. Drop the checkpoint → next cycle runs a FULL
        // initial sync; kick that cycle in the background right away.
        timelineService.syncStateByOperator.delete(operator.oprId);
        timelineService.invalidateOperatorCredentials(operator.oprId);
        timelineService.refreshNow().catch(() => {});
      }
      sseHub.broadcast({ type: "roster.changed", action: "operator-toggle", oprId: operator.oprId });
      sendJson(res, { ok: true, operator });
      return;
    }

    if (pathname.startsWith("/api/operators/") && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").pop());
      try {
        const deleted = await operatorsStore.deleteOperator(id);
        await timelineService.purgeOperator(deleted.oprId).catch(() => {});
        sseHub.broadcast({ type: "roster.changed", action: "operator-delete", oprId: deleted.oprId });
        sendJson(res, { ok: true, ...deleted });
      } catch (error) {
        sendFailure(res, 400, "Couldn't delete the operator. Try again in a few minutes. If it keeps failing, report it from Help & support.", "operators", error);
      }
      return;
    }

    if (pathname === "/api/upcoming/flights" && req.method === "GET") {
      // Upcoming Flight Table (bug report 3 item 10): every flight from
      // today 00:01 UTC onward, ignoring the wall's visibility window —
      // the table IS the look-ahead. Hidden aircraft stay hidden.
      try {
        const dayStart = new Date();
        dayStart.setUTCHours(0, 1, 0, 0);
        const payload = await timelineService.getFlights({
          from: dayStart.toISOString(),
          allOperators: true,
          applyTimeWindow: false,
        });
        // The table ALWAYS shows weather for today+tomorrow flights — an
        // info-tab WX ack hides the wall's flag, not the table's data
        // (decoration nulls wxDep/wxArr once acked, so re-attach raw here).
        for (const group of payload.aircraft ?? []) {
          for (const flight of group.flights ?? []) {
            const eligible = typeof timelineService.weatherEligible === "function" ? timelineService.weatherEligible(flight) : true;
            flight.wxDep = eligible ? (timelineService.weatherLookup?.(flight.adep?.icao) ?? null) : null;
            flight.wxArr = eligible ? (timelineService.weatherLookup?.(flight.ades?.icao) ?? null) : null;
          }
        }
        sendJson(res, payload);
      } catch (error) {
        sendFailure(res, 500, "Couldn't load the upcoming flights. Try again in a few minutes. If it keeps failing, report it from Help & support.", "upcoming", error);
      }
      return;
    }

    if (pathname === "/api/aircraft/schedule" && req.method === "GET") {
      const days = Number(url.searchParams.get("days") || 7);
      const refresh = url.searchParams.get("refresh") === "true";
      sendJson(res, {
        ok: true,
        ...(await timelineService.getAircraftSchedule({ days, refresh })),
      });
      return;
    }

    if (pathname === "/api/aircraft/visibility" && req.method === "GET") {
      const hidden = await operatorsStore.listHiddenAircraftKeys();
      sendJson(res, { ok: true, hidden });
      return;
    }

    if (pathname === "/api/aircraft/visibility" && req.method === "PUT") {
      const body = await readJsonBody(req);
      let result;
      try {
        result = await operatorsStore.setAircraftHidden(body);
      } catch (error) {
        sendFailure(res, 500, "Couldn't change whether this aircraft is shown. Try again in a few minutes. If it keeps failing, report it from Help & support.", "aircraft", error);
        return;
      }
      sseHub.broadcast({ type: "roster.changed", action: "aircraft-visibility", key: result.key, isHidden: result.isHidden });
      sendJson(res, { ok: true, ...result });
      return;
    }

    if (pathname === "/api/aircraft" && req.method === "DELETE") {
      const body = await readJsonBody(req);
      try {
        const purged = await timelineService.purgeAircraft(body.oprId, body.registration);
        sseHub.broadcast({ type: "roster.changed", action: "aircraft-delete", oprId: body.oprId, registration: body.registration });
        sendJson(res, { ok: true, purged });
      } catch (error) {
        sendFailure(res, 400, "Couldn't delete the aircraft. Try again in a few minutes. If it keeps failing, report it from Help & support.", "aircraft", error);
      }
      return;
    }

    // Item 6: /api/geo/* are the canonical names for the shared source (the
    // Supabase `airports` table); /api/airports/search and /api/countries
    // remain as aliases — all serve the SAME directory, so every picker and
    // the flight-country matching agree by construction.
    if ((pathname === "/api/airports/search" || pathname === "/api/geo/airports") && req.method === "GET") {
      const q = url.searchParams.get("q") || "";
      const limit = Number(url.searchParams.get("limit") || 50);
      const airports = timelineService.listAirportMatches(q, limit);
      sendJson(res, { ok: true, q, count: airports.length, airports });
      return;
    }

    if ((pathname === "/api/countries" || pathname === "/api/geo/countries") && req.method === "GET") {
      const q = url.searchParams.get("q") || "";
      const limit = Number(url.searchParams.get("limit") || 200);
      const countries = timelineService.listCountries(q, limit);
      sendJson(res, { ok: true, q, count: countries.length, countries });
      return;
    }

    if (pathname === "/api/timeline/limitations" && req.method === "GET") {
      // ?deleted=true lists the recycle bin instead of the wall. A query
      // param rather than a /deleted path segment, which the GET-by-id route
      // below would match first and 404 on.
      if (url.searchParams.get("deleted") === "true") {
        sendJson(res, { ok: true, limitations: timelineService.listDeletedLimitations() });
        return;
      }
      const includeInactive = url.searchParams.get("includeInactive") === "true";
      const withMatches = url.searchParams.get("withMatches") === "true";
      const limitations = timelineService.listCustomLimitations({ includeInactive });
      let matchCounts = null;
      if (withMatches) {
        const now = new Date();
        matchCounts = timelineService.computeMatchCounts({
          from: new Date(now.getTime() - 24 * 3600_000).toISOString(),
          to: new Date(now.getTime() + 4 * 24 * 3600_000).toISOString(),
        }).limitations;
      }
      sendJson(res, {
        ok: true,
        source: timelineService.getStatus().source,
        limitations: matchCounts
          ? limitations.map((item) => ({ ...item, matchedFlightCount: matchCounts[item.id] || 0 }))
          : limitations,
      });
      return;
    }

    // ── Important entries (standing operational limitations, class IMP) ──
    // One-shot force re-review of every IMP entry (Item 8; auth-gated).
    if (pathname === "/api/admin/reset-important-reviews" && req.method === "POST") {
      try {
        const reset = await importantStore.resetAllReviews();
        sseHub.broadcast({ type: "important.changed", action: "reset-reviews", reset });
        sendJson(res, { ok: true, reset });
      } catch (error) {
        sendFailure(res, 500, "Couldn't reset the reviews. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
      }
      return;
    }

    // ── CAA Details (Item 4) ────────────────────────────────────────────
    if (pathname === "/api/caa" && req.method === "GET") {
      const includeInactive = url.searchParams.get("includeInactive") !== "false";
      const withMatches = url.searchParams.get("withMatches") === "true";
      let entries = caaStore.list({ includeInactive });
      if (withMatches) {
        const counts = new Map();
        for (const [, flight] of timelineService.flightsByNid.entries()) {
          const ctx = timelineService.buildFlightMatchContext(flight);
          for (const entry of caaStore.matchFlight(ctx)) {
            counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
          }
        }
        entries = entries.map((entry) => ({ ...entry, matchedFlightCount: counts.get(entry.id) ?? 0 }));
      }
      sendJson(res, { ok: true, count: entries.length, entries });
      return;
    }

    if (pathname === "/api/caa" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const entry = await caaStore.upsert({ ...body, __actor: requestUser?.email ?? null });
        sseHub.broadcast({ type: "caa.changed", action: "upsert", id: entry.id });
        sendJson(res, { ok: true, entry });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the CAA entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "caa", error);
      }
      return;
    }

    if (/^\/api\/caa\/[^/]+$/.test(pathname) && req.method === "GET") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const entry = caaStore.list({ includeInactive: true }).find((e) => e.id === id) ?? null;
      if (!entry) {
        sendJson(res, { ok: false, error: "CAA entry not found." }, 404);
        return;
      }
      sendJson(res, { ok: true, entry });
      return;
    }

    if (pathname.startsWith("/api/caa/") && req.method === "PATCH") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const body = await readJsonBody(req);
      try {
        const keys = Object.keys(body ?? {});
        const entry =
          keys.length === 1 && keys[0] === "isActive"
            ? await caaStore.setActive(id, Boolean(body.isActive))
            : await caaStore.patch(id, { ...body, __actor: requestUser?.email ?? null });
        sseHub.broadcast({ type: "caa.changed", action: "update", id });
        sendJson(res, { ok: true, entry });
      } catch (error) {
        sendFailure(res, 404, "Couldn't save the CAA entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "caa", error);
      }
      return;
    }

    if (pathname.startsWith("/api/caa/") && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").pop());
      try {
        await caaStore.remove(id);
        sseHub.broadcast({ type: "caa.changed", action: "delete", id });
        sendJson(res, { ok: true, id });
      } catch (error) {
        sendFailure(res, 404, "Couldn't delete the CAA entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "caa", error);
      }
      return;
    }

    // ── Webhook management (Phase 2b) — console page backend ────────────
    if (pathname === "/api/webhooks" && req.method === "GET") {
      try {
        const operators = await timelineService.listConfiguredOperators();
        // ?refresh=true (the page's Refresh-health button / post-mutation
        // reloads) is the only path that queries Leon; default is cached.
        const refreshRemote = url.searchParams.get("refresh") === "true";
        const status = await leonWebhooks.status(
          operators.map((o) => ({ oprId: o.oprId, name: o.name ?? null })),
          { refreshRemote }
        );
        sendJson(res, { ok: true, ...status });
      } catch (error) {
        sendFailure(res, 500, "Couldn't load the webhooks. Try again in a few minutes. If it keeps failing, report it from Help & support.", "leon-webhooks", error);
      }
      return;
    }

    if (pathname === "/api/webhooks/log" && req.method === "GET") {
      const opr = String(url.searchParams.get("opr") || "");
      const event = String(url.searchParams.get("event") || "");
      sendJson(res, { ok: true, entries: leonWebhooks.logFor(opr, event) });
      return;
    }

    if (pathname === "/api/webhooks/toggle" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        await leonWebhooks.setEventEnabled(String(body.oprId || ""), String(body.event || ""), Boolean(body.enabled));
        sendJson(res, { ok: true });
      } catch (error) {
        sendFailure(res, 400, "Couldn't change this webhook in Leon. Try again in a few minutes. If it keeps failing, report it from Help & support.", "leon-webhooks", error);
      }
      return;
    }

    if (pathname === "/api/webhooks/reregister" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const results = await leonWebhooks.reRegisterAll(String(body.oprId || ""));
        sendJson(res, { ok: true, results });
      } catch (error) {
        sendFailure(res, 400, "Couldn't re-register the webhooks. Try again in a few minutes. If it keeps failing, report it from Help & support.", "leon-webhooks", error);
      }
      return;
    }

    if (pathname.startsWith("/api/webhooks/") && req.method === "DELETE") {
      const label = decodeURIComponent(pathname.split("/").pop());
      const oprId = String(url.searchParams.get("oprId") || "");
      try {
        await leonWebhooks.deleteLabel(oprId, label);
        sendJson(res, { ok: true, label });
      } catch (error) {
        sendFailure(res, 400, "Couldn't delete the webhook. Try again in a few minutes. If it keeps failing, report it from Help & support.", "leon-webhooks", error);
      }
      return;
    }

    if (pathname === "/api/important" && req.method === "GET") {
      if (url.searchParams.get("deleted") === "true") {
        sendJson(res, { ok: true, entries: importantStore.listDeleted() });
        return;
      }
      const includeInactive = url.searchParams.get("includeInactive") !== "false";
      const withMatches = url.searchParams.get("withMatches") === "true";
      let entries = importantStore.list({ includeInactive });
      if (withMatches) {
        const now = new Date();
        const counts = timelineService.computeMatchCounts({
          from: new Date(now.getTime() - 24 * 3600_000).toISOString(),
          to: new Date(now.getTime() + 4 * 24 * 3600_000).toISOString(),
        }).important;
        entries = entries.map((entry) => ({ ...entry, matchedFlightCount: counts[entry.id] || 0 }));
      }
      sendJson(res, { ok: true, entries });
      return;
    }

    if (pathname === "/api/important" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        const entry = await importantStore.upsert(body, { actor: actorName });
        sseHub.broadcast({ type: "important.changed", action: "upsert", id: entry.id });
        sendJson(res, { ok: true, entry });
      } catch (error) {
        sendFailure(res, 400, "Couldn't save the Important entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
      }
      return;
    }

    // ── IMP attachments (Item 8) ────────────────────────────────────────
    // Upload: JSON { filename, contentType, dataBase64 } (10 MB cap) —
    // bytes go to Supabase Storage (or data/attachments locally), the entry
    // keeps a reference, downloads stream back through this auth gate.
    {
      const attachmentMatch = pathname.match(/^\/api\/important\/([^/]+)\/attachments(?:\/([^/]+))?$/);
      if (attachmentMatch) {
        const entryId = decodeURIComponent(attachmentMatch[1]);
        const attachmentId = attachmentMatch[2] ? decodeURIComponent(attachmentMatch[2]) : null;
        // ids only from a safe alphabet, before anything is read or stored (digital-wall/lib/attachment-store.mjs)
        try { assertSafeIds(entryId, attachmentId); } catch { sendJson(res, { ok: false, error: "Not an attachment of a known entry." }, 400); return; }

        if (req.method === "POST" && !attachmentId) {
          try {
            const body = await readJsonBody(req);
            const filename = sanitizeFilename(body.filename);
            const buffer = Buffer.from(String(body.dataBase64 || ""), "base64");
            validateAttachment({ filename, size: buffer.length });
            const id = newAttachmentId();
            const { storagePath, backend } = await saveAttachmentBytes({
              entryId,
              attachmentId: id,
              filename,
              contentType: body.contentType,
              buffer,
            });
            const attachment = {
              id,
              filename,
              contentType: String(body.contentType || "application/octet-stream"),
              size: buffer.length,
              storagePath,
              backend,
              uploadedAt: new Date().toISOString(),
              uploadedBy: actorName,
            };
            const entry = await importantStore.addAttachment(entryId, attachment);
            sseHub.broadcast({ type: "important.changed", action: "attachment-add", id: entryId });
            sendJson(res, { ok: true, entry, attachment });
          } catch (error) {
            sendFailure(res, 400, "Couldn't upload the file. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
          }
          return;
        }

        if (req.method === "GET" && attachmentId) {
          const found = importantStore.getAttachment(entryId, attachmentId);
          const bytes = found ? await readAttachmentBytes(found.attachment.storagePath) : null;
          if (!found || !bytes) {
            sendJson(res, { ok: false, error: "Attachment not found." }, 404);
            return;
          }
          res.writeHead(200, {
            "content-type": found.attachment.contentType || "application/octet-stream",
            "content-length": bytes.length,
            "content-disposition": `attachment; filename="${found.attachment.filename.replace(/"/g, "")}"`,
          });
          res.end(bytes);
          return;
        }

        if (req.method === "DELETE" && attachmentId) {
          try {
            const { attachment } = await importantStore.removeAttachment(entryId, attachmentId);
            await deleteAttachmentBytes(attachment.storagePath);
            sseHub.broadcast({ type: "important.changed", action: "attachment-delete", id: entryId });
            sendJson(res, { ok: true, id: attachmentId });
          } catch (error) {
            sendFailure(res, 404, "Couldn't delete the file. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
          }
          return;
        }
      }
    }

    if (/^\/api\/important\/[^/]+$/.test(pathname) && req.method === "GET") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const entry = importantStore.list({ includeInactive: true }).find((e) => e.id === id) ?? null;
      if (!entry) {
        sendJson(res, { ok: false, error: "IMP entry not found." }, 404);
        return;
      }
      sendJson(res, { ok: true, entry });
      return;
    }

    if (/^\/api\/important\/[^/]+\/restore$/.test(pathname) && req.method === "POST") {
      const id = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      try {
        const entry = await importantStore.restore(id, { actor: actorName });
        sseHub.broadcast({ type: "important.changed", action: "restore", id });
        sendJson(res, { ok: true, entry });
      } catch (error) {
        sendFailure(res, 404, "Couldn't restore the Important entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
      }
      return;
    }

    if (/^\/api\/important\/[^/]+\/purge$/.test(pathname) && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      try {
        const entry = await importantStore.purge(id);
        sendJson(res, { ok: true, id, entry });
      } catch (error) {
        sendFailure(res, 404, "Couldn't remove the Important entry permanently. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
      }
      return;
    }

    if (pathname.startsWith("/api/important/") && req.method === "PATCH") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const body = await readJsonBody(req);
      try {
        // Bare {isActive} keeps the cheap toggle path; anything else is a
        // full-field partial update (Item 5 — every IMP field is editable).
        const keys = Object.keys(body ?? {});
        const entry =
          keys.length === 1 && keys[0] === "isActive"
            ? await importantStore.setActive(id, Boolean(body.isActive))
            : await importantStore.patch(id, body, { actor: actorName });
        sseHub.broadcast({ type: "important.changed", action: keys.length === 1 && keys[0] === "isActive" ? "toggle" : "update", id });
        sendJson(res, { ok: true, entry });
      } catch (error) {
        sendFailure(res, 404, "Couldn't save the Important entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
      }
      return;
    }

    if (pathname.startsWith("/api/important/") && req.method === "DELETE") {
      const id = pathname.split("/").pop();
      try {
        const entry = await importantStore.remove(id, { actor: actorName });
        sseHub.broadcast({ type: "important.changed", action: "delete", id });
        // The whole record comes back: it is the before-state a restore is
        // built from, and the caller should not have to reconstruct it.
        sendJson(res, { ok: true, id, entry });
      } catch (error) {
        sendFailure(res, 404, "Couldn't delete the Important entry. Try again in a few minutes. If it keeps failing, report it from Help & support.", "important", error);
      }
      return;
    }

    if (pathname === "/api/timeline/limitations" && req.method === "POST") {
      const body = await readJsonBody(req);
      let limitation;
      try {
        limitation = await timelineService.upsertCustomLimitation(body);
      } catch (error) {
        sendFailure(res, 500, "Couldn't save the limitation. Try again in a few minutes. If it keeps failing, report it from Help & support.", "limitations", error);
        return;
      }
      sseHub.broadcast({ type: "limitations.changed", action: "upsert", id: limitation.id });
      sendJson(res, { ok: true, limitation });
      return;
    }

    if (/^\/api\/timeline\/limitations\/[^/]+$/.test(pathname) && req.method === "GET") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const limitation = timelineService.listCustomLimitations({ includeInactive: true }).find((l) => l.id === id) ?? null;
      if (!limitation) {
        sendJson(res, { ok: false, error: "Limitation not found." }, 404);
        return;
      }
      sendJson(res, { ok: true, limitation });
      return;
    }

    if (/^\/api\/timeline\/limitations\/[^/]+\/restore$/.test(pathname) && req.method === "POST") {
      const id = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      try {
        const limitation = await timelineService.restoreCustomLimitation(id, { actor: actorName });
        // Same broadcast the delete sends, so the wall puts it back in the
        // same seconds it took to disappear.
        sseHub.broadcast({ type: "limitations.changed", action: "restore", id });
        sendJson(res, { ok: true, limitation });
      } catch (error) {
        sendFailure(res, 404, "Couldn't restore the limitation. Try again in a few minutes. If it keeps failing, report it from Help & support.", "limitations", error);
      }
      return;
    }

    if (/^\/api\/timeline\/limitations\/[^/]+\/purge$/.test(pathname) && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      try {
        const purged = await timelineService.purgeDeletedLimitation(id);
        sendJson(res, { ok: true, id, limitation: purged });
      } catch (error) {
        sendFailure(res, 404, "Couldn't remove the limitation permanently. Try again in a few minutes. If it keeps failing, report it from Help & support.", "limitations", error);
      }
      return;
    }

    if (pathname.startsWith("/api/timeline/limitations/") && req.method === "PATCH") {
      const id = decodeURIComponent(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const keys = Object.keys(body ?? {});
      try {
        // Bare {isActive} keeps the cheap toggle path; anything else is a
        // full-field partial update (P4 — previously only the toggle existed,
        // so editing a title/date/match meant delete + re-create).
        if (keys.length === 1 && keys[0] === "isActive") {
          const limitation = await timelineService.setCustomLimitationActive(id, Boolean(body.isActive));
          sseHub.broadcast({ type: "limitations.changed", action: "toggle", id });
          sendJson(res, { ok: true, limitation });
          return;
        }
        const existing = timelineService.listCustomLimitations({ includeInactive: true }).find((l) => l.id === id);
        if (!existing) {
          sendJson(res, { ok: false, error: "Limitation not found." }, 404);
          return;
        }
        const merged = { ...existing, ...body, id };
        if (!(body.match && typeof body.match === "object")) {
          merged.match = {
            ...existing.match,
            ...(Array.isArray(body.flights) ? { flights: body.flights } : {}),
            ...(Array.isArray(body.airportIcaos) ? { airportIcaos: body.airportIcaos } : {}),
            ...(Array.isArray(body.countries) ? { countries: body.countries } : {}),
          };
        }
        const limitation = await timelineService.upsertCustomLimitation(merged);
        sseHub.broadcast({ type: "limitations.changed", action: "upsert", id });
        sendJson(res, { ok: true, limitation });
      } catch (error) {
        sendFailure(res, /not found/i.test(errorDetail(error)) ? 404 : 400, "Couldn't save the limitation. Try again in a few minutes. If it keeps failing, report it from Help & support.", "limitations", error);
      }
      return;
    }

    if (pathname.startsWith("/api/timeline/limitations/") && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.split("/").pop());
      let deleted = null;
      try {
        deleted = await timelineService.deleteCustomLimitation(id, { actor: actorName });
      } catch (error) {
        // Permanent-guard refusals and unknown ids are client errors with a
        // readable message (PublicError), not 500s.
        sendFailure(res, /permanent/i.test(errorDetail(error)) ? 400 : 404, "Couldn't delete the limitation. Try again in a few minutes. If it keeps failing, report it from Help & support.", "limitations", error);
        return;
      }
      sseHub.broadcast({ type: "limitations.changed", action: "delete", id });
      // The complete record goes back to the caller: it is the before-state a
      // restore is built from, and the caller must not have to reconstruct it.
      sendJson(res, { ok: true, id, limitation: deleted });
      return;
    }

    // ── Normalized flight records (agent + any reader outside the board) ──
    // ADDITIVE endpoint: the board's own decorated flights (getFlights →
    // decorateFlightWithLimitations, verbatim) joined with their aircraft-group
    // context and keyed "<oprId>:<flightNid>" — lib/flight-record.mjs. Unlike
    // /api/timeline/flights it does NOT apply the wall's visibility window by
    // default (window=board opts back in), so a flight tomorrow or last week
    // is still found; hidden aircraft stay hidden, exactly as on the board.
    // Filters run server-side so a narrow question never ships the whole
    // cache. Behind the normal /api auth gate and deliberately NOT in
    // DISPLAY_READ_PATHS: a display device token cannot reach it.
    if (pathname === "/api/flights/normalized" && req.method === "GET") {
      const q = (name) => {
        const value = url.searchParams.get(name);
        return value == null || value.trim() === "" ? null : value.trim();
      };
      const date = q("date");
      const bounds = date ? dayBounds(date) : null;
      if (date && !bounds) {
        sendJson(res, { ok: false, error: "date must be YYYY-MM-DD." }, 400);
        return;
      }
      const from = bounds?.from ?? q("from");
      const to = bounds?.to ?? q("to");
      const boardWindow = q("window") === "board";
      const limit = Math.max(1, Math.min(500, Number(q("limit")) || 100));
      const flightNid = q("flightNid");
      const key = q("key") ?? (flightNid ? `${q("oprId") ?? ""}:${flightNid}`.replace(/^:/, "") : null);
      try {
        const payload = await timelineService.getFlights({
          from,
          to,
          allOperators: true,
          ...(boardWindow ? {} : { applyTimeWindow: false }),
        });
        const matched = sortFlightRecords(
          filterFlightRecords(flightRecordsFromTimeline(payload), {
            key,
            oprId: key ? null : q("oprId"),
            operator: q("operator"),
            icao: q("icao"),
            adep: q("adep"),
            ades: q("ades"),
            registration: q("registration"),
            callsign: q("callsign"),
            status: q("status"),
            trip: q("trip"),
          })
        );
        const notamState = notamCheck.publicState();
        sendJson(res, {
          ok: true,
          version: FLIGHT_RECORD_VERSION,
          source: payload.source ?? null,
          syncedAt: payload.syncedAt ?? null,
          window: boardWindow ? "board" : "all-cached",
          from: from ?? null,
          to: to ?? null,
          total: matched.length,
          truncated: matched.length > limit,
          flights: matched.slice(0, limit).map((record) => ({
            ...record,
            notamCheck: notamCheckState(record, notamState),
          })),
        });
      } catch (error) {
        sendFailure(res, 500, "Couldn't load the flights. Try again in a few minutes. If it keeps failing, report it from Help & support.", "flights", error);
      }
      return;
    }

    if (pathname === "/api/flights/data") {
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const filtered = await timelineService.getLegacyFlightsData({ from, to });
      const filteredFlights = filtered.reduce((acc, row) => acc + (row.flights?.length || 0), 0);
      if (filteredFlights === 0 && (from || to)) {
        sendJson(res, await timelineService.getLegacyFlightsData({}));
      } else {
        sendJson(res, filtered);
      }
      return;
    }

    if (pathname === "/api/limitations") {
      sendJson(res, timelineService.getLegacyLimitationsPayload());
      return;
    }

    if (pathname === "/api/timeline/flights") {
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const oprId = url.searchParams.get("oprId");
      const refresh = url.searchParams.get("refresh") === "true";
      const allOperators = url.searchParams.get("allOperators") === "true";
      // list=true (the Flights lists, 2026-12-26): every flight in the asked range, not only the ones inside the ops
      // wall's visibility window (about 17 h ahead). Week and All showed a day because that window cut every read. A
      // client's scope and field list are applied after this, as for every read.
      const wholeRange = url.searchParams.get("list") === "true";
      try {
        sendJson(
          res,
          // A client's feed ignores the ops room's "hidden aircraft" (2026-11-12): hiding a tail on the wall is a
          // display choice of the ops room, not a change to what a client was granted. The test client saw "No aircraft
          // on your account yet" because ops had hidden 12 of KlasJet's tails. The scope cut still applies after this.
          await timelineService.getFlights({ from, to, oprId, refresh, allOperators, includeHidden: Boolean(clientScope), ...(wholeRange ? { applyTimeWindow: false } : {}) })
        );
      } catch (error) {
        sendFailure(res, 500, "Couldn't load the flights. Try again in a few minutes. If it keeps failing, report it from Help & support.", "timeline", error);
      }
      return;
    }

    if (pathname === "/api/timeline/aircraft") {
      const oprId = url.searchParams.get("oprId");
      const refresh = url.searchParams.get("refresh") === "true";
      const allOperators = url.searchParams.get("allOperators") === "true";
      try {
        sendJson(res, await timelineService.getAircraft({ oprId, refresh, allOperators }));
      } catch (error) {
        sendFailure(res, 500, "Couldn't load the aircraft. Try again in a few minutes. If it keeps failing, report it from Help & support.", "timeline", error);
      }
      return;
    }

    if (pathname === "/api/timeline/sync-status") {
      sendJson(res, timelineService.getStatus());
      return;
    }

    if (pathname === "/api/timeline/refresh" && req.method === "POST") {
      try {
        await timelineService.refreshNow();
        sendJson(res, { ok: true, status: timelineService.getStatus() });
      } catch (error) {
        sendFailure(res, 500, "Couldn't sync with Leon. Try again in a few minutes. If it keeps failing, report it from Help & support.", "timeline", error);
      }
      return;
    }

    if (pathname === "/api/user" || pathname === "/api/users/me" || pathname === "/api/profile") {
      const { claims: _claims, ...who } = requestUser ?? { ...MOCK_USER, permRole: "developer" };
      // `can`: the wall actions this person holds, so the console draws the buttons the server will accept.
      sendJson(res, { ok: true, authEnabled: authEnabled(), user: { ...who, can: await grantsFor(who.permRole, "wall") } });
      return;
    }

    // Portal foundations 1.5: nothing else is served. The old copied timeline site (timeline.html, its js/css, and
    // the unknown-path fallback to it) was public; the wall and console are the opsboard-react build, served by the
    // frontend container. Unknown /api/* paths keep their empty answer (behind the session gate above).
    if (pathname.startsWith("/api/")) {
      sendJson(res, {});
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found.");
  } catch (error) {
    // Anything a route did not catch itself (a body that is not JSON, a store that threw): the person gets our
    // sentence, the log gets the detail.
    if (res.headersSent) {
      logFailure("wall", `${req.method} ${req.url} failed after the answer started`, error);
      res.end();
      return;
    }
    sendFailure(res, 500, "Something went wrong on the wall server. Try again in a few minutes. If it keeps failing, report it from Help & support.", "wall", error);
  }
});

server.listen(port, "0.0.0.0", () => {
  if (startSmokeWatch()) console.log("[smoke-watch] watching the agent's smoke checks every 30 min");
  process.stdout.write(`Serving copied timeline at http://localhost:${port}\n`);
  process.stdout.write(
    `Timeline API ready at /api/timeline/flights, /api/timeline/aircraft, /api/timeline/limitations, /api/timeline/sync-status\n`
  );
});
