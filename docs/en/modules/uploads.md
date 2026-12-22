# Uploads (tus), files and imports

> **Modules covered:** `uploads`, `document`
> **Level:** advanced  ·  **Reading time:** 16 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

A normal upload sends the whole file in one request. If the connection drops at 95 % of a 2 GB file, you start again. The module `uploads` implements the **tus protocol** (an open standard for resumable uploads) inside Tenshi: the client sends the file **in parts**, and after a cut it asks "how many bytes do you have?" and continues from there.

Around that core the modules give you: downloads with **Range** (video players, resumable downloads), **signed URLs** that work without a token for a few minutes, a **CSV importer** with progress and a report of bad rows, and **text extraction** from PDF and DOCX files (to feed the [RAG](embeddings-and-rag.md)). The module `document` is where a finished upload ends up by default (a `documents` row that points to the stored file).

## 2. A small, complete example

All routes need a JWT and an API key, and the permission `upload.create` (clients and admins have it; an application can restrict it).

**Step 0. Ask the server how to upload.** The client reads the chunk size and the largest file allowed for the user's plan:

```bash
curl http://localhost:3000/uploads/settings \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "chunk_size_bytes": 8388608,
    "chunk_size_mb": 8,
    "resumable_threshold_mb": 10,
    "max_file_bytes": 1073741824,
    "max_file_mb": 1024,
    "endpoint": "/uploads/files",
    "provider": "local"
  },
  "info": "Get Entries Successful"
}
```

| Field | Meaning |
|---|---|
| `chunk_size_mb` | Size of each part the client should send (`UPLOADS.CHUNK_SIZE_MB`). |
| `resumable_threshold_mb` | Under this size the client uses the normal one-request upload; above it, tus. |
| `max_file_mb` | The largest file for this user (plan limit `uploads.max_file_mb`, else `UPLOADS.DEFAULT_MAX_FILE_MB`). |
| `endpoint`, `provider` | Where to send tus requests, and where files are stored (`local` or `s3`). |

**Step 1. Create the upload** (87-byte demo file; metadata values are base64):

```bash
curl -i -X POST http://localhost:3000/uploads/files \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Tus-Resumable: 1.0.0" -H "Upload-Length: 87" \
  -H "Upload-Metadata: filename cmVwb3J0LnR4dA==,filetype dGV4dC9wbGFpbg==,name TXkgcmVwb3J0"
```

```
HTTP/1.1 201 Created
Location: /uploads/files/b93ce671e04da111488270d2bf320384
Tus-Resumable: 1.0.0
```

The `Location` ends with the **tus id** (`uploads/<32 hex>`).

**Step 2. Send the first 40 bytes**, then imagine the connection dies:

```bash
curl -i -X PATCH http://localhost:3000/uploads/files/b93ce671e04da111488270d2bf320384 \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Tus-Resumable: 1.0.0" -H "Content-Type: application/offset+octet-stream" \
  -H "Upload-Offset: 0" --data-binary @first-40-bytes.bin
```

```
HTTP/1.1 204 No Content
Upload-Offset: 40
Tus-Resumable: 1.0.0
```

**Step 3. Ask where we are** (this is the resume):

```bash
curl -i -I http://localhost:3000/uploads/files/b93ce671e04da111488270d2bf320384 \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Tus-Resumable: 1.0.0"
```

```
HTTP/1.1 200 OK
Upload-Offset: 40
Upload-Length: 87
Cache-Control: no-store
Tus-Resumable: 1.0.0
```

A part that starts in the wrong place is refused and nothing changes: `PATCH` with `Upload-Offset: 10` answers `409 Upload-Offset conflict`. The client sends the rest from offset 40 and gets `204` with `Upload-Offset: 87`. In real life you do not write this by hand: use `tus-js-client` or Uppy, which implement exactly this loop.

**Step 4. Follow the progress** with `GET /uploads` (mine) or `GET /uploads/:id`. In the middle of the upload:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": 2243,
      "upload_id": "b93ce671e04da111488270d2bf320384",
      "name": "report.txt",
      "content_type": "text/plain",
      "size": 87,
      "bytes_received": 40,
      "percent": 45.98,
      "status": "active",
      "checksum": null,
      "target": "document",
      "target_id": null,
      "error": null,
      "upload_url": "/uploads/files/b93ce671e04da111488270d2bf320384",
      "expires_at": "2026-12-01T00:15:30.000Z",
      "completed_at": null,
      "created_date": "2026-11-30T00:15:30.000Z"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

When the last byte arrives, `GET /uploads/2243` shows `"bytes_received": 87`, `"percent": 100`, `"status": "complete"`, `"target": "document"`, `"target_id": "1473"` (the id of the new `documents` row) and `completed_at` filled. `status` can be `active`, `paused`, `complete`, `expired` or `canceled`. `POST /uploads/:id/pause`, `/resume` and `/cancel` change it (and are audited); pausing answers the same object with `"status": "paused"`.

**Step 5. Download with Range.** The stored file is served with `GET /document/file?id=1473`. A `Range` header gets only the bytes asked for:

```
GET /document/file?id=1473
Range: bytes=0-4

HTTP/1.1 206 Partial Content
Accept-Ranges: bytes
Content-Range: bytes 0-4/87
Content-Length: 5
Content-Type: text/plain

Hello
```

A range beyond the end answers `416` with `Content-Range: bytes */87`. Without `Range` the answer is `200` with `Accept-Ranges: bytes`.

**Step 6. A signed URL** for a link that works for a few minutes without a token (an `<img>` or a video tag, or a link to send by email). The document permission is checked when the URL is **asked for**:

```bash
curl "http://localhost:3000/document/signed_url?id=1473" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "url": "http://localhost:3000/document/signed/MTQ3My4xNzk1OTk4NjMx.di-nxLltyHRLHfCMMDnWsEELBg0ufoeyRB_wHbMmmYQ",
    "expires_at": "2026-11-30T00:30:31.000Z"
  },
  "info": "Get Entry Successful"
}
```

`GET` on that `url` returns the file with `200` (and supports `Range`) with no JWT and no API key. If one character of the token is changed, the answer is:

```json
{
  "status": { "id": 9, "message": "Forbidden", "http_code": 403 },
  "data": null,
  "info": "The download address is not valid"
}
```

An expired token answers `403` too (with "expired" in the message). With S3 the URL is a presigned S3 URL instead.

**Step 7. Checksums.** The client may add `Upload-Checksum: sha256 <base64>` to a part. If it does not match, nothing is saved and the answer is `460 Checksum Mismatch`. For the whole file, send `checksum` (`sha256:<hex>`) in `Upload-Metadata`: it is verified at the end (wrong: the file is deleted and the upload is `canceled` with the reason). If the client sends none, a queue job computes it later.

**Step 8. Import a CSV with progress.** The application registers an importer once (Tenshi never knows your business):

```ts
import { registerCsvImporter } from "@TenshiJS/imports/CsvImporters";

registerCsvImporter({
    name: "contacts",
    columns: [
        { field: "code", header: "code", required: true },
        { field: "name", header: "name", aliases: ["title"], required: true },
        { field: "description", header: "description" },
    ],
    entity: Contact,        // every good row is saved with the repository (tenant filled); or saveBatch(rows, manager)
});
```

Upload `contacts.csv` with tus, then start the import with the upload: its **row id** (`2243` above) or the **id tus gave it** (the end of its address, `b93ce671…`; since 3.1.17, so a client that only made the upload does not need `GET /uploads`). `GET /imports/importers` lists the names (`["contacts"]`). Then:

```bash
curl -X POST http://localhost:3000/imports \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "importer": "contacts", "upload_id": 2246 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 344, "importer": "contacts", "status": "queued", "percent": 0,
    "processed_rows": 0, "imported_rows": 0, "failed_rows": 0,
    "errors": [], "error": null, "started_at": null, "finished_at": null,
    "created_date": "2026-11-30T00:15:32.000Z"
  },
  "info": "Insert Entry Successful"
}
```

The work is a queue job. When it ends, `GET /imports/344` (the file had one row without a name):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 344,
    "importer": "contacts",
    "status": "completed",
    "percent": 100,
    "processed_rows": 4,
    "imported_rows": 3,
    "failed_rows": 1,
    "errors": [ { "line": 4, "errors": ["name is required"] } ],
    "error": null,
    "started_at": "2026-11-30T00:15:32.000Z",
    "finished_at": "2026-11-30T00:15:32.000Z",
    "created_date": "2026-11-30T00:15:32.000Z"
  },
  "info": "Get Entry Successful"
}
```

`line` counts the file lines, with line 1 being the header. A bad row never stops the others.

**Step 8b. The four steps of an import screen (phase 4).** A screen imports in four steps: the file, the columns, a check, the import. The importer gives each column a name a person reads and a line of help, one text or one per language (English when a language has none):

```ts
registerCsvImporter({
    name: "customers",
    label: { en: "customers", es: "clientes" },
    columns: [
        { field: "name", header: "name", label: { en: "Name", es: "Nombre" }, required: true },
        { field: "email", header: "email", aliases: ["mail"], label: "Email",
          hint: { en: "Where the invitation goes", es: "Adónde llega la invitación" } },
    ],
    entity: Customer,
});
```

- `GET /imports/importers/customers` gives it in the language of `Accept-Language`: its `label`, and each column with `field`, `header`, `aliases`, `label`, `hint` and `required`. An unknown name is a 404.
- **The files people really have.** What stands between the columns (a comma, a semicolon, a tab or `|`) is found in the first line of each file, and a file that is not UTF-8 is read with the letters of Windows: the CSV of Excel in Spanish or Portuguese (semicolons, accents of Windows) works as it is. An importer that must take only one says `delimiter: ";"`; `GET /imports/importers/:name` answers it (`null`: any).
- What is wrong with a row comes in the language of the person (`Name is required`, `Falta Nombre`), and never with the message of the database: a repeated row says that there is already one like it.
- `POST /imports/preview` with `{ "importer", "upload_id", "columns" }` **saves nothing**. `columns` says which header of the file fills each field (`{ "email": "Mail" }`, and `""` leaves an optional field out); empty, each field takes the column with its header, one of its aliases, or the name (`label`) it has on the screen, in any language. It reads at most `UPLOADS.IMPORT_PREVIEW_ROWS` rows (`complete: false` when the file has more) and answers:

```json
{
  "headers": ["Name", "Mail"],
  "columns": [
    { "field": "name", "label": "Name", "required": true, "header": "Name" },
    { "field": "email", "label": "Email", "required": false, "header": "Mail" }
  ],
  "missing": [], "rows_checked": 4, "complete": true, "good_rows": 3, "failed_rows": 1,
  "problems": [ { "line": 4, "errors": ["name is required"] } ]
}
```

- `POST /imports` takes the same `columns`; the import keeps them (`columns`) and the name of the file (`file_name`).
- `GET /imports/344/errors.csv` gives the rows with errors as they were in the file, with one more column, `errors`, that says what is wrong (UTF-8 with a BOM, so a spreadsheet opens it well; a cell that a spreadsheet would run as a formula is protected). The person fixes those rows and imports that file again.
- Only the person who started an import, in the same organization, gets its preview, its counts and its rows with errors; anyone else gets 404.
- The import is a task of the person: it shows in `GET /me/jobs` with the name of the file as its title and «120 added, 3 with errors» as its result ([Queue and jobs](queue-and-jobs.md)). An import that fails as a whole (the file has no header the importer knows, for example) is a **failed** task with that reason.

**Step 9. Text of a PDF or DOCX.** `POST /extractions { "upload_id": <row id or tus id> }` queues a job; then `GET /extractions/:id?text=true`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 399, "name": "invoice.pdf", "kind": "pdf", "status": "completed",
    "pages": 1, "characters": 19, "truncated": false, "error": null,
    "created_date": "2026-11-30T00:15:32.000Z",
    "text": "Invoice number 1234"
  },
  "info": "Get Entry Successful"
}
```

The list `GET /extractions` never carries the `text`. In code, `indexExtractedText()` hands the text to the `RagService`.

## 3. How it works inside

```mermaid
sequenceDiagram
    participant C as Client (tus-js-client / Uppy)
    participant T as TusServer (POST/HEAD/PATCH/DELETE)
    participant S as Storage (local folder or S3 multipart)
    participant U as uploads table
    participant G as Target (default: document)
    C->>T: POST create (Upload-Length, metadata)
    T->>U: row active, expires_at
    loop each part
        C->>T: PATCH part + Upload-Offset (+ checksum)
        T->>S: write part
        T->>U: bytes_received, renew expires_at
    end
    T->>G: last byte: run the target
    G-->>U: status complete, target_id
```

**Layers.** `tenshi/uploads/TusServer.ts` wraps the packages `@tus/server` with `@tus/file-store` (local) or `@tus/s3-store` (when `FILE_STORAGE.PROVIDER` is `s3`). There is **no second server**: the routes live in the same Express app and pass through rate limit, API key and JWT, and require `upload.create`. Every request about an existing upload must come from the same user (same organization in multi-tenant mode), otherwise it answers 404.

**What Tenshi adds to tus.**

- **The table `uploads`** (with `data_imports` and `text_extractions`): owner, state, `bytes_received`, `expires_at`, target, checksum. In multi-tenant mode the owner is the organization (`tenantEntities`).
- **Part checksum verified by Tenshi:** the tus 2 stores no longer verify `Upload-Checksum`, so Tenshi reads the part in memory (at most `2 x CHUNK_SIZE_MB`, and it requires `Content-Length`), compares sha1/sha256/sha384/sha512/md5, and answers 460 **before** writing a byte.
- **Plan limit:** `uploads.max_file_mb` in `plan_limits`. It is checked at creation (`413`) and on every part (in case the plan was lowered). `0` means "cannot upload".
- **Cleanup:** the cron job `tenshi:uploads-cleanup` (every 15 minutes) removes the pieces of active or paused uploads past `expires_at` and marks them `expired`. It never touches a `complete` one. Each received part and each `resume` renew the expiry.
- **Targets:** a finished upload runs a **target** (`registerUploadTarget("avatar", async (upload) => ... return id)`). The default is `document`, which creates a `documents` row that points to the same stored file (the tus id `uploads/<hex>` is also `Document.file_name`: nothing is copied). The client chooses another with the metadata `target`.
- **Downloads:** `tenshi/uploads/RangeResponse.ts` answers `200`, `206`, `416` and `HEAD` for local and S3 (`IFileStorage.stat()` and `read(key, range)`). Signed URLs use an HMAC token `<document>.<expiry>` (`tenshi/uploads/SignedDownloads.ts`); with S3 a presigned URL.
- **CSV:** a streaming RFC 4180 parser (`tenshi/imports/CsvParser.ts`), the importer registry, and the job `tenshi:csv-import`. Rows are saved in batches of `IMPORT_BATCH_SIZE`, each batch in **one transaction**; if a batch fails it is retried row by row to point at the bad ones. The same job run twice saves nothing twice.
- **Storage (phase 4):** `GET /uploads/storage` (permission `upload.storage`, of the platform: the super admin) adds up the uploads of the whole platform: the space in use, the files, the uploads in progress, the ten owners that use the most (organizations, or people in an app without them), the limits of `UPLOADS` and the largest file of each plan (`tenshi/uploads/StorageOverview.ts`). Pause, resume and cancel (`POST /uploads/:id/pause|resume|cancel`) take the row id or the id tus gave the upload.
- **Extraction:** the job `tenshi:text-extract` uses `unpdf` (PDF) and `mammoth` (DOCX). Both are optional: without them the extraction ends with the clear error `LIBRARY_MISSING`.

**The `document` module** is the classic CRUD for files in the storage: `POST /document/add` (multipart), `GET /document/get_all`, `GET /document/file`, `GET /document/signed_url`, `GET /document/signed/:token` (public, the token is the credential), and so on. Small files can still use it directly; `RESUMABLE_THRESHOLD_MB` tells the client when to switch to tus.

**Configuration** (`UPLOADS`, hot-reloaded; see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `MODULES.uploads` | `true` | Depends on `document` and `queue`. Off: routes answer 404; data and files stay. |
| `UPLOADS.CHUNK_SIZE_MB` | `8` | Part size the client should use. With S3 it must be at least 5 (checked at start and on reload). |
| `UPLOADS.RESUMABLE_THRESHOLD_MB` | `10` | Under it the client uses the normal upload. |
| `UPLOADS.DEFAULT_MAX_FILE_MB` | `1024` | Limit when the plan has none. |
| `UPLOADS.EXPIRATION_HOURS` | `24` | Time before an unfinished upload expires. |
| `UPLOADS.SIGNED_URL_MINUTES` | `15` | Life of a signed URL. |
| `UPLOADS.SIGNING_SECRET` | `""` | Signs the URLs (env `TENSHI_UPLOADS_SIGNING_SECRET`); empty = derived from the JWT secret. |
| `UPLOADS.IMPORT_BATCH_SIZE` / `IMPORT_MAX_ERRORS` | `500` / `500` | Rows per transaction / most errors kept in the report. |
| `UPLOADS.IMPORT_PREVIEW_ROWS` | `1000` | Rows the check of an import reads before anything is saved (phase 4). |
| `UPLOADS.EXTRACT_MAX_MB` / `EXTRACT_MAX_CHARS` | `50` / `2000000` | Limits of the text extraction. |

**Routes and permissions.** `upload.create | get_all | get_by_id | update | delete` (module `UPLOAD`, clients with scope "own", admins see all inside their organization). The routes are listed in the comment of `tenshi/builtin/uploads/routers/UploadRoutes.ts`. The tus routes are protocol routes marked `noProbe()` and described with `describe()` so they appear in the OpenAPI ([OpenAPI and the generator](openapi-and-generator.md)).

**The logo of a company (2.1l.1).** `POST /organization/branding/logo` takes the `upload_id` of a finished upload of the person in the active company, reads the real type from its bytes (PNG, JPEG or WebP; not SVG), checks 512 KB and 64 to 2048 pixels per side, and **copies** it to `organization-logos/<random>.<ext>` in the same storage. The upload can then be deleted. See [Multi-tenant 3.6](multi-tenant.md#36-branding-and-white-label-21l1).

### The S3 SDK and the checksums

The S3 storage uses the AWS SDK for JavaScript v3. Since version 3.729 the SDK adds a CRC checksum to every request by default, and many S3-compatible services (MinIO, Ceph, R2 and others) do not accept it. When `FILE_STORAGE.AWS.ENDPOINT` is set, Tenshi creates the client with `requestChecksumCalculation` and `responseChecksumValidation` set to `WHEN_REQUIRED`; on AWS itself the defaults of the SDK stay.

## 4. Why it was built this way

**Decision: tus inside Tenshi, with the official packages.** The protocol is a standard with ready clients (`tus-js-client`, Uppy) and well-tested servers. *Discarded:* inventing our own chunk protocol (every client would need custom code) and running a separate tus server (another process to deploy and secure). *Accepted cost:* the packages are ESM and need Node 22.13+ (the minimum of Tenshi), and they are **optional dependencies** ([ADR 0020](../adr/0020-optional-dependencies.md)): without them the routes answer 503 with what to install.

**Decision: Tenshi verifies the checksum itself.** The current tus stores dropped that extension, but corrupted parts are a real risk on mobile networks, so Tenshi does it before saving. *Cost:* the part is held in memory (hence the `2 x CHUNK_SIZE_MB` limit).

**Decision: the user continues only what they started.** Even an admin cannot `PATCH` another user's upload; the admin role can only *see* every upload (inside their organization). The permission scope does not decide this, because the client role has the permission in scope "all".

**Decision: targets, importers and extractors are registries that the app fills.** No business logic inside the framework.

**Decision: the tus id is also the storage key.** One name for the upload, the file and the document: no copy at the end.

**Decision: no generator for this module.** There is no CRUD, only protocol and action routes, so the [generator](openapi-and-generator.md) (see also [ADR 0019](../adr/0019-generator-first.md)) had nothing to scaffold.

## 5. What it protects

- **Wasted bandwidth and lost work:** resume from the exact offset; a wrong offset is a 409 and changes nothing.
- **Corrupted data:** per-part checksum (460) and whole-file checksum (bad file is deleted).
- **Disk and cost abuse:** the plan limit at creation and on every part; abandoned uploads expire and are cleaned.
- **Other users' files:** every request about an upload checks the owner (and organization), answering 404 so that existence is not revealed; document permissions apply when a signed URL is **requested**.
- **Link leaks:** signed URLs are short-lived and tamper-evident (HMAC); an altered or expired token is 403.
- **Half-written imports:** one transaction per batch, a bad row never stops the rest, and a re-run job saves nothing twice.
- **Imports and tasks of other companies (phase 4):** the preview, the import, its rows with errors and its task answer only to the person who started it, in the same organization; anyone else gets 404, and a company admin never lists the jobs of the platform (403).
- **Memory blow-ups:** the CSV is streamed; extraction reads the file in memory but only up to `EXTRACT_MAX_MB`; the text is cut at `EXTRACT_MAX_CHARS` (`truncated: true`).
- **CORS:** `Range` and the tus headers are allowed and exposed, for the allowed origins only.

Known limits: the tus lock is per process (`MemoryLocker`), so in a PM2 cluster two simultaneous `PATCH` of the same upload in different processes would not block each other (a client normally sends one at a time); and a file with no announced checksum is read fully by the job (with S3 that is a download).

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/e2e/Uploads.e2e.test.ts` | `sends a file in parts, resumes from the right offset after a cut and makes a document` (also Range 206/416); `gives a signed address that works without a token until it expires, and refuses an altered or expired one`; `verifies the checksum of each part (tus extension) and refuses a wrong one`; `refuses an upload larger than the limit of the plan, at the creation and on every part`; `cleans up the abandoned uploads ... and never touches a finished one`; `imports a CSV as a job with progress, a report of the bad rows ...`; `extracts the text of a PDF and of a DOCX as a job`. |
| `test/e2e/UploadsS3.e2e.test.ts` | `refuses parts under 5 MB with S3 and says so`; `sends a big file as a multipart upload, resumes it after a cut and serves it with Range` (uses the fake S3 server of `test/support/FakeS3Server.ts`). |
| `test/e2e/UploadsMulti.e2e.test.ts` | `the organization A neither sees nor continues nor changes the uploads of the organization B`. |
| `test/e2e/FilesImportsTasksMulti.e2e.test.ts` | `an import in four steps: the columns, the preview, the import with the matched columns, the counts`; `the rows with errors download as a CSV: the row as it was, with what is wrong`; `REQUIRED: the company B never sees or touches the uploads, imports or tasks of the company A`; `pause, resume and cancel work with the id tus gave the upload`. |
| `test/unit/ImportsAndTasks.test.ts` | `describe('the columns a person matches')`; `describe('the preview of an import')`; `describe('the file of the rows with errors')` (a cell never runs as a formula). |
| `test/unit/UploadsHelpers.test.ts` | `describe('decideRange')`; `describe('signed downloads')`; `describe('CsvParser')` (quotes, CRLF, pieces of any size); `describe('CSV importers')`; `describe('the tus packages are optional')`. |
| `test/unit/TextExtraction.test.ts` | `reads the text and the pages of a PDF`; `says a damaged PDF or DOCX cannot be read`. |

## 7. For interviews

**Q:** How does a resumable upload work?
**A:** With tus, the client creates an upload and sends parts with `PATCH` and an `Upload-Offset`. After a failure it sends `HEAD` to learn the server's offset and continues from there. The server rejects a part that starts at the wrong offset with 409, so parts can never be written twice or out of order.

**Q:** What is an HTTP Range request and why do downloads need it?
**A:** `Range: bytes=a-b` asks for part of a file; the server answers `206 Partial Content` with `Content-Range`. Video players and download managers use it to seek and resume. If the range starts after the end the answer is `416`.

**Q:** Why signed URLs?
**A:** An `<img>` tag or an email link cannot send an `Authorization` header. A signed URL carries a short-lived HMAC token for one document, so access is granted at the moment the URL is requested (with the normal permission checks) and expires on its own.

**Q:** How do you import a big CSV without blocking the request or half-saving it?
**A:** The request only creates an import row and a queue job. The job streams the file, validates each row, and saves rows in batches, one transaction per batch. Bad rows are reported with their line number and do not stop the rest; running the job again does not save rows twice.

**Q:** How do you keep a third-party library optional?
**A:** It is listed in `optionalDependencies` and loaded with `require` only when the feature runs. If it is missing, the feature answers with a clear message (`LIBRARY_MISSING`, or a 503 for tus) and the rest of the framework works.

## 8. Try it yourself

Run the end-to-end test of uploads (it needs the test database, see [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/Uploads.e2e.test.ts --runInBand
```

Find `sends a file in parts, resumes from the right offset after a cut and makes a document`. Observe the sequence: `PATCH` with 40 bytes, `HEAD` answering `Upload-Offset: 40`, a `PATCH` with a wrong offset answering `409`, and the final `PATCH` that makes the upload `complete` and creates the document. For a no-database check of the Range logic run `npx jest test/unit/UploadsHelpers.test.ts -t decideRange`.

---
**Previous:** [Webhooks](webhooks.md) · **Next:** [OpenAPI, Postman and the TypeScript client](openapi-and-generator.md) · **Index:** [Documentation index](../README.md)
