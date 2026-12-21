# Reports

> **Modules covered:** `reports`
> **Level:** intermediate  ·  **Reading time:** 16 min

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

"How many people joined this month?" "Who spends the AI credits?" Every SaaS gets these questions, and most answer them with a new screen each time. The module `reports` (3.1.25) answers them with one engine and three doors:

- **By hand.** The person chooses what to count, by what, and from when. No AI is needed.
- **In words.** They write the question and the AI turns it into the same choices (`POST /reports/draft`).
- **In the chat.** The model uses the tool `report_query`, and the answer brings its chart ([AI and agents](ai-and-agents.md)).

A report may also arrive by itself at an hour, with its file ([Schedules](schedules.md)).

A chart is kept in a **report**: one of the person, of the company (for everybody or some roles), shared by an agency with its client workspaces, or written in the code of your application. A report keeps **what each chart asks, never an answer**: it is always today's data, with the permissions of who looks.

**Nobody writes SQL here, and the AI least of all.** A person or a model only chooses names of a closed list, the **catalog**. Tenshi writes the SQL.

### What Tenshi opens

| Dataset | What it is | Who reads it |
|---|---|---|
| `members` | The team: person, role, status, since when | `organization.member_read` |
| `invitations` | The invitations and whether they were accepted | `organization.invite` |
| `ai_usage` | Each time the AI worked: who, for what, its credits | `ai.usage_organization`; anybody else, their own rows |
| `payments` | The payments: amount, state, what they were for | `organization.billing` (single mode: `payment.get_all`); anybody else, their own |
| `companies`, `accounts`, `subscriptions`, `payments_all`, `ai_usage_all`, `activity` | The whole platform, with the cost of the AI | Only the super admin, outside a company |

`GET /reports/catalog` answers what **this** person may ask, in their language. A dataset of a module that is off is not there.

## 2. A small, complete example

"The credits of the AI by person, this month":

```bash
curl -X POST http://localhost:3000/reports/query \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "dataset": "ai_usage", "measures": ["sum:credits"], "groups": ["person"], "period": "this_month" }'
```

```json
{
  "data": {
    "dataset": { "name": "ai_usage", "label": "Use of the AI" },
    "reach": "all",
    "chart": "bar",
    "columns": [
      { "key": "person", "role": "group", "type": "text", "label": "Person" },
      { "key": "sum:credits", "role": "measure", "type": "number", "label": "Credits", "operation": "sum" }
    ],
    "rows": [["Member A", 420], ["Member B", 96]],
    "range": { "from": "2026-12-01", "to": "2026-12-15" },
    "truncated": false
  }
}
```

The parts of a query, all of them names of the catalog:

| Part | What it says | Example |
|---|---|---|
| `measures` | What is counted: `count`, or `sum`, `avg`, `min`, `max`, `distinct` of a field | `["sum:credits"]` |
| `groups` | One result for each...; a date with its step (`day`, `week`, `month`, `year`). At most two | `["created:month", "status"]` |
| `columns` | The rows one by one, instead of counting | `["person", "joined"]` |
| `only` | The short way to filter by values of a closed list; several of one field: any of them | `["status:pending"]` |
| `filters` | Only the rows that fulfil all of them | `[{ "field": "status", "op": "is", "value": "active" }]` |
| `period` | `today`, `yesterday`, `this_week`, `last_week`, `last_7_days`, `last_30_days`, `this_month`, `last_month`, `last_12_months`, `this_year`, `last_year`, `all`, `last_<number>_<days, weeks, months or years>`, or `custom` with `from` and `to` | `"last_45_days"` |
| `order`, `limit` | The first ones | `{ "by": "sum:credits", "dir": "desc" }`, `5` |
| `chart` | `auto` (by the shape of the answer), `number`, `line`, `bar` or `table` | `"auto"` |

Details that are easy to miss:

- **`reach: "own"`**: the person reads only their own rows. The screen must say it, or they will think it is the whole company.
- **`previous`**: one number alone also brings the same one of the period before, to compare. A month is compared with **the same days** of the month before.
- **"The last N" counts today's one too.** In December, `last_3_months` is October, November and December so far: three points by month. The most are 999 days, 260 weeks, 120 months or 20 years. `last_7_days` is just the most common one.
- **Two currencies never add up.** An amount always comes with its currency (one row for each), in minor units (cents).
- **A day without rows is 0**, not a hole in the line.

## 3. How it works inside

```mermaid
flowchart LR
    H[By hand] --> Q[readReportQuery<br/>only names of the catalog]
    W[In words] --> AI[The AI writes the query] --> Q
    C[Chat: report_query] --> Q
    D[Report] --> Q
    Q --> R[ReportRunner<br/>writes the SQL]
    R --> DB[(Database<br/>a SELECT with a time limit)]
    DB --> V[Table or chart]
    V --> F[CSV, Excel, PDF, PowerPoint]
```

- **The catalog** (`tenshi/reports/Datasets.ts`) is built for each person: their permissions, their company, their language.
- **The query** (`ReportQuery.ts`) is read with that catalog. A name that is not there is refused with the names there are, so a model corrects itself.
- **The SQL** (`ReportRunner.ts`) takes every table and column from the declaration, and every value goes as a parameter. The condition of the company is written by the runner, not by the query.
- **The dates** use the clock of `REPORTS.TIMEZONE`, with its changes of hour.
- **In words** (`POST /reports/draft`): the model gets the names of the catalog and the question, never a row. Tenshi also tells it which values and fields the question names ("failed" is `status:failed`), which is where a small model errs. The number of "the last 45 days" is read by the code too, in any of the five languages, and the model only gets its name (`last_45_days`). Its answer is JSON checked against a schema, its small slips are put right (`ReportDraft.ts`), and then it is read like any other query. When it is wrong it gets the reason and tries again, three times at most. When the data does not have it, the answer is `result: null`, `reason: "not_in_data"`: it says so instead of inventing.
- **In the chat**, the message keeps a **card** with the query. Opened another day, the screen asks again.
- **Files** (`POST /reports/export`): `csv`, `xlsx` (a sheet per chart, with real numbers and dates), `pdf` and `pptx` (the drawing and its numbers). They carry the brand of the company: its logo (PNG or JPEG; without one, its letter in its color), its color and its name, with the date on the clock of `REPORTS.TIMEZONE` and the number of each page. The name of the application goes small in the foot, and not at all for a company that hides it (`hide_powered_by`). They are written by Tenshi, without another dependency: the charts of a presentation are shapes a person may move and color, not charts of Excel.
- **They spend no credits.** A report, a query and a file ask the database, never a model. Only asking in words does (`POST /reports/draft`, and the chat).

### Routes

| Route | Permission | What it does |
|---|---|---|
| `GET /reports/catalog` | `report.use` | What I may ask |
| `POST /reports/query` | `report.use` | Answers one query |
| `POST /reports/results` | `report.use` | The charts of a report at once. One that fails says why (`no_access`, `invalid`, `too_slow`, `failed`) and the others go on |
| `POST /reports/draft` | `report.use`, piece `reports` of the AI | A question in words |
| `POST /reports/export` | `report.use` | A file |
| `GET /reports/dashboards`, `GET /reports/dashboards/:id` | `report.use` | The ones I see |
| `POST`, `PUT`, `DELETE /reports/dashboards` | `report.use`; one of the company, also `report.manage` | Write them |

The admin and the client roles get `report.use`; the admin and the owner of a company, `report.manage`. **The permission of the module only opens the door**: what can be read is decided by the permission of each dataset.

### Open your own data

Nothing of your application is open until you say so. In its module:

```ts
export const shopModule = defineModule({
    name: "shop",
    // ...
    datasets: [{
        name: "orders", entity: Order, scope: "company", permission: "order.get_all",
        own: { column: "seller_id" },
        label: "Orders", description: "One row per order of the shop", date: "created",
        where: [{ column: "is_deleted", is: 0 }],
        relations: [{ name: "seller", entity: User, on: "seller_id" }],
        fields: [
            { name: "created", label: "Date", type: "date", column: "created_date" },
            { name: "state", label: "State", type: "choice", column: "status", choices: [{ value: "paid", label: "Paid" }] },
            { name: "total", label: "Total", type: "money", column: "total", currency: "currency" },
            { name: "seller", label: "Seller", type: "text", of: "seller", columns: ["first_name", "last_name"], identity: true },
            { name: "email", label: "Email", type: "text", column: "customer_email", sensitive: true },
        ],
    }],
});
```

With that, the orders are in the catalog, in the box "in words" and in the chat. The important words:

- `scope`: `company` (the rows of the company of the request), `person` (the rows of who asks) or `platform` (every row, only for the super admin).
- `permission` is the one the routes of your module already check. `own` lets who does not have it read **their own** rows.
- `sensitive`: a person may add it to a list by hand; **no model is ever told that it exists**.
- `identity`: two people with the same name are counted apart.
- `choices`: a column that keeps a code people know by a name is a `choice`, never a `text`: the reports write the name and a condition is picked from a list. It may be a function of the person. `tenshi/reports/ReportChoices.ts` has the plans, the countries and the languages: `choices: planChoices`.
- `label` and `description` are read by the person and by the model. Their texts in each language go in `reports.<lang>.json` (`datasets.<name>.label`, `.fields.<field>`...).

The declaration is checked when the application starts: a field without its column, an amount without its currency or a dataset without a permission stops the start, with the reason.

**A report that comes with your application**, for who may read its data:

```ts
registerDashboard({
    name: "sales", title: "Sales", description: "What was sold, and who sold it.",
    widgets: [
        { key: "sold", title: "Sold", query: { dataset: "orders", measures: ["sum:total"], period: "this_month" } },
        { key: "sellers", title: "By seller", size: "wide", query: { dataset: "orders", measures: ["sum:total"], groups: ["seller"] } },
    ],
});
```

### Which one do I choose?

| You want | Set | Example |
|---|---|---|
| Reports by hand, without AI | `MODULES.reports: true`, `AI.FEATURES.REPORTS: false` | A product that does not sell AI yet |
| Questions in words for everybody | `AI.FEATURES.REPORTS: true` | Every plan has AI |
| Questions in words only in the paid plans | `AI.PLAN_FEATURES: ["reports"]` and `ai_reports` in those plans | The free plan builds its charts by hand |
| Without the reports of Tenshi | `REPORTS.TEMPLATES: []` | You bring your own with `registerDashboard` |
| Days on the clock of your customers | `REPORTS.TIMEZONE: "America/Costa_Rica"` | Your server runs in UTC and your customers are in one country |
| No reports at all | `MODULES.reports: false` | The routes answer `404` and the menu hides them |

All the keys: [Configuration, REPORTS](../CONFIGURATION.md#reports).

## 4. Why it was built this way

- **Why not let the AI write SQL?** It is the fastest demo and the worst idea in production: a prompt inside the data can ask for other tables, a wrong `JOIN` gives a wrong number that looks right, and one forgotten condition shows the data of another company. Tools of business intelligence solved this before AI: a **semantic layer**, where somebody who knows the data names what can be asked.
- **Why only relations to one row?** A relation to many rows counts each one several times. The totals would be wrong in silence, so it cannot be declared.
- **Why a report without its answers?** A stored answer gets old, and it would show a person what they may no longer read.
- **Why not a library of charts for the files?** The files need four shapes. The code is small, has no native parts and works the same on every server.

## 5. What it protects

- **The company.** It is in the `WHERE` of every query, written by the runner. A query has no way to name it.
- **The permissions of now.** A report, a card of the chat or a file asks again with the permissions of who looks, at that moment.
- **Sensitive fields.** A model never gets their names nor their values, and one that asks for them is told they do not exist.
- **The database.** Each query is one `SELECT` with a time limit (`REPORTS.TIMEOUT_MS`), a limit of rows, and a limit of requests per person. A slow one answers `503` (`report_too_slow`) and does not block the others.
- **Spreadsheets.** A text that begins with `=`, `+`, `-` or `@` never runs as a formula in Excel: a customer who calls themselves `=HYPERLINK(...)` stays a text.
- **Audit and privacy.** Writing a report of the company is audited. The privacy export has the reports of a person, and erasing the account deletes them.

## 6. Study the tests

| Test | What it shows |
|---|---|
| `test/unit/Reports.test.ts` | The days with a change of hour, the hostile queries that are refused, how each answer is drawn, and the files |
| `test/e2e/Reports.e2e.test.ts` | Three companies with their data: nobody reads another one's; own rows; currencies; sensitive fields; reports by role and by agency; the question in words; the card of the chat; the files; privacy |

## 7. For interviews

**"How do you let an AI answer questions about your database?"** Not with SQL. I give it a catalog of names, it answers JSON checked against a schema, and my code writes the SQL with parameters and the condition of the tenant. The worst it can do is ask the wrong question.

**"What is a semantic layer?"** The place where each number has one definition ("active person", "paid amount") and its permission. Every screen, file and model uses the same one, so two reports never give two totals.

**"How do you avoid that one report slows everybody down?"** A time limit in the database, a limit of rows, a few charts at once for each person, and a rate limit.

## 8. Try it yourself

1. `GET /reports/catalog` as the owner of a company, and as a member without permissions. Compare `reach`.
2. Ask the members grouped by `organization_id`. Read the `400`: it says the fields there are.
3. Declare a dataset of one of your tables with a `sensitive` field, run `npm run contract`, and ask about it in the chat. Then ask the chat for the sensitive field.
4. Save a report of the company with a chart of the members, and open it as a member without that permission: that chart says `no_access` and the others stay.

---

**Previous:** [Prompts and evals](prompts-and-evals.md) · **Next:** [Schedules](schedules.md) · **Index:** [Documentation index](../README.md)
