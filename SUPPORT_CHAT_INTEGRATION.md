# Support messenger integration

This is a backend-to-backend API for the driver and passenger applications.
The CRM remains on Vercel; chats and messages persist in its existing external Neon database.
The new endpoints require publishing this update before using the production URL.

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
Each message has `id`, `sequence`, `senderRole`, `senderName`, `content`, `timestamp`.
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