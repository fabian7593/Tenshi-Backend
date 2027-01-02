# Tenshi: notes for Claude

The rules and the commands are in **`AGENTS.md`**: read it first, do not copy it here. Then read **`.tenshi/map.md`** (`npm run tenshi map`): every module with its files, routes, events, tables and tests, so you open only what you need. The step-by-step workflows are the skills in **`.claude/skills/`** (`tenshi-new`, `tenshi-advisor`, `tenshi-init`, `tenshi-saas-shape`, `tenshi-billing-setup`, `tenshi-payments-setup`, `tenshi-ai-setup`, `tenshi-languages`, `tenshi-feature`, `tenshi-module`, `tenshi-verify`, `tenshi-upgrade`): use the one that matches the task. Conventions: `docs/en/CONVENTIONS.md`. Map of all the docs: `docs/en/README.md`. Which options to choose, or how to sell: `docs/en/BUILD-AND-SELL.md`.

## Project rules

- `tenshi/` is the **framework**; `src/` is the **application**. The framework never imports from `src/`. Do not edit `tenshi/` to build a feature: make a module in `src/modules`.
- Imports go **by alias**, never by a relative path that leaves its folder (`npm run lint` checks it):

  | Alias | Points to |
  |-------|-----------|
  | `@TenshiJS/*`, `tenshi/*` | `tenshi/*` (framework) |
  | `@index/*` | `src/*` |
  | `@modules/*` | `src/modules/*` |
  | `@entity/*` | `src/entity/*` |
  | `@data/*` | `src/data/json/*` |

- Style layers: routes, controller (thin), service (the business rule and transactions), repository (the only code that touches the database), adapter. In every route handler build the `RequestHandlerBuilder` **first**.
- Comments are written in English.
- **No junk code.** What a change replaces is deleted in the same change: no dead functions, unused keys, commented-out code or old files kept "just in case".

## What to do and what not to do

- **A new module, table or endpoint: run the generator** (`npm run tenshi generate ...`, preview with `--dry-run`). Do not write entities, migrations, DTOs, repositories, controllers, routes or generated tests by hand.
- **After changing a route run `npm run contract`.** `openapi.json`, the Postman collection and `client/tenshi-client.ts` are generated: never edit them by hand.
- **Inside a transaction, read with its connection:** `readerInCourse(dataSource)` or `managerInCourse(dataSource)`, never `dataSource.query` (docs/en/core/transactions-and-concurrency.md).
- **An open route says why** in `openRoutes` of its module; do not edit `RouteAccess.e2e.test.ts`. **News by email** go only through the announcements, never with a loop of yours.
- **Never put a secret in a command or in a committed file.** The user writes secrets in `.env` (never committed); do not ask for them in chat.
- **Never delete databases or data** (`DROP`, `TRUNCATE`, emptying or recreating). A change of a table is a new migration; never edit an old one. Tests delete only the rows they created.

## Tests

| Command | Runs |
|---------|------|
| `npm run test:unit` | no database needed (also the convention tests) |
| `npm run test:modules` | only the tests of the core and of the modules your configuration turns on |
| `npm run test:integration`, `npm run test:e2e` | need a MariaDB test database (`TENSHI_ENV_FILE`, see `docs/en/TESTING.md`) |
| `npm run test:coverage` | everything, with the coverage report |
| `npm run typecheck`, `npm run lint` | types and the repository rules |

Run one file with `npx jest <file> --runInBand`. **Never weaken, skip or delete a test to make it pass**: fix the code, or explain why the test was wrong. Before finishing, follow the skill `tenshi-verify`.
