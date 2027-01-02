---
name: tenshi-module
description: Turn a Tenshi module on or off respecting its dependencies. Use when the user wants to enable, disable, add or remove a framework module (billing, payments, ai, queue, uploads...), turn on the newsletter or the sign-in with Google, check which modules are on, or delete the data of a module that is off.
---

# Turn modules on and off

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md): `npm run lint` and the convention tests check what a machine can.

Every feature of Tenshi is a module. `MODULES` in `tenshi-config.json` has one switch per module; the core modules are
always on. The command edits that file for you and checks the dependencies.

## Rules (always)

1. **Script first, LLM second.** Use `npm run tenshi module ...`; do not edit `MODULES` by hand.
2. **Never a secret in a command or in a file you write.** If the module needs keys (payments, AI, email), the user
   writes them in `.env`.
3. **Never delete data.** Turning a module off keeps its tables and rows. Deleting them is `module purge`, and only the
   user decides it (it asks them to write a confirmation and makes a backup first).
4. **Do not write by hand what a script generates.**
5. **Use the aliases** (`tenshi/*`, `@TenshiJS/*`, `@index/*`, `@modules/*`, `@entity/*`) in any code you touch.

## Steps

0. **Read the map first:** `.tenshi/map.md` (`npm run tenshi map` makes it) lists every module with its files, routes, events, tables and tests. Open only what it points to.
1. **Look:** `npm run tenshi module status` shows each module: on or off, installed, with data. It needs the
   database of the project (`.env` filled, see the skill `tenshi-init`).
2. **Turn on:** `npm run tenshi module enable <name>`. The modules it needs are turned on too and the command says
   which. Then:
   - the user fills in the keys the module needs in `.env` (never you);
   - run `npm run setup` (or `npm run tenshi migrate run`) so its tables are created, only for a module that was never
     installed;
   - **restart the app**: a module that the process did not load at startup needs a restart (a running app answers 404
     for it until then).
3. **Turn off:** `npm run tenshi module disable <name>`. It is refused for a core module and for a module another
   enabled module needs: say which, and turn those off first if the user agrees. Its routes answer 404 and its jobs
   stop; the data stays.
4. **Delete the data of a module that is off** (only if the user asks, and after saying it cannot be undone):
   `npm run tenshi module purge <name>`. It refuses if the module is on, core, or another module needs it. The user
   writes the confirmation `delete <name>` themselves; a backup `.sql` is written to `backups/` first (it is not
   committed).
5. **Check:** `npm run tenshi module status` again, then follow the skill `tenshi-verify`.

## Notes

- Multi-tenancy is not a module: `TENANCY.MODE` is `single` or `multi`; changing it on a project with data is
  `npm run tenancy:status`, `npm run tenancy:to-multi`, `npm run tenancy:to-single` (they ask for a written confirmation
  and make a backup).
- Two things people ask for are settings and not modules:
  - **The newsletter:** `npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true`. Say first that nobody is subscribed on that day: the web
    (2.5 or newer) asks each person once. The guide: `docs/en/modules/notifications-and-email.md`, section 3.3.
  - **Sign in with Google, GitHub or LinkedIn:** the module `oauth` on, and `npm run tenshi config set -- OAUTH.PROVIDERS.GOOGLE.ENABLED=true`.
    The user writes its keys in `.env` (`TENSHI_OAUTH_GOOGLE_...`).
- A module you generated (`npm run tenshi generate`) is in `src/appModules.ts` and has its own switch, on by default.
