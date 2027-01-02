---
name: tenshi-verify
description: Verify a Tenshi project after a change. Use after writing code, generating a feature, turning a module on or off, or before a commit or a release; or when the typecheck, the audit, the contract or the tests fail and the user asks what to do. Runs the typecheck, the audit, the contract check and the test suite, and explains what to do with each failure.
---

# Verify the project

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md): `npm run lint` and the convention tests check what a machine can.

Run the checks in this order, stop at the first one that fails, fix its cause and run it again.

## Rules (always)

1. **Script first, LLM second.** Regenerate generated things with their command (`npm run contract`,
   `npm run tenshi generate`), never by editing them by hand.
2. **Never a secret in a command or in a file you write.** The test database settings live in a file the user keeps
   outside the repository (`TENSHI_ENV_FILE=<path to that file>` in the environment of the terminal); you never read or
   print it.
3. **Never delete data.** No `DROP`, no emptying or recreating a database to make a test pass. The tests remove only the
   rows they create; if a test leaves rows behind, fix the test.
4. **Do not weaken a test** to make it pass: fix the code, or explain to the user why the test was wrong.
5. **Use the aliases** (`tenshi/*`, `@TenshiJS/*`, `@index/*`, `@modules/*`, `@entity/*`) in any code you fix, never a relative path that leaves its folder.

## Steps

1. **Typecheck:** `npm run typecheck`. Fix the type errors in your code. A generated file with a type error is a bug of
   the spec or of the generator: re-read the spec before editing the file.
2. **Audit:** `npm audit`. Report the vulnerabilities to the user; do not add dependencies or run `npm audit fix --force`
   without their agreement.
3. **Contract:** `npm run contract -- --check`. If it fails, a route changed: run `npm run contract` and look at the
   difference of `openapi.json` before keeping it. Build the `RequestHandlerBuilder` first in every route handler (the
   OpenAPI probe stops there).
4. **Tests:**
   - quick, no database: `npm run test:unit`;
   - with the database: `npm run test:integration` and `npm run test:e2e` (one process at a time: `--runInBand`);
   - everything with coverage: `npm run test:coverage`.
   Without a test database configured the database suites are skipped (set `TENSHI_REQUIRE_DB_TESTS=1` to make that a failure).
   `npm run test:setup` creates and updates the test databases (once, and again after an upgrade with migrations).
   When an empty one was forgotten, the first run prepares it, which takes some minutes: wait for it.
   The tests use the sample configuration of Tenshi, never `tenshi-config.json`. Three read the project's:
   `test/unit/ProjectFiles.test.ts`; `RouteAccess`, only the paths opened in `HTTP_REQUEST.REQUEST_WITHOUT_JWT`; and the tests
   of the modules of the project that import `test/support/projectConfig.ts`.
5. **If a test fails:**
   - read the first failure, not the last: later ones are often a consequence;
   - run only that file (`npx jest test/unit/<name>.test.ts --runInBand`);
   - never change `tenshi-config.json` to make a test pass: a test of Tenshi does not depend on it. A test of `src/modules`
     that needs the language, the plans or the roles of the project imports `test/support/projectConfig.ts` first;
   - a `401` or `403` in an e2e test is usually a permission that was not seeded: it is created the first time the module
     starts, or with `npm run test:setup`;
   - `RouteAccess` fails for a route of the project: give it its permission or, when it is open on purpose, its reason in
     `openRoutes` of its module. "It asks for a session" means the opposite: the reason is there and its path is missing in
     `HTTP_REQUEST.REQUEST_WITHOUT_JWT`. Never add the route to the lists of that test;
   - "the administrator role of the test database does not have the level 80": that database was made by a suite of several
     companies. Ask for a new name in the test settings and run `npm run test:setup`;
   - a `Duplicate entry` or a leftover row means an earlier run did not clean up: remove only that row, never the table;
   - a timeout on the database suites: the server is down or `TENSHI_ENV_FILE` is wrong; do not loop retrying.
6. **Report** to the user what ran, what failed and what you changed, in plain words.
