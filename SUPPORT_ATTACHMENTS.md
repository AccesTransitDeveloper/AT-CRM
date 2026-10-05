# Support chat attachments

Extends SUPPORT_CHAT_INTEGRATION.md. Existing identity, private-note and polling rules remain unchanged.
Uses the existing external Neon database and **private** Vercel Blob storage.
No credentials belong in Flutter or browser code.

## Upload

`POST /api/external/support/{userType}/{userId}/files`

- Server `x-api-key` authentication; identity must be derived by the sending backend.
- Body: original bytes, `Content-Type: application/octet-stream`.
- Headers: URL-encoded `x-file-name`; stable UUID v4 `x-upload-id`.
- Maximum 4 MiB. JPEG, PNG, WebP, GIF, PDF, UTF-8 TXT/CSV, DOC/DOCX, XLS/XLSX, PPT/PPTX, ZIP.
- Type is checked against file signature and extension. Executables, HTML, JavaScript and SVG are rejected.
- Success 201: `{ id, fileName, fileType, sizeBytes }`.
- Retry the same upload UUID and unchanged bytes/name. Different content with that UUID is 409.

## Send

The creation and message endpoints additionally accept:

```json
{
  "attachmentIds": ["UUID_FROM_UPLOAD"],
  "location": {
    "latitude": 40.7,
    "longitude": -74,
    "accuracyMeters": 8,
    "capturedAt": "2026-10-06T12:00:00Z"
  }
}
```

Up to three distinct attachment IDs per message. Text remains required (e.g. `Shared attachment`
for a media-only message). Location is optional, captured only after the user's explicit action.
The message/request UUID is retained until confirmed delivery. Attachment and location changes
under an already-used UUID are conflicts, not new sends.

Returned messages include `attachments: [{ id, fileName, fileType, sizeBytes }]` and optional
`location`. Internal notes are still omitted from external reads.

## Download

- Client backend: `GET /api/external/support/{userType}/{userId}/files/{fileId}`.
- Staff browser: `GET /api/support/files/{fileId}` with the existing CRM storage session.
- Add `?download=1` for downloads. Images may otherwise be displayed inline.
- Only the owning driver/passenger namespace or authenticated staff can read file bytes.
- No public Blob URLs; no-store responses; Office/archive/text files are download-only.
- Files are not malware-scanned. Do not execute downloaded attachments.

Existing `EXTERNAL_DATABASE_URL`, `BLOB_READ_WRITE_TOKEN`, and `DRIVER_APPLICATION_API_KEY`
configuration is reused. Schema additions are additive (`IF NOT EXISTS`); no existing tables
or documents are deleted. Publish the CRM update before testing attachments.
