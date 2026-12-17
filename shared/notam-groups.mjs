// The NOTAM alert categories as shipped (the OPS keyword filter's defaults): coloured groups of whole-token terms and
// bounded wildcard patterns. Moved here from digital-wall/lib/notam-rules.mjs on 2026-12-13 so the pages that cannot
// read ops' live rules (/api/alerts/rules is ops' own: the client view, the portal's airport page) colour the same
// trigger words in the same colours (shared/wx-keywords.mjs). The wall edits a copy at runtime; these are the defaults.
// Plain data and strings: no imports, so the wall server, the wall app, the portal and node tests all load it.

// Wildcard runway patterns — must catch all three real-world forms:
//   RWY06R/24L CLSD                          (no space after RWY)
//   RWY 06L/24R SHALL BE TEMPORARILY CLSD    (words between designator and CLSD)
//   RWY 11/29 CLSD                           (spaces, direct)
const RWY_DESIGNATOR = "RWY\\s*[0-9]{2}[LRC]?(?:/[0-9]{2}[LRC]?)?";
export const RWY_CLOSED_PATTERN = `${RWY_DESIGNATOR}[^.;\\n]{0,80}?\\b(?:CLSD|CLOSED)\\b`;
export const RWY_AVAILABLE_PATTERN = `${RWY_DESIGNATOR}[^.;\\n]{0,80}?\\b(?:AVBL|AVAILABLE)\\b`;
export const RWY_BARE_PATTERN = `\\b${RWY_DESIGNATOR}\\b`;
export const RUNWAY_BARE_PATTERN = "\\bRUNWAY\\s*[0-9]{2}[LRC]?\\b";

// Default OPS filter. "RESTRICITON" is intentional — the misspelling appears
// in real feeds.
export const DEFAULT_NOTAM_GROUPS = [
  {
    group: "Closure / prohibition",
    color: "#e5484d",
    terms: [
      "ADCLSD", "CLOSED", "CLSD", "CLOSED DUE TO WIP", "DANGER", "WIP",
      "WORK IN PROGRESS", "INOP", "NOT AVAILABLE", "NOT AVBL",
      "OUT OF SERVICE", "U/S", "UNSERVICEABLE", "UNSERVICEABLE DUE TO MAINT",
      "SUSPENDED", "PROHIBITED", "FORBIDDEN", "NOT ALLOWED",
      "AD NOT TO BE PLANNED", "AD NOT AVBL AS ALTN", "TWY CLOSED",
    ],
    patterns: [RWY_CLOSED_PATTERN],
  },
  {
    group: "Restriction / conditional",
    color: "#ea8a4e",
    terms: [
      "PPR", "SLOT", "SLOTS", "RESTRICTION", "RESTRICITON", "RESTRICTIONS",
      "CUSTOMS", "MANDATORY", "MILITARY", "ALT", "ALTERNATE", "ALTN", "DIV",
      "PARK", "PARKING", "PKG", "PKNG", "FUEL", "RFF",
    ],
    patterns: [],
  },
  {
    group: "Availability",
    color: "#16a34a",
    terms: ["AVAILABLE", "AVBL", "ACTIVE", "ACTIVATED"],
    patterns: [RWY_AVAILABLE_PATTERN],
  },
  {
    group: "Runway / taxiway / infra",
    color: "#2563eb",
    terms: ["RWY", "RUNWAY", "TWY"],
    patterns: [RWY_BARE_PATTERN, RUNWAY_BARE_PATTERN],
  },
  {
    group: "Other / info",
    color: "#6c7079",
    terms: [],
    patterns: [],
  },
];
