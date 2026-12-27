# Deployment

How to put Tenshi in production: pick one of two ways to run it (Docker, or a server with PM2), give each environment its own configuration file, keep the secrets out of git, run the migrations, and check that it is healthy. Everything here was checked against `Dockerfile`, `scripts/cluster.js`, `scripts/native-cluster.js`, `ecosystem.config.js`, `deploy-prod.sh`, `package.json` and `.github/workflows/ci.yml`.

## Contents

- [Two ways to run it](#two-ways-to-run-it)
- [One configuration file per environment](#one-configuration-file-per-environment)
- [Path A: Docker](#path-a-docker)
- [Path B: a server with PM2](#path-b-a-server-with-pm2)
- [Build the app](#build-the-app)
- [Production configuration and secrets](#production-configuration-and-secrets)
- [Several processes: native cluster or pm2](#several-processes-native-cluster-or-pm2)
- [Migrations in production](#migrations-in-production)
- [The commands, the environment file and PowerShell](#the-commands-the-environment-file-and-powershell)
- [Backups](#backups)
- [`openapi.json` must be deployed](#openapijson-must-be-deployed)
- [HTTPS and a reverse proxy](#https-and-a-reverse-proxy)
- [Custom domains of your customers](#custom-domains-of-your-customers)
- [Health, ready and graceful shutdown](#health-ready-and-graceful-shutdown)
- [Shared state with several processes](#shared-state-with-several-processes)
- [The CI of GitHub](#the-ci-of-github)
- [The script `deploy-prod.sh`](#the-script-deploy-prodsh)
- [Production checklist](#production-checklist)
- [Try it yourself](#try-it-yourself)

## Two ways to run it

Both are first-class and both run the same compiled app, with the same configuration files and the same `config check`. Choose by where your servers are, not by which one is "the real one".

| | **A. Docker** | **B. A server with PM2** |
|---|---|---|
| You need | Docker on the host (or an orchestrator) | Node.js LTS, `npm i -g pm2` and a reverse proxy (Nginx) on the server |
| The app lives in | an image built by the `Dockerfile` | a folder of the server (`npm ci`, `npm run build`) |
| Processes | `node scripts/cluster.js runtime`, **2 by default** (`TENSHI_INSTANCES`) | `pm2` in cluster mode (`ecosystem.config.js`), **2 by default** |
| Starts again after a reboot | `--restart unless-stopped` | `pm2 startup` and `pm2 save` |
| Reload without downtime | an orchestrator, or `docker exec ... npm run cluster:reload` | `npm run cluster:reload` |
| The secrets come from | `--env-file` or the secret store of the platform | a `.env` next to the configuration (mode 600) or the environment of the service |
| Read | [Path A](#path-a-docker) | [Path B](#path-b-a-server-with-pm2) |

What is the same in both: [one file per environment](#one-configuration-file-per-environment), [the build](#build-the-app), [the secrets](#production-configuration-and-secrets), [the migrations](#migrations-in-production), [HTTPS behind a proxy](#https-and-a-reverse-proxy) and [the health routes](#health-ready-and-graceful-shutdown).

## One configuration file per environment

`TENSHI_ENV` picks the file of the environment: `TENSHI_ENV=staging` reads `tenshi-config.staging.json`, `TENSHI_ENV=prod` reads `tenshi-config.prod.json`, and so on for `local`, `dev` or any name you choose (a lower case word). The order Tenshi follows:

| Order | What | File |
|-------|------|------|
| 1 | `TENSHI_CONFIG=<path>` | that file |
| 2 | `TENSHI_ENV=<name>` | `tenshi-config.<name>.json` |
| 3 | `NODE_ENV=production` | `tenshi-config.prod.json` |
| 4 | nothing | `tenshi-config.json` (development) |

The files of the environments are **committed**: they hold no secrets. The secrets live in `.env` or in `TENSHI_*` variables, and only `tenshi-config.local.json` (your own machine) is ignored by git. The installer (`npm run tenshi init`) writes the files of the environments you choose.

Before every deploy, let the pipeline check the environment. It reads the file the way the server will (with the `.env` and the variables), prints **names, never values**, and exits with a failure when something would stop the server:

```bash
npm run tenshi config check -- --env=staging
npm run config:check:prod -- --env=prod        # from the build, with no ts-node (Docker, a server)
```

```text
Tenshi config check: environment prod, file tenshi-config.prod.json, production rules
  PROBLEM  JWT.MAIN_TOKEN.SECRET_KEY is empty (variable TENSHI_JWT_MAIN_SECRET)
  warning  MODULES.payments is on but no provider of PAYMENTS.PROVIDERS is enabled (add the section and ENABLED: true)
FAILED: 1 problem(s), 1 warning(s).
```

It checks the shape of the file and the keys it knows, the modules that need another module, the [startup guard](#the-startup-guard) (always for `--env=prod`; `--production` forces it for another environment), and that every secret the modules you turned on need exists in the environment. `--strict` makes the warnings fail too, and `--json` prints the result for a tool. It does not open the database.

## Path A: Docker

**The easy way, with the web included.** If you use the web of Tenshi, its Docker Compose starts the database, the backend, the web and the certificate of your domain with one command: [the guide of the web](https://github.com/fabian7593/Tenshi-Frontend/blob/main/docs/en/deployment.md#docker-compose). The steps below are for the backend alone.

The image never holds a configuration or a secret. You mount the file of the environment and pass the secrets at run time. Put the files next to the `Dockerfile`, then build, check and run:

```bash
docker build -t tenshi-backend .
docker network create tenshi          # once: the network the containers share

# 1. check the configuration inside the image, with the same rules the server will apply
docker run --rm --env-file .env.production \
  -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" \
  -e TENSHI_ENV=prod \
  tenshi-backend node build/tenshi/cli/config.js check

# 2. the first time: create the tables and the first administrator
docker run --rm --network tenshi --env-file .env.production \
  -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" \
  -e TENSHI_ENV=prod \
  tenshi-backend npm run setup:prod -- --yes

# 3. run it
docker run -d -p 3000:3000 --name tenshi-backend-app \
  --restart unless-stopped --network tenshi \
  --env-file .env.production \
  -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" \
  -v tenshi-files:/app/storage \
  -e TENSHI_ENV=prod \
  tenshi-backend

curl http://localhost:3000/health
```

```json
{ "status": "ok" }
```

**What do I write in `DB.HOST`?** Inside a container, `localhost` is the container itself, never your server:

| Where your database is | `DB.HOST` |
|---|---|
| In another container | Its name, and start it with `--network tenshi` too |
| Installed in the same server | `host.docker.internal`, and add `--add-host=host.docker.internal:host-gateway` to steps 2 and 3. The database has to listen on that address and accept the user from it |
| In another server, or a managed one | Its address |

**The files of your users** live in the volume `tenshi-files`, so they survive a new version of the container. Without that line they are lost each time you replace it. With S3 (`FILE_STORAGE.PROVIDER`) you do not need it.

For another environment use its file and its name (`tenshi-config.staging.json` and `-e TENSHI_ENV=staging`). `deploy-prod.sh` does steps 1 and 3 for you (see [the script](#the-script-deploy-prodsh)).

What happened:

1. The first stage installed the dependencies and ran `npm run build`, then removed the dev dependencies.
2. The second stage copied only the compiled app, `scripts/`, `ecosystem.config.js` and `openapi.json`. It runs as the `node` user, not as root.
3. The image sets `NODE_ENV=production`, so the startup guard is on, and `TENSHI_ENV=prod` makes Tenshi read the file you mounted. (Without `TENSHI_ENV`, `NODE_ENV=production` alone reads `tenshi-config.prod.json` too.)
4. The command is `node scripts/cluster.js runtime`: **2 processes** by default, in the foreground. [Several processes](#several-processes-native-cluster-or-pm2) says how to change it.

If the mounted configuration is missing or has development secrets, the server refuses to start (see [the startup guard](#production-configuration-and-secrets)). The `.env.production` file is yours: never commit it and never put it in the image (`.dockerignore` already leaves it out).

**Receipts in Chinese or Japanese.** The fonts of `PAYMENTS.RECEIPTS.FONTS` are files of yours, so they are not in the image either: mount their folder like the configuration, `-v "$(pwd)/fonts:/app/fonts:ro"` ([Languages](modules/i18n.md#the-receipt-pdf-in-chinese-and-japanese)).

## Path B: a server with PM2

A Linux server you manage yourself. Every step is a command you can copy; replace `example.com` and the folder with yours.

1. **Node.js LTS.** Tenshi needs Node 22.13 or newer. Use the package of your distribution, NodeSource or `nvm`, and check it:

   ```bash
  node -v    # v22.13 or newer (v24 and v26 are tested too)
   ```

2. **PM2**, globally (it is not a dependency of Tenshi, see [ADR 0016](adr/0016-native-cluster-pm2-optional.md)):

   ```bash
   npm i -g pm2
   ```

3. **The code and the build.** The build needs the dev dependencies; remove them afterwards:

   ```bash
   git clone https://github.com/fabian7593/Tenshi-Backend.git /srv/tenshi && cd /srv/tenshi
   npm ci
   npm run build
   npm prune --omit=dev
   ```

4. **The configuration.** `tenshi-config.prod.json` comes with the code (no secrets). The secrets go in a `.env` **next to it**, readable only by the user that runs the app; Tenshi reads it by itself:

   ```bash
   cat > .env <<'EOF'
   TENSHI_DB_PASSWORD=<your-db-password>
   TENSHI_JWT_MAIN_SECRET=<48+ random characters>
   TENSHI_JWT_REFRESH_SECRET=<another one>
   TENSHI_JWT_FORGOT_SECRET=<another one>
   TENSHI_JWT_REGISTER_SECRET=<another one>
   TENSHI_SECRET_API_KEY=<32+ random characters>
   TENSHI_SUPER_ADMIN_PASSWORD=<a strong password>
   EOF
   chmod 600 .env
   ```

5. **Check it** (names only; it fails when something is missing):

   ```bash
   export NODE_ENV=production TENSHI_ENV=prod
   npm run config:check:prod
   ```

6. **The tables.** The first time `npm run setup:prod -- --yes` (it creates the database if missing, runs the migrations and creates the first administrator). Later, `npm run migration:run:prod` before each release. [Migrations in production](#migrations-in-production) has the details.

7. **Start it** with PM2 in cluster mode (2 processes by default; `TENSHI_INSTANCES=max` uses every CPU):

   ```bash
   pm2 start ecosystem.config.js --update-env
   pm2 list
   curl http://127.0.0.1:3000/health
   ```

   `npm run start:cluster` does the same and uses PM2 when it finds it. Without PM2 it falls back to the native cluster of Node, with the same flags ([see the table](#several-processes-native-cluster-or-pm2)).

8. **Start again after a reboot.** `pm2 startup` prints one command; run it as the line says (with `sudo`), then save the list:

   ```bash
   pm2 startup
   pm2 save
   ```

9. **Nginx in front, with TLS.** Tenshi speaks plain HTTP; Nginx terminates HTTPS. A minimal `server` block (get the certificate with your tool of choice, for example Certbot):

   ```nginx
   server {
       listen 443 ssl;
       server_name api.example.com;
       ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

       client_max_body_size 100m;          # your largest upload

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header Range $http_range;
       }
   }
   ```

   Then set `SERVER.TRUST_PROXY` to `1` in `tenshi-config.prod.json` (one proxy), as [HTTPS and a reverse proxy](#https-and-a-reverse-proxy) explains.

10. **The next release**, with no downtime:

    ```bash
    git pull && npm ci && npm run build && npm prune --omit=dev
    npm run config:check:prod
    npm run migration:run:prod
    npm run cluster:reload
    ```

    PM2 starts the new processes, waits for their `ready` message and only then ends the old ones.

## Build the app

Tenshi is TypeScript. Production runs the compiled JavaScript from `build/`.

| Command | What it does |
|---------|--------------|
| `npm run build` | `clean` (removes `build/`), `compile` (`tsc -p tsconfig.build.json`), `copy-assets` (copies templates and JSON data that `tsc` does not copy). |
| `npm start` | `node build/src/server.js`: one process. `npm run prod` is the same. |
| `npm run start:cluster` | Several processes (next sections). |
| `npm run typecheck` | Types only, no output. Run it in CI before the build. |

The build keeps the folder layout (`build/src` and `build/tenshi`), because the import aliases depend on it. Never run `npm start` before `npm run build`: `build/src/server.js` will not exist. `scripts/cluster.js` checks this and prints `Build the app first: npm run build`.

## Production configuration and secrets

Tenshi reads one JSON file and lets environment variables override it. The full reference is [Configuration](CONFIGURATION.md); this is the part that matters for deployment.

| File | In git | Used when |
|------|--------|-----------|
| `tenshi-config.json` | yes (development values only) | development and tests |
| `tenshi-config.<environment>.json` | yes, **without secrets** | `TENSHI_ENV=<environment>` (`staging`, `prod`...) |
| `tenshi-config.prod.json` | yes, without secrets | `NODE_ENV=production` when `TENSHI_ENV` is not set |
| `tenshi-config.local.json` | **no** (`.gitignore`) | `TENSHI_ENV=local`, on your machine |
| any path in `TENSHI_CONFIG` | no | wins over all of the above |

A project that kept real secrets inside its `tenshi-config.prod.json` (a 1.x habit) moves them to `.env` or to variables before it commits the file: `npm run tenshi config check` warns about each secret it finds written in a file that is committed. A minimal production setup is the file for the non-secret values and **environment variables for the secrets**:

```bash
export NODE_ENV=production
export TENSHI_DB_PASSWORD='<your-db-password>'
export TENSHI_JWT_MAIN_SECRET='<48+ random characters>'
export TENSHI_JWT_REFRESH_SECRET='<another one>'
export TENSHI_JWT_FORGOT_SECRET='<another one>'
export TENSHI_JWT_REGISTER_SECRET='<another one>'
export TENSHI_SECRET_API_KEY='<32+ random characters>'
export TENSHI_SUPER_ADMIN_PASSWORD='<a strong password>'
```

Generate a random secret with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

The `.env` file works too: Tenshi copies the `KEY=VALUE` lines of a `.env` that sits **next to the configuration file in use** into the environment. A variable already set in the real environment wins over `.env`. In Docker, `.env` files are excluded from the build context on purpose: pass them at run time with `--env-file ./.env.production`.

### The startup guard

With `NODE_ENV=production` the server **refuses to start** (and refuses a hot reload) when something unsafe is configured. The error names the keys, never the values. The main checks:

- the file in use is the tracked `tenshi-config.json`;
- a JWT secret, `SERVER.SECRET_API_KEY`, `SUPER_ADMIN.PASSWORD` or `DB.PASSWORD` is empty, still has a `dev-only` value, or is shorter than 32 characters; two JWT secrets are equal;
- `SERVER.IS_DEBUGGING` or `DB.SYNCHRONIZE` is `true`;
- the encryption keys of the modules you turned on are missing (two-factor, webhooks, MCP);
- OAuth and payment return URLs are not `https`, or the `FAKE` payment provider, the `fake` AI provider or the `fake` embeddings provider is on.

The complete list is in [Configuration, Production startup guard](CONFIGURATION.md#production-startup-guard). Treat a refusal as a gift: it found the mistake before your users did.

### Secrets handling

- Never put a secret in the image, in a command line (shell history and `ps` show it), in a log, or in a tracked file.
- Prefer the secret store of your platform (Docker/Compose secrets, Kubernetes secrets, your cloud's secret manager) and inject it as environment variables.
- Generate **different** secrets for each environment. Rotate a secret if it was ever pasted somewhere it should not be.
- The encryption keys (`TENSHI_TWO_FACTOR_ENCRYPTION_KEY`, `TENSHI_WEBHOOKS_ENCRYPTION_KEY`, `TENSHI_MCP_ENCRYPTION_KEY`) protect data already stored. **If you lose one, that data cannot be recovered.** Back them up separately from the database.

## Several processes: native cluster or pm2

One Node process uses one CPU core. To use all of them, and to reload without downtime, run several processes that share the port. `npm run start:cluster` does it; the choice between the two engines is automatic.

```mermaid
flowchart TD
    A["npm run start:cluster"] --> B{"TENSHI_CLUSTER_MODE=native?"}
    B -- yes --> N["native Node cluster"]
    B -- no --> C{"pm2 found in the PATH?"}
    C -- yes --> P["pm2 with ecosystem.config.js"]
    C -- no --> N
```

| | Native cluster | pm2 |
|---|---|---|
| Dependency | none (Node's `cluster` module) | `npm i -g pm2` (global, **not** a dependency of Tenshi) |
| License | Apache-2.0 (part of Tenshi) | AGPL-3.0 (see [ADR 0016](adr/0016-native-cluster-pm2-optional.md)) |
| Runs as | **foreground** process (no daemon) | background daemon (`start`) or foreground (`pm2-runtime`) |
| Reload without downtime | `SIGUSR2` on Linux and macOS; **not on Windows** | yes, on every system |
| Config file | none: environment variables | `ecosystem.config.js` |

### The commands

| Command | Native cluster | pm2 |
|---------|----------------|-----|
| `npm run start:cluster` | runs the cluster in this terminal; `Ctrl+C` ends it in order | `pm2 start ecosystem.config.js --update-env` |
| `npm run start:cluster:foreground` | same as above (for Docker and systemd) | `pm2-runtime` |
| `npm run cluster:reload` | sends `SIGUSR2`: workers are replaced one by one, each only after the new one says "ready" | `pm2 reload` |
| `npm run cluster:status` | says whether it runs (reads `.tenshi-cluster.pid`) | `pm2 list` |
| `npm run cluster:stop` | asks the running cluster to stop (`SIGTERM`) | `pm2 delete` + `pm2 kill` |

Without pm2, `status`, `stop` and `reload` talk to the cluster through the pid file `.tenshi-cluster.pid` (it is in `.gitignore`; move it with `TENSHI_CLUSTER_PID_FILE`). On Windows the native cluster cannot reload: stop it and start it again, or install pm2.

### How many processes

| Variable | Meaning |
|----------|---------|
| `TENSHI_INSTANCES` | Number of processes. Default **2**. `max` means one per CPU. `1` gives a single process (good for one process per container). |
| `TENSHI_CLUSTER_MODE=native` | Use the native cluster even if pm2 is installed. |
| `TENSHI_PM2_NAME` | Name of the pm2 application (default `tenshi`). |
| `TENSHI_MAX_MEMORY` | pm2 restarts a process above this memory (default `512M`). |

Every process gets `NODE_APP_INSTANCE` from `0` to `N-1`. **Scheduled jobs run only in instance 0**, so a job does not run twice.

The native cluster also restarts a worker that dies (waiting longer each time it fails at once, and giving up after 5 quick failures), and stops everything in order on `SIGINT` or `SIGTERM`.

### In Docker

The `Dockerfile` has `ARG WITH_PM2=true`:

```bash
docker build -t tenshi-backend .                                   # pm2 installed in the image
docker build --build-arg WITH_PM2=false -t tenshi-backend .        # native cluster, no AGPL software in the image
docker run -d -p 3000:3000 -e TENSHI_INSTANCES=1 ... tenshi-backend  # one process per container
```

If you scale with Kubernetes or Compose replicas, one process per container (`TENSHI_INSTANCES=1`) is perfectly valid.

## Migrations in production

The tables are created by migrations, never by `synchronize` (the guard refuses `DB.SYNCHRONIZE=true` in production). The compiled app does not have `ts-node`, so use the `:prod` scripts:

| Command | Use |
|---------|-----|
| `npm run setup:prod` | First installation: creates the database if missing, runs the migrations and seeds, creates the super admin. |
| `npm run migration:status:prod` | What is pending. |
| `npm run migration:run:prod` | Applies the pending migrations. |
| `npm run migration:revert:prod` | Reverts the last one. |
| `npm run module:status:prod` | Which modules are on and installed. |

Run the migrations **once, before** you start the new version. The same applies in a container:

```bash
docker exec tenshi-backend-app npm run migration:run:prod
```

The alternative is `DB.MIGRATIONS_RUN=true`: every process runs the pending migrations at start, one at a time, with a lock. It is convenient for small projects; for larger ones a separate step is easier to reason about, and a failed migration stops the deploy instead of half the processes. Back up the database before a release that has migrations. Migrations only add; Tenshi never drops data for you.

### The commands, the environment file and PowerShell

Every command (`setup`, `migration:*`, `module:*`, `tenancy:*`, `rag:*`, `doctor`, `config check`, `test:sandbox`) reads its settings the same way the server does: `tenshi-config.json` (or the one of `TENSHI_ENV`), then the variables `TENSHI_*` of the process, then the `.env` next to the file. Since 2.1 they also read **`TENSHI_ENV_FILE`**: the path of a `KEY=VALUE` file (kept outside the repository) whose `TENSHI_*` variables are applied before everything else except the variables already set in the process. The short `DB_TYPE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` of the file used by the tests stand for `TENSHI_DB_*`, so the same file serves the tests and the commands that work on a test database. A path that does not exist stops the command (it never falls back to the database of the configuration file). `test:sandbox` reads it too when `TENSHI_SANDBOX_ENV_FILE` is not set.

```powershell
$env:TENSHI_ENV_FILE = '..\secrets\staging.env'     # PowerShell
npm run migration:status
```

> **On Windows PowerShell**, write the double dash between quotes, `npm run rag:rebuild-fulltext '--' --flag`, or the flag may reach npm instead of the command. You can also call `node` directly (`node build/tenshi/cli/rag.js rebuild-fulltext`, or `npx.cmd ts-node ... tenshi/cli/rag.ts` from the sources).

**`npm run doctor`** reads the database and says what is damaged, with the exact command that repairs it. Today it checks the FULLTEXT index of the RAG (`rag_chunks`): after an abrupt shutdown of MariaDB the search by words can find nothing while the rows are there; `doctor` says so and names `npm run rag:rebuild-fulltext`, which works with the module `ai` turned off. The server also writes that warning at start (it never stops the start). It also says when prices per seat are on sale with `TENANCY.SEATS` off (check `seat-prices`: they are hidden and nobody can buy them) and, on PostgreSQL and SQL Server, what is missing in the version or the settings of the database (check `engine`). `doctor` only reads, and exits with 1 on a problem, so a CI can use it.

## Backups

Copy four things every day, to **another** place:

| What | Where it is |
|---|---|
| The database | See the commands below |
| The files of your users | `FILE_STORAGE.LOCAL.PATH` (`storage/files`; with Docker, the volume `tenshi-files`). With S3, turn on its versions |
| The secrets | `.env` of the server. Without its encryption keys nobody can read the 2FA codes and the webhook secrets of the copy |
| The settings | `tenshi-config.prod.json` |

| Engine | Copy | Restore, in an empty database |
|---|---|---|
| MariaDB | `mariadb-dump --single-transaction -u <user> -p <database> > backup.sql` | `mariadb -u <user> -p <database> < backup.sql` |
| MySQL | `mysqldump --single-transaction -u <user> -p <database> > backup.sql` | `mysql -u <user> -p <database> < backup.sql` |
| PostgreSQL | `pg_dump -Fc -U <user> <database> > backup.dump` | `pg_restore -U <user> -d <database> backup.dump` |
| SQL Server | `BACKUP DATABASE [<database>] TO DISK = '<file>'` | `RESTORE DATABASE [<database>] FROM DISK = '<file>'` |

In Windows PowerShell 5.1, `>` writes the file in another encoding: use `--result-file=backup.sql` with MariaDB and MySQL, and `-f backup.dump` with PostgreSQL. A managed database makes its own copies: look at how many days it keeps.

**Try it once.** Restore it on your computer, start Tenshi on it and sign in. A backup nobody restored is not a backup.

**If a new version fails**, start the previous one again. The migrations of Tenshi only add tables and columns, so it normally keeps working with them. If it does not, restore the copy you made before the change.

## `openapi.json` must be deployed

In production Tenshi **never builds** the API document: it serves the file made by `npm run openapi` (or `npm run contract`). Commit it, and make sure your deployment ships it next to the app. The `Dockerfile` copies it. With pm2 or a manual copy you must copy it yourself. Without it `GET /openapi.json` answers 404 with a hint.

`GET /openapi.json` and `/docs` answer 404 in production unless you set `OPENAPI.PRODUCTION` to `"protected"` (then they need a token, the API key and the permission `openapi.read`). See [OpenAPI, Postman and the TypeScript client](modules/openapi-and-generator.md).

## HTTPS and a reverse proxy

Tenshi speaks plain HTTP. Put **a reverse proxy or load balancer** (Nginx, Caddy, a cloud load balancer) in front of it to terminate TLS. In production:

- Credentials travel in headers, so HTTPS is not optional. For example, the MCP client sends stored credentials as an `Authorization` header and **refuses non-`https` server URLs in production** ([MCP guide](modules/mcp.md)). OAuth redirect URLs and payment return URLs must also be `https` or the startup guard stops the server.
- Tell Tenshi it is behind a proxy with `SERVER.TRUST_PROXY` (an Express setting: a hop count such as `1`, `"loopback"`, or a list of subnets). Without it every visitor looks like the proxy's IP, and the rate limit counts them all together. Set it to the exact number of proxies you have; a value that is too wide lets a visitor fake their IP with `X-Forwarded-For`.
- Set `SERVER.CORS.ALLOWED_ORIGINS` to your real front-end origins (for example `["https://app.example.com"]`).
- Helmet adds the standard security headers by default (`SERVER.ENABLE_HELMET`). Do not turn it off; add HSTS and TLS settings in the proxy.
- Forward the `Range` and `Upload-*` headers if you use the uploads module (tus).

## Custom domains of your customers

Only if you turn on `TENANCY.CUSTOM_DOMAINS`: a company opens your app at `app.agency.com` ([what it is and what it needs](modules/multi-tenant.md#39-custom-domain)). You do not know those names in advance, so the certificate of each one is issued the first time somebody opens it ("on demand"). Whatever does it must **ask Tenshi first**: without that question, anybody could point a thousand names to your server and spend the limit of certificates that Let's Encrypt gives you.

**With Caddy** (free). This file is all it needs. In the example the front end is on the port 3001 and the backend on 3000, in the same machine:

```caddyfile
{
    on_demand_tls {
        ask http://127.0.0.1:2080/
    }
}

# The question of Caddy, with the API key that Tenshi asks for. Only this machine reaches it.
http://127.0.0.1:2080 {
    bind 127.0.0.1
    rewrite * /public/tls/allowed
    reverse_proxy 127.0.0.1:3000 {
        header_up x-api-key {env.TENSHI_API_KEY}
    }
}

# Your own names
app.mysaas.com {
    reverse_proxy 127.0.0.1:3001
}
api.mysaas.com {
    reverse_proxy 127.0.0.1:3000
}

# Any other name: the domain of a customer, if Tenshi says yes
https:// {
    tls {
        on_demand
    }
    reverse_proxy 127.0.0.1:3001
}
```

1. Give Caddy the variable `TENSHI_API_KEY` in its service (the same value as the API key of the backend). Never write the key in the file.
2. Create `domains.mysaas.com` in **your** DNS, pointing to this server: it is the `TENANCY.CUSTOM_DOMAIN_TARGET` of your configuration, and what your customers point to.
3. Open the ports 80 and 443. Let's Encrypt uses them to check each name.
4. Keep the folder where Caddy stores its certificates (a volume in Docker): without it, every restart asks for all of them again.

How it goes: somebody opens `https://app.agency.com`; Caddy has no certificate for it and asks `GET /public/tls/allowed?domain=app.agency.com`; Tenshi answers `200` (the domain is verified and applies) and Caddy gets the certificate in a few seconds, or `404` and the connection is closed. The renewals are automatic.

**To check it:** `curl -I https://app.agency.com` answers your front end, and `curl -I https://not-a-customer.example.org` (a name that points to your server and no company has) does not connect.

**With Nginx** there are no certificates on demand: put Caddy in front, or use one of these two. **With Cloudflare for SaaS** ("custom hostnames") or **with Vercel** (the domains of a project), each domain is added by a call to their API. Tenshi does not make it: listen to the event `organization.domain_verified` to add the domain, and to `organization.domain_failed` and `organization.updated` (the change `branding.custom_domain`) to remove the old one. Which one to choose is in [multi-tenant 3.9](modules/multi-tenant.md#39-custom-domain).

The front end receives the visit with the name of the customer in the header `Host` (the three keep it) and asks `GET /public/branding/by-domain?host=` for the brand. The backend needs nothing in `SERVER.CORS.ALLOWED_ORIGINS` while the front end calls it from its server, as Tenshi Frontend does. A front end that calls the API from the browser does not work on these domains: the list does not know them, and the browser refuses the call.

## Health, ready and graceful shutdown

Two public routes (no token, no API key, mounted before the rate limit and maintenance mode):

| Route | Answer | Use it as |
|-------|--------|-----------|
| `GET /health` | `200 {"status":"ok"}` while the process runs. Does not touch the database. | liveness probe: "restart me if this fails" |
| `GET /ready` | `200 {"status":"ready","checks":{"database":"up"}}` when the database answers (2 s timeout). `503 {"status":"unavailable",...}` when it does not. `503 {"status":"shutting_down",...}` while the process is closing. | readiness probe: "send me traffic only if this is 200" |

The `Dockerfile` has a `HEALTHCHECK` that calls `/health` every 30 seconds.

**Graceful shutdown** (`tenshi/utils/GracefulShutdown.ts`). On `SIGINT`/`SIGTERM` (or a pm2 message on Windows) a process:

1. stops scheduling jobs;
2. makes `/ready` answer 503 and stops accepting connections, so the load balancer moves traffic away;
3. lets the requests in course finish and closes idle keep-alive connections;
4. waits for running jobs, closes the database pool and exits.

It exits anyway after `SERVER.SHUTDOWN_TIMEOUT_MS` (default 15 s). The supervisor waits a little longer before killing it: 20 s (`kill_timeout` in `ecosystem.config.js`, `stopTimeoutMs` in the native cluster). If you run Kubernetes, set `terminationGracePeriodSeconds` above 20.

A **reload** starts a new process, waits for its `ready` message (sent when it listens, in `src/server.ts`), and only then asks the old one to end. That is why the reload has no downtime.

## Shared state with several processes

Each process has its own memory. Anything that must be **the same for every process** has to live outside the memory of one process:

| What | Key | Default | In a cluster |
|------|-----|---------|--------------|
| Logout and session revocation | `JWT.REVOCATION_STORE` | `"database"` | keep `"database"`. `"memory"` would make a logout visible to one process only. |
| Rate limit counters | `SERVER.RATE_LIMIT.STORE` | `"memory"` | set `"database"` (table `tenshi_rate_limits`) so the limit is shared. |
| Cache | `CACHE.DRIVER` | `"memory"` | set `"redis"` with `TENSHI_REDIS_URL` (needs the optional package `ioredis`) so processes share one cache. The cache guide explains the cross-process invalidation stamps. |
| Scheduled jobs | `NODE_APP_INSTANCE` | set by the cluster | run only in instance 0. |
| Configuration changes | `SERVER.CONFIG_HOT_RELOAD` | `true` | each process reloads the file itself (keys that need a restart are listed in [Configuration](CONFIGURATION.md#hot-reload)). |

See [Cache](modules/cache.md) for Redis and [Queue and jobs](modules/queue-and-jobs.md) for the jobs.

### Several copies of the web or of the backend

- **Refresh tokens.** Redis is not needed. The session lives in the database, so two copies of the web (or two machines) that refresh the same token at the same moment receive the same successor, for `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` (default 10); after that a reuse closes the session. It is the same idea as the *Rotation Overlap Period* of Auth0 and the *Grace period for token rotation* of Okta ([Auth](modules/auth.md#several-copies-of-the-web-or-of-the-backend)). Keep `JWT.REVOCATION_STORE` on `"database"`.
- **Scheduled jobs.** Each machine schedules them; the first process of each runs them, and a lock in the database lets only one machine run a job at a time, on every engine ([Queue and jobs](modules/queue-and-jobs.md#32-two-machines-one-run)).
- **Cache and rate limits.** Redis for the cache and `"database"` for the rate limits, as in the table above.

## The CI of GitHub

`.github/workflows/ci.yml` runs on GitHub's runners only. It reads nothing of the account of the owner: the only credentials are invented by the job (`.github/scripts`) and die with it. Whoever clones the repository runs none of this.

| Job | What it does |
|---|---|
| `test` (Node 22, 24 and 26) | A MariaDB 11.8 service whose root has no password, and a database user with a **generated** password (`ci-db-user.js`); `npm ci`, `typecheck`, `lint`, `npm audit`, `npm run contract -- --check` (the OpenAPI, the Postman collection and the client are up to date), `build`, then unit, integration and e2e (the whole suite, the journeys included) against the database. |
| `configurations` | It replaces `tenshi-config.json` with four very different ones (`ci-configs.js`: in Spanish and without companies, the smallest one, everything on, every key in `.env`) and runs the unit tests with each. With the first, also integration and e2e: [the tests do not depend on your configuration](TESTING.md#the-configuration-of-the-tests). |
| `engines` (PostgreSQL and SQL Server) | A server of each engine with **generated** passwords (`ci-engine.js`); `npm run test:setup` on two new databases, `npm run doctor`, and the short set of tests of `npm run test:engines`. |
| `dco` (pull requests) | Every commit has a `Signed-off-by` line (`.github/scripts/check-dco.js`, only `git`). See [CONTRIBUTING](../../CONTRIBUTING.md#sign-your-commits-dco). |
| `docker` | `docker build`; production settings with **generated** secrets (`ci-env.js`, the startup guard still refuses development values); `config check` with the production rules inside the image; `npm run setup:prod` inside the image; the container starts; `/health` and `/ready` must answer 200; then **newman** runs the requests of the Postman collection that carry assertions (the health checks, the login of the super admin and an authenticated call). |

The Postman collection is generated from the OpenAPI, so its assertions live in `automation/postman-scenarios.json` (`npm run contract` writes them). The other folders of the collection change data on purpose and some need modules that are off by default: a person runs them with the Collection Runner. The workflow cannot be run on your machine; the scripts it calls can (`node .github/scripts/ci-env.js ci.env`).

## The script `deploy-prod.sh`

`deploy-prod.sh` is a small example for **one Docker host** ([path A](#path-a-docker)). It uses `TENSHI_ENV` (`prod` by default; `TENSHI_ENV=staging ./deploy-prod.sh` deploys the staging file) and does five things:

1. stops if `./tenshi-config.<environment>.json` is missing;
2. builds the image `tenshi-backend`;
3. runs `config check` inside the image, with the same files and variables, and stops if it fails;
4. removes the old container `tenshi-backend-app`;
5. runs the new one on port 3000, in the network `tenshi`, with `--restart unless-stopped`, the volume `tenshi-files` for the files of your users, the configuration mounted **read-only**, `TENSHI_ENV` set, and `./.env.production` as `--env-file` when it exists.

It does **not** run migrations, take backups or pull code: add those to your own pipeline. Because it removes the old container before the new one is ready, it has a short downtime; for zero downtime use the cluster reload (or an orchestrator). Treat the file as a starting point, not as a finished release process.

## Production checklist

Before the first deploy:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` and the tests pass (CI does it: `.github/workflows/ci.yml`, Node 22, 24 and 26, MariaDB 11.8).
- [ ] `npm audit --audit-level=high` is clean (CI runs it).
- [ ] `npm run tenshi config check -- --env=prod` (or `config:check:prod` on the server) passes in your pipeline.
- [ ] The file of the environment (`tenshi-config.prod.json`) is committed **without secrets**; the secrets are in `.env` or in `TENSHI_*` variables **only on the server**, and not in git or in the image.
- [ ] Every secret is random, at least 32 characters and different in each environment.
- [ ] `SERVER.IS_DEBUGGING` and `DB.SYNCHRONIZE` are `false`.
- [ ] `SERVER.CORS.ALLOWED_ORIGINS` lists your front ends; `SERVER.TRUST_PROXY` matches your proxies.
- [ ] TLS is terminated in front of the app; OAuth, payments and MCP URLs use `https`.
- [ ] With `TENANCY.CUSTOM_DOMAINS`: `CUSTOM_DOMAIN_TARGET` exists in your DNS, the proxy asks `GET /public/tls/allowed` before each certificate, and the scheduler runs (the job `tenshi:custom-domains`).
- [ ] Database backups run and a restore was tried once.
- [ ] `openapi.json` is regenerated (`npm run contract`) and shipped.
- [ ] Migrations ran (`npm run migration:status:prod` shows none pending).
- [ ] Cluster: `TENSHI_INSTANCES` set; rate limit store `database`; cache `redis`.
- [ ] `/health` is the liveness probe and `/ready` the readiness probe.
- [ ] Logs are collected somewhere (the Docker image writes to `/app/build/logs`, owned by `node`) and the encryption keys are backed up.

## Try it yourself

1. Build and start two processes without Docker (you need a development database; use the values of [Getting started](GETTING-STARTED.md)):

   ```bash
   npm run build
   TENSHI_INSTANCES=2 npm run start:cluster
   ```

   You should see `[tenshi-cluster] pm2 not found in the PATH: native Node cluster with 2 workers` (or `using pm2` if you installed it), then `every worker is ready`.

2. In a second terminal check the probes and the cluster:

   ```bash
   curl http://localhost:3000/health
   curl http://localhost:3000/ready
   npm run cluster:status
   ```

3. Reload without downtime (Linux or macOS): run `npm run cluster:reload` while a loop of `curl` calls to `/health` runs in another terminal. No call should fail.

4. Press `Ctrl+C` in the first terminal and see the workers end in order.

5. Force the startup guard: run `NODE_ENV=production npm start` with only the tracked `tenshi-config.json` and read the error. It lists the keys, not the values.

---
**Previous:** [Configuration](CONFIGURATION.md) · **Next:** [Security](SECURITY.md) · **Index:** [Documentation index](README.md)
