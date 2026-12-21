# Schedules: tasks and dashboards that run by themselves

> **Modules covered:** `schedules`
> **Level:** intermediate  ·  **Reading time:** 10 min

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

"Every day at 6 p.m., sum up what is pending." "On Mondays, send me the dashboard of the team." A person already has the task and the dashboard; the module `schedules` (3.1.26) opens them at the hour they say.

It does **the same thing the person would do by pressing the card at that moment**, and nothing else:

| What is scheduled | What happens at its hour | Where the result is |
|---|---|---|
| A **task of the AI** ([Tasks in cards](ai-and-agents.md)) | The question goes to the chat with the blanks the person filled in | A conversation, like any other |
| A **dashboard** ([Reports](reports.md)) | It is asked again, with today's data | A notice with its link; also an Excel, PDF or PowerPoint file by email |

Each person schedules **for themselves**. A schedule belongs to one person in one company, and nobody else sees it, not even the owner.

**A change still waits for a person.** If a task wants to do something in the application (invite somebody, delete something), the AI prepares it and stops. The person gets a notice, opens the conversation and approves or refuses.

## 2. A small, complete example

"Write me the email of the week, on Mondays and Fridays at 6 p.m., in Costa Rica":

```bash
curl -X POST http://localhost:3000/schedules \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "kind": "task", "target_id": "write-email",
        "options": { "values": { "recipient": "the team", "topic": "what we did this week" } },
        "frequency": "weekly", "days": [1, 5], "time": "18:00", "time_zone": "America/Costa_Rica",
        "max_credits": 40, "email": true }'
```

```json
{
  "data": {
    "id": "3", "kind": "task", "title": "Write an email",
    "frequency": "weekly", "days": [1, 5], "time": "18:00", "time_zone": "America/Costa_Rica",
    "max_credits": 40, "email": true, "active": true, "off_reason": null,
    "next_run_at": "2026-12-19T00:00:00.000Z",
    "last": null
  }
}
```

The parts of a schedule:

| Part | What it says | Example |
|---|---|---|
| `kind`, `target_id` | What runs: `task` with the id of the task, `dashboard` with the id of the dashboard | `"dashboard"`, `"7"` |
| `options` | Of a task: `values` (its blanks) and `tier`. Of a dashboard: `period` (or `from` and `to`) and `file` (`xlsx`, `pdf`, `pptx`) | `{ "period": "last_45_days", "file": "pdf" }` |
| `frequency`, `days` | `daily`; `weekly` with one or more days, 1 (Monday) to 7 (Sunday); `monthly` with one day, 1 to 31 | `"monthly"`, `[31]` |
| `time`, `time_zone` | The hour on the clock of that place | `"18:00"`, `"America/Costa_Rica"` |
| `max_credits` | The most credits **one time** may use. Only for what spends | `40` |
| `email` | Also tell me by email. In the application, always | `true` |

Details that are easy to miss:

- **The 31 of a month of 30 days is the 30.** In February it is the 28 or the 29, and in March it is the 31 again.
- **The hour is the one of the clock, not of UTC.** When a country changes its hour, 18:00 is still 18:00.
- **What is wrong is said now**, not at 6 p.m.: a blank without its value answers `400` with its field, and a task the person may not see answers `404`.

## 3. How it works inside

```mermaid
flowchart LR
    C[Every minute<br/>runDueSchedules] -->|claims it and moves it<br/>to its next hour| J[(Queue)]
    J --> W[handleScheduleRun]
    W --> P[Who is this person now?<br/>role, company, permission]
    P --> S[The cap of credits]
    S --> K{Kind}
    K -->|task| T[The chat]
    K -->|dashboard| D[The data and the file]
    T --> N[One notice, with the link]
    D --> N
```

1. **Every minute** the job `tenshi:schedules` takes the ones whose hour came. Each one is moved to its next hour with an `UPDATE` that names the old one, and its time goes to the queue **in the same transaction**. Two machines never run the same time.
2. **The queue** runs it. If the model does not answer, it tries again a little later (three times), and it is still one time.
3. **The person is read again**: their role, their company, their permissions. Nothing is kept from the day they scheduled it.
4. **The cap of credits** watches everything that happens inside: the model, the check of the rules, a search of the web ([AI credits](credits.md)).
5. **One notice** says how it ended, with its link ([Notifications](notifications-and-email.md)).

### Does it run when nobody is signed in?

**Yes.** A schedule is a row in the database (`schedules`), not something of the browser, and who runs it is the worker of your server. The person may close the page, turn off the computer or have an expired session: it makes no difference. What must be on is the **server**, with the jobs (`JOBS.ENABLED`) and the module `queue`.

The admin of a company, who manages its team, schedules "summarize what is pending" every weekday at 8:00:

| What happens | At 8:00 |
|---|---|
| On Sunday night they close their laptop | On Monday it runs. At 8:01 they have the notice, and the email if they asked for it |
| On Tuesday their role changes, and it sees fewer things | On Wednesday it runs with the role of **that moment**: the summary only has what they may see now. Nothing is kept from the day they scheduled it |
| On Thursday somebody deletes that task of the company | It does not run: `failed`, `not_available` |
| On Friday they leave the company | It does not run: `failed`, `no_access`. The schedule turns itself off, and nothing is sent to them |
| The server was stopped from 7:50 to 8:20 | It runs at 8:20, once. After `SCHEDULES.LATE_HOURS` (12) hours it is skipped: `late` |

> **Is this standard?** Yes. The scheduled tasks of ChatGPT and the scheduled flows of Zapier or Power Automate run in their servers, with the account of the person, while nobody has the page open.

### How one time ends

`last` of a schedule, and each row of `GET /schedules/:id/runs`, has a `status` and, when it did not end well, a `reason`:

| `status` | What it means |
|---|---|
| `queued`, `running` | It is on its way |
| `done` | It ended; `link` opens the result |
| `waiting` | It prepared a change, and it waits for the approval in `link` |
| `failed` | It could not; `reason` says why |
| `skipped` | It was not tried: `late` (the server was stopped for too long) or `open` (the one before still waits) |

| `reason` | What happened | What the person does |
|---|---|---|
| `cap` | It needed more credits than they allow each time | Raise `max_credits`, or use a cheaper tier |
| `no_credits` | The credits ended | Buy more, or wait for the next month |
| `rules` | The rules of the AI of the company stopped the question | Change the task |
| `no_sources` | The files have nothing about it | Add the file |
| `not_available` | The task or the dashboard is not there, or they may not use it now | Choose another one |
| `values` | The task asks for other blanks now | Open it and fill them in |
| `no_access` | They may not schedule here any more | Ask their administrator |
| `failed` | Something else; the log of the server has it | Nothing: it tries again at its next hour |

**Three failures in a row turn it off** (`SCHEDULES.MAX_FAILURES`), with one last notice. `off_reason` is `failures`, and turning it on starts the count again. A time run by hand does not count.

### The routes

Every route needs `schedule.use` (the admin and the client roles have it) and reaches only one's own.

| Route | What it does |
|---|---|
| `GET /schedules` | Mine, what can be scheduled now (`kinds`) and the limits |
| `GET /schedules/:id` | One |
| `POST /schedules`, `PUT /schedules/:id` | Write it. Over `SCHEDULES.MAX_PERSON`: `409`, `too_many_schedules` |
| `PUT /schedules/:id/active` | On or off |
| `DELETE /schedules/:id` | With its history. The conversations it made stay |
| `POST /schedules/:id/run` | One time now, also when it is off. `409` (`schedule_open`) while the one before did not end |
| `GET /schedules/:id/runs` | The last 30 times |

### Schedule something of your own

What can be scheduled is a list, and the modules fill it. In the `onLoad` of yours:

```ts
registerScheduleKind({
    kind: "stock-count",
    spends: false,
    files: [],
    isOn: () => true,
    // Before it is kept: throw a RequestError (400, 404...) when this person may not, and answer its title
    async check(person, targetId, options) {
        const store = await findStoreFor(person, targetId);
        return { title: `Stock of ${store.name}`, options: {} };
    },
    // At its hour, as the person. An error is tried again by the queue
    async run(person, { targetId }) {
        const count = await countStock(person, targetId);
        return { status: "done", link: `/stock/${count.id}` };
    },
});
```

The hours, the queue, the retries, the notices, the history and the cap are already done.

### Which one do I choose?

| You want | Set | Example |
|---|---|---|
| Tasks and dashboards by themselves | `MODULES.schedules: true` | A SaaS with AI and reports |
| Only dashboards, without AI | `MODULES.schedules: true`, `MODULES.ai: false` | A product that does not sell AI yet |
| That the data never leaves in an email | `SCHEDULES.EMAIL_FILES: false` | Clinics, banks: the email only has the link |
| A lower cap for everybody | `AI.AGENTS.MAX_CREDITS` and `AI.AGENTS.DEFAULT_MAX_CREDITS` | Nobody can give a schedule more than 200 credits |
| Only for some roles | Take the permission `schedule.use` from the others | Only the managers |
| Nothing by itself | `MODULES.schedules: false` | The routes answer `404` and the menu hides them |

It needs the module `queue`, and the jobs on (`JOBS.ENABLED`). All the keys: [Configuration, SCHEDULES](../CONFIGURATION.md#schedules).

## 4. Why it was built this way

- **Why does it run as the person, and not as the system?** A process of the system can read everything. The day its task is written badly, or tricked by a text it reads, it shows everything. As the person, the worst it can do is what they could do themselves.
- **Why are the permissions read again each time?** People change roles and leave. A schedule that remembered the permissions of January would still work for somebody who left in March.
- **Why is there no "approve always"?** It is the button everybody presses on the second day, and then nobody reviews. What reads runs alone; what changes something has a person behind it.
- **Why is an hour that passed long ago skipped?** The summary of Monday morning, on Tuesday night, is noise. And a server that comes back after a day would spend the credits of everybody at once.
- **Why does it turn itself off?** A schedule that fails every day sends an email every day, and people learn to ignore the emails of the application.

## 5. What it protects

- **The credits.** The call that would pass the cap is refused **before** it is sent. The cap of the month, of the role and of the plan are checked as always.
- **The company.** It runs inside the company where it was scheduled. Who leaves it, or is suspended, has no more times: it turns itself off and nothing is sent to them.
- **The email.** It never has what the AI wrote, only the title and the link. An email is read in shared screens and forwarded.
- **The link.** It goes through a page that opens the right company, and only after the person signs in.
- **Too many.** A limit per person, one time at once for each schedule, and a limit for "run now".
- **Audit and privacy.** Creating, changing and deleting one is audited: what and when, never the values the person wrote. The privacy export has them, and erasing the account deletes them.

## 6. Study the tests

| Test | What it shows |
|---|---|
| `test/unit/Schedules.test.ts` | The next hour with a change of clock and with short months, what a body may say, the cap of credits, the texts in five languages |
| `test/e2e/Schedules.e2e.test.ts` | A task at its hour; a change that waits for its approval; the cap; the failures in a row; a provider that is down; the file of a dashboard; who left the company; nobody sees another person's |

## 7. For interviews

**"How do you run something every day for thousands of people?"** Not with a timer for each one. Each row keeps its next hour, with an index. One job a minute takes the ones that are due and puts them in a queue, and the workers run them. Adding people adds rows, and adding machines adds speed.

**"How do you avoid running it twice?"** The row is claimed with `UPDATE ... WHERE next_run_at = <the one I read>`. Only one machine changes a row, and only that one adds the job, in the same transaction.

**"How do you let an AI work alone without fear?"** With the permissions of the person, a limit of money, a person who approves each change, and a history of what it did.

## 8. Try it yourself

1. Schedule a task for two minutes from now, and wait for its notice. Open the conversation.
2. Give it `max_credits: 1` and run it now with `POST /schedules/:id/run`. Read its `reason`.
3. Schedule a task that invites a person. See that the invitation does not exist until you approve it.
4. Stop the server before the hour of a schedule, and start it 10 minutes later. Then do it again with `SCHEDULES.LATE_HOURS` at `0.1`.

---

**Previous:** [Reports and dashboards](reports.md) · **Next:** [The chat for the customers of your customer](customer-chat.md) · **Index:** [Documentation index](../README.md)
