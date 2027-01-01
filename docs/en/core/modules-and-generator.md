# Modules and the generator

> **Modules covered:** `core`
> **Level:** basic  ·  **Reading time:** 15 min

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

A **module** is one feature with everything it brings, declared in one file with `defineModule`: routes, entities, migrations, jobs, permissions, audited actions, privacy handlers. Turning a feature on or off is one line in `MODULES`.

You do not write a module by hand. The **generator** (`npm run tenshi generate ...`) writes the files, the tests and the registration; you then fill in the business rules.

## 2. A small, complete example

First ask the generator what it *would* write, without writing anything (`--dry-run`). This is the real output for a module called `DocsDemo` with three fields:

```bash
npm run tenshi -- generate module DocsDemo --fields="title:string!,qty:int,note:text?" --dry-run
```

```text
would create src/entity/DocsDemo.ts
would create src/migrations/docsdemo/1795997124077-DocsDemo.ts
would create src/modules/docsdemo/dtos/DocsDemoDTO.ts
would create src/modules/docsdemo/validations/DocsDemoValidations.ts
would create src/modules/docsdemo/repositories/DocsDemoRepository.ts
would create src/modules/docsdemo/services/DocsDemoService.ts
would create src/modules/docsdemo/controllers/DocsDemoController.ts
would create src/modules/docsdemo/routers/DocsDemoRoutes.ts
would create src/modules/docsdemo/DocsDemoModule.ts
would create test/unit/DocsDemo.test.ts
would create test/integration/DocsDemo.test.ts
would create test/e2e/DocsDemo.e2e.test.ts
would add DocsDemo to APP_MODULES in src/appModules.ts
would create src/modules/docsdemo/module.spec.json

Dry run: nothing was written.
```

Reading it:

| Line | What it is |
|---|---|
| `src/entity/...` | The TypeORM entity (`title` is required and unique: `string!`; `note` is optional text: `text?`). |
| `src/migrations/docsdemo/...` | An **idempotent** migration (`CREATE TABLE IF NOT EXISTS`) in the module's own folder. |
| `dtos`, `validations`, `repositories`, `services`, `controllers`, `routers` | The layers of [the previous guide](request-lifecycle.md), one file each. |
| `DocsDemoModule.ts` | The `defineModule` call: the single source of truth for the module. |
| 3 test files | Unit, integration (database) and e2e tests. |
| `add ... to APP_MODULES` | The registration, done at the anchors `// tenshi:generated-imports` and `// tenshi:generated-modules`. |
| `module.spec.json` | The spec of the module, so `generate entity` and `generate endpoint` can edit it later. |

A module with several tables comes from a spec file. Real dry run with the example that ships in the repo:

```bash
npm run tenshi -- generate --spec automation/specs/examples/task-list.json --dry-run
```

It plans two tables (`TaskList`, `Task`), one migration for the whole module (`src/migrations/tasks/...-Tasks.ts`), one set of layers per table, **one** `TasksModule.ts`, six test files and the line in `APP_MODULES`.

The generated `defineModule` looks like this (from the template in `automation/ModuleGenerator.ts`; the permissions list depends on the options):

```ts
export const docsDemoModule = defineModule({
    name: "docsdemo",
    version: "1.0.0",
    description: "...",
    enabledByDefault: true,
    routes: () => [new DocsDemoRoutes()],
    entities: [DocsDemo],
    migrations: [appModuleMigrationsDir("docsdemo")],
    permissions: [ /* module + actions, with grantTo and texts */ ],
    // Always written to the audit trail, even with AUDIT.ENABLED off
    auditedActions: ["docsdemo.created", "docsdemo.updated", "docsdemo.deleted"],
});
```

A limit of the plan on the rows of a table is written by the generator ([how many a plan allows](#how-many-a-plan-allows)). If the module opens something only some plans have, limits something else or spends its own credits, it says so with `planFeatures`, `planLimits` and `creditTypes`: the editor of plans lists them by name ([Billing, 3.16](../modules/billing.md#316-what-a-plan-can-include-by-name)).

Turn modules on and off from the CLI. Real messages, from `automation/ModuleCatalog.ts`:

```bash
npm run tenshi -- module enable credits
# credits ... is turned on too: <module> needs it   (one line per dependency it adds)
# Turned on: credits
# It is still off in tenshi-config.prod.json: ...   (only when another environment has it off)
# Restart the app, and run npm run setup (or npm run migration:run) so its tables are created. ...

npm run tenshi -- module disable credits
# Turned off: credits
# Its routes answer 404 and its jobs stop; its data stays. npm run module:purge -- credits deletes it (with a backup).
```

`module status` prints one line per module: its name, `on`/`off`, `core`, and `installed <version>` or `not installed` (plus `, has data`).

## 3. How it works inside

**Where the pieces live.**

- `tenshi/modules/defineModule.ts`: the type of a module and its checks. A wrong definition stops the start with a message that names the module. `openRoutes` lists the routes of the module that anybody, or anybody with a session, may call, each with its reason: the test that checks who may call what reads it there ([Testing](../TESTING.md#who-may-call-what-and-who-reaches-what)). `seed` writes the rows of the module when the database connects; `seedDeclared`, once every module ran its `onLoad`, the rows for what the other modules declared there. Both only add what is missing.
- `tenshi/modules/ModuleRegistry.ts`: the registry (`moduleRegistry`). It knows every module and applies the rules below.
- `src/appModules.ts`: the **composition** of your application: the built-in modules plus yours, in the order their routes are mounted. Importing it registers them. The framework finds it by convention (`tenshi/app/Composition.ts`), never by a static import from `src/`.
- `tenshi/modules/ModuleStateRepository.ts` and the table `tenshi_modules`: the *real* state (installed, version, has data).
- `tenshi/modules/ModuleRoutes.ts`: mounts each module's routers behind a **gate** that answers 404 while the module is off.

**On, installed, loaded, active.**

| Word | Meaning | Where it comes from |
|---|---|---|
| **On** (enabled) | You want it. Core modules are always on; the others follow `MODULES.<name>`, then `enabledByDefault`. | `tenshi-config.json` → `MODULES` |
| **Installed** | Its tables exist. A module with migrations is installed when one of its migrations is registered in the migrations table. | database (`tenshi_modules` + migrations) |
| **Loaded** | This process registered its entities and migrations at start. | start of the process |
| **Active** | Loaded **and** on: routes answer, jobs run, subscribers listen. | both |

**Enable vs install.** Turning a module on in the file does not create tables. The start loads the entities and migration folders only of modules that are on or installed, so the tables of a module that was never turned on are never created. The first time you turn one on: edit `MODULES` (or `module enable`), run `npm run setup` (or `npm run migration:run`) and restart. A hot reload of the file says "needs a restart" if this process did not load the module.

**Turning off is gentle.** Routes answer 404, jobs skip their run, the queue stops taking its job types, subscribers stop hearing events. **Data is never touched**, and privacy export/delete still reach it. Turning it on again needs no restart if it stayed loaded.

**Rules the registry enforces** (`ModuleRegistry.ts`):

- the app does not start when an enabled module needs one that is off or unknown (`dependsOn`);
- a hot reload that would turn off a module another enabled module needs is **not applied**;
- `npm run tenshi module purge <name> --confirm="delete <name>"` deletes the tables. It refuses if the module is core, still on, needed by another module, referenced by a foreign key from outside, or the confirmation text is missing. It writes a `.sql` backup first, then drops the tables, forgets the migrations and marks it not installed.

```mermaid
flowchart LR
    A["tenshi-config.json<br/>MODULES"] --> R[ModuleRegistry]
    B["src/appModules.ts<br/>APP_MODULES"] --> R
    S[("tenshi_modules<br/>+ migrations table")] --> R
    R --> L["Load entities and<br/>migrations of on or installed modules"]
    R --> G["Gate: routes answer 404<br/>while off"]
    R --> J["Jobs, queue handlers,<br/>subscribers only while active"]
```

**The generator commands** (`automation/Tenshi.ts`, `GenerateCommand.ts`, `ModuleGenerator.ts`):

| Command | What it does |
|---|---|
| `generate module <Name> [--personal] [--tenant] [--member-access=<a>] [--plan-limit=<l>] [--folder=<f>] [--fields=a:string!,b:int,c:text?]` | One table: all the files above. `--personal` and `--tenant` say [whose the rows are](#whose-the-rows-are), `--member-access` [what the team does](#what-your-team-can-do-with-a-table) and `--plan-limit` [how many a plan allows](#how-many-a-plan-allows). |
| `generate -- --spec <file.json>` | Several tables, 1-N and N-N relations, indexes, extra endpoints, permissions. Schema: `automation/specs/tenshi-spec.schema.json`. |
| `generate entity <module> <Name> [--personal] [--tenant] [--member-access=<a>] [--plan-limit=<l>] [--belongs-to=<Table>] [--many-to-many=<Table>]` | Adds a table (with its own migration) to a module that exists. |
| `generate endpoint <module> <Table> <name> [--method=POST]` | Adds a route with a service method that throws "not written yet" (a `TODO` you fill in). |
| `--dry-run`, `--no-tests`, `--no-contract` | Show only / do not run the written tests / do not run `npm run contract`. |

The generator **never overwrites** a file (it reports `kept`). When it ends it runs `npm run contract` and the tests it wrote. `generate entity` and `generate endpoint` need the `module.spec.json` of a module the generator made; on a hand-made module they say so and write nothing (real message: *There is no src/modules/<m>/module.spec.json ... Add the table or the route by hand*).

#### The types of a field

| Type | What it keeps | Column |
|---|---|---|
| `string` | A short text, up to 255 letters: a name, a phone, an email | `varchar(255)` |
| `text` | A long text: a note, a description | `text` |
| `int` | A whole number: a quantity, minutes, **money in cents** | `int` |
| `number` | A number with decimals: a weight, a distance | `double` |
| `boolean` | Yes or no | `tinyint` |
| `date`, `datetime` | A day; a day and an hour ([the difference](#dates-and-fields-with-a-fixed-set-of-values)) | `date`, `datetime` |
| `options` | One value of a fixed set, decided by the program | `varchar(60)` |
| `list` | One value of a list that whoever runs the SaaS edits | `varchar(100)` |
| `json` | A small structure without columns of its own | `json` |

`?` makes the field optional and `!` makes it [unique](#values-that-are-not-repeated).

**For money, which one do I choose?** `int`, in the smallest unit: 19.00 is `1900`. A `double` rounds, and after many sums a cent is missing. Tenshi keeps its own prices that way. `number` is fine for an amount that is only shown and never added up.

#### Whose the rows are

| You write | Who sees a row | Example |
|---|---|---|
| Nothing | Only the administrator. A client gets `403` | The catalog of the SaaS, a price list |
| `--personal` | The person who created it, and the administrator | A habit, a note, a deck of cards |
| `--tenant` | The company: its owner, its administrator, and its members as [you say](#what-your-team-can-do-with-a-table) | An invoice, a patient of a clinic |
| `--personal --tenant` | The person who created it, inside its company. The owner of the company sees all of them | The expenses each employee reports |

In a spec it is `"personal": true` or `"tenant": true`, for the whole module or for one table.

**Which one do I choose?** Ask who would be upset to see the row:

- Another customer: `--personal` if your customer is one person, `--tenant` if it is a company.
- Another member of the same team: add `--personal` to `--tenant`.
- Nobody, because everybody reads the same: `--member-access=read` alone. Every account sees the rows, and only the administrator changes them.

#### What your team can do with a table

With `--tenant`, the owner and the administrator of the company do everything. What the people they invite do (the role **Member**) is for you to say, with `--member-access`:

| You write | A member of the company | Example |
|---|---|---|
| Nothing, or `--member-access=read` | Sees the rows and changes nothing | The price list of the shop |
| `--member-access=edit` | Sees, creates and edits. Does not delete | The orders, the customers |
| `--member-access=full` | Everything, deleting too | The notes of the team |
| `--member-access=none` | Does not see the table | The salaries, the costs |

In a spec it is `"memberAccess": "edit"`, for the whole module or for one table. When it ends, the generator says who sees each table, and warns you if a member sees a table but not the one its forms choose from.

**Which one do I choose?** Think of an ordinary day: if a member could not do their work without it, `edit`. If deleting by mistake would hurt, never `full`. If you do not know, write nothing: seeing is safe, and you can open more later.

> **You can change it later.** What you choose here is given **once**, the first time the app starts with the table. From then on the screen decides: sign in as super admin and open Platform › Roles › Member, tick what a member may do, and save. It applies at once.

**A company never sees the rows of another one**, whatever you choose. And in an app without companies nothing of this is given: the generator writes it with `grantMembers`, which only counts [with companies](../modules/roles-and-permissions.md#3-how-it-works-inside).

#### How many a plan allows

`--plan-limit=orders_per_month` counts each new row against the plan of who creates it (the company, when there are companies). In a spec it is `"planLimit": "orders_per_month"`, in the table.

| The name ends in | What it counts | Example |
|---|---|---|
| `_per_day`, `_per_week`, `_per_month` | How many are created in that time. Deleting one does not give it back | `orders_per_month` |
| Nothing of that | How many exist now. Deleting one gives its place back | `brands`, `projects` |

The generator puts it in the route that creates one and in the one that creates many at once, so the plan cannot be skipped. Only the rows that are saved count, and a list that does not fit is refused whole. Two things are left for you: give the limit a number in each plan (a plan without it has **no limit**), and have the module `billing` on, because it is the one that knows the plan of each customer.

**What `--personal` writes for you.** A person cannot reach the rows of another one by the id, a filter, the bulk routes or the body:

- **The permissions.** The client has the five of the table, only for its own rows (`grantOwn: ["client"]`; see [the scope `own`](../modules/roles-and-permissions.md)), and the administrator has them for all.
- **The owner of a row.** It is who creates it, whatever the body says, and it never changes (`.setOwnerField("user_id")` in the routes).
- **The links.** A card can only point to a deck of the same person. The deck of somebody else gets the same answer as one that does not exist: `400`, `invalid_reference`. That is why a table that points to a personal one must be personal too.
- **The privacy.** The rows are in the export of the account, and closing the account deletes them (`personalEntities` in the module; see [Privacy](../modules/privacy.md)).
- **A test with two people**, inside the test the generator writes for the table.

An extra endpoint has the permissions of its table too (another one: `grantTo` in the spec, or `--grant-to=admin`). Its rule is yours to write: when `viewer.scope` is `"own"`, read and change only the rows whose `user_id` is `viewer.userId`. The generator leaves that note in the service.

#### Dates, and fields with a fixed set of values

| You write | The person sees | What is kept |
|---|---|---|
| `born:date` | A day, without an hour | `2026-01-31`: a day of the calendar, the same one in every time zone |
| `starts:datetime` | A day and an hour, in the time zone of the person | An instant |
| `status:options=pending/paid/shipped` | A list to choose from. **The program decides** the values | The value itself |
| `kind:list=PET_KIND` | A list to choose from. **Whoever runs the SaaS decides** the options, on the screen of the lists | The code of the option |

`?` and `!` go before the `=`: `kind:list?=PET_KIND`. A `list` lives in the module `udc`: when it is off, the generator turns it on in every configuration file of the project and says so.

**Which one do I choose?** Ask who changes the list, and what happens when it changes:

- The code does something different for each value (a paid order is shipped): `options`. A new value needs new code anyway.
- It only classifies, and tomorrow somebody wants another one (kinds of pet, reasons of a visit): `list`. Nobody needs a new version of the program. See [UDC](../modules/platform.md#udc-unit-dynamic-central).
- Each company has its own (its categories, its branches): neither. It is a table with `--tenant`, and the field points to it (`--belongs-to`), so a company never sees the ones of another.

A value that is not in the set answers `400` with `data.errors[]` (`invalid`, with what is allowed), and so does a day that does not exist (`2026-02-30`). The database refuses nothing by itself: the check is in the repository, so it also runs in the bulk routes. The contract carries `enum` or `x-list`, and the front end draws the right control from it.

#### Values that are not repeated

`!` after the type (`number:string!`) means **no two rows have the same value**. It does not mean "required": every field is required unless it has `?`.

| The table | Two rows with the same value |
|---|---|
| Of the application (nothing) | Never |
| `--tenant` | Never in the same company. Two companies can both have the invoice `A-1` |
| `--personal` | Never for the same person |
| `--personal --tenant` | Never for the same person in the same company |

A deleted row gives its value back: who deletes the patient "Toby" can create another "Toby". A repeated value answers `409` with `data.errors[]` (`duplicate`) on that field, and never says that another company has it.

**Which one do I choose?** Almost always `!`. When the value is an address that anybody can open (`myapp.com/p/summer-sale`), it has to be different in the whole application: write `"unique": "everywhere"` in a [spec](../modules/openapi-and-generator.md). Then a deleted row keeps its value, so an old link never opens the page of somebody else.

`!` is refused in `options`, `list` and `boolean` (there would be one row for each value) and in `text` and `json` (too long; use `string`). For several columns together, use `indexes` in the spec: `{ "fields": ["branch", "number"], "unique": true }`.

**How it works.** The table gets the column `scope_key`, which the database fills with the company or the person, and `NULL` when the row is deleted. The unique index is `(scope_key, number)`. The migration writes it with `uniquePerOwner(...)`, and you can use the same helper in a migration of yours.

On Windows PowerShell, write the double dash between quotes: `npm run tenshi '--' generate ...`.

**Configuration.** `MODULES` (a boolean per module) and `UDC.TYPES` are in [CONFIGURATION.md](../CONFIGURATION.md). Generated modules are `enabledByDefault: true`.

### Add a column to a table you already have

`generate entity` adds a new **table**. For a new **column** you change three files and let a command write the migration. Example: the allergies of a customer.

**1. The entity**, `src/entity/Customer.ts`. If the table may have rows, the column needs `nullable` or a default value:

```ts
@Column({ type: "varchar", length: 255, nullable: true, default: null })
allergies: string | null;
```

**2. The DTO**, `src/modules/<module>/dtos/CustomerDTO.ts`: one line to read it and one to answer it.

```ts
entity.allergies = source.allergies;     // in buildEntity
allergies: entity.allergies,             // in entityToResponse
```

If it is required, add it to `src/modules/<module>/validations/CustomerValidations.ts`. If people sort or filter by it, add it to the `defineListSpec` of the routes.

**3. The migration and the contract:**

```bash
npm run migration:generate -- AddAllergiesToCustomer   # writes the difference between your entities and the database
npm run migration:run
npm run contract
```

Read the migration before you run it. It may also replace a foreign key by the same one with another name: that is the name TypeORM gives it, and nothing is lost.

**4. The screens.** In the folder of the web:

```bash
npx tsx scripts/tf.ts contract sync --from=../my-app
npx tsx scripts/tf.ts generate feature customer --spec=.tenshi-frontend/specs/customer.json
```

The list, the form and the detail get the new field. What you wrote by hand stays as it is, and so do the messages: add the name of the field to `columns` and `fields` of `src/features/customer/messages/`, in each language.

**Never edit a migration that already ran**: the other computers and your server would not get the change. Write a new one.

### Names for people: `labels` and `texts`

The screen of the roles shows "Create tasks", not `task.create`. The generator writes that name and a description for each permission, in English and in every active language of the project (`PREFERENCES.LANGUAGES`, see [Languages](../modules/i18n.md)). You only say two things in the spec:

```json
{
  "module": "tasks",
  "tables": [{
    "name": "Task",
    "fields": ["title:string"],
    "labels": { "en": "tasks", "es": "tareas", "pt-BR": "tarefas", "zh-CN": "任务", "ja": "タスク" }
  }],
  "endpoints": [{
    "table": "Task", "name": "complete", "method": "POST",
    "texts": { "es": { "name": "Completar tareas", "description": "Marcar una tarea como hecha." } }
  }]
}
```

- `labels` is the **plural** of the table in each language. With it the generator writes the five permissions of the CRUD ("Crear tareas", "Editar tareas"...). Without `en` it takes it from the name of the table.
- `texts` is the name (80 characters at most) and the description (500) of the permission of an endpoint, or of an extra permission.
- **What you leave out still works:** the text is the English one under the comment `// TODO translate`. Search that comment to find what is pending:

```ts
texts: {
    en: { name: "Create tasks", description: "Create tasks." },
    es: { name: "Crear tareas", description: "Crear tareas." },
    // TODO translate
    ja: { name: "Create tasks", description: "Create tasks." },
},
```

**Which one do I choose?** Give `labels` in every language you turned on: it is one word per language. Write `texts` when an endpoint has a name of its own ("Complete tasks"), because no pattern can guess it.

### 3.1 A page of a list with its numbers: `enrichPage`

An adapter (`IAdapterFromBody`) can implement `enrichPage(rows, entities)`. `GenericController.getAll` calls it once with the whole page, after the rows are read, and the adapter adds the extra fields with grouped queries (`GROUP BY` over the ids of the page), never one query per row. `OrganizationDTO` uses it to add `members_count`, `plan_code`, `plan_name`, `subscription_status` and `credit_balance`; `PlanController` does the same for `active_subscribers` and `trial_subscribers`.

## 4. Why it was built this way

- **One declaration per module.** Before, a feature was spread over the app file, the entity list, the migration list and the permissions file. Now `defineModule` is the only place; the app, the CLI and the tests read the same list. See [ADR 0008](../adr/0008-modules-as-single-source-of-truth.md).
- **Generator first.** A module written by hand costs more tokens and has more mistakes than one the generator writes with tests included. The rule is: generate, then adapt. See [ADR 0019](../adr/0019-generator-first.md).
- **Installed is not enabled.** An off module keeps its tables, so turning it on again loses nothing, and the user's privacy rights still reach its data. The cost: a first-time enable needs `setup` and a restart.
- **The framework never imports `src/`.** The composition is found by a path convention, so the framework stays reusable. See [ADR 0001](../adr/0001-framework-and-app-split.md).
- **Idempotent migrations in a folder per module**, so a module that is never on never creates a table.

The discarded alternative was feature flags (`AI.ENABLED`, `PAYMENTS.ENABLED`...) scattered in each section. They were removed: they lived in many places and could disagree with what was installed.

## 5. What it protects

- **A broken composition fails at start**, with the text of what to change (`ModuleConfigurationError`), instead of failing at the first request.
- **Data is never deleted by accident.** Turning off keeps the data; only `module purge` deletes, with a written confirmation and a backup first.
- **No hidden code paths.** An off module's routes answer 404 even if the process still has them mounted.
- **The generator writes the safe defaults:** audited actions, permissions with explicit `grantTo`, idempotent migrations, `RuleError` classes, a header in every file. `test/unit/Conventions.test.ts` checks the standard.
- **Common mistakes avoided:** a module registered before the one it depends on; a migration that fails on the second run; a permission nobody was granted.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/ModuleRegistry.test.ts` | `defineModule` (`refuses what cannot work, with a clear message`), `the rules of MODULES` (`a module that needs one that is off (or unknown) cannot start...`, `loads the core, the enabled and the installed modules, dependencies first`), and `the routes of a module answer 404 while it is off (no restart)`. |
| `test/integration/Modules.test.ts` | `modules: installed only when on, turned off without losing data, and their data deleted only by the purge`: `a module that is off and was never installed: its migrations are not loaded...`, `the purge refuses: a core module, a module that is on...`, `with the confirmation: a backup first...`. |
| `test/e2e/HotReload.e2e.test.ts` | `A1 modules: one turned off answers 404 at once and works again when it is on; one that others need is never turned off`, and `turning on a module this process did not load at start needs a restart`. |
| `test/unit/ModuleGenerator.test.ts` | `planModule` (`plans the twelve files in the folders of Tenshi`), `writeModule and registerModule` (`writes the files and keeps the ones that exist`, `registers the module in APP_MODULES once`). |
| `test/e2e/ModuleGenerator.e2e.test.ts` | `every generated file compiles with the Tenshi of today`, `the migration runs again without harm`, `its routes are in the OpenAPI document...`. |
| `test/e2e/PersonalGenerator.e2e.test.ts` | The tables of each person: `nobody reaches the rows of another person: by id, by a filter, by the body or through a deck`. |
| `test/e2e/SpecGenerator.e2e.test.ts` | The multi-table spec with 1-N and N-N relations: it compiles, the migration runs twice and the generated tests pass. |
| `test/unit/TenshiCli.test.ts` | How `npm run tenshi` delegates each command. |

## 7. For interviews

**Q:** What is the difference between a module being *enabled* and being *installed*?
**A:** Enabled is the wish (`MODULES`); installed is the fact (its tables exist and its migrations ran). The start loads entities and migrations only for modules that are on or installed, so enabling needs `setup` and a restart the first time, but disabling is instant and keeps the data.

**Q:** Why do the routes of a disabled module answer 404 instead of being removed?
**A:** Routers are mounted once at start, behind a gate that reads `MODULES` on every request. That allows hot reload without rebuilding the Express app.

**Q:** Why is `tenshi/` not allowed to import from `src/`?
**A:** So the framework can be reused by any project. The application tells the framework its modules through a convention (`src/appModules.ts`), and an architecture test fails if a framework file imports application code.

**Q:** What does `--dry-run` give you and why is it useful in a team?
**A:** It prints the files the generator would write and writes none. You review the plan (and run the command in a scratch branch) before touching the repo; it also makes the generator safe to demo.

**Q:** How do you delete a module's data safely?
**A:** Turn it off, make sure nothing depends on it, then run `module purge <name> --confirm="delete <name>"`. It backs up to a `.sql` file first and refuses in the dangerous cases.

## 8. Try it yourself

1. Print the plan without writing anything, then check that the repository is unchanged:

   ```bash
   npm run tenshi -- generate module Widget --fields="title:string!,qty:int" --dry-run
   git status --short
   ```

   You should see the files listed in section 2 plus the registration line and `Dry run: nothing was written.`; `git status` shows no new file.
2. Run the same with the spec example and count the tables:

   ```bash
   npm run tenshi -- generate --spec automation/specs/examples/task-list.json --dry-run
   ```

3. Read the registry rules in a test, without a database:

   ```bash
   npx jest test/unit/ModuleRegistry.test.ts --coverage=false
   ```

   Observe `a module that needs one that is off (or unknown) cannot start, and the text says what to change`.

---
**Previous:** [Layers and a request from end to end](request-lifecycle.md) · **Next:** [Authentication and OAuth](../modules/auth.md) · **Index:** [Documentation index](../README.md)
