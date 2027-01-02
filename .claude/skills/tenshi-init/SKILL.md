---
name: tenshi-init
description: Create a new Tenshi project from scratch. Use when the user wants to start a project, install or configure Tenshi for the first time, set up the database, modules, tenancy, payments, AI, cache, files or email, or create the first administrator. Interviews the user step by step, builds an answers file without secrets, runs the installer and the setup, and then calls the skills of the shape, the plans, the payments and the languages.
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

1. **Check the ground.** Node 22.13 or newer (`node --version`), dependencies installed (`npm install`), and a database
   server the user can reach: MariaDB 11.7+, MySQL 8+, PostgreSQL 14+ or SQL Server 2022+. Ask where it runs. Do not start or change database servers yourself unless the user asks.
2. **Interview, one topic at a time.** Ask a single question, give your recommendation and the reason, wait for the
   answer. Talk in the language of the user. Topics, in this order:
   - **The shortcut (always the first question):** `basic` (the core plus email, notifications, preferences and the OpenAPI document),
     `saas` (basic plus billing, payments and organizations), `saas-ai` (saas plus ai, credits, prompts, rag and uploads) or `custom`
     (one by one). Recommend the smallest that fits; modules can be turned on later. Multi-tenant stays optional in all of them.
   - **Identity:** project name, one line that says what the product does (without companies the AI keeps to it: write it for a customer), and the time zone of their customers (`timeZone`, like `America/Costa_Rica`;
     recommend the one of this computer): the web, the emails and the reports write every date with it.
   - **The web** (if they have not said it): with the web of Tenshi, which you always recommend (sign-in, companies, plans, payments and
     the admin area already made, and a script writes the screens of each new table), or only the backend, for who has their own web
     or app. If they want it and there is no `web` folder next to this project, download it with the steps 3, 4 and 7 of `tenshi-new`,
     once the backend runs. With only the backend, ask for the address of their web: `--web-url`, because the links of the emails open there.
   - **Database:** ask first whether they already have a server, or a customer that asks for one. With no reason to choose another
     one, recommend `mariadb` (free, Tenshi is tested on it first, vectors inside). `mysql` when the hosting only gives that one,
     `postgres` when their team or their cloud already runs it, `mssql` when they sell to a company that already pays for SQL
     Server. Say that the data does not move by itself from one engine to another. The code is the same in the four
     (docs/en/DATABASES.md). Then host, port (each engine brings its own), database name and user. Do not ask for the password.
   - **The shape** (who signs in, who pays): with the interview of the skill `tenshi-saas-shape` (its steps 2 to 4). It ends in
     `shape`, `tenancy` and `customRoles` of the answers file; keep the other switches it found for step 8. `multi` turns on the
     module `organizations`. An internal tool is not a SaaS: `personal` and `single`, with no more questions.
   - **Modules** (only for `custom`; the other shortcuts already chose): the optional modules (`src/appModules.ts` lists them; `npm run tenshi -- --help` shows how to turn them
     on and off later). Recommend only what the project needs now; each can be turned on later. Say that a module that
     needs another turns it on too (for example `webhooks` needs `queue`).
   - **Payments** (only if the module `payments` is on): which providers. `fake` needs no account (recommended to start),
     `manual` is a bank transfer you confirm, the others need keys the user writes in `.env`. The details come in step 8.
   - **AI** (only if the module `ai` is on): provider and model (`ollama` is free and local; the others need a key in
     `.env`), whether to count AI credits and at what percent to pause, and for embeddings `local` (free, private, a
     model of about 240 MB) or `ai` (**warn: it sends every text to the provider and spends tokens**).
   - **Cache** `memory` (recommended for one process) or `redis`; **files** `local` or `s3`; **email** `log` (writes the
     emails to the log, good to start), `smtp` or `resend`.
   - **News by email** (not for an internal tool): will they write news or offers to their customers? Then the newsletter, which you
     recommend: a box in the sign-up, never ticked, and the news only for who says yes, with the proof the law asks for in many
     countries. Without it nobody is asked and everybody gets them until they unsubscribe. It is written in step 8.
   - **Sign in with Google, GitHub or LinkedIn?** (module `oauth`). Recommend Google when people buy alone. In step 8 you turn it on with
     `npm run tenshi config set -- OAUTH.PROVIDERS.GOOGLE.ENABLED=true`, and the **user** writes the three `TENSHI_OAUTH_GOOGLE_...` of `.env`.
   - **Environments:** which files to write, `local` (your machine, not committed), `dev`, `staging` and `prod` (committed,
     no secrets). Recommend `local` and `prod`. `TENSHI_ENV=<name>` picks one at run time.
   - **First administrator:** the email only.
3. **Read the map if the project already has code:** `.tenshi/map.md` (`npm run tenshi map`) says which modules exist.
   **Write the answers file** (`answers.json` in the project folder; the shape is in
   `automation/specs/init-answers.example.json`). Only the answers above, never a secret: the installer refuses a file
   with a key that looks like one.
4. **Preview:** `npm run tenshi init -- --answers=./answers.json --yes --no-setup --dry-run`. Show the summary to the user
   (modules turned on because another needs them, providers, cache, files, email) and ask for a clear yes.
   If the ports 3000 (backend) or 3001 (web) are taken, add `--port=<port> --web-url=http://localhost:<port>` here and in step 5.
5. **Install:** `npm run tenshi init -- --answers=./answers.json --yes --no-setup`. If `tenshi-config.json` already
   exists and differs, the installer stops, also in the preview. In a project just downloaded that file is the sample one: use
   `--force` in both steps. In any other, explain that `--force` replaces it keeping a backup (`tenshi-config.json.bak-<time>`),
   and use it only if the user agrees.
6. **The secrets are the user's.** Tell the user to open `.env` and replace every `CHANGE_ME` themselves: at least
   `TENSHI_DB_PASSWORD` and `TENSHI_SUPER_ADMIN_PASSWORD`, plus the keys of the payment, AI, email, S3 or Redis
   providers they chose. The random keys the installer wrote (tokens, encryption) must stay as they are. Do not read
   `.env` to the user, do not ask them to paste it. Wait until they say it is done.
7. **Setup:** `npm run setup -- --yes` (it creates the database when it is missing, runs the migrations and the
   seeds, and creates the administrator). Ask the user first whether the database may be created.
8. **Complete what the installer does not ask,** with these skills and in this order. Each one asks its own questions, shows its own
   dry run and writes with its script. The user may leave any of them for later: the sample plans and the five languages work.
   1. `tenshi-saas-shape`: only the switches that are left (who pays for a workspace, brand, domain), with `npm run tenshi config set`.
   2. `tenshi-billing-setup`, if the module `billing` is on: plans, prices, trial, coupons and credits.
   3. `tenshi-payments-setup`, if the module `payments` is on: the providers with their test keys and webhooks.
   4. `tenshi-ai-setup`, if the module `ai` is on: the pieces, the models of each level, who pays the AI and what a free plan may use.
   5. `tenshi-languages`: which languages are active and which one is the default.
   6. The newsletter, if they said yes: `npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true`. In a project that has accounts
      already, say first that nobody is subscribed until they say yes.
   Each environment has its file: what they write goes to every one the user chose (`--env=<name>`).
9. **Check:** `npm run module:status` (the modules are on or off as agreed), `npm run tenshi config check -- --env=<environment>`
   for each environment written (it prints names, never values), then follow the skill `tenshi-verify`.
10. **Next:** tell the user to start with `npm run dev` (`GET /health`), and offer the skill `tenshi-feature` for their
   first feature.

## If something fails

- `Setup failed` with a connection error: the server is down or the host, port or password in `.env` are wrong. Ask the
  user to check; do not retry in a loop.
- The installer says an option is refused: a secret was passed as an argument. Remove it, the user types it in `.env`.
- A module is missing from the list: it is not in `src/appModules.ts`.
