# AT MTA → CRM

## Status and boundaries

The existing MTA/Brokers tab now reads the real AT MTA service at
`https://mta-accessibletransit.com/api`. Its `/marketplace` page is not an API.
Authenticated read access has been verified; production trips were not changed
for testing. Publication of these CRM changes requires separate approval.

The contract supplied by the owner documents workspace handlers; some additions
may not yet be published upstream. Missing confirmation fields are shown as
unknown, never fabricated.

MTA is a separate source. Records are not inserted into the Admin Panel order
collection or matched by incidental numeric IDs. The persistent source key is
`at_mta:trip:<internal-trip-id>`; `brokerTripId` and `atOrderId` are retained.
Driver assignment uses numeric `driver.id`, while trip `assignedDriverId` joins
to the driver's string `externalDriverId`. Ambiguous joins return no participant,
never another driver's phone/location.

## Configuration

On the CRM server configure:

- `MTA_ADMIN_PASSWORD`: the AT MTA integration/admin password.
- `MTA_CRM_STAFF_PASSWORD`: a different CRM dispatcher password, at least 16 characters.
- `SESSION_SECRET`: the CRM session-signing secret.

Values are secrets: do not commit, log, put in `VITE_*`, or send in chat.
Configure these on the CRM Vercel project too before publishing. Replit
development secrets are not proof of Vercel production configuration.
Existing Neon, Blob and other Admin Panel settings are unchanged.

The server authenticates to AT MTA using `POST /auth/login`, keeps its
`connect.sid` in memory and checks the upstream identity via `/auth/me`.
Only the pinned HTTPS origin is used and redirects are rejected.
An upstream restart can expire the session. Reads reconnect once; writes
are never automatically replayed.

The MTA workspace requires a separate staff login. The browser enters only the
CRM dispatcher password in its masked input; it is cleared after submit,
not stored locally. CRM then issues its own HttpOnly, SameSite=Strict,
eight-hour signed cookie scoped to `/api/mta`. Upstream cookies and credentials
never appear in response JSON. The integration password is never a staff login,
and configuring equal passwords is rejected. Changing the CRM staff password invalidates
CRM MTA cookies. The demo CRM role and mobile driver API key do not grant access.
Writes/login check same-origin; wrong-password attempts are throttled per server
instance. This is shared restricted CRM dispatcher access, not individual employee identity or upstream administrator access.

## CRM API

All responses use `Cache-Control: private, no-store`.

| Method | CRM path | Behavior |
| --- | --- | --- |
| POST | `/api/mta/access` | `{password}` → staff cookie; verifies integration authentication |
| DELETE | `/api/mta/access` | Clears the browser's staff cookie, not other users' upstream sessions |
| GET | `/api/mta/trips?limit=25&offset=0&status=booked&broker=…` | Trip page plus real MTA drivers, timestamps, nextOffset and pollIntervalMs |
| GET | `/api/mta/trips/:id` | `{trip, driver, receivedAt}`; matching participant and explicitly allowlisted operational fields |
| POST | `/api/mta/trips/:id/assign` | `{driver_id: <internal numeric ID>}` |
| POST | `/api/mta/trips/:id/rematch` | Requeues a pending/offered trip; matching is asynchronous |
| PATCH | `/api/mta/trips/:id/status` | `{status}`; supported dispatcher transitions only |

Trip IDs are positive integers. Limit is 1–100; default 50. Offset is 0–1,000,000.
Upstream lists use offset/limit, not a total count or cursor. Duplicate internal
IDs in a page are collapsed; raw page length determines nextOffset. Concurrent
upstream edits can shift offset pages; there is no promise of a frozen snapshot.
Unknown statuses are displayed but never offered mutation controls.

Driver replacement is not supported after booking. Allowed actions:

- `pending_match` / `offered`: assign, rematch, cancel.
- `booked`: mark driver arrived or cancel.
- `driver_arrived`: start or cancel.
- `trip_started`: complete.
- Completed/cancelled trips: no dispatcher writes.

The CRM freshly checks trip state before writing, rejects unexpected body
fields, and verifies the returned trip/participant by reading upstream after
success. Conflicts and authorization failures are visible. A timeout, malformed
success response, or contradictory result is `MTA_WRITE_OUTCOME_UNKNOWN`:
do not assume failure or repeat the write; refresh and reconcile first.
There is a per-instance in-flight guard, but upstream has no idempotency key or
full versioned transition contract. This does not provide global exactly-once
semantics against other upstream clients.

## Freshness, GPS and safety

The view refreshes once per minute while visible, with a bounded outage backoff
up to five minutes; it aborts stale reads and does not overlap mutations.
Reads are coalesced and briefly cached server-side (five seconds). No
long-running worker is required on Vercel. There is no documented webhook or
incremental update API. Outages show an explicit stale/error state, never seeded
broker trips. Returning to the view/reloading reads the upstream source again.

GPS is the driver's **current** position, with `locationUpdatedAt`. Offline,
missing-time or older-than-two-minute locations are marked stale. It is not
historical trip-location evidence. Route pickup/dropoff coordinates are not
passenger GPS; this API does not provide passenger GPS.

Passenger/driver contacts, license/vehicle and consent/document-readiness data
remain visible to authenticated MTA staff. Confidential push endpoints, broker
callback URLs/secrets and financial commission data are excluded server-side.
The arbitrary `brokerData` payload is never sent to the browser; future broker
fields require a specific allowlisted projection, not a key-name blacklist.
Operational fare and cash copay remain; missing amounts are unknown, not zero.
Local `booked` is not broker confirmation: partner confirmation has its own
status/error/attempt time, and missing fields remain unknown.

Existing SOS APIs and their participant/privacy rules are unchanged. For a
verified cross-system relation use explicit `atOrderId`/external driver IDs;
do not silently substitute MTA numeric trip IDs for existing app SOS IDs.

## Verification / release

- MTA contract tests use an isolated fake upstream, including state changes,
  duplicates, expired auth, conflicts, ambiguous outcomes and secret redaction.
- Browser dispatch tests must intercept writes with synthetic fixtures. Never
  assign/cancel/complete real passenger trips merely to exercise the UI.
- Before release verify Vercel secret existence without exposing values.
- After an approved release verify the CRM's custom domain serves the new build,
  staff login/read access, and that older Admin Panel/SOS routes still work.
- Do not request payment-edit or payment-breakdown methods from this workspace:
  commission belongs only in Finance; adding real MTA financial reports is
  separate work with proper Finance access controls.
