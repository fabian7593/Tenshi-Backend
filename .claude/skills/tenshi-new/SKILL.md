---
name: tenshi-new
description: Start a new SaaS from an idea, in an empty folder. Use when the user says "I want a SaaS for X", wants to create or download a new Tenshi project, or has the plugin and no project yet. Asks what they want to sell, the name, the folder, whether they want the web of Tenshi too (recommended) or only the backend, and whether they want a landing page; downloads the published version, installs it, and goes on with tenshi-advisor and tenshi-init until the user signs in.
---

# Start a new SaaS

From an idea to a project that runs, with the user signed in. This skill downloads and connects; the skills `tenshi-advisor` and
`tenshi-init` decide the options and write them.

## Rules (always)

1. **Script first, LLM second.** Git downloads the projects and their installers write the files. Do not write by hand a
   configuration, a module or a screen.
2. **Never a secret in a command, in a file or in the chat.** The user writes the passwords in `.env`; you do not open that file.
3. **Never delete data.** Never use a folder that is not empty, never replace a database that exists. If something is there, stop and ask.
4. **One question at a time**, in the language of the user, with your recommendation first. Skip what they already said.
5. **Use the aliases** (`@modules/*`, `@entity/*`, `@TenshiJS/*`) if you write code. Install no program without asking.

## Steps

1. **Ask**, one by one:
   - **What do you want to sell, and to whom?** Keep the answer for `tenshi-advisor`: it is its first question.
   - **The name** of the product.
   - **With the web of Tenshi, or only the backend?** Always recommend the web: sign-in, companies and their teams, plans and
     payments, the AI chat and the admin area are already made, in five languages, and each new table gets its screens from a
     script. "Only the backend" is for who already has a web or an app, or wants to write their own: they get the API, its OpenAPI
     document and a TypeScript client. The web can be added later.
   - **With the web: do you want a landing page** (what a visitor reads before the sign-in)? Recommend it when they sell to people who
     do not know them yet. Not for a tool of one company, nor when they already have a website: the address opens the sign-in. It
     can be added later. Do not choose its kind here: step 8 does.
   - **The folder:** propose `./<name>`. It gets `backend` and, with the web, `web` next to it.
2. **Look at the computer:** Node 22.13 or newer (`node --version`), `git --version`, and a database server they can reach:
   MariaDB 11.7+ (the recommended one), MySQL 8+, PostgreSQL 14+ or SQL Server 2022+. If one is
   missing, say which and where to get it, and wait. See whether the ports 3000 (backend) and 3001 (web) are free;
   if not, propose two that are.
3. **Download the newest published version**, never a branch. Find the tag with
   `git ls-remote --tags --refs --sort=-v:refname https://github.com/fabian7593/Tenshi-Backend.git "v*"` (the first line), then:
   - `git clone --branch <tag> https://github.com/fabian7593/Tenshi-Backend.git <folder>/backend`
   - With the web, **the same tag**: `git clone --branch <tag> https://github.com/fabian7593/Tenshi-Frontend.git <folder>/web`
   - In each one: `git switch -c main` and `git remote rename origin tenshi`. The project is theirs, and new versions of Tenshi
     still arrive with `git fetch tenshi --tags`.
4. **Install the packages:** `npm ci` in `backend`, and then in `web`. Each one takes some minutes: wait until it ends, because
   the installers need them.
5. **The backend**, from its folder: follow `tenshi-advisor` with what they told you, and then `tenshi-init`. In a project just
   downloaded, `tenshi-config.json` is the sample one: use `--force` from the preview on (it keeps a backup). Add `--port=<port>` and
   `--web-url=<address of the web>` when they are not 3000 and `http://localhost:3001`. With only the backend, ask for the address of
   their own web or app: the links of the emails open there.
6. **Start the backend:** `npm run dev`, and wait until `GET /health` answers.
7. **The web**, from its folder (skip it with only the backend):
   - Ask for the look, `neon` (dark, the default), `halo` or `ink`, and for one sentence that says what the product does.
   - `npm run tf -- init --yes --name="<name>" --tagline="<sentence>" --template=<look> --backend=http://localhost:<port> --origin=http://localhost:<web port> --backend-env=../backend/.env`.
     The last option takes the key of the API from that file, without showing it.
   - `npm run dev`. The user opens `/sign-in` and enters with the administrator email and the password they wrote in `.env`.
8. **The landing page**, only if they want one: from the folder of the web, follow `tenshi-frontend-landing`. It recommends a kind from
   what they sell, writes the words with them and never invents customers, opinions nor numbers. A demo or a waiting list needs
   the module `leads` in the backend, which keeps the contacts: that skill turns it on.
9. **Save it:** write `<folder>/CLAUDE.md` with one line for each part (`backend/AGENTS.md` and `web/AGENTS.md` are the instructions),
   and make the first commit in each repository. Look at `git status` first: `.env` is never in it.
10. **What comes next:** the first table of the product. `tenshi-feature` in the backend; then, with the web,
   `tenshi-frontend-contract` and `tenshi-frontend-feature` for its screens. If the user has the plugin `tenshi` and chose the web,
   offer the second one: `/plugin install tenshi-frontend@tenshi`.

## If something fails

- The download stops: the folder is not empty, or there is no internet. Do not empty the folder: propose another name.
- `Setup failed`: see the end of `tenshi-init`. `npm run setup -- --yes` can be run again: it goes on from where it stopped.
- The web says that the backend is off: it is not running, or `--backend` has another port.
