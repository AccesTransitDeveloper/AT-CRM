# Support messenger integration

This is a backend-to-backend API for the driver and passenger applications.
The CRM remains on Vercel; chats and messages persist in its existing external Neon database.
The API supports text messages, private file attachments and static location messages.

## Identity and authentication

Base URL: `https://www.at-crm.net`.
Staff messenger page: `https://www.at-crm.net/support` (CRM storage session required).
Every request requires `x-api-key: <DRIVER_APPLICATION_API_KEY>`.
Reuse the existing server secret; do not copy the database or Blob credentials into the sending app.
Never put this key in frontend code, localStorage, URLs, or logs.

Your app's backend MUST authenticate its user and derive `userType` and `userId` from its
authenticated session. Never trust a customer-supplied ID or role. The CRM trusts that backend,
not knowledge of an ID. `userId` is your actual stable driver/customer ID, represented as a
string, URL-encoded in the path; driver and passenger IDs have separate namespaces.
`42` as a driver and `42` as a passenger cannot access each other's conversations.
The CRM does not guess identities from phone numbers or automatically create upstream accounts.

## API

Prefix for a driver: `/api/external/support/driver/{driverId}/chats`.
Prefix for a passenger: `/api/external/support/passenger/{clientId}/chats`.

1. **POST prefix** — create a conversation with the first message:

```json
{
  "userName": "Customer name",
  "userContact": "+1 718 555 0100",
  "message": "My driver is late and I have been waiting for 30 minutes",
  "relatedOrderId": "ORDER_ID_IF_KNOWN",
  "requestId": "UNIQUE_UUID_FOR_THIS_NEW_CHAT"
}
```

`userName` and `message` are required. Contact and order are optional.
JSON requests use `Content-Type: application/json`.
Success: **201**, a persisted chat object containing `id` (`chat-...`), `userId`, `userType`,
`ticketNumber`, `category`, `priority`, `status`, `messages`, `hasMoreMessages`, `unreadByClient`,
and timestamps. Save its `id`.
Reusing the same `requestId` with identical identity and first message returns the original chat.
Reusing it with different content returns **409**. Do not change the key on an ambiguous timeout.

2. **GET prefix** — list only this user's chats. Each item includes the last public message,
status, category and unread support-reply count. Message history is loaded using step 3.

3. **GET prefix/{chatId}** — latest 100 public messages in chronological order.
Each message has `id`, `sequence`, `senderRole`, `senderName`, `content`, `timestamp`,
`attachments` (an array, empty for text-only messages), and optional `location`.
If `hasMoreMessages` is true, request
`prefix/{chatId}?before={oldestLoadedSequence}` for older messages. Merge by message ID.

4. **POST prefix/{chatId}/messages** — send a message:

```json
{
  "content": "Please tell me when my driver will arrive",
  "clientMessageId": "UNIQUE_UUID_FOR_THIS_MESSAGE"
}
```

Success: **201**, the updated chat.
Reuse the UUID for retries of the same content. Different content with the same UUID returns **409**.
Sender role is determined by the authenticated backend's route; clients cannot impersonate support.
A client message reopens a resolved/closed conversation.

5. **POST prefix/{chatId}/read** — acknowledge only messages actually displayed:

```json
{ "throughSequence": 123 }
```

Use the highest displayed message sequence. Success: **200**, `{ "success": true }`.
Do not mark unread messages the user has not yet seen.

## First-message classification and UI

The category is inferred on the server from the first message using Russian/English
keyword rules, not a paid AI model. Unrecognized text is `other`; support can correct it.
Categories: `fare_dispute`, `trip_delay`, `vehicle_condition`, `app_issue`, `mta_dispatch`,
`account_access`, `documents`, `safety`, `other`.
Statuses: `open`, `in_progress`, `resolved`, `closed`.
CRM support can change category, status, priority, assignee and add private internal notes.
**Internal notes are never returned by the external endpoints, including list previews.**

Create a "Support / Messenger" route in your application with a conversation list, messages,
and composer. Poll the open conversation about every five seconds and refresh the list on
mount/return, or use the same interval while the list is visible. Stop polling when unmounted.
There is no WebSocket/SSE dependency; Vercel-compatible HTTP polling delivers new replies.
Preserve drafts on failures; prevent double-clicks; show sent state only after successful response.
Persist request/message UUIDs until an unambiguous result so retries do not duplicate messages.

Errors: **400** invalid fields/cursor or message over 4000 characters; **401** missing/invalid key;
**404** chat does not exist or belongs to another identity; **409** idempotency conflict;
**503** storage unavailable. No success fallback or fake local chat.

Staff API (CRM storage cookie or server key):
`GET/POST /api/support/tickets`, `GET/PUT /api/support/tickets/{id}`,
`POST /api/support/tickets/{id}/messages`, `POST /api/support/tickets/{id}/read`.
Staff replies accept `isInternalNote`; updates accept status/category/priority/assignedTo.
When staff creates a chat in the CRM, the opening message is authored by support,
not impersonated as a client. Application-created first messages are authored by
the driver/passenger, as derived from their authenticated backend route.
Old `/api/tickets` routes now use the same durable authenticated storage.

## Photos, documents and other files

Files persist in the CRM's existing **private Vercel Blob** store. Only metadata persists in
Neon; raw bytes and Blob credentials are never included in chat responses.

Create or select a chat first. Upload each file separately:

**POST prefix/{chatId}/attachments**

- `Content-Type: application/octet-stream`
- `x-file-name: <encodeURIComponent(original filename)>`
- `x-upload-id: <stable UUID for this file upload>` (recommended for retries)
- Request body: raw file bytes, **not** multipart or base64.
- Maximum **4 MiB (4,194,304 bytes) per file**, **5 attachments per message**.
- Accepted extensions: JPG/JPEG, PNG, GIF, WebP, HEIC/HEIF, AVIF, PDF, TXT, CSV,
  DOC/DOCX, XLS/XLSX, PPT/PPTX, ODT/ODS, ZIP, 7Z, RAR, MP3, WAV, M4A, OGG,
  MP4, MOV, WebM. Executables and active web formats (HTML/SVG/JS) are rejected.
- **201** on upload, **200** on identical retry, **409** if the upload UUID is
  reused with different bytes/name, **413** for oversized files.
- Response: `{ "id": "file-UUID", "fileName": "photo.jpg", "mimeType": "image/jpeg", "size": 12345 }`.

Then send **POST prefix/{chatId}/messages**:

```json
{
  "content": "Photo from the trip",
  "attachmentIds": ["file-UUID"],
  "clientMessageId": "STABLE_MESSAGE_UUID"
}
```

`content` may be omitted or empty if there is an attachment or location. A successful upload
is **not** a sent message: show sent state only after this second request succeeds.
Keep uploaded file IDs and both UUIDs across retries. Retrying a message UUID with changed
text, attachment IDs/order, location, or note visibility returns **409**.
Files must belong to the same chat and the uploading sender role; arbitrary file URLs
or another user's attachments cannot be sent.

To display or download: **GET prefix/{chatId}/attachments/{fileId}**, with `x-api-key`.
Add `?download=1` to force a download. The sending app must proxy this through its
authenticated backend to its own browser/native client; never put the API key in a
browser URL or an image tag. Signature-validated JPG/PNG/GIF/WebP can be rendered inline;
other formats download. Do not treat HEIC/AVIF as a guaranteed browser preview.

Message `attachments` contain the same metadata as the upload response. Private notes'
files cannot be accessed by clients, including by guessing a file ID or copying a staff
download URL. Staff routes have the same upload/download suffix under
`/api/support/tickets/{chatId}` and use the existing staff cookie.

## Location

Send a static location in **POST prefix/{chatId}/messages**:

```json
{
  "content": "",
  "location": { "latitude": 40.7128, "longitude": -74.0060, "label": "Pickup point" },
  "clientMessageId": "STABLE_MESSAGE_UUID"
}
```

Latitude/longitude must be finite JSON numbers in [-90,90] and [-180,180].
The existing application payload's optional `accuracyMeters` and `capturedAt` fields are
also accepted and preserved (finite nonnegative accuracy up to 100000; a valid ISO timestamp).
Label is optional, up to 200 characters. A message can contain text, files and location together.
Locations persist with the message and are visible to both sides (unless in a staff private note).
Display coordinates and a map link, e.g. `https://www.google.com/maps?q=40.7128,-74.0060`.
Request device location only after the user explicitly chooses to share it; support manual
coordinates when device permission is denied. This is a one-time point, **not live tracking**.

### Existing application upload contract

The identity-scoped endpoints introduced by the parallel application integration remain supported:
`POST /api/external/support/{userType}/{userId}/files` and
`GET /api/external/support/{userType}/{userId}/files/{fileId}`.
They upload before chat creation, accept the original stable UUID v4 header and return
`fileType`/`sizeBytes` as well as `mimeType`/`size`. Their UUID IDs can be passed to
chat creation or message `attachmentIds`. Staff can read them at `/api/support/files/{fileId}`.
Existing message metadata using either field naming convention renders in the CRM.
The chat-scoped endpoints above are recommended for new integrations and staff-only drafts.
Do not execute attachments: no antivirus scan is performed.