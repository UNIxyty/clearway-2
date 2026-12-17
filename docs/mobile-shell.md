# The phone shell (`/m`)

Mobile Stage 2 (2026-10-18), from the Claude Design project's `mobile-portal-spec.md`. The portal hosts the phone:
one shell at `/m` with a 56 px app bar, the page, and a tab bar — **Wall · Flights · Intake · Agent · More**
(Intake and Agent only for people the Ops Agent is enabled for; Intake carries the needs-you count). **More** is a
sheet listing every other page by section, from the same `topicsForRole` the desktop sidebar uses; a page that has
a phone counterpart (`M_ROUTES` in `components/m/PhoneShell.tsx`) opens it, the rest open the desktop page in the
phone's browser. Tier 3 pages (a grid or a runner that needs a wide screen — only Permissions so far) are marked
**Desk** and get one honest screen in Stage 3.

## One breakpoint

`PHONE_MAX_WIDTH = 768` in `components/m/viewport.ts`, the wall's own `BP.phoneWide = 767` with the other sign. Under
it the Tier 1 desktop pages send the person to their counterpart, once, after the first measurement
(`components/m/PhoneRedirect.tsx`: `/agent` → `/m/agent`, `/agent/intake` → `/m/intake`, `/aip` → `/m/airport`,
`/aip/<ICAO>` → `/m/airport/<ICAO>`), and the ops-room display at `/digital-wall/timeline` sends a **signed-in person** on a
phone-sized screen, upright or sideways, to the phone app at `/digital-wall/phone/`
(`opsboard-react/src/components/mobile/ResponsiveWall.jsx`).
Who is asking decides, not the orientation: a **registered screen** — one with a device
token, `AuthGate`'s `deviceMode`, or one still waiting to be paired — stays on the display at any size, because a
small screen mounted sideways in an ops room is a wall, not a phone; with no session and the backend unreachable
nobody is redirected. A screen that is phone-sized gets the mini timeline sideways (design A6) and the reduced
timeline upright; a tablet keeps the tablet layout. At or above the breakpoint the `/m`
pages still work, as a 430 px column, and the desktop pages keep their own layout — nothing redirects the other way.

## The Wall tab leads to the phone app (v3, 2026-11-13)

`/m` is the portal, on portal tokens. The wall on a phone is not a portal page and is no longer framed by one: it is
the wall app's own phone surface at `/digital-wall/phone/` (`opsboard-react/src/phone/`, from the v3 design), one app
for staff and for clients. The old addresses only lead there and keep the flight they named: `/m/wall`,
`/m/wall?flight=<oprId:nid>` and `/m/wall/<id>` (`app/m/wall/`), and a signed-in person on a phone at
`/digital-wall/timeline/` (with `?flight=`, with an old tab name `#notam` `#limits` `#important` `#more`, or inside
the old frame `?in=m`, where the top window is replaced). It is one direction and never goes back; a registered screen
stays on the display at any size and orientation. The rest of `/m` (Flights, Important, NOTAM check, the agent)
stays the portal and links into the phone app.

The phone app has its own tokens (`--c-*` on `[data-cw3]`, `src/phone/tokens.css`). Nothing under `src/phone/` reads a
`--cw-*`, `--tl-*` or `--mw-*` token except `pages/console-embed.css`, which lends the console's pages the phone's
values where they are shown inside the app. It sets no `data-theme`; it follows the theme chosen on this device
(`cw-theme`: Light, Dark or the system's), which the old phone wall did not.

Opening a flight makes no history entry and leaves the address alone; a page (Settings, Account, a staff page) is one
step of Back. Staff reach NOTAM check, Limits, Important and More (Operators, Aircraft, CAA details, Reports, Wall
settings, Service status, Notifications, and the links to the portal's pages) and Settings from the rail's Menu, and
Airport info from the rail. Account is a section of Settings. A client has Timeline, Flights and Settings and nothing of
the staff's: no checks, no limitations, no documents, no Airport info and no AIP button; the Services row only with
their Service status switch, from the filtered list. The staff code is not downloaded for them.

Phone v4 (December 2026): a tap on an airport opens the Airport sheet (METAR, TAF, NOTAMs in force; staff also the
stored AD 2 PDF); Flightradar24 replaces the map (`src/phone/core/flags.js` `LIVE_MAP` brings the map back); the Flights
list shows Day, Week or All. That choice and the recent airports are kept on the account (the wall's
`/api/phone/prefs`, `data/phone-prefs.json`).

The wall's pages only read the sign-in cookie. `services/session.js` asks the portal's `/api/auth/keep` to renew it when
the phone comes back to the foreground and every four minutes while it is open, so a locked phone comes back signed in.

What is the phone's own, stored per person on that phone (`cw3-phone-prefs:<email>`; a list the old phone wall kept
under `mw-phone-prefs:<email>` is taken over once): the world clocks, the view and range it opens in, keep-awake and
which flight events make a notification. A client's start page and their operator and aircraft filter are kept on
the account instead (`/api/client/prefs`), so another phone shows the same.

## The facts are shared, not copied

The ops-room display is the authority. The phone wall is its own smaller thing and may show less, but what it shows
must be the same fact: `shared/wall-facts.mjs` holds the status rules (`statusFromFlight`, `STATUS_LABEL`,
`STATUS_TOKEN`), the time arithmetic (`flightTimes`: what counts as the departure and arrival time, ETD/CTOT/STD and
ETA/LDG, deltas, overdue), the marker and check keys (`markerKeysOf`, `openChecksOf`, `CHECK_KEYS`). The display's
`mapFlight` (`opsboard-react/src/services/timelineApi.js`) and `FlightPill` are built from it; the phone's
`lib/m/wall.ts` imports the same module. The display was proven pixel-identical before and after the move
(`rig/.scratch/display-baseline.mjs`). Change a rule there and both change; a rule that exists in only one place is a
bug.

The phone reads the wall's own API on the same origin (`/digital-wall/api/...`, cookie auth): the board as the display
fetches it, `notam-check/today` for the NOTAM sign, `flights/normalized` for the Flights list, `flight-checks` and
`notam-check/ack` to mark. It holds no data of its own and has no time overrides: there is no Edit on a phone flight;
the wall holds no overrides either.

## Pages (Tier 1)

| Page | Data | Loading · empty · error |
| --- | --- | --- |
| `/digital-wall/phone/` (the phone app; `/m/wall` leads here) | the board as the display fetches it; Timeline (6H · 12H · DAY, the now-line at one sixth of the width in each) or the Flights list; operator and aircraft filter; flight events seen this session | grey rows · a plain empty window with a way to widen, or "it is the filter" · failed with nothing held, or the last good board dimmed under a banner |
| `/digital-wall/phone/?flight=<id>` | one flight: status, times, airports (Weather · NOTAMs), the map, and for staff the service status (`/api/flight-services`), PAX through the shared viewer, limitations, the five checks in a grid with one "Mark checked" at the foot (the check sheets are read-only) | grey blocks · "This flight is no longer on the schedule" · each sheet fails on its own |
| `/m/flights`, `/m/flights/[id]` | every cached flight, by UTC day, search over callsign / reg / airport / trip | row skeleton · "No flights on …" / "Nothing matches" · error with Try again |
| `/m/intake`, `[id]`, `[id]/leg/[n]`, `[id]/confirm` | the intake API as the desktop uses it (`intakeApi`); the question first, answered from the list; legs with issues; the existing `ConfirmDialog` | card/row skeleton · "Nothing needs you" · error with Try again |
| `/m/agent` | `useThread`, the same composer, suggestions; context from `?icao=` / `?flight=` or the wall | the thread · suggestions · the failed send is said in the thread and the composer stays |
| `/m/airport`, `/m/airport/[icao]` | `/api/search`, `/api/notams`, `/api/weather`, `/api/aip/resolve`; NOTAM categories from the wall's rules; "Only during <flight>" ±1 h from the board | each source loads and fails on its own; the AD 2 copy on paper with the date it was fetched, never a promise of a refresh |

Marking from the phone is the wall's own model: Weather, Important, CAA and Limitations are per flight per cycle
(`wall.flights.check`); NOTAMs are per airport per Riga day (`wall.notam.ack`), the same acknowledgement as the NOTAM
Check page, so marking EETN's NOTAMs from one flight marks them for every flight at EETN today. No undo, as on the
wall.

## Tier 2 and Tier 3 (Stage 3, 2026-10-20)

Tier 2 — "readable and operable, nothing cut off" — is built from four patterns in `components/m/tier2.tsx`, chosen
per page as the design did (`mobile-tier2-data.js` › `kind`): a **list** that opens a detail (rows ≥ 60 px with one
trailing item: a meta time, a tone badge, a 44 px action, a 44 px call button, or a chevron), **cards** with a
severity edge, **blocks** (the dashboard), and **form** (grouped settings rows with 48 × 28 toggles, a chevron, or a
lock for read-only rows; a status card and an outlined danger button for Maintenance). No page uses a table. Loading
is shared (six row skeletons); every page carries its own empty and error copy, and Try again. The detail of a list
page is the same route with `?id=`, so the back button is the app bar's. Data comes through one hook
(`lib/m/t2.ts` › `useResource`: the portal's, the agent's and the wall's routes, a poll that keeps the last good
answer through a failure, errors through `ShownError`/`shownText`); writes through `useAction` with the same
permission gates as the desk — the server decides, the phone only draws what the person may do.

| Phone route | Desk page | Pattern | Writes from the phone |
| --- | --- | --- | --- |
| `/m/dashboard` | Dashboard | blocks | — (layout is set on a desk) |
| `/m/service-status` | Service status | list → detail | — (edited at /admin/service-status) |
| `/m/hidden-airports` | Hidden airports | list | Show again |
| `/m/notam-check` | NOTAM check (console) | list by to-check / checked | Mark checked (`wall.notam.ack`); a row opens the Tier 1 airport page |
| `/m/operators` | Operators | list → detail | pause / resume the sync, fetch flights again |
| `/m/aircraft` | Aircraft | list (search) → detail | shown on the wall |
| `/m/limitations` | Limitations | list by airport / country / flight → detail | on / off |
| `/m/important` | Important | cards → detail | on / off |
| `/m/caa` | CAA details | list (call button) → detail | call, email |
| `/m/webhooks` | Webhooks | list → detail | trigger on / off, re-register |
| `/m/wall-settings` | Wall settings (console) | form, with the room's preview | the markers the wall shows; approve a waiting screen |
| `/m/reports` | Reports (console) | list → detail; New report form | create |
| `/m/history` | Agent history | list by day (search) | — (opens the thread in /m/agent) |
| `/m/knowledge` | Knowledge base | list → detail | approve / reject (developers) |
| `/m/activity` | Activity log | list by day, filter chips | — |
| `/m/agent-settings` | Agent settings | form | your own toggles; capabilities (admins); routing read-only |
| `/m/mailbox` | Agent mailbox | list → detail (readers) | ignore / un-ignore / reprocess / read as a request |
| `/m/help`, `/m/help/[ref]` | Help & support | list → thread; Ask a person form | create a thread, reply |
| `/m/inbox` | Developer inbox | list by status → the same thread page | reply, change status |
| `/m/users` | Users | list → detail | approve, make / remove admin, password reset |
| `/m/maintenance` | Maintenance | form (Tier 1 care) | off with the typed OFF, on |
| `/m/agent-sites` | Agent sites | list → detail | approve / decline, revoke |
| `/m/profile` | Profile | form | name, email (with confirmation), password reset, sign out |
| `/m/settings` | Settings | form | theme, motion, start page |

**Tier 3** — Permissions, the debug runner, the component sheet — is one honest screen each at `/m/desk/[id]`
(`components/m/HonestScreen.tsx`): what the page is, why it needs room, "Back to <section>" and "Email me the link"
(a mail to yourself with the desk address), and not one disabled button. The More sheet marks Permissions **Desk**;
the debug runner and the component sheet are not in the nav at all, as on a desk.

### Deliberate differences from the Tier 2 design
- **No Clients page** until Stage 5 builds it; the design's row exists, the product's page does not.
- **No Passenger manifest page**: on a desk it is the `/manifest` command in the agent's composer, which the phone's
  Ops Agent already has.
- **Settings has no "Use the wall's colours", "Text size" or "Notifications"**: the first was the design's open
  question 2 and loses to the one-theme rule; the other two do not exist in the product. Table density is a desk
  setting and is not shown.
- **Desk-only on purpose**: uploading to the knowledge base, changing a report's status, the Mailbox page's email
  bodies with personal values revealed (logged on a desk), help attachments and screenshots, writing limitations / notices / CAA entries,
  renaming or revoking a screen, the wall's colours, font and sizes.
- **The wall-settings preview** draws only the colours the room has set (`settings.colors`); with none set it says the
  wall runs on its shipped palette rather than drawing that palette from the wall's files.

### Checks
`node --env-file=.env.rig rig/mobile/tier2-check.mjs`: every Tier 2 page in both themes and its first detail, the
three honest screens (a way back, the desk link, no disabled button), each page's loading / empty / error by its own
route, the More sheet's routes and the Desk tag, and asking a person from the phone creating a thread that opens.

### The original email on an intake request (2026-10-20)
Flight intake is Tier 1, and reviewing a request means reading the email it came from. Anyone who confirms a flight
to Leon must be able to read what the client asked for — a prerequisite, not a privilege. So the agent has one
narrow endpoint, `GET /api/intake/requests/:id/email`: that request's one email, in text, personal values masked
exactly as the mailbox shows them to a reader, logged (`intake.email_read`). Not the mailbox — no other message, no
thread; the mailbox's reader gate is untouched. It rides on its own action, **intake.requests.email**, on by default
for everyone who may review intake (migration `0026_intake-email-read.sql`) so an admin can take it away
deliberately in the grid.

Both the desk's drawer (`intake-drawer.tsx`) and the phone's **Original email** page (`/m/intake/[id]/email`:
headers and attachments from the request, the body from that endpoint) read through it, and both refuse rather
than confirm blind: the desk's confirm bar and the phone's confirm step offer **Read the original email first** —
a button that opens it, not a disabled one — until the email was read on this device in this session
(`lib/intake-email-read.ts`, sessionStorage). Before this the desk had allowed a blind confirm since the feature
existed; the phone screen forced the question.

## The passenger viewer (Stage 4, 2026-10-20)

One implementation, two places: `shared/passenger-viewer.jsx` (plain React on the portal's tokens) is rendered by the
phone's `/m/flights/[id]/passengers` and by the wall console's Flights panel (Show names). Behind it, two narrow
endpoints on the agent (`agent/lib/passengers/api.mjs`), reading Leon with the flight's operator's credentials as
the passenger manifest does, asking for no more than is shown:

- `GET /api/flights/<oprId:nid>/passengers` — row, SURNAME, given names, nationality, sex. **No document field is in
  this payload**: not masked, absent. Plain agent access.
- `POST /api/flights/<oprId:nid>/passengers/<contactNid>/reveal` — one passenger's **date of birth, document
  country, document number, expiry** (place of birth is not fetched), gated by **intake.people.reveal** — the action
  intake already has, not a second one — and logged (`intake.personal_revealed`: the flight, the row, the counts;
  never a value). **Copy all details** calls it again and so is logged again.

The rules it keeps: masked by default; one passenger at a time (the phone's document covers the list, the desk's
expands in the row, opening another closes the first); fetched on reveal, never hidden by CSS; nothing of a passenger
in a URL, a log row or an error message; the view closes itself after **30 s** — intake's and the mailbox's reveals
were brought from 60 to the same 30 (no place keeps 60); the watermark carries **the viewer's name and the UTC time**,
and the screen says so once ("Your name and the time are on this view"); when the app leaves the foreground names
blur and any open document closes ("Hidden while you were away" · Show names); a role without the permission sees
names and no Hold / Show, and the strip says why.

Two rules keep a quiet harvest visible (the decision of 2026-10-20):
- **a stop** — 40 reveals per person per 10 minutes across flights, answered 429 and logged once
  (`intake.personal_reveal_limited`); well clear of a person checking a whole manifest against a GenDec;
- **a signal** — reveals on **more than three different flights** within 10 minutes write one extra row,
  `intake.personal_reveal_burst`, once per window, naming the flights and the count. A whole flight checked end to
  end writes nothing extra: the individual rows already say what happened, and a signal that fires on routine work
  stops being read.

Both counts come from the audit log itself, so a restart forgets nothing. The check (`rig/mobile/pax-check.mjs`)
asserts on the list's **response body** and on the **page source** before any reveal — no document field, none of the
rig's fake passport numbers or dates of birth — then the hold, the cover, the watermark, the 30 s, Copy all as a
reveal, away, no permission, a refused reveal, the burst row, the stop, and the console panel the same way.

## Tokens

The Wall tab's inside is the wall's, `--mw-*` (above). Everything else in `/m`: `shared/mobile-tokens.css` (`--mx-*`): the shell, the now-line, the search mark, the five check chips, paper. Loaded
after the portal's tokens and never redefines a `--cw-*` token; `tailwind.config.ts` exposes them as `mx.*`. The
phone follows the portal's one stored theme choice (`cw-theme`) and motion choice (`cw-motion`), like every portal
page — docs/portal-tokens.md.

## Deliberate differences from the spec

- **No Edit of times on a phone flight.** The wall holds no overrides, so the phone cannot either.
- **The October phone wall's departures from its design** (the room's font and colours rather than the phone's, the
  shared passenger viewer rather than masked cards, notifications from this session only, clocks reordered by arrows,
  no plain-English NOTAM summary, no TAF): `design/mobile-wall/README.md`. That build was replaced by the phone app
  (v3, 2026-11-13), which has the phone's own colours and follows the device's theme.
- **The display's redirect asks who, not which way up** (decided 2026-10-19): a person on a phone-sized screen goes
  to the phone app (`/digital-wall/phone/`; before v3, `/m/wall`) in either orientation; a registered screen never does.
- **The shared composer's icon buttons are 30–36 px on a desk.** On a phone a scoped rule makes every composer
  button 44 px and hides the keyboard hint for voice; the composer itself is unchanged.

## Checks

`node --env-file=.env.rig rig/mobile/tier1-check.mjs` (the rig behind `:3999`, the wall dist built): every page above
at 390 × 844 in light and in dark — no horizontal overflow (nothing past the edge unless an ancestor scrolls or clips
sideways), every target ≥ 44 px, no page error, photographed at 2× to `rig/.scratch/shots/m-*.png`; each page's
loading, empty and error state by holding, emptying or failing its own route; the redirects at 390 and not at 1024;
the display redirect for a person upright and sideways (to the phone app), and not for a registered screen; the facts
(the phone app's flight shows the times and status `shared/wall-facts.mjs` computes from the wall's data).

`node --env-file=.env.rig rig/mobile/phone-v3-check.mjs` (staff, the rig behind `:3999`; needs
`rig/.scratch/display-dist`, the wall built at `/digital-wall/timeline/`; the runner builds it): the source rule (no
portal, timeline or old phone token under `src/phone/`); every old address leads to the phone app once and a
registered screen stays on the display; the timeline and the flight as the old phone wall behaved (rows, ranges,
filter, notifications, loading, failed, not live and empty states, the clocks, keep-awake; the open flight, its
airports, passengers and documents, limitations, the Flightradar24 link, service status, the five checks and Mark checked, a deep
link and a flight that is gone); every staff page and sheet reached by taps; what is kept on the phone; a part that
breaks says "This part failed." with Reload while the rest works; and every screen at 390 and 360 px, light and dark:
no overlap, nothing cut off, 44 px targets, fields of 16 px or more, zoom not blocked, everything scrolls.
`node --env-file=.env.rig rig/mobile/phone-v3-client-check.mjs` (a client, the sign-in shell `:3989`): only the
granted aircraft; a flight outside the grants reads like one that never was; no staff control, word or request (every
file and API path the browser asked for is looked at); the switches (weather, NOTAMs, flight radar, passenger names) each take
their part away; the start page and the filter are saved on the account; `?view=flights` and `#account` are
honoured and staff page names ignored; the support address shows when the setting has one; the same phone rules on
every client screen. Both use `rig/mobile/phone-v3-lib.mjs`. `rig/stage1-check.mjs` § 6 holds the phone app to the
no-portal-token rule.
