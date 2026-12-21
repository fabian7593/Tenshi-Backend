# Queue and jobs

> **Modules covered:** `queue`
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

Some work should not run inside the HTTP request: sending an email, calling a payment provider, delivering a webhook. If the process stops in the middle, that work must not be lost, and if it fails it should be tried again later.

The module `queue` is a **durable job queue** that lives in the table `jobs` of your own database (no Redis, no broker). It has **retries with backoff**, a **lease** so that a dead worker does not block a job, and an admin API to see and retry failed jobs. Next to it, Tenshi has **cron jobs** (`registerJob`, or `jobs:` in `defineModule`) for work that runs on a schedule.

## 2. A small, complete example

Register a handler once when the app starts, and enqueue jobs from anywhere.

```ts
import { jobQueue } from "@TenshiJS/queue/JobQueue";
import { PermanentJobError } from "@TenshiJS/queue/JobErrors";

// once, at start (a module does it with `queueHandlers` of defineModule)
jobQueue.register("invoice.send", async (payload, job) => {
    const invoice = await invoices.findById(payload.invoiceId);
    if (!invoice) throw new PermanentJobError(`invoice ${payload.invoiceId} does not exist`); // no retries
    await mailer.send(invoice);             // if this throws, the job is retried with backoff
}, { maxAttempts: 3 });

// anywhere: the idempotency key makes a double click create one job
const { id, created } = await jobQueue.enqueue("invoice.send",
    { invoiceId: 42 }, { idempotencyKey: "invoice-42-email" });
```

Enqueue the same key twice and you get the same job. This is the real result of the two calls:

```json
{ "first": { "id": 4000, "created": true }, "again": { "id": 4000, "created": false } }
```

The admin watches the job through `GET /jobs/:id` (permission module `JOB`; the admin role has it).

```bash
curl http://localhost:3000/jobs/4000 \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

**Just after `enqueue`** (nobody has taken it yet):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4000,
    "queue": "default",
    "type": "invoice.send",
    "status": "pending",
    "attempts": 0,
    "max_attempts": 3,
    "run_at": "2026-11-30T00:10:35.000Z",
    "locked_by": null,
    "locked_until": null,
    "last_error": null,
    "idempotency_key": "invoice-42-email",
    "payload": { "invoiceId": 42, "email": "ana@example.com" },
    "created_date": "2026-11-30T00:10:35.000Z",
    "updated_date": "2026-11-30T00:10:35.000Z",
    "finished_at": null
  },
  "info": "Get Entry Successful"
}
```

**After the first attempt threw** `the provider answered 503`: the job is `failed` and waits for its next try.

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4000, "queue": "default", "type": "invoice.send",
    "status": "failed",
    "attempts": 1,
    "max_attempts": 3,
    "run_at": "2026-11-30T00:10:35.000Z",
    "locked_by": "<host>:<pid>:<random>",
    "locked_until": null,
    "last_error": "the provider answered 503",
    "idempotency_key": "invoice-42-email",
    "payload": { "invoiceId": 42, "email": "ana@example.com" },
    "finished_at": null
  },
  "info": "Get Entry Successful"
}
```

(`created_date` and `updated_date` are left out here to keep it short.) The second attempt works: `"status": "succeeded"`, `"attempts": 2`, `"last_error": null` and `finished_at` is filled.

**A job that can never work.** The handler threw `PermanentJobError`, so the job went straight to `dead` after 1 attempt, and the sensitive field of the payload is masked in the answer:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4002, "queue": "default", "type": "invoice.send",
    "status": "dead",
    "attempts": 1,
    "max_attempts": 5,
    "last_error": "invoice 42 does not exist",
    "payload": { "invoiceId": 42, "password": "***" },
    "finished_at": "2026-11-30T00:10:35.000Z"
  },
  "info": "Get Entry Successful"
}
```

After fixing the cause, the admin runs it again with `POST /jobs/4002/retry`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4002, "type": "invoice.send",
    "status": "pending",
    "attempts": 0,
    "max_attempts": 5,
    "last_error": "invoice 42 does not exist",
    "finished_at": null
  },
  "info": "The job will run again from its first attempt"
}
```

| Field | Meaning |
|---|---|
| `type` | The name of the handler that runs it (`jobQueue.register(type, ...)`). |
| `status` | `pending`, `running`, `failed` (will retry), `succeeded`, `dead` (gave up), `canceled`. |
| `attempts` / `max_attempts` | Tries done / allowed before `dead` (`QUEUE.MAX_ATTEMPTS`, 5, unless the job says another number). |
| `run_at` | Not before this moment (it moves forward after a failure: the backoff). |
| `locked_by` / `locked_until` | The worker that holds the job and when its **lease** ends. |
| `last_error` | The last error text, short and with secrets masked. |
| `idempotency_key` | The same key gives the same job. |
| `payload` | The JSON given to the handler; sensitive fields (`AUDIT.MASK_FIELDS`) show as `***`. |

The list route is `GET /jobs?status=&type=&queue=&from=&to=&page=&size=`; it answers `data: [...]` plus `pagination: { total, page, size, total_pages }`. `POST /jobs/:id/cancel` stops a pending job from ever running.

| Route | Permission | What |
|---|---|---|
| `GET /jobs` | `JOB.GET_ALL` | List and filter. |
| `GET /jobs/:id` | `JOB.GET_BY_ID` | One job with its last error. |
| `POST /jobs/:id/retry` | `JOB.UPDATE` | A `dead` job runs again from attempt 1. |
| `POST /jobs/:id/cancel` | `JOB.UPDATE` | A `pending` job never runs. |

**My tasks, in words (phase 4).** A job a person asked for (an import, an export, a report) can say who started it and give itself a title. Then it is a **task** of that person:

```ts
await jobQueue.enqueue("tenshi:csv-import", { importId: 344 }, {
    startedBy: { userId: user.id, organizationId: tenantId },   // null outside a company
    title: "customers.csv",
});
```

`GET /me/jobs?state=&page=&size=` (any signed-in person, no extra permission) lists only the tasks that person started, in the company of the session, the newest first. Never the jobs of the system (emails, webhooks) and never those of other people. Each task is in words:

```json
{
  "id": 81, "kind": "import", "title": "customers.csv", "state": "done", "retrying": false, "reason": null,
  "result": { "rows": 123, "added": 120, "failed": 3 }, "link": { "kind": "import", "id": 12 },
  "created_date": "2026-12-20T15:00:00.000Z", "finished_at": "2026-12-20T15:00:09.000Z"
}
```

| `state` | From the queue |
|---|---|
| `waiting` | `pending`, or `failed` and trying again (`retrying: true`) |
| `working` | `running` |
| `done` | `succeeded` |
| `failed` | `dead`, or `succeeded` when the work says it failed (an import that could not read its file); `reason` is in words a person can act on, or `null` when the queue only knows a technical error |
| `canceled` | `canceled` |

The admin list `GET /jobs` takes `state` (the same words) and `organization_id`, and each job also says who started it (`started_by`, a name) and in which company (`organization`). It is a route of the platform: a company admin gets 403.

## 3. How it works inside

```mermaid
flowchart LR
    A[enqueue] -->|INSERT, idempotency key| T[(table jobs)]
    W[JobWorker polls] -->|SELECT ... FOR UPDATE SKIP LOCKED| T
    W -->|lease: locked_until = now + LEASE_SECONDS| H[handler]
    H -->|ok| S[succeeded]
    H -->|throws| R{attempts left?}
    R -->|yes| F[failed, run_at = now + backoff]
    R -->|no, or PermanentJobError| D[dead + log row]
    F --> W
    D -->|POST /jobs/:id/retry| T
```

1. **Enqueue.** `jobQueue.enqueue(type, payload, options)` inserts a row. Options: `runAt` or `delayMs` (not before), `idempotencyKey`, `maxAttempts`, `queue` name, and `manager`. With `manager` the job is written **inside your transaction**: it exists only if the transaction commits ([ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md)).
2. **Claim.** Each process runs one `JobWorker` (started after the app listens). Every `QUEUE.POLL_INTERVAL_MS` it takes up to `QUEUE.CONCURRENCY` jobs with `SELECT ... FOR UPDATE SKIP LOCKED`: a locked row is skipped, so two workers (even in two processes) never take the same job. It only takes the **types registered in its own process**, and only while the module that registered them is on.
3. **Lease.** A taken job gets `locked_by` and `locked_until = now + QUEUE.LEASE_SECONDS`. While the handler runs, the worker extends the lease every half lease (a heartbeat). If the process dies, the lease ends and a job still marked `running` is taken again by another worker. Every update of a job checks `locked_by`, so a worker that lost its lease cannot overwrite the new owner's result.
4. **Run.** The handler receives `(payload, context)`; `context` has `jobId`, `type`, `attempt`, `maxAttempts` and `isLastAttempt`.
5. **Fail.** Any thrown error means a retry at `now + backoff`, where backoff is exponential with jitter: `base * 2^(attempt-1)`, capped at `QUEUE.BACKOFF_MAX_MS`, half fixed and half random (so many jobs failing together do not retry together). After the last attempt, or with `PermanentJobError`, the job is `dead` and a line is written to the logs table.
6. **Stop.** On a graceful shutdown the worker takes no new jobs and waits for those in course; a job still running at the timeout keeps its lease and is taken again after it ends (never lost).

**Cron jobs (a different tool).** `registerJob({ name, cron, handler })` (`tenshi/jobs/JobScheduler.ts`) runs a function on a schedule using `node-cron`:

- a run never overlaps the previous run of the same job (it is skipped and logged);
- an error never stops the scheduler, and every run is logged with its duration;
- in a PM2 cluster only the first process (instance 0) runs the cron jobs, unless the job says `everyInstance: true`;
- **between machines** each run of a job that is not `everyInstance` takes a lock in the database first (`GET_LOCK('tenshi_job_<name>:<database>', 0)`, see section 3.2): when another machine holds it, the run is skipped (a line in debug) and nothing is lost, because the other machine is running it;
- a module declares its own with `jobs: [{ name, cron, handler }]` in `defineModule`, and they only run while the module is on. Examples: `tenshi:purge-jobs` (daily 03:50, deletes old finished jobs), `tenshi:credits` (every 5 minutes).

Rule of thumb: **cron** says *when*; the **queue** says *do this, and do not lose it*. A cron job often just enqueues jobs.

**Who uses the queue.** Emails with `EMAIL.USE_QUEUE`, outgoing [webhooks](webhooks.md), payment events and the durable subscribers of the event bus (`bus.onDurable(event, handler)` writes the event as a job `event:<name>`). Uploads use it for checksums, CSV imports and text extraction ([uploads](uploads.md)).

**Configuration** (see [CONFIGURATION](../CONFIGURATION.md); all hot-reloaded):

| Key | Default | Meaning |
|---|---|---|
| `MODULES.queue` | `true` | Off: the worker idles, jobs wait in the table, nothing is lost. |
| `QUEUE.CONCURRENCY` | `2` | Jobs run at the same time per process. |
| `QUEUE.POLL_INTERVAL_MS` | `1000` | Time between polls (sooner when there is more work). |
| `QUEUE.LEASE_SECONDS` | `60` | Lease of a taken job. |
| `QUEUE.MAX_ATTEMPTS` | `5` | Default tries before `dead`. |
| `QUEUE.BACKOFF_BASE_MS` / `BACKOFF_MAX_MS` | `2000` / `3600000` | First wait and the cap of the backoff. |
| `QUEUE.RETENTION_DAYS` / `DEAD_RETENTION_DAYS` | `7` / `30` | How long finished and dead jobs stay (0 keeps them). |
| `JOBS.ENABLED`, `JOBS.TIMEZONE` | `true`, `"UTC"` | Cron jobs on/off and their time zone. |


### 3.1 A pace that is a setting (2.1i)

The `cron` of a job (`registerJob`, `ModuleJob`) can be a **function** that answers the expression. The scheduler calls it when it schedules the job and again every time the configuration is reloaded (`config.changed`): if the expression changed it replaces the task, without a restart and without cutting a run in course; an invalid expression keeps the one in use. `cronEveryMinutes(n)` (`tenshi/jobs/JobInterval.ts`) turns "every n minutes" into an expression; only the paces that split an hour or a day evenly exist (1, 2, 3, 5, 10, 15, 20, 30 minutes; 1, 2, 3, 4, 6, 8, 12, 24 hours) and another number is rounded down. `tenshi:subscriptions` uses it with `PLANS.MAINTENANCE_INTERVAL_MINUTES` (default 60). `JOBS.ENABLED` and `JOBS.TIMEZONE` still need a restart. A job whose pace can change must work **by due date** (compare stored dates with `now`, claim the work with an `UPDATE`), never by "when did I run last".

### 3.2 Two machines, one run (2.1m)

Every machine of a deployment schedules the cron jobs (in each one, the first process of its PM2 cluster). Without more, two machines would run the renewals of the subscriptions at the same time. `tenshi/jobs/JobLock.ts` prevents it:

- before the handler, a run takes `GET_LOCK('tenshi_job_<name>:<database>', 0)` (the name is shortened with a hash when it would not fit in the 64 characters MySQL and MariaDB allow; the database is in the name so two projects on one server never block each other). The same mechanism already protects the migrations and the seeds of the roles;
- timeout 0: if another machine has the lock, this run is **skipped** at once (never queued, never waiting) and the reason is logged in debug;
- the lock belongs to its connection, so it is taken and released on the same one (a connection kept for the run). It is released always, also when the job fails, and the server drops it by itself if the connection dies;
- `everyInstance: true` jobs take no lock (they are meant to run in every process, for example to refresh a local cache);
- **other engines.** PostgreSQL, SQLite, SQL Server and Oracle have no `GET_LOCK`: there the job runs without a lock, as before 2.1m, so run the cron jobs in one machine only (set `JOBS.ENABLED=false` in the others). The same applies while the database is not connected (unit tests): no lock is taken.

A lock is a protection, not the rule that makes a job safe: the job must still work **by due date** and claim its work with an `UPDATE` (see 3.1), because a connection that dies in the middle of a run frees its lock and another machine can start the same job. The integration test `JobLock` runs the subscriptions job on two machines (two connections to one database) over a due renewal: one charge, one new period, one `subscription.renewed` event.

### 3.3 Tasks in words: who started it, and how it ended (phase 4)

`jobs` has four more columns: `user_id`, `organization_id` and `title` (written by `enqueue` with `startedBy` and `title`), and `outcome`. A module says what its jobs are with `registerTaskKind(type, { kind, outcome })` (`tenshi/queue/TaskKinds.ts`): the kind (`import`, `export`, `report`) and, optionally, a function that reads what the work really gave. The queue only knows that a handler ended without throwing; an import can end well and still have failed as a whole. So when the worker completes a job it asks its outcome once and keeps `failed` in `jobs.outcome`: the filter `state=failed` finds it, and `/me/jobs` shows its reason. The outcome of an import reads the import only when it belongs to the same person and company as the job.

## 4. Why it was built this way

**Decision: the queue is a table in the same database.** No new infrastructure, jobs survive restarts, every process of a cluster shares them, and a job can be written in the **same transaction** as the data it belongs to (so you never enqueue an email for an order that rolled back).

- *Discarded:* Redis/BullMQ or a broker. Better throughput, but one more service to run for every user of the framework, and no shared transaction with your data.
- *Accepted cost:* polling the database (1 s by default) and a throughput limit that is fine for emails, webhooks and payment events but not for millions of jobs per minute.

**Decision: at-least-once delivery, handlers must be idempotent.** A worker can die after doing the work and before saying "done", so a job may run twice. Exactly-once is not possible in general; Tenshi makes repeats safe by asking handlers to check "is it already done?" and by passing idempotency keys to providers.

**Decision: `PermanentJobError`.** Retrying a job whose row was deleted only wastes attempts and delays the alert. The handler says "do not retry".

**Decision: a visible `dead` state with a manual retry**, instead of dropping failures: a human can fix the cause and press retry; the reason is in `last_error` and in the logs.

**Decision: the cron scheduler is separate and only runs in instance 0 of each machine, with a database lock between machines.** Otherwise each PM2 process would run the same nightly job, and two machines the same renewal. The cost is that if instance 0 is down, cron jobs pause until it returns (the other machine still runs them), and a lock needs an engine with `GET_LOCK` (MySQL and MariaDB).

## 5. What it protects

- **Lost work:** the job is a database row that survives restarts and crashes; the lease lets another worker finish what a dead one started.
- **Duplicate work (concurrency):** `FOR UPDATE SKIP LOCKED` + owner check on every update. The integration test runs two workers over 40 jobs and each job runs exactly once.
- **Duplicate jobs:** the idempotency key is unique; a second `enqueue` returns the first job (`created: false`).
- **Retry storms:** exponential backoff with jitter, capped.
- **Poison jobs:** a limit of attempts, `PermanentJobError`, and the `dead` state.
- **Leaking data:** the payload shown by the admin API masks sensitive fields; error texts are short and masked; do not put passwords or tokens in a payload (ids and small facts only).
- **Ghost jobs:** a job whose module is off is not taken, and it waits instead of failing with "no handler".
- **Overlapping cron runs and double cron runs in a cluster.**
- **Tasks of other people and companies (phase 4):** `/me/jobs` filters by the person and the company of the session, and the admin list is only for the platform. `test/e2e/FilesImportsTasksMulti.e2e.test.ts` proves that a company never sees the tasks of another.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/QueueBasics.test.ts` | `describe('backoff: exponential with jitter, capped')`; `runs a job and marks it succeeded; a failure is retried with backoff until it works`; `the last failed attempt, a PermanentJobError and a type without handler make the job dead`; `stop() answers false when a job is still running at the timeout`. |
| `test/integration/JobQueue.test.ts` | `writes a job once per idempotency key, and only when the transaction of the caller commits`; `a claimed job belongs to one worker until its lease ends; then another worker takes it`; `two workers of two processes take 40 jobs at the same time: each job runs exactly once`. |
| `test/unit/JobScheduler.test.ts` | `never overlaps two runs of the same job, and an error never escapes`; `schedules only in the first process of a cluster unless the job runs everywhere`. |
| `test/e2e/PlatformAdmin.e2e.test.ts` | The `/jobs` routes: 403 for a customer, 400 for a bad filter, 404 for an unknown id. |
| `test/unit/ImportsAndTasks.test.ts` | `describe('the tasks in words')`: `turns the statuses of the queue into five states`; `the work speaks once the queue ran it: an import that failed as a whole is failed, with its reason`; `keeps the failed outcome the worker saw, so the filter "failed" finds it`. |
| `test/e2e/FilesImportsTasksMulti.e2e.test.ts` | `My tasks: the person sees what they started, in words, and nobody else does`; `an import that fails as a whole says why in My tasks`; `the super admin sees every task with who started it and where, and the storage of the platform`. |

## 7. For interviews

**Q:** How do two workers avoid taking the same job?
**A:** The claim is a `SELECT ... FOR UPDATE SKIP LOCKED` in a transaction that also marks the job `running` with an owner and a lease. A row locked by another worker is skipped. An integration test runs two workers on 40 jobs and checks each ran once.

**Q:** What happens if a worker crashes in the middle of a job?
**A:** Its lease (`locked_until`) expires and another worker takes the job again. That means a job can run twice, so handlers must be idempotent. This is "at-least-once" delivery.

**Q:** Why backoff with jitter?
**A:** Exponential backoff gives a failing service time to recover. Jitter (a random half of the delay) spreads the retries so a thousand jobs that failed together do not all hit the service again at the same instant.

**Q:** Cron job or queue job: how do you choose?
**A:** Cron answers "run this at 03:50". The queue answers "do this soon and never lose it, retry if it fails". Tenshi runs the nightly purge as a cron job and sends emails and webhooks through the queue.

**Q:** Why enqueue inside the transaction?
**A:** If the job is written with the same transaction as the data, it exists only if the data was committed. Otherwise you could email a customer about an order that rolled back.

## 8. Try it yourself

Run the queue unit tests (no database needed) and the integration test (needs the test database, see [TESTING](../TESTING.md)):

```bash
npx jest test/unit/QueueBasics.test.ts
npx jest test/integration/JobQueue.test.ts --runInBand
```

In the unit file find `a failure is retried with backoff until it works`: it shows `attempts` growing and the final `succeeded`. In the integration file find `two workers of two processes take 40 jobs at the same time: each job runs exactly once` and see how it asserts no job ran twice. To see the admin API, start the app, call `GET /jobs?status=dead` with an admin token and, if there is a dead job, `POST /jobs/:id/retry`.

---
**Previous:** [Cache](cache.md) · **Next:** [AI and agents](ai-and-agents.md) · **Index:** [Documentation index](../README.md)
