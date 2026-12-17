# Tenshi conventions

Short rules, one real example each. A convention test (`test/unit/Conventions.test.ts`) and ESLint (`npm run lint`) check the ones a machine can check.

## Contents
1. [Layers](#1-layers) · 2. [Module folder](#2-module-folder) · 3. [Routes](#3-routes) · 4. [Names](#4-names) · 5. [Errors](#5-errors-one-pattern) · 6. [Answers](#6-answers) · 7. [Comments](#7-comments) · 8. [Tests](#8-tests) · 9. [Imports](#9-imports-and-layers-of-the-repository) · 10. [What the machine checks](#10-what-the-machine-checks) · 11. [Definition of done](#11-definition-of-done)

Why these rules exist: see [PATTERNS](PATTERNS.md), [SOLID](SOLID.md) and the [decisions](adr/README.md). To contribute, read [CONTRIBUTING](../../CONTRIBUTING.md).

## 1. Layers

```
routes (GenericRoutes) -> controller -> service -> repository (GenericRepository) -> adapter
```

- **Routes** build the `RequestHandlerBuilder` first (before any work) and call the controller. A protocol route that does not use the builder is wrapped with `noProbe()`.
- **Controller** (`GenericController` / `ActionController`) is thin: it reads the request, calls the service and answers. It never writes SQL or business rules.
- **Service** holds the business rules and the transactions (`withTransaction`, `.transactional()`).
- **Repository** is the only layer that touches the database. A raw query belongs in a repository method.
- **Adapter** talks to something outside (a database engine, a payment provider, an email transport) behind an interface, chosen by a factory.

```ts
// controller: thin
async cancel(reqHandler: RequestHandler) {
    return this.run(reqHandler, ConstFunctions.UPDATE, async ({ viewer, httpExec }) => {
        const payment = await this.payments.cancel(viewer, idOf(reqHandler));   // the rule is in the service
        return httpExec.successAction(paymentToResponse(payment), ConstHTTPRequest.UPDATE_SUCCESS);
    });
}
```

## 2. Module folder

```
<module>/{routers,controllers,services,repositories,dtos,validations,privacy,reports,schedules,utils}
<module>/<Name>Module.ts          defineModule(...)
```

A folder that would be empty is not created. `reports` has the tables the module opens to the reports, and `schedules` what a person may schedule of it. `utils` is only for small helpers such as the module's table of error statuses.

```ts
export const ordersModule = defineModule({
    name: "orders",
    routes: () => [new OrderRoutes()],
    permissions: [{ module: "ORDER", actions: ["CREATE", "GET_ALL"] }],
    auditedActions: ["order.created", "order.canceled"],
});
```

## 3. Routes

- The generic CRUD is `/<entity>/get`, `/get_all`, `/add`, `/edit`, `/delete` (as in 1.x).
- A domain action is REST style: `/<resource>/:id/<action>` (`POST /payments/:id/refund`).
- Anything about the current user lives under `/me/...` (`GET /me/preferences`).
- An existing route is never renamed.
- Paths are written as Express 5 reads them:
  - a wildcard has a name: `/files/*path` (one or more segments; `req.params.path` is an array of them) or `/files{/*path}` (the bare `/files` too);
  - an optional part goes in braces: `/reports{/:year}` (not `/:year?`);
  - `?`, `+`, `*` without a name, `(`, `)`, `[` and `]` are not route syntax: there are no regular expressions in a path, the value is checked in a validation.

```ts
// GET /files/a/b.txt: req.params.path is ["a", "b.txt"]
this.router.get(`${this.getRouterName()}/files/*path`, (req: Request, res: Response) =>
    controller().file(this.handler(req, res, "getFile")));
```

## 4. Names

| What | Rule | Example |
|---|---|---|
| Permission | `module.action`, lowercase, words split by `_` | `payment.get_all`, `report.sales` |
| Screen permission | `ui.*` | `ui.dashboard` |
| Event | `module.action_in_the_past` | `role.created`, `payment.refunded` |
| Audited action | the same name as the event | `order.canceled` |
| Config key | `UPPER_CASE_WITH_UNDERSCORES` | `UPLOADS.SIGNED_URL_MINUTES` |
| `messages.json` key | `UPPER_CASE_WITH_UNDERSCORES`, and it is used | `ROLE_NOT_FOUND` |
| Table and column | `snake_case` | `user_notifications.created_date` |
| Class and file | `PascalCase`, one class per file | `OrderService.ts` |

Every table has `created_date`, `updated_date` and `is_deleted`.

## 5. Errors: one pattern

A service refuses with a **rule error**: a `RuleError` subclass with a `code` and a message that is safe to show (it says what to change; it never carries keys, SQL or a provider's answer).

```ts
export class RoleRuleError extends RuleError<"not_found" | "last_owner"> {}
throw new RoleRuleError("last_owner", "An organization needs at least one owner");
```

The module declares **one table** of `code -> HTTP status`; the **one helper** `answerRuleError` (`tenshi/errors/answerRuleError.ts`) applies it. Controllers do not write their own `answer<X>Error`.

```ts
export const ROLE_RULES: RuleTable = {
    errorClass: RoleRuleError,
    codes: { not_found: ConstStatusJson.NOT_FOUND, last_owner: ConstStatusJson.CONFLICT },
    otherwise: ConstStatusJson.VALIDATIONS,
};

protected answerError(reqHandler: RequestHandler, error: unknown) {
    return this.answerRules(reqHandler, error, ROLE_RULES);   // anything else: a general error (500 + reference)
}
```

An entry can also name a text of `messages.json` (`{ status, key }`), ask for a server log line (`log: true`) or be a function.

**The text is for developers, the code is the contract (2.1j).** `info` and `message` are **English only** (the API no longer translates them): a front end reads the stable codes and writes its own text in any language ([ADR 0022](adr/0022-english-api-with-stable-codes.md)).

- `data.reason`: the code of the rule that said no (`last_owner`, `seats_limit`, `organization_limit`...). A refusal of a rule that a screen must tell apart always has one.
- `data.errors`: one `{ field, code, params? }` per wrong field. `field` is the name of the contract (the one the client sent); `code` is one of `required`, `invalid`, `too_long`, `too_short`, `not_found`, `out_of_range`, `format`, `duplicate`; `params` has the numbers (`{ max: 150 }`). One helper builds them (`tenshi/errors/FieldErrors.ts`: `fieldError`, `requiredFields`, `invalidFactory`) and `RuleError.withFields(...)` carries them to `answerRuleError`.
- A database error never reaches the client as an engine code: a duplicate is `409` with `errors: [{ field, code: "duplicate" }]` (or `reason: "conflict"`), a value too long or null is `400`, a broken reference is `reason: "invalid_reference"`, anything else is a general error with a reference. Never a stack, SQL or errno (`tenshi/errors/DatabaseErrorCodes.ts`).
- The only text written **for people** is what the backend delivers itself: emails, receipts, notices, the page of unsubscribe and the names of the permissions. It is never written in the code: it lives in one JSON file per language (`tenshi/data/json/i18n/`, `tenshi/data/json/emailMessages/`), is read with `translate(language, area, key, variables)` and exists in the five languages, with the same keys and variables (a test fails if not). Dates, amounts and numbers go through `formatDate`, `formatMoney` and `formatNumber`. The language is always the one of the person: `languageOfUser(userId)`. See [Languages](modules/i18n.md) and the [translation glossary](i18n-glossary.md).

## 6. Answers

Every answer goes through `HttpAction`, with the shape and codes of `statusResponse.json`. A page of results uses `structPagination`.

```ts
return httpExec.successAction(data, ConstHTTPRequest.GET_ALL_SUCCESS);
return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
```

## 7. Comments

Every file starts with a block comment (after its imports) in English that says **what the file does and why**. Every public function has a one-line JSDoc. Write for a junior developer.

```ts
/*
    answerRuleError: the one place where a rule error becomes an HTTP answer.
*/

/** Whether [actor] may manage a role of [level]. */
export function canManageLevel(actor: RoleActor, level: number): boolean { ... }
```

## 8. Tests

- **Unit**: no database, with fakes (`<Something>.test.ts` in `test/unit`).
- **Integration**: with the database (`test/integration`).
- **E2E**: over HTTP (`<Something>.e2e.test.ts` in `test/e2e`).
- Test data has a prefix that is unique per run and is deleted in `afterAll`. Never drop, empty or recreate a database.
- Suites that use the database run with `--runInBand`.
- Every module has a unit test and an integration or e2e test (the table in `Conventions.test.ts`).

## 9. Imports and layers of the repository

- Imports use the aliases (`@TenshiJS/...`, `@modules/...`), never a relative path. The only exceptions are the entry points whose first line registers the aliases.
- `tenshi/` is the framework and never imports from `src/`; `src/` is only the application.

## 10. What the machine checks

- `npm run lint`: no unused variables or imports, `prefer-const`, `no-var`, no relative imports in `tenshi/` and `src/`, nothing of `src/` imported from `tenshi/`. There is no formatter on purpose.
- `Conventions.test.ts`: every module has its `defineModule`, permissions and tests; permissions and events are named `module.action`; every key of `messages.json` is used and every named key exists; every file of `tenshi/` has its header block; no module writes its own `answer<X>Error`; a module has only the standard folders.
- `OpenApi.e2e.test.ts`: every route builds its handler first or is marked `noProbe()`.

## 11. Definition of done

- **Documented as it is built.** A change is finished only when `docs/en` and `docs/es` (what it does, how to configure it, an example), `CHANGELOG.md` and the map (`npm run tenshi map`) say what changed, at the level of detail of a tutorial. The docs must stand on their own: the public site of Tenshi and its video tutorials are made from them, by people and by AI agents.
- **A template, configured per project.** Modules, tenancy (`single` or `multi`), the shapes of SaaS, payments and AI are chosen when a project starts and can change later; many projects are a plain SaaS with no companies ([Product shapes](PRODUCT-SHAPES.md)). Every feature says how it is turned on and off and how it behaves in each mode.
- **Tenshi 2.1 is the first public release of 2.x.** There are no 2.0 users: keep no code paths, options or defaults only for compatibility with 2.0, and do not write "a 2.0 client keeps working". What serves projects that come from 1.x stays (in the code, "before 2.0" means 1.x). The history in `CHANGELOG.md` and `UPGRADING.md` stays as it is; the module docs describe how things work today.
- **Clear code over clever code.** Known design patterns, a clear architecture and the right data structures, written so that a junior developer can read and debug it: small functions with names that say what they do, comments that say why.

---
**Previous:** [SOLID](SOLID.md) · **Next:** [Configuration](CONFIGURATION.md) · **Index:** [Documentation index](README.md)
