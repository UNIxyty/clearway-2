# Flight Intake v2: the Leon-side routes the page calls

Written 2026-12-13. The contract between the Intake v2 page and the agent service for everything that reads from or
writes to Leon in Part 2.5–2.8. **Stable: fields are added, never renamed or removed.** Background and what is proven:
[intake-v2-leon-plan.md](intake-v2-leon-plan.md).

All routes are on the agent service under `/api/intake`, behind the same sign-in and grants as the other intake routes.
Every answer is `{ ok: true, … }` or `{ ok: false, error: "<words for a person>", … }` with a fitting HTTP status.

## The flag

`INTAKE_V2_LEON_WRITES` (environment of the agent service; **default off**; on only when exactly `true`).

- Off: every route below that READS works. Every route that would WRITE to Leon answers `409`
  `{ ok: false, flag: false, error: "This is not switched on yet. Nothing was sent to Leon." }`, and the existing send
  works exactly as before (services as words in the OPS notes; people as today).
- On: a created flight also gets its chosen services and permits, the read-back runs, people follow the stored choices,
  and "Update existing flight" is allowed.

`GET /api/intake/v2/state` → `{ ok, writes: boolean, sandbox: boolean, operator: "cwy-cwy" }`. The page reads it once
and hides or disables what the flag forbids (with words, never a dead button).

Everything a person chooses below is stored on the request (`review.v2`), so a reload keeps it. A reprocess of the
request clears it.

## 2.5 Services

### The catalogue
`GET /api/intake/v2/catalogue[?refresh=1]` →
```json
{ "ok": true, "operator": "cwy-cwy", "readAt": "2026-12-13T09:00:00Z", "stale": false,
  "services": [ { "nid": 123, "label": "Handling ADEP", "shortLabel": "HDL", "section": "Handling",
                  "where": "adep" | "ades" | null, "permit": "landing" | "overflight" | null,
                  "defaultStatus": "QSM", "statuses": [ { "id": "RQS", "caption": "Requested" } ] } ],
  "permitTypes": [ "landing", "overflight" ] }
```
Leon's own OPS checklist definitions for the operator, read at most once a day (`refresh=1` reads now). `where` says
the item belongs to one airport. `permit` marks a definition that is the checklist line of a permit: choosing a permit
never uses these lines, it creates a permit RECORD (below). `stale: true` = Leon could not be read and this is the
last copy. "Add service" = pick one `nid` from this list; there is no free text.

### Suggestions
`GET /api/intake/requests/:id/v2/services` →
```json
{ "ok": true, "catalogueReadAt": "…", "legs": [ { "legIndex": 0, "adep": "EVRA", "ades": "UAAA",
  "items": [ {
    "key": "0:svc:2",                     // stable per requested service
    "words": "VIP lounge for 3 pax",      // the request's own words: this goes into the Leon remark
    "source": "request" | "added",
    "suggestion": {                       // null when nothing is close
      "kind": "service", "nid": 123, "label": "VIP lounge ADEP", "where": "adep" | "ades" | null,
      "confidence": 0.82, "level": "high" | "medium" | "low" }
      // or { "kind": "permit", "permitType": "landing" | "overflight",
      //      "country": { "code": "KAZ", "name": "Kazakhstan" } | null, "confidence": 0.9, "level": "high" }
    "alternatives": [ { "nid": 124, "label": "VIP lounge ADES", "where": "ades", "confidence": 0.8 } ],
    "choice": null | { "kind": "service", "nid": 123, "where": "adep" | "ades" | null }
                   | { "kind": "permit", "permitType": "landing", "country": "KAZ" }
                   | { "kind": "none" },   // the person says: not a Leon service (stays in the OPS notes only)
    "needsChoice": true,                  // the person MUST choose before sending
    "why": "The request does not say which airport."   // words for needsChoice, else null
  } ] } ],
  "blocking": 1 }                         // items with needsChoice and no choice
```
`needsChoice` is true when the suggestion is `low`, when an airport-specific service does not say ADEP or ADES, or
when a permit has no country. A `high` or `medium` suggestion with nothing missing counts as chosen unless the person
changes it (`choice` stays null; the send uses the suggestion).

`PUT /api/intake/requests/:id/v2/services` body
`{ "legs": [ { "legIndex": 0, "items": [ { "key": "0:svc:2", "choice": { … } } ], "add": [ { "choice": { "kind": "service", "nid": 130, "where": null }, "words": "" } ], "remove": [ "0:add:1" ] } ] }`
→ the same answer as the GET. Several permits per leg: add one item per country. Only keys named are changed.

`GET /api/intake/v2/countries?q=kaz` → `{ ok, countries: [ { code: "KAZ", name: "Kazakhstan" } ] }` (Leon's list).

## 2.6 Crew and passengers

`GET /api/intake/requests/:id/v2/people` →
```json
{ "ok": true, "legs": [ { "legIndex": 0, "toChoose": 1, "blocking": true, "people": [ {
    "row": 1, "kind": "pax" | "crew",
    "decision": "same_person" | "choose" | "add_new",
    "selected": "c:5512" | null,          // pre-selected only for same_person
    "reason": "One person in Leon has this name, date of birth and passport number.",
    "candidates": [ { "id": "c:5512", "strong": true, "conflicts": [ "passportExpiry" ],
                      "agrees": { "dateOfBirth": "same" | "differs" | "unknown", "passportNumber": "…", "passportExpiry": "…", "nationality": "…" },
                      "masked": { "name": "J••• D••", "dateOfBirth": "19••-••-••", "passport": "•••••123", "nationality": "LVA" } } ],
    "addNew": { "allowed": true, "optional": false },   // optional = crew: may also be skipped
    "choice": null | { "use": "c:5512" } | { "addNew": true } | { "skip": true }
} ] } ] }
```
Candidates are Leon's existing contacts with the same name; ALL of them are listed (Leon holds duplicates). Values are
masked; a reveal goes through the existing `POST /api/intake/requests/:id/people/reveal` (logged as now). Nothing in
this answer is unmasked personal data, and nothing of it is logged.

`PUT /api/intake/requests/:id/v2/people` body `{ "legs": [ { "legIndex": 0, "choices": [ { "row": 1, "kind": "pax", "choice": { "use": "c:5512" } } ] } ] }`
→ the same answer as the GET. With the flag on, a passenger with `decision: "choose"` and no choice is NOT sent (the
send says so); a new contact is created only for `add_new` with no candidate, or an explicit `{ addNew: true }`.

## 2.7 Already in Leon

`GET /api/intake/requests/:id/v2/leon-matches` →
```json
{ "ok": true, "legs": [ { "legIndex": 0, "matches": [ {
    "ref": "f:1a2b…",                    // opaque; never show it
    "by": "leon_id" | "registration_route_time",
    "tripNumber": "11-2026/43" | null, "name": "trip 11-2026/43",   // name is what the page prints
    "hoursApart": 1.0, "flightNo": "CWY101", "std": "…Z", "sta": "…Z", "adep": "EVRA", "ades": "UAAA", "registration": "YL-ABC",
    "changes": [ { "key": "std", "label": "STD", "kind": "value" | "people" | "services", "from": "2026-12-14 15:00Z", "to": "2026-12-14 16:00Z" } ],
    "nothing": false } ] } ] }
```
`changes` is the field-by-field change "Update existing flight" would make for that match (people as counts only).

`POST /api/intake/requests/:id/v2/update/prepare` body `{ "legs": [ { "legIndex": 0, "ref": "f:1a2b…" } ] }` →
`{ ok, confirmation: { token, expiresAt, summary }, legs: [ { legIndex, name, changes } ] }` (flag off → 409).
`POST /api/intake/v2/update/:token/confirm` → `{ ok, accepted: true }`; the page then polls
`GET /api/intake/v2/update/:token` → `{ ok, status: "running" | "done" | "failed", result: <read-back below> }`.
"Not a duplicate · create new" stays the existing route.

## The read-back (after a send and after an update)

Stored on the request as `review.v2.result[legIndex]` and returned by the update status route and by
`GET /api/intake/requests/:id/v2/result` → `{ ok, legs: [ … ] }`:
```json
{ "legIndex": 0, "mode": "create" | "update", "name": "trip 11-2026/43", "at": "…Z",
  "flight": { "state": "in_leon" | "updated" | "not_in_leon" | "unknown", "error": null },
  "services": [ { "key": "0:svc:2", "label": "VIP lounge ADEP", "landed": true, "error": null } ],
  "permits":  [ { "key": "0:svc:4", "permitType": "landing", "country": "KAZ", "landed": true, "number": null, "status": "RQS", "error": null } ],
  "people":   { "pax": { "sent": 3, "reused": 2, "created": 1, "waiting": 0 }, "crew": { "sent": 0, "skipped": 2 } },
  "notLanded": [ "Crew hotel ADES" ],     // what the page must show in red
  "notification": { "state": "not_supported", "words": "Leon's API has no call that sends its NEW flights notice." } }
```
Every Leon write of v2 is also a line in the request's history (stages) and in the audit log, without personal data.

## 2.8 The NEW-flights notification

No API option exists (see the plan). `notification.state` is `not_supported` until Leon answers; the page shows the
words. The field is in the contract so the page need not change when it becomes `sent`.


# Added 2026-12-16 (nothing above changed its name)

Built under the same flag: crew as Leon crew members, crew and passengers on an update, taking off what a corrected
request dropped, and MTOW from Leon's fleet.

## Crew (2.6)

In `GET …/v2/people`, a person with `kind: "crew"` now comes from Leon's CREW list, not from the address book. New fields:
```json
{ "kind": "crew", "candidates": [ { "id": "m:201", … } ],
  "position": { "posNid": 11, "name": "CPT" } | null,   // from the request's role, else the member's own default rating
  "needsPosition": false,                                 // true = the person picks one of leg.positions
  "addNew": { "allowed": false, "optional": true, "needs": ["trigram", "homebase"], "why": "…" | null } }
```
and each leg has `"positions": [ { "posNid": 11, "name": "CPT" } ]`.

Choices (`PUT …/v2/people`): `{ "use": "m:201", "posNid": 11 }` (`posNid` only to change or fill the position),
`{ "addNew": true, "trigram": "FRI", "homebase": "EVRA", "posNid": 11 }`, `{ "skip": true }`.

- Crew who match and have a position are assigned after the create and on an update (published plan, not a draft).
- A crew member without a choice or a position is not assigned and is counted as `waiting`. Crew never blocks a send.
- **Add as new creates a Leon user account** without access to Leon and without an e-mail. Leon demands a role for it and
  has no call that lists roles, so a person sets `INTAKE_LEON_CREW_ROLE_NID` once on the agent; unset, `addNew.allowed`
  is false and `why` says so. Leon may refuse to assign a member without a rating. The agent never gives a rating.

## What an update does to lists (2.7)

`changes` in `leon-matches` and `update/prepare` now also holds:
```json
{ "key": "services", "kind": "services", "added": ["Crew transport"], "removed": ["Catering", "Overflight permit UZB"],
  "stays": [ { "label": "Crew hotel", "why": "Its note was changed in Leon." } ] }
{ "key": "crew", "kind": "people", "from": "2", "to": "2", "added": 1, "removed": 1, "moved": 0, "stays": 0, "created": 1 }
{ "key": "passengers", "kind": "people", "from": "3", "to": "3", "added": 1, "removed": 1, "created": 0 }
```
Each match also has `waiting: { pax, crew } | null` and `partial: null | "<words>"` (Leon could not be read in full: the
list is incomplete and cannot be confirmed).

- **Taken off:** only a service or permit the agent made for THIS request on THIS flight, whose note and status are still
  as the agent left them (a permit: also no number yet). Anything else stays and is in `stays` with the reason.
- An item that was on the flight before the agent is never taken off. If the request also asks for it, our words are added
  under the ones there, and its status is kept.
- A permit of that kind and country already on the flight is not made again.
- **Passengers:** Leon replaces the whole list in one call. `prepare` answers 409 while any passenger needs a choice.
- **Crew:** the agent takes off only crew it assigned itself. `stays` counts the others. They leave only with
  `"removeOtherCrew": true` on the leg in `prepare`, which the page must show as its own tick.
- A request that names no crew or no passengers leaves them as they are.
- The confirmation holds for exactly what was shown: if the request or the flight changed since, nothing is sent.
- If Leon gives no answer to one step, the later steps are not sent and are reported.

The read-back (`result`) gains `removed: [ { label, gone, error } ]`, `stays: [ … ]`, and
`people: { crew: { assigned, wanted, removed, created, waiting, stays, error } | null, pax: { sent, wanted, reused, created, waiting, error } | null }`.
`notLanded` may also hold `"Not removed: …"`, `"Crew"` and `"Passengers"`. On a create `people.pax` is null: the
passengers go with the send itself.

## MTOW (2.4)

The registration field's `aircraft` now has `mtowKg` when Leon holds a weight for the aircraft (`Aircraft.mtow` in its
own `weightUnit`, converted). No weight, or a unit we do not know: the field is left out and nothing is compared.
