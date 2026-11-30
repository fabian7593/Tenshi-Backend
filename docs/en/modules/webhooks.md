# Webhooks

> **Modules covered:** `webhooks`
> **Level:** intermediate  ·  **Reading time:** 12 min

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

A webhook is an HTTP call that **your server makes to someone else's server** when something happens ("a payment succeeded"). The module `webhooks` lets each user register a URL and choose events. When the event happens, Tenshi sends a **signed** `POST` to that URL, through the [queue](queue-and-jobs.md), so it is retried if the receiver is down.

These are **outgoing** webhooks (Tenshi calls you). The webhooks that payment providers send *to* Tenshi are a different thing, covered in [Payments](payments.md).

## 2. A small, complete example

**1. Register an endpoint.** The URL must be public; here the receiver runs on the same machine, which is allowed only because `WEBHOOKS.ALLOWED_HOSTS` lists it (see section 3).

```bash
curl -X POST http://localhost:3000/webhooks/endpoints \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "url": "http://127.0.0.1:62365/hooks/tenshi", "events": ["payment.succeeded", "payment.refunded"], "description": "my CRM" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 457,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
    "url": "http://127.0.0.1:62365/hooks/tenshi",
    "description": "my CRM",
    "events": ["payment.succeeded", "payment.refunded"],
    "is_active": true,
    "created_date": "2026-11-30T00:12:33.000Z",
    "updated_date": "2026-11-30T00:12:33.000Z",
    "secret": "<whsec_...>"
  },
  "info": "Webhook endpoint created. Keep the secret now: it is shown only once"
}
```

| Field | Meaning |
|---|---|
| `events` | What the endpoint wants. `["*"]` means all. Allowed names: `GET /webhooks/events` (the keys of `WEBHOOKS.EVENTS`: `payment.succeeded`, `payment.failed`, `payment.refunded`, `subscription.activated`, `subscription.renewed`, `subscription.past_due`, `subscription.canceled`, `subscription.expired`). |
| `is_active` | Turn it off with `PUT /webhooks/endpoints/:id { "is_active": false }`; pending deliveries are then canceled. |
| `secret` | `whsec_` plus 256 random bits. **Shown only once** (on create and on rotate). Tenshi stores it encrypted; a later `GET` does not return it. |

A private address is refused when you save it (SSRF protection):

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": null,
  "info": "The webhook URL points to a private or local address (10.0.0.5): use a public address, or add the host to WEBHOOKS.ALLOWED_HOSTS if you trust it"
}
```

**2. Send a test event** (a "ping"). It goes through the queue like a real event.

```bash
curl -X POST http://localhost:3000/webhooks/endpoints/457/ping \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 685,
    "endpoint_id": 457,
    "event": "webhook.ping",
    "event_id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK",
    "status": "pending",
    "attempts": 0,
    "response_code": null,
    "duration_ms": null,
    "response_body": null,
    "last_error": null,
    "payload": {
      "id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK",
      "type": "webhook.ping",
      "created_at": "2026-11-30T00:12:33.394Z",
      "data": { "endpointId": 457, "message": "This is a test delivery of Tenshi" }
    },
    "created_date": "2026-11-30T00:12:33.000Z",
    "delivered_at": null
  },
  "info": "Test delivery queued: see its result in the deliveries of the endpoint"
}
```

**3. What the receiver gets.** This is what arrived at the test receiver, as captured:

```
POST /hooks/tenshi
Content-Type: application/json
User-Agent: Tenshi-Webhooks/2.0
Tenshi-Signature: t=1795997553,v1=49892609e68ddf9d75f360b18c9292e56fa6814a4f31d2166644a886e0dd6272
Tenshi-Event: webhook.ping
Tenshi-Delivery: 685
Tenshi-Event-Id: evt_h5eVgRe7UHkqaJFOgPQ6eHAK

{"id":"evt_h5eVgRe7UHkqaJFOgPQ6eHAK","type":"webhook.ping","created_at":"2026-11-30T00:12:33.394Z","data":{"endpointId":457,"message":"This is a test delivery of Tenshi"}}
```

| Part | Meaning |
|---|---|
| Body `id` / `type` / `created_at` / `data` | The **envelope**: the same for every endpoint of one event. `data` is the event payload without the server context (IP, request id never leave the server). |
| `Tenshi-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256>` over `"<t>.<raw body>"` with the endpoint secret. |
| `Tenshi-Event-Id` | Same for repeats of one event: use it to skip duplicates. |
| `Tenshi-Delivery` | The id of this delivery row (see the log below). |

**4. Verify the signature in the receiver.** Use the **raw** body, not a re-serialized JSON:

```ts
import express from "express";
import { verifyWebhookSignature } from "./tenshi/webhooks/WebhookSignature"; // or re-implement it (below)

app.post("/hooks/tenshi", express.raw({ type: "application/json" }), (req, res) => {
    if (!verifyWebhookSignature(req.body, req.header("Tenshi-Signature"), process.env.TENSHI_WEBHOOK_SECRET!)) {
        return res.status(400).send("bad signature");
    }
    const event = JSON.parse(req.body.toString("utf8"));  // { id, type, created_at, data }
    // answer 2xx fast; the same event.id can arrive twice
    res.sendStatus(204);
});
```

In any other language the check is: split the header into `t` and `v1`; compute `HMAC-SHA256(secret, t + "." + rawBody)` as hex; compare with `v1` in **constant time**; reject if `t` is more than 5 minutes old. In the capture the correct secret verifies and a wrong secret (`whsec_wrong`) does not.

**5. See the log of deliveries** with `GET /webhooks/endpoints/457/deliveries`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": 685, "endpoint_id": 457, "event": "webhook.ping", "event_id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK",
      "status": "succeeded",
      "attempts": 1,
      "response_code": 200,
      "duration_ms": 4,
      "response_body": "ok",
      "last_error": null,
      "payload": { "id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK", "type": "webhook.ping", "created_at": "2026-11-30T00:12:33.394Z", "data": { "endpointId": 457, "message": "This is a test delivery of Tenshi" } },
      "created_date": "2026-11-30T00:12:33.000Z",
      "delivered_at": "2026-11-30T00:12:33.000Z"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

`status` is `pending`, `retrying`, `succeeded`, `failed` (gave up) or `canceled`. `response_body` keeps only the first `WEBHOOKS.MAX_RESPONSE_BYTES` of the answer.

**6. Rotate the secret** if it leaked: `POST /webhooks/endpoints/457/rotate_secret` answers the same endpoint object with a **new** `secret` and the info `New signing secret: keep it now, it is shown only once (the old one stopped working)`. A failed delivery can be sent again with `POST /webhooks/deliveries/:id/redeliver` (a new delivery with the same body and the same event id).

| Route | What |
|---|---|
| `GET /webhooks/events` | The events one can subscribe to. |
| `GET/POST /webhooks/endpoints` | List (own, or any with `?user_id=` for the admin) / create. |
| `GET/PUT/DELETE /webhooks/endpoints/:id` | Read / change (`url`, `events`, `description`, `is_active`) / delete with its log. |
| `POST /webhooks/endpoints/:id/rotate_secret`, `.../ping` | New secret / test delivery. |
| `GET /webhooks/endpoints/:id/deliveries` | The log. |
| `POST /webhooks/deliveries/:id/redeliver` | Send again. |

All use the permission module `WEBHOOK` (`CREATE`, `UPDATE`, `DELETE`, `GET_BY_ID`, `GET_ALL`). A user only sees their own endpoints (another user's id answers 404); the admin sees all.

## 3. How it works inside

```mermaid
sequenceDiagram
    participant E as Event bus (payment.succeeded)
    participant D as WebhookDispatcher
    participant Q as Queue (job webhook.deliver)
    participant J as WebhookDeliveryJob
    participant R as Receiver
    E->>D: event + payload
    D->>D: which active endpoints want it? (owner only, admin gets all)
    D->>Q: row in webhook_deliveries + job
    Q->>J: run (retry with backoff on failure)
    J->>J: decrypt secret, check URL, sign body
    J->>R: POST (timeout, no redirects, SSRF-safe connect)
    R-->>J: 2xx = succeeded; anything else = fail
    J->>J: record attempt (status, code, duration)
```

1. **Subscribe.** The module subscribes the dispatcher to every event in `WEBHOOKS.EVENTS` (and again when the config changes, no restart).
2. **Dispatch.** For each active endpoint that listens to the event: one row in `webhook_deliveries` and one queue job `webhook.deliver` (queue name `webhooks`, idempotency key `webhook-delivery:<id>`, `maxAttempts = WEBHOOKS.MAX_ATTEMPTS`).
3. **Who receives what.** An endpoint of the admin gets every event; any other endpoint only events about its own owner (`payload.userId`). Nobody receives another user's payments.
4. **Send.** `tenshi/webhooks/WebhookSender.ts` posts the body with a timeout, **never follows redirects** (a 3xx counts as a failure) and reads only the first bytes of the answer.
5. **Retry.** Status 2xx = `succeeded`. Anything else throws, so the queue retries with exponential backoff. After the last attempt the delivery is `failed` (and the job `dead`). An endpoint deleted or turned off cancels its pending deliveries. A URL refused by the SSRF guard, or a secret that cannot be decrypted, is **not retried** (`PermanentJobError`).

**SSRF guard** (`tenshi/webhooks/SsrfGuard.ts`). SSRF = server-side request forgery: the user chooses the URL but *our server* makes the call, so without care they could aim it at `http://169.254.169.254` (cloud metadata) or `http://localhost:3306`. The guard checks the URL when it is saved **and again at connect time** (`guardedLookup`): the IP that was checked is the IP used, so DNS rebinding cannot swap it. It refuses loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges, also IPv4 hidden inside IPv6, and in production only `https` and no `user:password@`.

**Configuration** (see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `MODULES.webhooks` | `true` | Depends on `queue`. Off: routes answer 404. |
| `WEBHOOKS.EVENTS` | the 8 events above | Events that can be subscribed. |
| `WEBHOOKS.ENCRYPTION_KEY` | dev-only value | Encrypts the endpoint secrets. Set it in production with the env var `TENSHI_WEBHOOKS_ENCRYPTION_KEY`. Empty: endpoints cannot be created (503). Changing it makes old secrets unreadable. |
| `WEBHOOKS.TIMEOUT_MS` | `10000` | Whole-call timeout. |
| `WEBHOOKS.MAX_ATTEMPTS` | `6` | Tries before `failed`. |
| `WEBHOOKS.MAX_RESPONSE_BYTES` | `2048` | How much of the answer is stored. |
| `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` | `"auto"` | `"auto"` = block in production only. |
| `WEBHOOKS.ALLOWED_HOSTS` | `[]` | Hosts allowed even if private (a trusted internal service). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_USER` | `10` | Limit per user. |
| `WEBHOOKS.RETENTION_DAYS` | `30` | The daily job `tenshi:purge-webhook-deliveries` deletes older rows. |

## 4. Why it was built this way

**Decision: deliveries go through the durable queue** instead of calling the receiver inside the request that caused the event. The user's payment must not wait for (or fail because of) a slow third-party server, and the queue gives retries, a lease and a visible `dead` state for free. *Cost:* delivery is **at least once**, so the receiver must skip duplicates with `Tenshi-Event-Id`.

**Decision: HMAC with a timestamp inside the signature** (`t=...,v1=...`, the format Stripe made popular). A signature over the body alone could be copied and replayed forever; with the timestamp inside, the receiver rejects anything older than 5 minutes.

**Decision: the secret is shown once and stored encrypted** (`SecretBox`, bound to the owner). A database leak does not reveal usable secrets, but you cannot recover a lost one: you rotate it.

**Decision: check the SSRF rule twice** (save and connect). *Discarded:* checking only when saving, which a DNS change after saving defeats. *Cost:* a legitimate internal receiver must be listed in `ALLOWED_HOSTS`.

**Decision: no redirects.** A public URL could answer `302 http://10.0.0.5/`; treating any 3xx as a failure closes that door.

## 5. What it protects

- **Forged or tampered webhooks:** HMAC-SHA256 with the endpoint secret; the receiver compares in constant time.
- **Replay:** the timestamp is signed and the tolerance is 5 minutes.
- **SSRF and DNS rebinding:** the double check and no redirects (above).
- **A slow or hostile receiver:** timeout, capped response size, `MAX_ENDPOINTS_PER_USER`.
- **Data leaks between users:** an endpoint gets only events about its owner; another user's endpoint answers 404; the secret is never returned after creation and never logged.
- **Duplicate deliveries:** one job per delivery (idempotency key) and a stable `event_id` for the receiver.
- **Retry storms:** exponential backoff with jitter from the queue; permanent errors skip retries.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/WebhookBasics.test.ts` | `describe('Tenshi-Signature')`: `verifies the body, the secret and the age of the timestamp`. `describe('SSRF guard')`: `refuses loopback, private, link-local, CGNAT, reserved and multicast addresses, also IPv4 inside IPv6`; `the lookup of the connection checks again (no DNS rebinding)`. `describe('the HTTP sender')`: `a 5xx, a redirect, a timeout, a refused connection and an invalid URL are failures`. |
| `test/e2e/Webhooks.e2e.test.ts` | `a ping is signed with the secret of the endpoint; the receiver verifies it`; `an event goes to the endpoints that want it: the owner of the payment and the admin, never another user`; `a receiver that fails is retried until the last attempt; the delivery fails and can be sent again`; `rotating the secret: the old one stops verifying`; `SSRF at the moment of the connection`. |

## 7. For interviews

**Q:** How does the receiver know a webhook really comes from you?
**A:** Each delivery has `Tenshi-Signature: t=<time>,v1=<HMAC-SHA256(secret, "<t>.<raw body>")>`. Only someone with the endpoint secret can produce it. The receiver recomputes it with the raw body and compares in constant time.

**Q:** Why is the timestamp part of the signed text?
**A:** To stop replay attacks. If only the body were signed, an attacker who captured one valid request could resend it forever. With the timestamp signed, the receiver rejects requests older than a few minutes.

**Q:** What is SSRF and how do you prevent it here?
**A:** The server fetches a URL chosen by a user, so they could target internal services. Tenshi refuses private, loopback and link-local addresses both when the URL is saved and at connect time using the already-checked IP (against DNS rebinding), and it never follows redirects.

**Q:** What delivery guarantee do webhooks give?
**A:** At least once. Jobs are retried and a worker can die after sending but before saving the result, so the same event can arrive twice. Receivers must be idempotent, using `Tenshi-Event-Id`.

**Q:** Why not send the webhook directly when the payment succeeds?
**A:** The payment flow would depend on a third-party server's speed and uptime. Writing a delivery row plus a job is fast and local, and the queue handles retries.

## 8. Try it yourself

Run the signature and SSRF unit tests (no database needed):

```bash
npx jest test/unit/WebhookBasics.test.ts
```

Observe `refuses loopback, private, link-local, CGNAT, reserved and multicast addresses, also IPv4 inside IPv6` passing. For the full flow (it needs the test database, see [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/Webhooks.e2e.test.ts --runInBand
```

Read `a ping is signed with the secret of the endpoint; the receiver verifies it`: the test starts a small HTTP receiver, creates an endpoint, pings it, runs the queue and verifies the header with `verifyWebhookSignature`.

---
**Previous:** [Prompts and evals](prompts-and-evals.md) · **Next:** [Uploads (tus), files and imports](uploads.md) · **Index:** [Documentation index](../README.md)
