# Audit and logs

> **Modules covered:** `audit`, `logs`
> **Level:** intermediate  ·  **Reading time:** 11 min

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

The **audit** answers "who did what, when and from where?". It is a table (`audit_logs`) with one row per important action, and a read-only route for the administrator.

The **logs** answer "what happened inside the server?". They are the technical record: errors, tracking of logins, messages from the front end. Both modules are core: they are always on.

## 2. A small, complete example

An administrator renames a list item (a UDC row, see [Platform](platform.md)). Nobody calls the audit module: the generic service publishes an event, and the audit listens. Then the administrator reads the trail.

**Step 1, a change** (the request id is optional; if you send `X-Request-Id` with 8 to 64 safe characters Tenshi keeps it, otherwise it creates one):

```bash
curl -X PUT "http://localhost:3000/udc/edit?id=1791" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Clothes" }'
```

**Step 2, read the audit:**

```bash
curl "http://localhost:3000/audit?action=entity.updated&entity=UnitDynamicCentral&size=1&page=1" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": {
    "id": 1,
    "message": "Success",
    "http_code": 200
  },
  "data": [
    {
      "id": 35749,
      "created_date": "2026-11-30T00:08:36.000Z",
      "action": "entity.updated",
      "actor_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "actor_role": "d506c833-e99f-4333-a5ed-219c06682df2",
      "entity": "UnitDynamicCentral",
      "entity_id": "1791",
      "is_security": false,
      "changes": {
        "name": {
          "from": "Clothing",
          "to": "Clothes"
        }
      },
      "ip_address": "127.0.0.1",
      "request_id": "7c48aa81-adcf-456a-8439-cee5724180ec"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": {
    "total": 1,
    "page": 1,
    "size": 1,
    "total_pages": 1
  }
}
```

| Field | Meaning |
|---|---|
| `action` | The event name, always `module.action` style: `entity.updated`, `user.logged_in`, `payment.refunded`. |
| `actor_id`, `actor_role` | Who did it: the user id and the role code of the token. `null` for the system (a job). |
| `actor` | Who did it, in words: `{ "id", "name", "email" }`. `null` for the system, or when the account no longer exists. |
| `entity`, `entity_id` | What it was done to. |
| `about` | The person or the thing it was done to, in words, when it has a name: `{ "kind", "name", "email" }` (`kind` is `person`, `company`, `role`, `plan` or `other`). |
| `company`, `role` | The name of the company and the name of the role the row talks about, or `null`. |
| `is_security` | `true` for the events that cannot be switched off (see below). |
| `changes` | What changed, as `{ "from", "to" }` per field. Sensitive fields are `"***"`. |
| `ip_address` | The IP of the request. |
| `request_id` | The id of the request (`X-Request-Id`): all the rows of one request share it. |
| `pagination` | Like every list: `total`, `page`, `size`, `total_pages`. |

**Step 3, only the security events** (here, logins):

```bash
curl "http://localhost:3000/audit?security=true&action=user.logged_in&size=1&page=1" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": 35747,
      "created_date": "2026-11-30T00:08:36.000Z",
      "action": "user.logged_in",
      "actor_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "actor_role": null,
      "entity": "User",
      "entity_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "is_security": true,
      "changes": { "method": "password", "provider": null, "two_factor": false },
      "ip_address": "127.0.0.1",
      "request_id": "cf24dbd2-32bd-4630-8e81-9906ac29cd4b"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 1, "total_pages": 1 }
}
```

**The logs module** is different: it is for technical messages. The front end can add one, and the administrator can filter them.

```bash
curl -X POST http://localhost:3000/log/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "method": "checkout", "class": "CartPage", "message": "button clicked", "type": "INFO", "environment": "docs" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 16877,
    "method": "checkout",
    "class": "CartPage",
    "type": "INFO",
    "action": null,
    "https": null,
    "message": "docs-w4-mx2ifhcz button clicked",
    "data": null,
    "created_date": "2026-11-30T00:08:37.000Z",
    "environment": "docs",
    "ip_address": null,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf"
  },
  "info": "Insert Entry Successful"
}
```

(The `message` shows a run prefix because it was captured by a test.) Reading them back with `GET /log/get_by_filters?environment=docs&size=1&page=1` answers the same fields, with two extra ones (`platform`, `device_information`). One thing to know: the stored procedure that lists the logs returns its rows inside an extra array, so `data` is `[[ { ...log } ]]` and there is no `pagination` block.

## 3. How it works inside

**The audit is never called by the endpoints.** The flow:

```mermaid
flowchart LR
    A[Endpoint] --> B[GenericService]
    B -->|publishes entity.updated| C[EventBus]
    C -->|after the commit| D[AuditSubscribers]
    D --> E[recordAudit]
    E --> F[(audit_logs)]
    G[GET /audit] --> F
```

1. A service changes data and publishes an event (`entity.created`, `user.logged_in`, `role.permissions_changed`...). Inside a [transaction](../core/transactions-and-concurrency.md) the event waits for the commit, so a rollback leaves no audit row.
2. `tenshi/audit/AuditSubscribers.ts` has one mapping per event: it chooses the `entity`, `entity_id`, `actor` and `changes` fields. Events of other modules that are declared as `auditedActions` use a generic mapping: the payload without the context.
3. `recordAudit` (`tenshi/audit/AuditRecorder.ts`) builds the row: it masks the sensitive fields, cuts texts to the column size (`changes` to 16 000 characters), and inserts it. The subscribers are "sync": the row exists before the client gets its answer.
4. `recordAudit` **never throws**. If the row cannot be written, the failure goes to the logs table and the request goes on. Failing the request because of an audit problem would turn a small incident into an outage.

**Mandatory audit.** `AUDIT.ENABLED=false` switches off only the rows that are neither security events nor declared actions (the generic `entity.*` rows and a few others, such as `user.registered`). Two kinds of row are always written:

| Kind | Where it is defined | Retention |
|---|---|---|
| Security events | `tenshi/audit/SecurityEvents.ts` (`SECURITY_AUDIT_ACTIONS`), stored with `is_security = 1` | `AUDIT.SECURITY_RETENTION_DAYS` |
| Declared actions | `auditedActions` in `defineModule` of each module | `AUDIT.RETENTION_DAYS` |

The security list includes logins (right and wrong), logouts, revoked sessions, 2FA on and off, password changes, role and permission changes, `config.changed`, `module.enabled` and `module.disabled`, manual payment approvals and refunds, `privacy.data_exported` and `privacy.account_deleted`, the organization events and `tenant.bypassed`.

**Naming.** Every audited action is `module.action` in lower case (`payment.refunded`, `consent.granted`). A test checks that the names declared by the modules are the same as the events they publish.

**Configuration** (see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `AUDIT.ENABLED` | `true` | Generic `entity.*` rows. Security and declared actions ignore it. |
| `AUDIT.MASK_FIELDS` | `password, token, secret, api_key, apikey, authorization, code_hash, cookie, two_factor_*` | A name with `*` at the end matches by prefix; any other entry matches if the field name contains it. |
| `AUDIT.RETENTION_DAYS` | `365` | Rows older than this are deleted (0 keeps them forever). |
| `AUDIT.SECURITY_RETENTION_DAYS` | `730` | Security rows. Never less than the previous key; 0 keeps them forever. |
| `LOG.LOG_SERVER`, `LOG.LOG_DATABASE`, `LOG.LOG_TRACEABILLITY`, `LOG.LOG_FILE`, `LOG.LOG_MIDDLEWARE` | see `tenshi-config.json` | What the logs record and where. |

**Retention.** The daily job `tenshi:purge-audit-logs` (03:40) deletes in batches of 5 000 rows, so a big table never holds a long lock. In a cluster only the first process runs it.

**Routes and permissions**

| Route | Permission | Notes |
|---|---|---|
| `GET /audit` | `audit.get_all` (administrator only) | Filters: `user_id`, `actor_id`, `action`, `entity`, `entity_id`, `request_id`, `security=true\|false`, `person` (part of a name or an email: what they did and what was done to their account), `topic` (`access`, `accounts`, `roles`, `companies`, `money`, `ai`, `platform`, `data`; another one is a 400), `from`, `to` (a day like `2026-12-20`, which as `to` counts whole, or ISO 8601; an invalid date is a 400), `page`, `size`. Newest first. |

**Example.** Somebody writes to support: "yesterday I could still see the users, today I cannot". Ask for what happened to that person with the roles, without knowing the name of any event:

```bash
curl "http://localhost:3000/audit?person=ana@example.com&topic=roles&from=2026-12-19&to=2026-12-20" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

The row says who changed it (`actor.name`), whose role it was (`about.name`) and which role they have now (`role`).

**The other routes of this module**

| Route | Permission | Notes |
|---|---|---|
| `POST /log/add` | role module `LOG` | Required: `method`, `class`, `message`. |
| `GET /log/get_by_filters` | role module `LOG` | Filters: `environment`, `user_id`, `type`, `page`, `size`. |
| `GET /logs` | `log.get_all` (platform: never the admin of a company) | For the Logs screen of the super admin. Filters: `from`, `to` (a day like `2026-12-20` is the whole day, or ISO 8601), `level` (`error`, `warning`, `info`), `q` (a text in the message, method, class or action), `starts` (with `q`: beginnings of messages that count as found too, one per line; the web says the everyday messages in the language of the person and sends which ones hold the words searched), `person` (an email or a name, or part of them, or a user id), `routine` (`true` brings also the automatic tasks that ended well, left out because they run every minute; one that failed is always there), `page`, `size`. Newest first, with `pagination`. Each row: the level, the message, the person it was about (name and email) and its technical details apart. A bad date or level is a 400 with `reason`. |

**The level of a log line.** The table has no column for it, so `GET /logs` reads it from the type and the HTTP status: **error** is the type `ERROR` (or `SERVICE_UNAVAILABLE`, `BAD_GATEWAY`, `AI_UNAVAILABLE`) or a status of 500 or more; **warning** is the type `WARN` or a refusal (`UNAUTHORIZED`, `NOT_FOUND`, `VALIDATIONS`... or a status from 400 to 499); **info** is the rest (a sign-in, a job, a success). Example: the owner of a SaaS gets a complaint "I cannot pay"; they open Logs, write the email of the person, choose "Errors" and see the failed charge of 10:42 with its details folded.

**Log versus audit.**

| | Log (`logs`) | Audit (`audit_logs`) |
|---|---|---|
| Question | What went wrong or happened in the server? | Who did what? |
| Written by | Code (`insertLogBackend`), the front end, the request tracking | Event subscribers only |
| Audience | Developers and operations | Security, support and compliance |
| In a rollback | Written outside the transaction on purpose: the log of an error survives | Dropped with the transaction: nobody audits what did not happen |
| Retention | None by default (the table grows; plan a cleanup) | Daily job, longer for security events |
| Secrets | Masked by `maskSecretsForLog` (tokens, password hashes) and cut to the column size | Masked by field name (`AUDIT.MASK_FIELDS`) |

## 4. Why it was built this way

- **Decision:** the audit listens to events instead of being called from each endpoint, and its security core is mandatory. A new module gets audit by publishing an event or by declaring `auditedActions` (see [ADR 0008](../adr/0008-modules-as-single-source-of-truth.md): the module declaration is the single source of truth).
- **Discarded alternative:** an `audit()` call in every controller. It is easy to forget one, and the one you forget is the sensitive one. Another discarded idea: letting the whole audit be switched off with one flag, which would let a bad configuration hide a login attack.
- **Accepted cost:** the audit is eventually tied to the event names. If a module publishes the event with another name, no row appears; that is why a convention test compares the names. Also, a row that cannot be written is only reported (never fails the request): in a real outage you may lose rows, and that was chosen over losing availability.
- **Retention:** security rows are kept longer because investigations after an incident often reach back months.

## 5. What it protects

- **Accountability:** every login, role change, refund, configuration reload and module switch has an actor, an IP and a request id.
- **Secrets:** passwords, tokens and 2FA columns become `"***"` before they reach the table. A test checks that no bcrypt hash appears in the rows.
- **Tampering by switching off:** `AUDIT.ENABLED=false` cannot hide a security event.
- **Privacy:** the audit is kept when an account is deleted, but anonymized (see [Privacy](privacy.md)).
- **Big tables:** the purge runs in batches.
- **Common mistakes avoided:** logging a whole user object (use ids), writing the audit inside the controller (use an event), failing a request because of an audit write.
- **Left to you:** the `logs` table has no retention job: schedule a cleanup, and never pass tokens or whole user objects as `data`.

## 6. Study the tests

| File | Look for |
|---|---|
| `test/e2e/AuditPrivacy.e2e.test.ts` | `GenericService publishes entity.created/updated/deleted; the audit keeps who, what, from where and the request id`; `the sensitive fields never reach the audit ...`; `a failed login is audited with its reason (without any password)`; `GET /audit: only the admin, with filters and pages; an invalid date is a 400`. |
| `test/integration/RbacAndSessions.test.ts` | `with AUDIT.ENABLED=false the security events are still written (marked), and they are kept longer`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `the security events are audited even with AUDIT.ENABLED=false; GET /audit filters by user, security and dates`. |
| `test/integration/SecurityStores.test.ts` | `the audit writes masked rows (directly and from the events), and nothing when AUDIT.ENABLED is false`; `an audit row that cannot be written is reported, never thrown`; `the retention job deletes the rows older than AUDIT.RETENTION_DAYS (0 keeps everything)`. |
| `test/unit/Conventions.test.ts` | `every audited action of a module is named like the event it records`. |
| `test/integration/UserAndLogs.test.ts` | `writes masked and truncated logs to the database`. |
| `test/e2e/TwoFactor.e2e.test.ts` | `the audit has the 2FA changes and the failed codes; the secret is never in it`. |
| `test/e2e/EmailOperations.e2e.test.ts` | `searches the logs by text, level, person and dates, the person in words and the details apart`. |
| `test/unit/EmailOperations.test.ts` | `logs: the level of a line and the dates of the search`. |

## 7. For interviews

**Q:** What is the difference between a log and an audit trail?
**A:** A log is for developers: what the system did and which errors happened. An audit trail is for accountability: who performed which business action, with actor, time, IP and the change. In Tenshi the log is written outside the transaction (so an error log survives a rollback), and the audit is tied to the commit (so it never records something that did not happen).

**Q:** Why is part of the audit mandatory?
**A:** If the whole audit could be switched off, the events that matter most, such as logins and role changes, could be hidden by a configuration mistake. Tenshi writes security events and the `auditedActions` of every module even when `AUDIT.ENABLED` is false.

**Q:** How do you avoid storing secrets in an audit table?
**A:** Mask by field name before storing (`AUDIT.MASK_FIELDS`, any depth), cut texts to the column size, and never store the request body as it is. A test searches the rows for bcrypt hashes.

**Q:** What happens if the audit insert fails?
**A:** `recordAudit` catches the error, writes it to the logs table and returns. The request goes on. It is a trade: availability over completeness for this one failure mode.

**Q:** How do you trace everything one request did?
**A:** Every request has an `X-Request-Id` (kept from the client when it is safe, otherwise a UUID). The audit rows and events carry it, so `GET /audit?request_id=...` gives the whole story.

## 8. Try it yourself

Run the security stores tests (a test database is needed, see [TESTING](../TESTING.md)). The filter matches the name of the whole suite, so all 8 tests run; read the last three, which are about the audit:

```bash
npx jest test/integration/SecurityStores.test.ts -t "audit" --runInBand --coverage=false
```

Observe that one test proves the masking, one proves that a broken insert does not throw, and one proves the retention job. Then open `tenshi/audit/SecurityEvents.ts`, pick one event, and find where it is published with `grep -rn "user.password_changed" tenshi`.

---
**Previous:** [OpenAPI, Postman and the TypeScript client](openapi-and-generator.md) · **Next:** [Privacy: export and delete](privacy.md) · **Index:** [Documentation index](../README.md)
