# Customer support push outbox

The existing support PostgreSQL schema gains `crm_support_push_outbox` and an
AFTER INSERT trigger. Only new public dispatcher replies to passenger tickets
enqueue events. The trigger is inside the message transaction, including replies
with attachments or location and no text. Internal notes, customers' own messages
and driver conversations are excluded.

The separate Core server polls these **server-key-only**, no-store routes:

- `GET /api/external/support/push-events`
- `GET /api/external/support/push-events/:messageId`
- `POST /api/external/support/push-events/:messageId/accepted`

Ownership is read from the ticket. Events contain IDs and sequence only, never
text, filenames, coordinates, private attachment URLs or FCM tokens.
Closed/resolved, read and seven-day-old events are suppressed. Accepted denotes
Firebase acceptance, not proof of delivery/read.

Use the existing `DRIVER_APPLICATION_API_KEY`. Configure its same value as
`SUPPORT_CRM_API_KEY` in Core's secure server settings, never in a client.
No new Firebase credentials or project are needed in CRM.

The workspace verifier `scripts/check-support-push-sql.mjs` tests actual schema
SQL in an isolated temporary PostgreSQL cluster without using CRM database secrets.
Physical device/release checklist is in Core's `SUPPORT_PUSH_SETUP.md`.
