# Flight Intake v2: what Leon's API offers, and what has to be proven first

Written 2026-12-13 for Part 2 of the December work ("Flight Intake v2"). It answers five questions from Leon's public
API reference (https://apidoc.leonsoftware.com, read that day) and from our own code, and lists what a person must do
before any of it runs against Leon. Nothing in this file was tested with a write: every call below is **from the
docs, not proven**, unless it says "in use today".

Related: [leon-api-reference.md](leon-api-reference.md), [leon-flight-write-path.md](leon-flight-write-path.md).

## What intake does in Leon today

| Step | Call | State |
|---|---|---|
| Create the trip and its flights | `createTrip(trip: TripCreate!)`, then `flightCreate(tripNid, flight)` per further leg | in use |
| Passengers | `passengerList.addPassengersToList` / `savePassengerText`, contacts via `phonebook.personCreate` / `personUpdate` | in use |
| Crew | a note in the flight's OPS notes (`flights.flightListUpdate` with `opsNotes`) | in use |
| Services | the client's words in the OPS notes, marked NOT ACTIONED. **No checklist item, no permit record is created** | in use |
| Cancel | `flightDelete(flightNid)` | in use |

So the report "the Kazakhstan permit, VIP lounge, crew hotel and crew transport were missing" is how the code was
written, on purpose (`agent/lib/intake/send.mjs`: "Checklist statuses: deliberately not set, ever"). Part 2.5 reverses
that decision.

## 1. The service catalogue per operator

- **Call:** `checklist { getAvailableDefinitions(groupId: OPS) { nid label shortLabel section typeId isAutoAddToLeg enableForUse defaultStatus{ checklistStatusId } statuses{ checklistStatusId caption } } }`.
  In use today (`agent/lib/intake/leon-lookup.mjs` `checklistDefinitions()`, cached 10 minutes). Scope
  `GRAPHQL_CHECKLIST_EDIT`.
- It returns the operator's own OPS checklist items: this is "the services Leon offers" for that operator. Items for
  one airport come as separate definitions (for example a handling item for ADEP and one for ADES); the label and the
  section say which. All statuses an operator has: `checklist { fullStatusList }`.
- **Per operator:** intake talks to ONE operator (`LEON_INTAKE_OPR_ID`, else `LEON_OPR_ID`, default `cwy-cwy`) with
  one token. The wall and the passenger viewer already hold a token per operator (`agent/lib/leon-operators.mjs`).
  A catalogue per operator means intake reads through that per-operator client. A daily refresh is a cache with a
  24 h life plus the existing 10-minute one for the page.
- **To build:** a cache table or file per operator (`oprId`, read time, definitions), the agent's suggestion with a
  confidence, and a searchable picker. No Leon write.

## 2. Creating services with the request's words in the remark

- **Call:** `checklist { addOrUpdateOpsItems(flightNid: FlightNid!, checklistItems: [ChecklistItemInput!]!) }`, with
  `ChecklistItemInput { checklistDefinitionNid!, checklistStatusId: String, note: String, files }`. Returns `Boolean`.
  Scope `GRAPHQL_CHECKLIST_OPS_EDIT` and access to the flight. The note is read back as `ChecklistItem.comment`.
- Single-item variants: `opsItemStatusUpdate`, `opsItemNoteUpdate`.
- **Read back after sending:** `flight(flightNid){ checklist{ allItems{ cdNid csId comment } } }` (in use today as
  `flightChecklist()`), and compare with the chosen list. Anything missing is reported.
- **Decision for ops, before building:** which status a created service gets. Leon's defaults are `UNT` (untouched),
  `QSM` (?), `RQS` (requested), `CNF` (confirmed), `NAP`, `REJ`; operators can add their own. The agent must never set
  `CNF`: it has confirmed nothing. Proposal: the definition's own default status, plus the note.
- **Not known:** how these mutations report a refusal (they return a plain `Boolean`); whether adding an item that
  Leon auto-added already keeps its status. Both are sandbox questions.

## 3. Permits, with the country

- **Create:** `flightPermits { createFlightPermit(flightNid: FlightNid!, permitType: LegPermitType!, country: CountryCode!, permit: LegPermitInput!): LegPermit! }`.
  - `LegPermitType` is `landing` or `overflight`.
  - `LegPermitInput { number, validity, entryPoint, exitPoint, supplier, notes, permitStatus, revalidation, shortNotice72h }`:
    **all nine are required**, so a new permit is sent with an empty number, zeros and `permitStatus` (a status id such
    as `RQS`), and the request's words in `notes`.
  - Scope `GRAPHQL_FLIGHT_PERMITS_EDIT` and access to the flight.
- **Several per leg:** one call per country, or the whole list at once with
  `flightPermits { setLandingPermitList(flightNid, permitList: [FlightCountryPermitInput!]!) }` /
  `setOverflightPermitList` (scope `OVERFLIGHT_PERMITS_EDIT`). The list calls **set** the list: they are for an update,
  not for adding one permit.
- **Update / delete:** `updateFlightPermit(legPermitNid, permit)`, `deleteFlightPermit`.
- **Read back:** `Flight.landingPermits` / `Flight.overflightPermits` → `LegPermit { legPermitNid number status permitStatus country{…} type notes … }`.
- **Not known:** the format `CountryCode` takes (the passenger code uses a three-letter code from
  `countriesByWildcard`; assume the same and prove it), and whether our API key has the two permit scopes. Ask Leon
  or read the key's scopes in Leon › Settings › API keys.

## 4. The "NEW flights" notification (2.8)

**Not found.** The public reference has no argument on `createTrip`, `flightCreate`, `TripCreate` or `FlightCreate`
that sends or suppresses a notification, and no mutation that sends Leon's flight-change mail. What exists is
different: `checklist.sendFlightEmail` / `sendTripEmail` send a **checklist item's** e-mail (handling request, permit
request), not the "NEW flights" notice.

What that leaves, in the order to try:
1. **Ask Leon support** how the "NEW flights" notification is triggered for flights created through the API, and
   whether API-created flights are excluded by design. This is the only sure answer.
2. **A sandbox test:** create one trip through the API in the sandbox with the status our send uses (`CONFIRMED`,
   from `INTAKE_LEON_TRIP_STATUS`), and one by hand, and compare what Leon's notification history shows. The cause may
   be the trip status, the trip type (`TripCreate.tripType`, which our send leaves out), or the missing client.
3. If Leon cannot send it for API flights: our own "new flight" mail to the same list (the intake outcome mail exists
   already), agreed with ops. That is a workaround, not what was asked.

## 5. Updating an existing flight (2.7)

- **Flight values:** `flights { flightListUpdate(flightList: [FlightUpdateInput!]!): [Flight!]! }`. In use today for
  the OPS notes only. `FlightUpdateInput` has `flightNid!` and the create fields, all optional: `flightNo`,
  `aircraftNid` (`unsetAircraft`), `startTimeUTC`, `endTimeUTC`, `adepCode`, `adesCode`, `icaoType`, `paxNumber`,
  `opsNotes`, `salesNotes`, `tags`, `altAirport`…  So times, route, aircraft and notes are one call.
  (`flightUpdate` at the top level is deprecated.)
- **Trip values:** `updateTrip(tripNid, trip: TripUpdate!)`.
- **Passengers:** `addPassengersToList` REPLACES the flight's list (seen on the real Leon), so an update sends the whole
  corrected list.
- **Crew:** still a note; real crew assignment is `crewPanel.crew.assign` (scope `GRAPHQL_DUTY_EDIT`), not used.
- **Services and permits:** sections 2 and 3 (`addOrUpdateOpsItems`, `removeOpsItems`, `updateFlightPermit`,
  `deleteFlightPermit`).
- **Finding the flight:** by `flightNid`, or `flightList(filter: { timeInterval, … })` and a match on registration,
  route and a time window; `FlightFilter.tripNumber` and `trip { getTripByTripNumber(tripNumber) }` find a trip by
  its number.
- **Trip number:** `flight { trip { tripNumber } }` (in use since October in the duplicate check; since 2026-12-13
  it is what intake shows a person). `createTrip` can return `tripNumber` directly (the disposable-flight script
  reads it); the send does not ask for it yet, and reads it after the write instead.
- **Not known:** what Leon refuses on a flight that has a journey log, crew on duty or a slot; whether moving a time
  re-triggers handling requests. Sandbox questions.

## The sandbox

- **Address:** `https://<operator>.sandbox.leon.aero`. Leon's docs: it "contains a copy of production data, and it is
  refreshed once a day (03:00 UTC)". A test flight made there is gone the next morning, with no clean-up.
- **In our code:** yes. `LEON_SANDBOX=true` switches both Leon clients to the sandbox address
  (`agent/lib/intake/leon-client.mjs`, `agent/lib/leon-operators.mjs`). `LEON_API_BASE` is the rig's mock only.
- **A sandbox token in our config: no.** No environment file on the server or in the repo names a separate sandbox
  token; `LEON_SANDBOX` is not set on production. Intake reads its token from `LEON_INTAKE_REFRESH_TOKEN`, else
  `LEON_REFRESH_TOKEN`. Whether the production key also works on the sandbox (it is a copy of production) is not
  known and was not tried.

### What a person must do before the sandbox proof can run

1. In Leon, confirm the API key intake uses has: `GRAPHQL_FLIGHT_EDIT`, `GRAPHQL_CHECKLIST_OPS_EDIT`,
   `GRAPHQL_FLIGHT_PERMITS_EDIT` (and `OVERFLIGHT_PERMITS_EDIT` for the list calls), `GRAPHQL_PASSENGER_EDIT`. The
   first and last are in use; the permit and checklist-write scopes have never been used by us.
2. Say which key the sandbox takes: the production key (if Leon copies keys with the data) or a key made in the
   sandbox. Put it in the rig's private inputs, never in the repo.
3. Run the proof with `LEON_SANDBOX=true` and the write phrase typed by a person (the rig refuses a Leon write
   without it; the agent never types it). The proof script to write: create a trip, add two checklist items with
   notes, add a landing and an overflight permit with countries, read all of it back, update the times and one
   service, read back again; print ids, states and counts only.
4. Ask Leon support the question in section 4.
5. Then one real request with ops present (the brief's rule), before the update path is relied on.

## Built already, waiting for the page

Pure logic with unit tests (`agent/lib/intake/v2/`, `rig/intake/test-v2-logic.mjs`), not wired to a write:
attachment against email (2.2), type and MTOW against Leon's fleet (2.4), person matching (2.6), finding the Leon
flights a request may already be and the field-by-field change list (2.7). The fleet read needs MTOW added:
`aircraftList` gives the type today (`acftType{ icao }`); the MTOW field's name on Leon's aircraft type is to be read
from the schema in the sandbox.


## Update 2026-12-16

- **The sandbox takes the intake's own key.** The first proof passed there (services, two permits with countries, one
  passenger, an update of the same flight). `landingPermits` / `overflightPermits` { number permitStatus country{ code } }
  are confirmed; a new permit comes back as `RQS`.
- **Crew is assigned for real** (behind the flag), with the calls read from the reference that day: search
  `crewList{ crewMemberListByWildcard }`, positions `operator{ usedPositionList }`, assign `crewPanel{ crew{ assign } }`,
  take off `crewPanel{ crew{ deleteFromFlight } }`, create `crewMember{ create }`.
- **Leon has no call that lists roles**, and a new crew member needs one (`roleNid`): a person must give its id.
- **MTOW:** `Aircraft.mtow: Int!` with `Aircraft.weightUnit` (`KG` / `LB`). Type default: `AircraftType.defaultMtowInKg`.
- `checklist.removeOpsItems` asks `GRAPHQL_CHECKLIST_SALES_EDIT` in the reference, although it removes OPS items.
- Not proven until the second run of `scripts/leon-sandbox-proof.mjs`: everything about crew, taking off a service or a
  permit, and the MTOW unit.
