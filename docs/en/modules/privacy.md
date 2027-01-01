# Privacy: export and delete

> **Modules covered:** `privacy`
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

The privacy module lets each user manage their own personal data: grant and revoke **consents**, **export** everything the app keeps about them, and **delete** their account.

The data of a user is spread over many modules. So every module registers a small **privacy handler** that knows how to export and erase its own tables. This helps with laws such as Costa Rica's Ley 8968 or the GDPR (right of access and right to erasure); it does not guarantee compliance by itself.

## 2. A small, complete example

A user accepts marketing emails, changes their mind, downloads their data and then deletes the account. All these routes use the JWT of the user; there is no role module, because each user only reaches their own data.

**Step 1, grant a consent.** The types allowed are the ones in `PRIVACY.CONSENT_TYPES` (`terms`, `privacy`, `marketing` by default).

```bash
curl -X POST http://localhost:3000/privacy/consents \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "type": "marketing", "version": "2026-01" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "type": "marketing",
    "version": "2026-01",
    "granted_at": "2026-11-30T00:08:38.000Z",
    "revoked_at": null,
    "active": true
  },
  "info": "Consent saved"
}
```

| Field | Meaning |
|---|---|
| `type`, `version` | What was accepted and which version of the text. |
| `granted_at` | When it was granted. |
| `revoked_at` | `null` while it is active. |
| `active` | `true` when it has not been revoked. |

**Step 2, revoke it.** The history is kept: the row gets `revoked_at`, it is not deleted.

```bash
curl -X DELETE http://localhost:3000/privacy/consents/marketing \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "type": "marketing", "revoked": 1 },
  "info": "Consent revoked"
}
```

`revoked` is how many active consents of that type were closed.

**Step 3, export the data.** The answer is a JSON download (`Content-Disposition: attachment; filename="personal-data-<date>.json"`, `Cache-Control: private, no-store`). Here it is trimmed to three of its sections; the real one has one section per handler.

```bash
curl http://localhost:3000/privacy/export \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "generated_at": "2026-11-30T00:08:38.869Z",
    "user_id": "01e5c477-744e-4fee-89c0-c821ee8c4002",
    "sections": {
      "profile": {
        "id": "01e5c477-744e-4fee-89c0-c821ee8c4002",
        "first_name": "Example",
        "last_name": "Example",
        "email": "owner@example.com",
        "role_code": "CUSTOMER",
        "language": "en",
        "account_status": "active",
        "two_factor_enabled": 0,
        "has_password": 1
      },
      "consents": [
        {
          "type": "marketing",
          "version": "2026-01",
          "granted_at": "2026-11-30T00:08:38.000Z",
          "revoked_at": "2026-11-30T00:08:38.000Z",
          "ip_address": "127.0.0.1"
        }
      ],
      "notifications": {
        "received": [
          {
            "id": 183,
            "subject": "Your order shipped",
            "email_message": "Your order is on its way",
            "is_read": false,
            "created_date": "2026-11-30T00:08:37.000Z"
          }
        ],
        "sent": []
      }
    }
  },
  "info": "Your personal data"
}
```

The other sections of that real answer were: `login_methods`, `sessions`, `organizations`, `login_history`, `documents`, `webhooks`, `preferences`, `billing`, `receipts`, `credits`, `vector`, `semantic_notes`, `ai`, `rag`, `uploads` and `mcp`. The `profile` section has more columns than shown (phone, address, birth date...), all `null` here. It never contains the password hash, the tokens of emailed links or the 2FA secret.

**Step 4, delete the account.** First a wrong password: nothing happens.

```bash
curl -X DELETE http://localhost:3000/privacy/account \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "password": "not-my-password" }'
```

```json
{
  "status": { "id": 4, "message": "Unauthorized", "http_code": 401 },
  "data": null,
  "info": "Confirm it is you: send your password, or the code of your authenticator app when two-factor authentication is on"
}
```

Now with the right password:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": null,
  "info": "The account was closed and its personal data erased"
}
```

After it, the `users` row is still there (other tables point to it) but anonymized: `first_name` is `Deleted`, `last_name` is `User`, the email is `deleted-<random>@deleted.invalid`, `account_status` is `closed`, and the token of the request stops working at once.

When a user registers, the consents travel in the same request and are saved in the same transaction as the account: `POST /auth/register` with `"consents": [{ "type": "terms", "version": "2026-01" }, { "type": "privacy", "version": "2026-01" }]`. An unknown type is a 400 and nothing is created.

The consent of the news is different: it is never obligatory and the server puts its version. With `EMAIL.NEWSLETTER.ENABLED` the sign-up sends `news_emails: true` or `false`, and giving or taking back `marketing` here also changes the switch of the news, so every screen says the same ([The newsletter](notifications-and-email.md#33-the-newsletter-news-only-for-who-says-yes)).

## 3. How it works inside

**Routes** (`tenshi/builtin/privacy/routers/PrivacyRoutes.ts`):

| Route | What it does |
|---|---|
| `GET /privacy/consents` | The history of the consents of the user. |
| `POST /privacy/consents` | `{ type, version }`: grants one. Granting twice adds one row (the history is not duplicated). |
| `DELETE /privacy/consents/:type` | Revokes the active consents of that type. |
| `GET /privacy/export` | Every personal datum, as a JSON download. |
| `DELETE /privacy/account` | `{ password }` or `{ code }`: anonymizes and erases the account. |

**Configuration** (see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `PRIVACY.CONSENT_TYPES` | `["terms", "privacy", "marketing"]` | The consent types the API accepts. |
| `PRIVACY.REAUTH_MAX_AGE_SECONDS` | `300` | For a social-only account (no password): how recent the login must be to delete the account. |

**The privacy handler.** A module that owns personal data declares one in `defineModule`:

```ts
// tenshi/builtin/log/privacy/LogPrivacy.ts (the logs are kept, but anonymized)
export const logPrivacyHandler: PrivacyHandler = {
    name: "login_history",                         // also the name of the section in the export
    async export({ userId, manager }) {
        return manager.query("SELECT created_date, message, ip_address FROM logs WHERE user_id = ? AND action = 'LoginTracking' ...", [userId]);
    },
    async erase({ userId, manager, anonymousId }) {
        await manager.query("UPDATE logs SET user_id = ?, ip_address = NULL WHERE user_id = ?", [anonymousId, userId]);
    },
};
// in the module:  privacy: [logPrivacyHandler]

// A table whose rows belong to a person (user_id) needs no handler: exported and deleted with the account.
// Its primary key may be any: a column id, the user_id itself or several columns
// in the module:  personalEntities: [Habit]
```

The registry (`tenshi/privacy/PrivacyRegistry.ts`) collects the handlers of the loaded modules. A handler needs `export`, `erase` or both, and a unique `name`. A module that is installed but turned off keeps its handler: its data still belongs to the user.

**Export** (`PrivacyService.exportData`): one transaction, each handler's `export` in order, so the picture is consistent. Then the event `privacy.data_exported` is published (audited).

**Erase** (`PrivacyService.deleteAccount`):

```mermaid
sequenceDiagram
    participant U as User
    participant C as PrivacyController
    participant S as PrivacyService
    participant H as Handlers
    U->>C: DELETE /privacy/account { password | code }
    C->>C: reauthenticate (2FA code, password or recent login)
    C->>S: deleteAccount(userId)
    S->>S: anonymousId = deleted-<random>
    S->>H: erase() of every module, ONE transaction
    Note over H: files go to afterCommit()
    S->>S: COMMIT, then run the afterCommit tasks
    S->>S: close every session
    C->>C: publish privacy.account_deleted (with the anonymous id)
    C-->>U: 200
```

1. **Reauthentication.** A stolen token alone must not delete an account: with 2FA on it asks for a code of the authenticator app; else, for a password; a social-only account needs a token younger than `PRIVACY.REAUTH_MAX_AGE_SECONDS`. A failed attempt counts as a failed login (the account lock).
2. **One transaction.** Every `erase()` runs inside it. If one fails, nothing is erased and the error is thrown. See [Transactions and concurrency](../core/transactions-and-concurrency.md).
3. **After the commit.** Things a database cannot roll back, such as deleting stored files, are registered with `afterCommit(task)`. They run only if the commit worked; if one fails it is written to the logs so an administrator can delete the file by hand.
4. **What happens to each kind of data:**

| Data | Treatment |
|---|---|
| Profile (`users`) | Row kept, anonymized (name, email, phone, address, 2FA, picture removed; unknown password; account `closed`). |
| Consents, documents, received notifications, preferences, the proofs of manual payments | Deleted (files after the commit). |
| Uploads (`uploads`, imports, extractions) | The rows are deleted. After the commit the storage loses what was never finished and every finished file of the person (outside of any company, or in an app without companies). A finished file sent inside a company is of the company (a source of its AI, its logo, an import) and stays, like when somebody leaves a workspace in the big SaaS. |
| Sessions | Open ones are ended; the rows are kept with the anonymous id, no IP and no device. |
| Logs and audit | **Kept** but anonymized: the user id becomes the random `anonymousId`, the IP is removed, and the user id is replaced inside `changes`. |
| Payments and subscriptions | Kept, anonymized (the accounting of a business usually has to be kept); the saved payment method is forgotten. A card that a provider keeps for Tenshi (the Tilopay token, saved as `<token>|<email>`) is also removed **at the provider** after the commit (`card-remove`), and when a subscription ends; a failure there is logged and never stops the erase. Only the brand and the last 4 digits of a card are ever kept in Tenshi. |
| Billing details (`billing_details`) | In the export (section `billing`); deleted on erase. In multi-tenant mode they belong to the organization and stay with it. |
| Receipts | In the export (section `receipts`, as they were issued). On erase the row **stays** (number, amounts, seller and payment: an accounting document); in single mode the buyer inside it (name, tax id, address, email) is removed and the owner becomes the anonymous id; in multi-tenant mode the buyer is the company and stays, only the person who paid is forgotten. |

5. **Never the last super admin.** The profile handler refuses (409) to erase the last active super admin: there must always be one.
6. **The anonymous id is random** (`deleted-` plus a random token). A hash of the user id could be traced back; a random id cannot.

### Required consents with a version

`PRIVACY.REQUIRED_CONSENTS` is a list of `{ type, version }` (for example `terms` and `privacy` at `2026-01`; default `[]`, the repository's `tenshi-config.json` sets those two). A wrong list stops the start and `config check` names the problem; with `billing` on and an empty list the start warns.

| Where | What it does |
|-------|--------------|
| `GET /app/capabilities` (public) | `required_consents`: what the sign-up form must ask. |
| `POST /auth/register` | `400 consents_required` with `data.missing` when a required consent is missing or has another version. Nothing is created. |
| `GET /me/context` | `consents_missing`: what this account has not accepted at the **current** version (the newest grant of each type that was not revoked counts). `[]` when all is accepted or nothing is required, and always for the super admin: they run the platform and write those texts, so they do not accept their own terms. |
| `POST /privacy/consents` | Accepts one (`{ type, version }`). |
| `POST /privacy/consents/batch` | Accepts several in one transaction: `{ "consents": [{ "type": "terms", "version": "2026-01" }, ...] }`, up to 20, **all or none** (`400` if one is not valid or the list is empty). One `consent.granted` event per consent. |

**A new version of a text.** Raise the `version` in the configuration (it is live): every account now shows that consent in `consents_missing` until it accepts the new version, and new registrations must send it. Old grants stay in the history as proof of what was accepted and when. Asking again when the text changes, and keeping the version next to the date, is **industry standard** (it is what GDPR-style audits expect).

**Which one do I pick? Block in the front end or in the backend**

| | The front end blocks (the default) | The backend blocks |
|---|-----------------------------------|--------------------|
| How | The app reads `consents_missing` after the login and shows the accept screen before anything else. | A middleware of your project answers `403` to every route (except `/privacy/*`, `/me/context`, the login) while the account has missing consents. |
| Good | Simple; one place that decides the screen; nothing to break in the API. | Nobody can skip it with a script or an old app. |
| Bad | A script with a token can still call the API. | One more rule in every request and every client must handle the `403`. |
| Choose it when | A normal web or mobile app. Most projects. | The law or a contract says that nothing may happen before acceptance (a health or finance product). |

The backend **only informs** on purpose: whether an account without the new version may keep using the product is a decision of the product, not of the framework (some products let people use it for a while, others block at once), and a framework that blocks by itself would also lock people out of the very routes they need to accept. Blocking at the front end and informing from the API is the **common practice**; blocking in the API is the stricter option some sectors need. To block in the backend, read `consents_missing` with `ContextService` (or `ConsentRepository.activeForUser` and `missingForAccount` from `tenshi/privacy/RequiredConsents.ts`) in a middleware you register in `index.ts`, and let the privacy routes, `/me/context` and the login through.

## 4. Why it was built this way

- **Decision:** one handler per module, registered in `defineModule`, instead of one big "delete user" function in the privacy module. The module that owns a table is the one that knows what to do with it ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)). A new module that forgets its handler is an easy review point.
- **Discarded alternative:** physically deleting the user row (and cascading). Many tables point to the user (payments, audit, logs); a cascade would erase the accounting trail, and a plain delete would be blocked by foreign keys. Anonymizing keeps the references valid.
- **Accepted cost:** the `users` row never disappears. The unique columns (the email) get a value nobody can have (`@deleted.invalid`, an invalid domain by RFC 2606). Each application must register the tables it adds and decide what its laws require it to keep.
- **One transaction** ([ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md)): a half-deleted account is worse than a failed request.
- **Privacy is a core module:** the export and the erasure are rights, and the registration saves the consents. It cannot be switched off.

## 5. What it protects

- **The right of access:** the user gets everything, in a machine-readable file, with no secrets in it.
- **The right to erasure:** personal data is erased or anonymized in one atomic step.
- **Account takeover damage:** a stolen token cannot delete the account (reauthentication), and 2FA is respected.
- **Audit integrity:** the audit stays, but nobody can find the person in it ([Audit and logs](audit-and-logs.md)).
- **Orphan files:** files are deleted only after a successful commit, and a failure is reported.
- **Common mistakes avoided:** forgetting a table (each module owns its handler), exporting a credential (the profile handler has an allow list of columns, not a block list), `Cache-Control` of the export (`no-store`).
- **Left to you:** registering the handlers of your own tables, and deciding retention duties (taxes, fraud) with a lawyer.

## 6. Study the tests

| File | Look for |
|---|---|
| `test/e2e/AuditPrivacy.e2e.test.ts` | `a registration with an unknown consent type is refused and creates nothing`; `consents: grant, list (history), revoke; unknown types and missing fields are 400`; `export: every module adds its section; never the password hash, the tokens or the 2FA secret`; `delete account: reauthentication, then the data is erased in one transaction, files removed, sessions closed; logs and audit kept anonymized`; `delete account with 2FA on asks for a code; a social-only account needs a recent login`. |
| `test/integration/SecurityStores.test.ts` | `consents keep their history: granting twice adds one row, revoking sets revoked_at`. |
| `test/e2e/PlatformAdmin.e2e.test.ts` | `privacy: the export has the preferences and the billing; the deletion erases them and keeps the payments anonymized`. |
| `test/e2e/Receipts.e2e.test.ts` | `privacy: the export has the billing details and the receipts; erasing the account keeps the receipt (number, amounts, seller) and forgets the person`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `the last active super admin cannot be deleted, deactivated or erase its account; another one can`. |
| `test/e2e/Uploads.e2e.test.ts` | `exports and erases what the module keeps about a user (privacy)`. |
| `test/unit/ModuleRegistry.test.ts` | `registers the subscribers, queue handlers, privacy handlers and onLoad of the loaded modules only`. |

## 7. For interviews

**Q:** How do you implement "delete my account" when many tables reference the user?
**A:** Anonymize instead of deleting the row, and let every module erase or anonymize its own data. In Tenshi each module registers a privacy handler. All `erase()` calls run in one transaction, so it is all or nothing, and stored files are deleted after the commit.

**Q:** Why keep the audit trail after a deletion?
**A:** It is the record of who did what; deleting it would hide incidents. The personal link is removed: the user id becomes a random anonymous id and the IP is cleared, including mentions of the id inside the `changes` JSON.

**Q:** Why ask for a password before deleting an account if the user has a valid token?
**A:** Tokens can be stolen. A destructive and irreversible action needs proof of identity at that moment: a 2FA code, the password, or, for social-only accounts, a very recent login.

**Q:** Why a random anonymous id and not a hash of the user id?
**A:** A hash of a known id can be recomputed by anyone who has the id and links the data back. A random value has no relation to the original.

**Q:** Can the last administrator delete their account?
**A:** No. The profile handler checks that another active super admin exists and answers 409, so the system is never left without one.

## 8. Try it yourself

Run the unit test that proves privacy handlers are registered only for the loaded modules (no database needed):

```bash
npx jest test/unit/ModuleRegistry.test.ts -t "privacy handlers" --coverage=false
```

You should see 4 tests pass, among them `registers the subscribers, queue handlers, privacy handlers and onLoad of the loaded modules only`. Then read `tenshi/builtin/log/privacy/LogPrivacy.ts` and write, on paper, the handler a new `orders` module would need (what to export, what to erase, what to keep).

---
**Previous:** [Audit and logs](audit-and-logs.md) · **Next:** [Notifications and email](notifications-and-email.md) · **Index:** [Documentation index](../README.md)
