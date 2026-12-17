# Intake v2 logic (2026-12-13)

Pure functions for the "Flight Intake v2" page: no Leon call, no database, no model. Each is unit-tested with invented
data (`rig/intake/test-v2-logic.mjs`). NOT wired to the page or to any Leon write yet: the design file could not be read
on the day they were written, and a Leon write is proven in Leon's sandbox first. See `docs/intake-v2-leon-plan.md`.

- `attachment-compare.mjs` — 2.2: one attachment's values against the email's, field by field.
- `aircraft-check.mjs` — 2.4: aircraft type and MTOW in the request against Leon's fleet.
- `person-match.mjs` — 2.6: a crew member or passenger against the people Leon already holds.
- `leon-match.mjs` — 2.7: the Leon flights a request may already be, and what an update would change.
