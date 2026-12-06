---
name: tenshi-init
description: Create a new Tenshi project from scratch. Use when the user wants to start a project, install or configure Tenshi for the first time, set up the database, modules, tenancy, payments, AI, cache, files or email, or create the first administrator. Interviews the user step by step, builds an answers file without secrets, runs the installer and the setup.
---

# Create a Tenshi project

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md): `npm run lint` and the convention tests check what a machine can.

Tenshi is a framework: the installer (`npm run tenshi init`) does the repetitive work. Your job is to ask the right
questions, write an answers file, run the commands and keep the secrets out of everything you touch.

## Rules (always)

1. **Script first, LLM second.** The installer writes `tenshi-config.json` and `.env`. Do not write them by hand.
2. **Never a secret in a command or in a file you write.** No password, key or token in an argument, in the answers
   file, in a script, in a commit or in the chat. You never ask for them and you never type them. The user types them in
   the hidden prompt of their own terminal, or writes them in `.env` themselves.
3. **Never delete data.** No `DROP`, no emptying or recreating a database. If something exists, stop and ask.
4. **Use the aliases** (`tenshi/*`, `@TenshiJS/*`, `@index/*`, `@modules/*`, `@entity/*`) in any code you write.
5. **Do not write by hand what a script generates** (modules, entities, migrations, routes, tests, the OpenAPI document).

## Steps

1. **Check the ground.** Node 22.13 or newer (`node --version`), dependencies installed (`npm install`), and a MariaDB or
   MySQL server the user can reach. Ask where it runs. Do not start or change database servers yourself unless the user asks.
2. **Interview, one topic at a time.** Ask a single question, give your recommendation and the reason, wait for the
   answer. Talk in the language of the user. Topics, in this order:
   - **The shortcut (always the first question):** `basic` (the core plus email, notifications and the OpenAPI document),
     `saas` (basic plus billing, payments and organizations), `saas-ai` (saas plus ai, credits, prompts and rag) or `custom`
     (one by one). Recommend the smallest that fits; modules can be turned on later. Multi-tenant stays optional in all of them.
   - **Identity:** project name and a one-line description.
   - **Database:** engine (recommend `mariadb`: what Tenshi is tested with), host, port, database name, user.
     Do not ask for the password.
   - **Modules** (only for `custom`; the other shortcuts already chose): the optional modules (`src/appModules.ts` lists them; `npm run tenshi -- --help` shows how to turn them
     on and off later). Recommend only what the project needs now; each can be turned on later. Say that a module that
     needs another turns it on too (for example `webhooks` needs `queue`).
   - **Tenancy:** `single` (one organization, recommended for most projects) or `multi` (each customer has isolated data; it turns on the module `organizations` and what it needs, and the installer says so).
   - **Payments** (only if the module `payments` is on): which providers. `fake` needs no account (development),
     `manual` is a bank transfer you confirm, the others need keys the user writes in `.env`.
   - **AI** (only if the module `ai` is on): provider and model (`ollama` is free and local; the others need a key in
     `.env`), whether to count AI credits and at what percent to pause, and for embeddings `local` (free, private, a
     model of about 240 MB) or `ai` (**warn: it sends every text to the provider and spends tokens**).
   - **Cache** `memory` (recommended for one process) or `redis`; **files** `local` or `s3`; **email** `log` (writes the
     emails to the log, good to start), `smtp` or `resend`.
   - **Environments:** which files to write, `local` (your machine, not committed), `dev`, `staging` and `prod` (committed,
     no secrets). Recommend `local` and `prod`. `TENSHI_ENV=<name>` picks one at run time.
   - **First administrator:** the email only.
3. **Read the map if the project already has code:** `.tenshi/map.md` (`npm run tenshi map`) says which modules exist.
   **Write the answers file** (`answers.json` in the project folder; the shape is in
   `automation/specs/init-answers.example.json`). Only the answers above, never a secret: the installer refuses a file
   with a key that looks like one.
4. **Preview:** `npm run tenshi init -- --answers=./answers.json --yes --no-setup --dry-run`. Show the summary to the user
   (modules turned on because another needs them, providers, cache, files, email) and ask for a clear yes.
5. **Install:** `npm run tenshi init -- --answers=./answers.json --yes --no-setup`. If `tenshi-config.json` already
   exists and differs, the installer stops: explain that `--force` replaces it keeping a backup
   (`tenshi-config.json.bak-<time>`), and use it only if the user agrees.
6. **The secrets are the user's.** Tell the user to open `.env` and replace every `CHANGE_ME` themselves: at least
   `TENSHI_DB_PASSWORD` and `TENSHI_SUPER_ADMIN_PASSWORD`, plus the keys of the payment, AI, email, S3 or Redis
   providers they chose. The random keys the installer wrote (tokens, encryption) must stay as they are. Do not read
   `.env` to the user, do not ask them to paste it. Wait until they say it is done.
7. **Setup:** `npm run setup -- --yes` (it creates the database when it is missing, runs the migrations and the
   seeds, and creates the administrator). Ask the user first whether the database may be created.
8. **Check:** `npm run module:status` (the modules are on or off as agreed), `npm run tenshi config check -- --env=<environment>`
   for each environment written (it prints names, never values), then follow the skill `tenshi-verify`.
9. **Next:** tell the user to start with `npm run dev` (`GET /health`), and offer the skill `tenshi-feature` for their
   first feature.

## If something fails

- `Setup failed` with a connection error: the server is down or the host, port or password in `.env` are wrong. Ask the
  user to check; do not retry in a loop.
- The installer says an option is refused: a secret was passed as an argument. Remove it, the user types it in `.env`.
- A module is missing from the list: it is not in `src/appModules.ts`.
