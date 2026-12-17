# Driver applications and private files

This CRM stays on Vercel. Application records and compliance-document metadata
are stored in external Neon PostgreSQL. File bytes are stored in **private**
Vercel Blob, never in the database, browser storage, or the server filesystem.

## Configuration

Server-only variables on Vercel (Production and any other environments used):

- `EXTERNAL_DATABASE_URL`: pooled PostgreSQL connection string for the separate AT CRM database.
- `BLOB_READ_WRITE_TOKEN`: read/write token belonging to the connected private Blob store.
- `DRIVER_APPLICATION_API_KEY`: random secret of at least 32 characters.
- `SESSION_SECRET`: optional separate random signing secret; the application key is used if omitted.

Do not prefix these with `VITE_`, commit them, or put them in API Explorer defaults.
Add the same secrets to the development workspace for local verification.
Tables are created non-destructively on first access; no existing database is replaced.

## External API

All application and upload requests require an `x-api-key` header containing
`DRIVER_APPLICATION_API_KEY`. URL query keys, legacy CRM keys, and browser
storage sessions do not authorize the external ingestion routes.

1. `POST /api/external/driver-files`
   - `Content-Type: application/octet-stream`
   - `x-file-name`: URL-encoded original filename.
   - Body: raw bytes, at most 4 MiB.
   - Accepted formats: PDF, JPEG, PNG, WebP, checked by file signature.
   - Returns 201: `{ id, fileUrl, fileName, fileType, sizeBytes }`.
2. `POST /api/external/driver-applications`
   - `Content-Type: application/json`.
   - Required: `fullName`, `phone`.
   - Optional: `email`, `tlcLicenseNumber`, `fhvLicenseNumber`, `accountId`,
     `vehicleType`, `vehicleMakeModel`, `vehiclePlate`, `vehicleYear`,
     `operatingBoroughs`, `notes` (up to 15,000 chars),
     `automatedCheckStatus` (`passed` | `manual_review` | `failed`),
     `automatedCheckFailures` (`string[]`, up to 30 items),
     `documentExpiryDates` (`{ driver_license?, insurance?, inspection_reg? }` in `YYYY-MM-DD`).
   - Optional `avatarUrl`: an image `fileUrl` returned in step 1.
   - Optional `documents`: `driverLicense`, `insurance`, `registration`, `tlcDiamond`
     with private uploaded file URLs. No arbitrary remote URLs.
   - Returns 201: `{ success: true, driver }` only after the database commits.
   - Status is always `applied`. IDs, dates, identity and initial metrics are server-owned.
   - Driver license, insurance and registration attachments also enter the
     compliance verification queue in the same transaction as the application.
3. `GET /api/external/driver-applications/:id/review`
   - Requires the `x-api-key` header.
   - Returns `{ id, status, rejectionReason?, automatedCheckStatus?, automatedCheckFailures?, verifiedFiles }`.
   - `status` maps CRM `active` → `approved`, `rejected` → `rejected`, all other statuses → `pending_review`.
   - `verifiedFiles` contains `{ docType, fileUrl, expiresOn? }` for every `verified` compliance document on the application.
   - Approving an `app-...` driver via `POST /api/drivers/:id/status` (`{ status: "active" }`) automatically marks all `pending_review` compliance documents for that application as `verified`.
4. `GET /api/driver-files/:id`
   - Requires the same header or a storage session.
   - Streams private file bytes; add `?download=1` for an attachment.
   - The API never exposes a public Blob URL.

Example JSON after uploading:

```json
{
  "fullName": "Driver Applicant",
  "phone": "+1 555 0100",
  "vehicleType": "WAV",
  "avatarUrl": "/api/driver-files/IMAGE_UUID_FROM_UPLOAD",
  "documents": {
    "driverLicense": "/api/driver-files/DOCUMENT_UUID_FROM_UPLOAD"
  }
}
```

## CRM access

Driver and compliance screens request the storage key in a password field.
The server validates it and issues an HttpOnly, SameSite=Strict, eight-hour cookie.
The key is not saved in localStorage or returned by a read endpoint.
This protects the driver/document section independently of the older simulated
employee/Face ID login; it is not a replacement for full CRM employee authentication.
Cookie-authorized writes require a matching Origin header.
`DELETE /api/driver-storage/session` ends storage access.

CRM-created applications support persistent edits, status changes and deletion.
Live operational driver profiles remain controlled by the real Admin Panel;
upstream status updates must succeed before the CRM reports success.
Local applications are not silently converted into upstream profiles by phone-number matching.

Document uploads, replacements and verification persist, including prior file
versions. Concurrent document changes are rejected with 409 instead of silently
overwriting another review.
Deleting an application removes its records and document metadata; stored files
are retained privately. File retention/cleanup is a separate explicit operation.

## Errors and limits

- 400: invalid input, file signature, file reference or vehicle/status value.
- 401: missing/invalid access.
- 403: cross-origin cookie-authorized write.
- 404: missing application, document or file.
- 409: conflicting document change or attempted CRM edit/delete of a live profile.
- 413: file over 4 MiB (Vercel itself may reject larger requests first).
- 503: persistence/storage unavailable. Never treated as a successful save.

The real Admin Panel integration is still used for live driver reads. Upstream
failure can prevent the combined driver screen from refreshing; it does not
delete stored applications or documents.

The external POST is not idempotent: retrying a completed submission creates a
second application. Clients should retain the successful returned ID.

## Verification

`pnpm --filter @workspace/at-crm run lint`

`pnpm --filter @workspace/at-crm run test`

The storage integration tests use the configured Neon and Blob services and
clean up only the synthetic records and files they create. Without configuration
they are skipped. With invalid credentials they fail explicitly.