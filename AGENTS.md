# Tenshi: instructions for AI agents

Tenshi is a TypeScript backend framework (Express + TypeORM). `tenshi/` is the framework (the core, and its modules in `tenshi/builtin`); `src/` is only the application: its modules, entities, migrations, prompts and seeds, `src/appModules.ts` (which modules are on) and `src/server.ts`. Do not edit `tenshi/` to build a feature: make a module in `src/modules`.
Scripts do everything repetitive; you decide with the user what to build and write only the business rule.

**Questions about which options to choose or how to sell: start at `docs/en/BUILD-AND-SELL.md`** (skill `tenshi-advisor`).

## Rules

0. **Read the map first.** `.tenshi/map.md` (made by `npm run tenshi map`) lists every module with its files, routes (and who may call them), events, tables and tests. Read it before searching the code; open only the files it points to. After you change a module, a route or a table, run it again.
1. **Script first, LLM second.** Do not write by hand what a command generates (modules, entities, migrations, DTOs,
   routes, tests, `openapi.json`, the Postman collection, the TypeScript client).
2. **Never a secret in a command or in a file that is committed** (passwords, API keys, tokens). The user types them in
   the hidden prompt of `npm run tenshi init` or writes them in `.env` (never committed). Do not ask for them in chat.
3. **Never delete data**: no `DROP`, `TRUNCATE`, emptying or recreating databases. A change of a table is a new migration.
4. **Imports use the aliases**: `tenshi/*` and `@TenshiJS/*` (framework), `@index/*`, `@modules/*`, `@entity/*` (application).
   The framework never imports from `src/`.
5. **Style:** routes, controller, `RequestHandlerBuilder` (build it first in every handler), service, repository;
   comments in English; multi-table flows in a transaction (`.transactional()`).
6. **After changing a route:** `npm run contract`.
7. **Lists and permissions:** `get_all` takes `sort`, `order`, `q`, filters declared with `defineListSpec` + `.setListQuery(spec)`; a permission has a `scope` (`platform` or `organization`). Every route needs an OpenAPI example.
8. **Follow the conventions** of `docs/en/CONVENTIONS.md` (names, errors, headers, tests); `npm run lint` and the convention tests check them.
9. **Done** = CONVENTIONS §11 (docs en/es, CHANGELOG, map; per project; no 2.0-only paths; clear code).

## Commands

`npm run tenshi -- --help` lists them all.

| Task | Command |
| --- | --- |
| Create the project | `npm run tenshi init` (or `-- --yes --answers=./answers.json`), then `npm run setup` |
| New feature from a spec | `npm run tenshi generate -- --spec ./feature.spec.json` (`--dry-run` first) |
| One table / one endpoint | `npm run tenshi generate module <Name>`, `generate entity <module> <Name>`, `generate endpoint <module> <Table> <name>` |
| Modules | `npm run tenshi module status`, `module enable <name>`, `module disable <name>` |
| Migrations | `npm run tenshi migrate status`, `migrate run` |
| Contract | `npm run contract` (`-- --check` only compares) |
| Map of the project | `npm run tenshi map` (`-- --check` only compares) |
| API keys | `npm run tenshi apikey create -- --name="Web"` (shown once), `apikey list`, `apikey revoke <id>` |
| Tenancy | `npm run tenancy:status`, `tenancy:to-multi`, `:to-single`, `:repair-roles` |
| Configuration | `npm run tenshi config set -- KEY=value --dry-run`, `config get`, `config check -- --env=staging` |
| Plans, prices, coupons | `npm run tenshi plans -- apply --file=plans.json --dry-run`, `plans export` |
| Verify | `npm run typecheck`, `npm audit`, `npm run test:unit`, `npm run test:integration`, `npm run test:e2e` (or `npm run test:modules`: the core and the modules that are on) |

Spec examples and schema: `automation/specs/`.

Configuration: `TENSHI_ENV=staging` reads `tenshi-config.staging.json` (no secrets: they go in `.env` or `TENSHI_*` variables). `npm run tenshi init` asks a shortcut (Basic, SaaS, SaaS with AI) and writes only the chosen modules.
Commits carry `Signed-off-by` (`git commit -s`, the DCO). Code of conduct: `CODE_OF_CONDUCT.md`.

## Workflows

Step by step in `.claude/skills/<name>/SKILL.md` (if your tool lacks skills): `tenshi-new` (from zero), `tenshi-advisor`, `tenshi-init`,
`tenshi-saas-shape` (model, brand), `tenshi-billing-setup` (plans), `tenshi-payments-setup`, `tenshi-ai-setup`, `tenshi-languages`,
`tenshi-feature`, `tenshi-module`, `tenshi-verify` and `tenshi-upgrade` (from 1.x).
