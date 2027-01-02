---
name: tenshi-upgrade
description: Upgrade a Tenshi 1.x project to 2.x, or update to a newer 2.x release. Use when the user wants to upgrade, migrate from 1.x, update the framework, import the roles of an old project, or understand what changed between versions (UPGRADING).
---

# Upgrade a project

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md): `npm run lint` and the convention tests check what a machine can.

An upgrade is a sequence of small, reversible steps. Read what changed before touching anything.

## Rules (always)

1. **Script first, LLM second.** Migrations, the roles import and the contract have commands; do not write SQL or edit
   generated files by hand.
2. **Never a secret in a command or in a file you write.** Keys stay in `.env`; do not copy them into the new config,
   the chat or a commit.
3. **Never delete data.** No `DROP`, no `TRUNCATE`, no recreating the database. Migrations only add; old migrations are
   never edited or removed.
4. **Use the aliases** (`tenshi/*`, `@TenshiJS/*`, `@index/*`, `@modules/*`, `@entity/*`) in any code you change.
5. **Ask the user for a backup of the database before the migrations run** (a dump, made by them with their own tools),
   and wait for them to say it is done.

## Steps

0. **Read the map first:** `.tenshi/map.md` (`npm run tenshi map` makes it) lists every module with its files, routes, events, tables and tests. Open only what it points to.
1. **Read the notes.** `UPGRADING.md` of the release (in the repository root or in the release you are moving to) lists
   what was removed, what replaces it and what to do. Read it fully; if the file is missing, ask the user for the
   release notes and do not guess.
2. **Branch and clean state.** The working tree should be committed or stashed by the user first, so the upgrade is one
   reviewable change.
3. **Update the framework files** the way the user got Tenshi (merge the new release into the project). A conflict in a file of
   Tenshi that the user did not change on purpose takes the side of Tenshi (`git checkout --theirs <file>`). On Windows, "Your
   local changes would be overwritten" in a clean tree goes away with `git status` and the same merge again. Keep the
   application code in `src/` and the user's configuration; the framework is `tenshi/`. A 1.x project that edited a module of
   `src/modules` that now comes with the framework (it lives in `tenshi/builtin`) moves that change to a module of its own
   in `src/modules`, or extends it from there.
4. **Configuration.** Compare `tenshi-config.json` with the one of the release. New keys are filled with safe defaults by
   the framework; keys that were renamed or removed are in `UPGRADING.md` (the startup log also names the removed
   ones). Modules are one switch each in `MODULES`: `npm run tenshi module status`.
5. **Roles of a 1.x project.** If the project had a `roles.json`, import it once: `npm run roles:import -- <path to
   roles.json>`. It only adds roles and permissions (nothing is changed or removed, and running it again adds nothing),
   and it asks the user to write `import roles` as a confirmation.
6. **Migrations.** `npm run tenshi migrate status` shows what is pending; after the backup, `npm run tenshi migrate run`
   (or `npm run setup`). If one fails, stop: report the error and do not edit the migration.
7. **Regenerate the contract:** `npm run contract`.
8. **Verify:** follow the skill `tenshi-verify` in full.
9. **If the project is multi-organization** (or will be), `npm run tenancy:status` explains the mode; moving a database
   with data between `single` and `multi` is `npm run tenancy:to-multi` / `npm run tenancy:to-single`, which ask for a
   written confirmation and make a backup first.
10. **From 2.0 to 2.1** (`UPGRADING.md`, section 16): run the migrations; `JWT.REFRESH_TOKEN.ROTATE` is on by default (the clients must save the new `refresh_token`; turn it off only while an app of 1.x is updated), and `GET /refresh_token/{token}` is off by default (`AUTH.LEGACY_GET_REFRESH` to `true` only while an app of 1.x still calls it); one API key per client with `npm run tenshi apikey create` (never paste a key in chat or in a file that is committed); the password rules are now `AUTH.PASSWORD_POLICY` (move a changed `PASSWORD_REQUIRED_REGEX` of the project's `regex.json` there; Tenshi ships no list of passwords: `BLOCKLIST_FILE` or a registered `PasswordBlocklist` is the project's choice).
11. **From 2.1 to 2.2** (`UPGRADING.md`, section 18): look in the migrations of `src/` for a `UNIQUE INDEX` in a table that has
    `tenant_id`. Its value is unique in the whole application, so one company blocks the others: tell the user which tables they
    are, and write the migration with `uniquePerOwner` and the change of the entity for the ones they confirm (a public address
    stays as it is).
12. **From 2.4 to 2.5** (`UPGRADING.md`, section 23). No migration, and everything new is off. Look in `src/` for:
    - `dataSource.query` or `.manager` inside `withTransaction` or a `.transactional()` route: change it for `readerInCourse` or
      `managerInCourse`. With many requests at once the old one could stop the server;
    - routes of the project in `PUBLIC_ROUTES` or `LOGIN_ONLY` of `test/e2e/RouteAccess.e2e.test.ts`: move them to `openRoutes` of
      their module, and take the test as it comes (the one of 2.5.1 or newer: it reads the paths that the project opens);
    - code that adds the notices of a module to the Notifications screen by hand: it is not needed any more.
    Then ask if they want the newsletter. Say first that nobody is subscribed on that day, and that the web is updated before:
    `npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true`.
13. **Report** the list of the steps done, the ones left for the user (keys in `.env`, restarting the processes) and
    anything in `UPGRADING.md` that needs a decision.
