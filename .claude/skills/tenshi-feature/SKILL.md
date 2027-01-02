---
name: tenshi-feature
description: Build a new feature in a Tenshi project (tables, relations, endpoints, permissions). Use when the user asks for a new module, entity, CRUD, table, relation or endpoint. Interviews the user, proposes a JSON spec, generates everything with `npm run tenshi generate`, and only then writes the business rule where the TODOs are, with its tests.
---

# Build a feature

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md): `npm run lint` and the convention tests check what a machine can.

The generator writes what is repetitive and never makes a typing mistake. You decide what to build with the user, run
the generator and write only the business rule.

## Rules (always)

1. **Script first, LLM second.** Run `npm run tenshi generate`; never write by hand an entity, migration, DTO, validation,
   repository, service, controller, route, `defineModule` or generated test.
2. **Never a secret in a command or in a file you write** (specs, tests, code, commit messages included).
3. **Never delete data.** No `DROP`, no destructive migration, no emptying tables. A change of a table is a new migration.
   Migrations and queries are written once, in the SQL of MySQL, whatever `DB.TYPE` says: Tenshi translates them. No `if` per
   engine, and the values always with `?` ([Choosing the database](../../../docs/en/DATABASES.md)).
4. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`, `tenshi/*`) and the style of the
   project: routes, controller, `RequestHandlerBuilder`, service, repository.
5. **A file that exists is never overwritten** by the generator. If it says `kept`, read the file before changing it.

## Steps

0. **Read the map first:** `.tenshi/map.md` (`npm run tenshi map` makes it) lists every module with its files, routes, events, tables and tests. Open only what it points to.
1. **Interview, one question at a time.** Recommend an answer and say why.
   - What does the user want to achieve? (one sentence)
   - How many tables, and what does each one hold? For each field: name (`snake_case`), type (`string`, `text`, `int`,
     `number`, `boolean`, `date`, `datetime`, `json`, `options`, `list`), required or optional, unique, indexed.
     Every field is required unless it has `?`. `!` is **unique**, not "required": use it only for a value nobody repeats, such as
     the number of an invoice (inside each company or person; `"unique": "everywhere"` in the spec for a public address).
   - **A day or a moment?** `date` is a day without an hour (a birthday, a due date): the same one in every country. `datetime` has the
     hour (an appointment). Choose it yourself from the name of the field and say it back; ask only when both make sense.
   - **A field with a fixed set of values: who changes the set?** Never leave it as a free `string`. Ask in the words of the user
     ("if tomorrow you want another kind, do you add it yourself, or does each company have its own?"):
     - The rule of the program depends on the value (`pending`, `paid`, `shipped`): `"type": "options", "options": ["pending", "paid"]`.
     - It only classifies, and whoever runs the SaaS adds more: `"type": "list", "list": "PET_KIND"`, with its name and the options it
       starts with in `lists` of the spec, in every active language. It is edited on Platform › Lists, with no new version.
     - Each company has its own: another table with `tenant: true`, and a relation to it.
   - How do the tables relate? One-to-many (a list has many tasks: the child gets a foreign key and an `onDelete`:
     `RESTRICT` is the safe default, `CASCADE` removes the children) or many-to-many (a bridge table).
   - **Whose is each row?** Never skip it: without an answer only the administrator reaches the table. Ask in the words of the user
     ("can one customer see the notes of another one?") and recommend from `TENANCY.MODE` and the shape:
     - Of the person who creates it: `personal: true`. The default in the shape `personal` (a habit, a note, a deck).
     - Of the company, and its team shares it: `tenant: true`. The default in `multi` (a patient, an invoice).
     - Of each member inside the company, and the owner sees all: both (the expenses of each employee).
     - Of the platform, and everybody reads the same (a catalog): neither, with `"memberAccess": "read"`.
     What points to a table of a person must be of a person too; the generator refuses the rest.
   - **What does the team do with it?** Only for a table of a company (`tenant: true`, not `personal`). The Owner and the Admin of the company
     do everything; ask what an ordinary Member does ("you invite a salesperson: do they see the orders? do they create them? may they
     delete one?") and write it in `memberAccess`: `none`, `read` (without an answer it is this one), `edit` (create and change) or `full`
     (also delete). Recommend `edit` for the daily work and `none` for what is sensitive (costs, salaries). It is given once, when the app
     starts with the table: later it is changed on Platform › Roles › Member.
   - **Does the plan limit how many?** ("The small plan allows 50 orders a month"; "the free one, 3 projects".) Then `"planLimit":
     "orders_per_month"` in the table (`_per_day`, `_per_week` or `_per_month`; without an ending it is how many can exist, and deleting one
     gives its place back). The generator writes it in every route that creates. Say that each plan needs its number, or it has no limit
     (skill `tenshi-billing-setup`), and that it counts only with the module `billing` on.
   - What endpoints besides the CRUD (`get`, `get_all`, `add`, `edit`, `delete`, and the bulk ones)? For each: name,
     method, the fields it receives and returns, who can use it (`grantTo`: `admin`, `client`, `owner`; without it,
     the same people as the table), and whether it must be audited.
   - Does it spend something each time it runs (AI, an export, a message, a data search)? Ask whether it **charges credits** and how
     many (it needs the module `credits`); if it costs you little, a limit of the plan is simpler (`requireQuota` in
     the route, "100 exports a month").
   - Is it only for some plans, or does each plan allow a different amount of something that is not a table? Then the module declares it (`planFeatures`, `planLimits`,
     `creditTypes` of `defineModule`, with its name in every language of the app), so the super admin turns it on in a plan from a list
     and nobody types a code (`docs/en/modules/billing.md`, section 3.16).
   - Should other tools hear when something happens here (an order paid, a task done)? Then the rule publishes an event
     (`<module>.<what_happened>`, one dot) and declares it for the webhooks (module `webhooks`; see
     `docs/en/modules/webhooks.md`, section 3.3). Skip it when nobody needs it.
   - Who can do what? Say it back, table by table, as the generator will print it ("the Owner and the Admin do everything; a Member sees it and
     changes nothing"), and ask if somebody needs more.
2. **Write the spec** as `<name>.spec.json` (JSON Schema: `automation/specs/tenshi-spec.schema.json`; examples:
   `automation/specs/examples/task-list.json` and `catalog.json`). Show it to the user and ask for a clear yes.
   No secrets and no real data in it.
   - **Propose the names people read, do not ask for each one.** The screen of the roles shows them. Read the active languages
     in `PREFERENCES.LANGUAGES` and write, in each one, `labels` for every table (its plural: `"es": "tareas"`) and `texts` for
     every extra endpoint or permission (`name` of 80 characters at most, `description` of 500 at most). Use the words of
     `docs/en/i18n-glossary.md`. The user corrects them when it reviews the spec.
   - What you leave out still works: it comes in English under the comment `// TODO translate`. Say which ones are left.
3. **Preview:** `npm run tenshi generate -- --spec ./<name>.spec.json --dry-run`. If it reports mistakes, fix the spec (each
   mistake names the key). Show the list of files.
4. **Generate:** `npm run tenshi generate -- --spec ./<name>.spec.json`. It writes the files, adds the module to
   `src/appModules.ts`, runs `npm run contract` and the tests it wrote, and prints the result. Fix a failure at its
   cause (read the output); do not skip the tests.
   - To add a table to a module that exists: `npm run tenshi generate entity <module> <Name> --fields=a:string,b:int?
     --belongs-to=<Parent> --many-to-many=<Other>` (`--belongs-to` makes a required foreign key to the parent; `--personal` or
     `--tenant` when the parent is; `--member-access=edit` and `--plan-limit=orders_per_month` as above).
   - To add an endpoint: `npm run tenshi generate endpoint <module> <Table> <name> --method=POST --body=a:string?
     --response=b:int --audited`.
5. **Write the business rule, only now.** Every extra endpoint has a skeleton: the route
   (`src/modules/<module>/routers/<Table>Routes.ts`), the action in the controller and the method of the service with a
   `TODO` and `throw new Error(...)` until it is written. Replace that throw with the rule in the **service**
   (`src/modules/<module>/services/<Table>Service.ts`); the controller and the route stay thin. Use the repositories of the
   module, `.transactional()` is already on the routes that write, and call the `notify...` method of an audited
   endpoint when the rule changes something. Keep the types the generator wrote (`...Input`, `...Result`).
   - **The table is of a person:** when `viewer.scope` is `"own"`, the rule reads and changes only the rows whose `user_id` is
     `viewer.userId`. Test it with two people: the second one gets nothing of the first.
   - **It reads with SQL of its own inside a transaction** (`.transactional()` or `withTransaction`): `readerInCourse(dataSource).query(...)`, or
     `managerInCourse(dataSource)` for a repository (`@TenshiJS/persistance/TransactionScope`). Never `dataSource.query` there: it asks for
     a second connection, and with many requests at once the server waits for it. The guide: `docs/en/core/transactions-and-concurrency.md`.
   - **Who may call the route without a permission?** Anybody (a menu, a public page), or any signed-in person (their own orders): say it
     in `openRoutes` of `defineModule`, `public` or `signedIn`, each route with its honest reason. A public one also goes in
     `HTTP_REQUEST.REQUEST_WITHOUT_JWT`. Never edit `RouteAccess.e2e.test.ts`: an update would undo it.
   - **It sends a notice:** `declareSystemNotice` in the `onLoad` of the module, and it is in the Notifications screen from the next
     start, with a text per language. **News or offers are not a notice:** the announcements of the platform send them and, with
     the newsletter on, only to who said yes. Never write a loop that emails every user.
   - **It charges credits:** declare the action at the top of the routes file, `declareCreditAction({ code: "product_description", credits: 5,
     name: "Write a product description", translations: { es: { name: "Escribir la descripción de un producto" } } })`, and put
     `.spendCredits(PRODUCT_DESCRIPTION.code)` in the `RequestHandlerBuilder` of the route. It answers 402 without credits, and a run that fails costs nothing. The start writes the price
     once; then the platform changes it, or `credit_actions` of the skill `tenshi-billing-setup`. If the action calls the AI, pass
     `free: coveredByAction(res)` in the context of the call, or the customer pays the price and the tokens. Give a price to work of the AI
     or of another paid service, never to a file the code writes (a PDF, an Excel: 0 credits). The guide: `docs/en/modules/credits.md`.
   - **It runs by itself for each person** ("every Monday, send me..."): do not write a cron job. Call `registerScheduleKind` in the `onLoad`
     of the module with `check` (may this person?) and `run` (as the person); the hours, retries, notices and the cap of credits are done.
     The guide: `docs/en/modules/schedules.md`.
6. **Write its tests.** Replace the `it.todo` of `test/unit/<Table>.test.ts` with real tests of the rule (unit, with fake
   repositories) and add integration or e2e cases where the rule touches the database or the route. Test the branches:
   the allowed case, each refusal, and the empty case. The tests run with the sample configuration of Tenshi: a file of tests
   whose rule needs the language, the plans or the roles of the project imports `../support/projectConfig` before anything else.
7. **Contract:** `npm run contract` after any change of a route (it regenerates `openapi.json`, the Postman collection
   and the TypeScript client). `npm run contract -- --check` only compares.
8. **Run the tests of the feature** (`npx jest test/unit/<Table>.test.ts test/e2e/<Table>.e2e.test.ts --runInBand`; the
   suites that use the database need `TENSHI_ENV_FILE` pointing to a file the user keeps outside the repository), then
   follow the skill `tenshi-verify`.
9. **Tell the user** what was created, which TODOs you finished, which tables a migration creates (they run with
   `npm run setup` or `npm run tenshi migrate run`), and that `MODULES.<module>` in `tenshi-config.json` turns the
   module off.
