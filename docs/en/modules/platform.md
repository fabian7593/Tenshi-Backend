# Platform: config, flags, UDC, health, preferences

> **Modules covered:** `config`, `health`, `preferences`, `udc`
> **Level:** intermediate  ·  **Reading time:** 13 min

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

These four modules are the "platform" every app needs:

- `config`: change the configuration file and the running server follows, without a restart. It also turns **modules** and **feature flags** on and off.
- `health`: two routes for load balancers and Docker (`/health` and `/ready`).
- `preferences`: the settings of each user (language, theme, notification channels), and `GET /features` for the front end.
- `udc` (unit dynamic central): small lists of the app (categories, regions, reasons) that an administrator edits without a deploy.

`config` and `health` are core (always on). `preferences` and `udc` are on by default but can be turned off. Without `preferences` every notice is still sent, in the language of the account, and `GET /me/notices` answers every channel as fixed: there is nowhere to keep a choice.

## 2. A small, complete example

**Step 1, the health checks.** No token and no API key are needed: they are mounted before the security checks.

```bash
curl http://localhost:3000/health
curl http://localhost:3000/ready
```

```json
{ "status": "ok" }
```

```json
{
  "status": "ready",
  "checks": { "database": "up" }
}
```

`/health` answers `200` while the process runs (no database). `/ready` pings the database; it answers `503` with `"status": "unavailable"` when it does not respond, and `503` with `"status": "shutting_down"` while the process closes.

**Step 2, a UDC list.** First the types that are allowed, then a new row, then the list.

```bash
curl http://localhost:3000/udc/types \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": ["CATEGORY", "REASON", "REFUND_REASON", "REGION"],
  "info": "Get Entries Successful"
}
```

```bash
curl -X POST http://localhost:3000/udc/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "clothing", "name": "Clothing", "type": "CATEGORY", "value1": "clothing", "metadata": { "color": "red" } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 1791,
    "code": "clothing",
    "name": "Clothing",
    "type": "CATEGORY",
    "father_code": null,
    "description": null,
    "value1": "clothing",
    "value2": null,
    "country_iso_code": null,
    "metadata": { "color": "red" },
    "created_date": "2026-11-30T00:08:36.000Z",
    "updated_date": null,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
    "user_updated_id": null
  },
  "info": "Insert Entry Successful"
}
```

| Field | Meaning |
|---|---|
| `name` | What people read, in the default language. The only one that is required. |
| `translations` | The name in other languages: `{ "es": { "name": "Ropa" } }`. |
| `code` | What the rows of the application keep. It never changes. Without it, one is made from the type and the name (`CATEGORY_CLOTHING`). |
| `type` | One of `GET /udc/types`. An unknown type is a 400. Without a `code`, it is required. |
| `value1`, `value2`, `description` | Optional texts for whatever the application needs. |
| `father_code` | The code of a parent row, to make a tree (region, then city). |
| `metadata` | Optional JSON **object** (up to 10 000 characters). An array or text is a 400. |

An unknown type is refused:

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": null,
  "info": "Unknown UDC type: use one of the types the modules declare or UDC.TYPES of the configuration (GET /udc/types)"
}
```

And the list, with filters `type`, `code`, `id`, `father_code` (the answer is the same shape as the row above, plus a `pagination` block):

```bash
curl "http://localhost:3000/udc/get_all?type=CATEGORY&code=clothing" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [ { "id": 1791, "code": "clothing", "name": "Clothes", "type": "CATEGORY", "metadata": { "color": "red" } } ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

(The row is shortened here; in the real answer the row has all the fields of the previous one. Its `name` is `Clothes` because it was edited between the two calls, and the list already showed the new name: the cache was emptied by the edit.)

**Step 3, user preferences.** The user reads its settings, with the definitions the front end needs to draw a form.

```bash
curl http://localhost:3000/me/preferences \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "preferences": {
      "language": "en",
      "theme": "system",
      "notification_channels": {}
    },
    "definitions": [
      {
        "key": "language",
        "type": "enum",
        "description": "Language of the emails and of the front end",
        "default": "en",
        "values": ["en", "es", "pt-BR", "zh-CN", "ja"]
      },
      {
        "key": "theme",
        "type": "enum",
        "description": "Color theme of the front end",
        "default": "system",
        "values": ["system", "light", "dark"]
      },
      {
        "key": "notification_channels",
        "type": "channels",
        "description": "Channels of each kind of notification ({ \"WELCOME\": [\"in_app\"] }; \"*\" = every other kind). Empty = all the channels of each notification",
        "default": {},
        "values": ["email", "in_app"]
      }
    ]
  },
  "info": "Get Entry Successful"
}
```

Then it saves a change. All the keys are checked first and saved together (all or nothing); a `null` value sets a key back to its default.

```bash
curl -X PUT http://localhost:3000/me/preferences \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "theme": "dark", "notification_channels": { "ORDER_SHIPPED": ["in_app"] } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "preferences": {
      "language": "en",
      "theme": "dark",
      "notification_channels": { "ORDER_SHIPPED": ["in_app"] }
    }
  },
  "info": "Preferences saved"
}
```

A wrong value names the key: `{ "theme": "neon" }` answers `400` with `"info": "theme: must be one of system, light, dark"`.

**Step 4, the feature flags the user has:**

```bash
curl http://localhost:3000/features \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "features": [], "plan": "free" },
  "info": "Get Entries Successful"
}
```

`features` is the list of flags that are **on for this user** (empty here: the flag `new_dashboard` of the sample config is a 50 percent rollout, and the fixed number of this user for that flag is 62.78, above 50). `plan` is the plan code when the billing module is on.

**Step 5, turn a module off without a restart.** Edit `tenshi-config.json`, set `"udc": false` inside `MODULES`, and save. A moment later the server logs `tenshi-config.json applied without a restart: MODULES.udc` and the routes of that module answer:

```json
{
  "status": { "id": 8, "message": "Not Found", "http_code": 404 },
  "data": null,
  "info": "This module is turned off: set MODULES.udc to true in the configuration (no restart needed)"
}
```

Set it back to `true` and the routes answer `200` again. The data of the module is never touched.

## 3. How it works inside

### Configuration and hot reload

`ConfigManager` (`tenshi/config/ConfigManager.ts`) watches the file when `SERVER.CONFIG_HOT_RELOAD` is `true` (the default). The steps of a reload:

```mermaid
flowchart TD
    A[File saved] --> B[Wait 300 ms after the last save]
    B --> C{Valid JSON object? sections and required keys still there?}
    C -->|no| X[Refused: the configuration in use stays, the log says why]
    C --> D[Apply env variables, fill defaults, StartupGuard in production]
    D --> E{Modules rules ok? nothing that is needed is turned off}
    E -->|no| X
    E --> F[Write the new values INSIDE the objects already in use]
    F --> G[Publish config.changed]
    G --> H[Reactions: rebuild AI, OAuth, payments, email, file storage, roles]
    G --> I[Audit: config.changed and module.enabled / module.disabled]
```

1. The new text must be a JSON object with every section the file in use has, and the keys the server cannot live without (`SERVER.PORT`, `DB.HOST`, `DB.NAME`, `JWT.MAIN_TOKEN.SECRET_KEY`). A half-saved file is never taken.
2. Environment variables are applied again over it, the defaults are filled, and in production the startup guard must accept it.
3. The module rules are checked: you cannot turn off a module that another module needs.
4. The values are written **inside the same objects** (`applyInPlace`), so a module that kept `config.AI` sees the new values on its next read.
5. The event `config.changed` is published with the **names** of the changed keys, never their values (a value can be a secret). The audit writes one `config.changed` row, plus `module.enabled` or `module.disabled` for each module that switched ([Audit and logs](audit-and-logs.md)).
6. The factories that build something from the configuration and keep it (AI providers, OAuth providers, payment providers, the email transporter, the file storage, the permission service) are emptied by `tenshi/config/ConfigReactions.ts`, so the next request builds them again.

In a PM2 cluster every process watches the file and reloads by itself.

**Live keys and restart keys.** Most keys are read on every request: rate limits, CORS, maintenance mode, `MODULES`, feature flags, JWT settings, `DB.TRANSACTION_RETRIES`. A few are read once at start (`RESTART_KEYS` in `tenshi/config/ConfigReload.ts`): the new value is applied to the object, but takes effect only after a restart (`pm2 reload`), and the log says so.

| Needs a restart | Why |
|---|---|
| `SERVER.PORT`, `SERVER.SHUTDOWN_TIMEOUT_MS`, `SERVER.CONFIG_HOT_RELOAD` | The socket and the watcher start once. |
| `DB` (host, port, pool...) | The connection is opened once; the migrations ran on it. (`DB.TRANSACTION_RETRIES` and `DB.TRANSACTION_RETRY_DELAY_MS` are live.) |
| `VECTOR.DIMENSIONS`, `VECTOR.DISTANCE`, `VECTOR.M` | They come from migrations. |
| `JOBS.ENABLED`, `JOBS.TIMEZONE` | The scheduler starts its jobs once. |
| `URL_FILES.REGEX_JSON` | Loaded once. |
| `TENANCY.MODE` | The process keeps the mode it read at start. |
| `CACHE.DRIVER`, `CACHE.PREFIX`, `CACHE.MAX_KEYS`, `CACHE.REDIS` | The cache driver is built once. |

Turning **on** a module that this process did not load at start also needs a restart (its entities and migrations were not loaded). Turning one **off** is immediate.

### Modules and feature flags

- `MODULES.<name>` is the single switch of an optional module ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)). Off means: its routes answer 404 with the message above, its scheduled jobs skip their run, the queue does not take its job types, and its event subscribers do not listen. The table `tenshi_modules` keeps the dates; `npm run module:status` shows the state.
- `FEATURE_FLAGS` in the config is for smaller things than a module. Each flag has `ENABLED`, and optionally `ROLES`, `USERS` and `PERCENTAGE`:

```json
"FEATURE_FLAGS": {
  "new_dashboard": { "ENABLED": true, "ROLES": [], "USERS": [], "PERCENTAGE": 50 }
}
```

| Rule | Result |
|---|---|
| `ENABLED: false` | Off for everybody, even for plans (a kill switch). |
| No `ROLES`, `USERS` or `PERCENTAGE` | On for everybody. |
| The user is in `USERS`, or its role is in `ROLES`, or its plan includes the feature | On. |
| `PERCENTAGE: 20` | A hash of `"<flag>:<user id>"` gives each user a fixed number from 0 to 99.99; below 20 means on. The same person always gets the same answer, and each flag picks a different set of people. No table is needed. |

In code, `isFeatureEnabled("new_dashboard", { id, role })`, or protect a route with `requireFeature("new_dashboard")` (`tenshi/middlewares/FeatureFlagMiddleware.ts`): when off, the route answers a 404, as if it did not exist.

**The Feature flags screen.** `GET /features/flags` (permission `module.read`, the same as the Modules screen: of the platform, never the admin of a company) lists every flag of `FEATURE_FLAGS` and every feature of a plan, described: `reach` is `off`, `everyone`, `some` (some roles, some people, a share and/or the plans that include it) or `plans_only` (only in a plan; the web leaves these out, because what a plan gives is seen and changed in the plan). It names the roles and the plans in the language of the request and counts the people of `USERS`, never their ids. It is read only on purpose: a flag changes in the configuration of the project, reviewed like code, so nobody turns on half a feature from a screen. Example: an online course SaaS tests a new player with 20 % of the students; the super admin sees "New player: some people, 20 % of the people" and knows where it is decided.

### Health

`tenshi/builtin/health/routers/HealthRoutes.ts`. The module sets `mountsBeforeSecurity: true`, so the routes are before the maintenance mode, the rate limit, the JWT and the API key. They are protocol routes, marked `noProbe()` in the contract generator. `/ready` waits at most 2 seconds for the database. During a graceful shutdown (SIGTERM) it answers `503 shutting_down`, so the balancer stops sending traffic while the requests in course finish.

### Preferences

`tenshi/preferences/PreferenceRegistry.ts` is a registry: a key that is not registered is refused, so the API never stores arbitrary data. The built-in keys are `language` (`PREFERENCES.LANGUAGES`; saving it also writes `users.language`, so the account has one language: see [Languages](i18n.md)), `theme` (`PREFERENCES.THEMES`) and `notification_channels` (used by [Notifications and email](notifications-and-email.md)). Your app adds its own:

```ts
registerPreference({
    key: "weekly_digest", type: "boolean", description: "Receive a summary every Monday",
    defaultValue: () => true,
});
```

Types: `enum`, `boolean`, `string` (up to 200 characters by default) and `channels`. The routes are `GET /me/preferences`, `PUT /me/preferences` and `GET /features`. They use the JWT and have no permission module, because each user only reaches its own data. The preferences are in the privacy export and are erased with the account ([Privacy](privacy.md)).

### UDC (unit dynamic central)

The table `units_dynamic_central`: `code`, `name`, `type`, `father_code`, `value1`, `value2`, `description`, `country_iso_code`, `metadata`.

- **Types.** The valid types are the ones the **turned-on modules declare** (`udcLists`, with the name of the list and its first options, or `udcTypes`, the type alone) (payments declare `REFUND_REASON`; billing declares none: its cancel reasons are the fixed list `CANCEL_REASONS`, read from `GET /app/capabilities`) plus `UDC.TYPES` of the configuration (`CATEGORY`, `REGION`, `REASON` in the sample). A type of a module that is off disappears from `GET /udc/types`, and creating a row of it is a 400. Names must match `^[A-Za-z][A-Za-z0-9_]{0,99}$`.
- **Cache.** `GET /udc/get_all` keeps its answers (the rows and their count, for each filter and page) in the cache namespace `udc` for `UDC.CACHE_SECONDS` (default `300`; `0` turns the cache off). Every add, edit or delete removes the tag `udc` **after the commit** and moves the stamp `cache:udc`, so the other processes of a cluster forget their copy too (`tenshi_cache_versions`; with Redis the memory is shared and the stamp is not needed). Reads inside a transaction never use the cache, so they see their own changes. See [Cache](cache.md) and [ADR 0010](../adr/0010-cache-store-abstraction.md), [ADR 0015](../adr/0015-cross-process-invalidation-stamps.md).
- **Routes** (role module `UNIT_DYNAMIC_CENTRAL`, administrator): `GET /udc/types`, `GET /udc/lists`, `get`, `get_all`, `POST add`, `PUT edit`, `PUT order`, `DELETE delete`, and the bulk routes `add_multiple` and `edit_multiple_by_ids`. Deletes are logical (`is_deleted`). `GET /udc/options?type=` is for any session: it only answers a list that a field of a form uses.

#### A list for a field of a form

A field of a table may take its options from a list (`kind:list=PET_KIND` in [the generator](../core/modules-and-generator.md#dates-and-fields-with-a-fixed-set-of-values)). There are three pieces:

1. **The module says the list**, with its name for people and the options it starts with:

   ```ts
   defineModule({
       name: "pets",
       dependsOn: ["udc"],
       udcLists: [{
           type: "PET_KIND",
           texts: { en: { name: "Kinds of pet" }, es: { name: "Tipos de mascota" } },
           items: [{ name: "Dog", translations: { es: { name: "Perro" } } }, { name: "Cat", translations: { es: { name: "Gato" } } }],
       }],
   });
   ```

2. **The entity connects the field**: `static readonly choices = { kind: udcList("PET_KIND") };`. From there a value that is not in the list is a `400`, and the contract says `x-list`.
3. **Whoever runs the SaaS edits it** on the screen of the lists of the web (Platform › Lists), without a new version: adds an option, renames it in each language, puts them in order, removes one.

What to expect:

- The starting options are written once, the first time the list is empty. An option a person removed never comes back by itself.
- **Renaming changes the name everywhere**, because the rows keep the code.
- **Removing an option does not break the rows that have it**: they still show its name, and can be saved again with it. A form just does not offer it any more. Adding the same name brings it back.
- A list belongs to the whole SaaS, not to a company. Options of each company are a table with `--tenant`.

## 4. Why it was built this way

- **Decision:** one switch per module (`MODULES`) and a file that applies itself, instead of environment flags per feature and a restart for each change. The module declaration is the single source of truth for routes, permissions, jobs, UDC types and audited actions ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)).
- **Discarded alternative:** a feature-flag service in a database with an admin screen. It is more flexible, but it is one more thing to run and secure. A JSON file under version control, reviewed in a pull request, and applied in 2 seconds, is enough for most apps. The price: flags change per deploy of the file, not per click, and the cluster needs the same file on every machine.
- **Percentage rollout by hash**, not by a stored assignment: no table, stable per user, different per flag.
- **Accepted cost of the hot reload:** two behaviours in one process, old and new values, for a few milliseconds; and the restart keys are a list someone must maintain when a new key is read only at start.
- **UDC cache with stamps:** a UDC list is read far more than it changes, so it is cached. The stamp in the database costs one small query per read of the stamps, and gives a cluster correct invalidation without Redis ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)).
- **`/health` and `/ready` are different** on purpose: restarting a process because the database is down would not help (that is liveness), but sending traffic to it would fail (that is readiness).

## 5. What it protects

- **A bad edit cannot kill the server:** a broken, partial or unsafe file is refused and the old configuration stays.
- **Secrets:** the reload log and the audit row hold key names, never values. Secrets come from environment variables (`TENSHI_*`), which are applied again over the new file.
- **Dependencies:** you cannot turn off a module that another module needs.
- **No hidden data loss:** turning a module off never deletes its tables.
- **Zero-downtime deploys:** `/ready` goes to 503 first while closing.
- **Stale lists:** the UDC cache is emptied after the commit (never before: a reader could cache the old row) and in every process.
- **Preferences:** a key that was not registered, or a wrong value, is refused; the whole update is atomic.
- **Left to you:** a `FEATURE_FLAGS` entry is not a permission: always check the role on the server too.

## 6. Study the tests

| File | Look for |
|---|---|
| `test/unit/ConfigReload.test.ts` | `parseCandidate refuses broken JSON without showing the values, non-objects, missing sections and keys`; `changedKeys lists dotted keys (added, removed, changed), never values`; `restartKeysOf keeps the keys read only at start`; `keeps the configuration in use when the file is broken or removes a section`; `watchForChanges applies a saved file by itself, and says why a broken one is not taken`. |
| `test/e2e/HotReload.e2e.test.ts` | `A1 modules: one turned off answers 404 at once and works again when it is on; one that others need is never turned off`; `A1 modules: turning on a module this process did not load at start needs a restart, and the log says so`; `a key that needs a restart is applied to the object and named in the log (never its value)`; `a broken configuration file is not taken: the one in use stays and the log says why`. |
| `test/unit/FeaturesAndPreferences.test.ts` | `the rollout bucket is fixed per flag and user, and spreads users evenly`; `ENABLED, USERS, ROLES, PERCENTAGE and the plan decide`; `requireFeature: a switch of the configuration, or a flag of the user; off = 404 with a message`; `checks each type and names the key in the problem`. |
| `test/e2e/PlatformAdmin.e2e.test.ts` | `preferences: the defaults, a change checked key by key (all or nothing), null back to the default`; `GET /features: the flags of the user (roles, users, percentage) and the features of its plan`. |
| `test/e2e/Platform.e2e.test.ts` | `GET /health (liveness, no database) and GET /ready (database ping) need no JWT nor API key`; `while shutting down /ready answers 503 and the pool is closed at the end`. |
| `test/e2e/ModulesReview.e2e.test.ts` | `udc: the types come from the modules and UDC.TYPES (checked on create and edit), metadata is a JSON object`. |
| `test/e2e/Cache.e2e.test.ts` | `the lists of the UDC are served from the cache, and every change shows at once`. |
| `test/e2e/EmailOperations.e2e.test.ts` | `describes each feature flag in words, without the ids of the people`. |
| `test/unit/EmailOperations.test.ts` | `feature flags described for people`. |

## 7. For interviews

**Q:** What is the difference between liveness and readiness?
**A:** Liveness (`/health`) says the process is running; if it fails, the orchestrator restarts it. Readiness (`/ready`) says it can serve traffic now (the database answers, and it is not shutting down); if it fails, the balancer stops sending requests but does not restart the process. In Tenshi `/ready` also answers 503 while the server closes.

**Q:** How can configuration change without restarting, and what can go wrong?
**A:** The server polls the file, validates it (JSON, required sections and keys, production guard, module rules), and writes the new values into the objects already in use. If anything fails, the old configuration stays. What can go wrong: values read once at start (port, database, scheduler) do not change until a restart, so Tenshi keeps a list of restart keys and says so in the log.

**Q:** How would you do a gradual rollout of a feature?
**A:** A percentage flag with a stable bucket: hash `flag:userId` to a number from 0 to 99.99 and compare with the percentage. The same user always gets the same answer, raising the percentage only adds users, and it needs no storage.

**Q:** Why cache a small list, and how is the cache kept correct in a cluster?
**A:** The list is read much more than it is written. The repository invalidates its tag after the commit and bumps a version stamp stored in the database; every other process reads the stamps and empties its copy. Reads inside a transaction skip the cache to see their own writes.

**Q:** Why validate a preference key against a registry instead of storing any JSON?
**A:** The API would otherwise be a free storage that anyone can fill, and the front end could not know the allowed values. A registry gives types, defaults and validation, and the app can add its own keys.

## 8. Try it yourself

Run the unit tests of the hot reload and of the feature flags (no database needed):

```bash
npx jest test/unit/ConfigReload.test.ts test/unit/FeaturesAndPreferences.test.ts --coverage=false
```

You should see 21 tests pass. Look at `the rollout bucket is fixed per flag and user, and spreads users evenly`, then open `tenshi/features/FeatureFlags.ts` and change the percentage rule in your head: what happens to the users already on when you go from 20 to 30 percent?

---
**Previous:** [Languages (i18n)](i18n.md) · **Next:** [Learning path](../LEARNING-PATH.md) · **Index:** [Documentation index](../README.md)
