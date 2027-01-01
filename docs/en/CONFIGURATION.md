# Configuration reference

Tenshi reads **one JSON file** and lets **environment variables** override any value. This page lists
every key of `tenshi-config.json`: its type, the value used when the key is missing, whether a change is
applied **live** (hot reload) or needs a **restart**, its environment variable and what it does.

## How to read this page

- **Start with the examples, then look up the key you need.** You do not have to read the page from top to
  bottom. First read [Which file is read](#which-file-is-read) and [Environment variables](#environment-variables);
  after that use the table of contents as a dictionary.
- **Default** is the value the code uses when the key is missing (the "normalizer" of
  `tenshi/config/ConfigManager.ts`). It is **not** the value of the development file. A dash (`—`) means
  "no default: the key is required, or the feature is off without it".
- **Applied** is `live` (a hot reload changes it at once) or `restart` (read once at start). The list of restart
  keys is in [Hot reload](#hot-reload). A key you do not find in the restart list is live.
- **Env var** is the fixed environment variable of that key. A dash means "use the generic
  `TENSHI__SECTION__KEY` form" (see [Environment variables](#environment-variables)).
- Every key is **optional unless the table says `required`**. A missing section gets all its defaults, so an
  old file keeps working.
- Names in capitals are keys of the file. Names in lower case inside `<angle brackets>` are names you choose
  (`FEATURE_FLAGS.<name>`).

New here? Do [Getting started](GETTING-STARTED.md) first; it creates a working `tenshi-config.json` and a `.env`
for you. The guides below explain the *why* of each area; this page is only the reference.

## Contents

- [Which file is read](#which-file-is-read) · [One file per environment](#one-file-per-environment) · [A small configuration file](#a-small-configuration-file) · [Check an environment](#check-an-environment)
- [Environment variables](#environment-variables) · [The `.env` file](#the-env-file)
- [Hot reload](#hot-reload)
- [Production startup guard](#production-startup-guard) · [Rules of the modules](#rules-of-the-modules)
- [Keys by section](#keys-by-section):
  [MODULES](#modules) · [COMPANY](#company) · [SERVER](#server) · [SUPER_ADMIN](#super_admin) ·
  [DB](#db) · [URL_FILES](#url_files) · [LOG](#log) · [HTTP_REQUEST](#http_request) · [JWT](#jwt) ·
  [ROLES](#roles) · [SESSIONS](#sessions) · [TENANCY](#tenancy) · [FILE_STORAGE](#file_storage) ·
  [EMAIL](#email) · [AI](#ai) · [EMBEDDINGS](#embeddings) · [MATCHER](#matcher) · [VECTOR](#vector) ·
  [JOBS](#jobs) · [OAUTH](#oauth) · [TWO_FACTOR](#two_factor) · [AUDIT](#audit) · [PRIVACY](#privacy) ·
  [QUEUE](#queue) · [WEBHOOKS](#webhooks) · [MCP](#mcp) · [FEATURE_FLAGS](#feature_flags) ·
  [PREFERENCES](#preferences) · [UDC](#udc) · [PLANS](#plans) · [CREDITS](#credits) · [CACHE](#cache) ·
  [UPLOADS](#uploads) · [OPENAPI](#openapi) · [PAYMENTS](#payments) · [REPORTS](#reports) ·
  [SCHEDULES](#schedules) · [CUSTOMER_CHAT](#customer_chat) · [LEADS](#leads) · [Removed keys](#removed-keys)
- [Process environment variables](#process-environment-variables)
- [Related guides](#related-guides)

## Which file is read

| File | Tracked by git | When |
|------|----------------|------|
| `tenshi-config.json` | **yes** | Development and tests (default). It holds only localhost values and secrets marked `dev-only`: anybody can read them on GitHub. |
| `tenshi-config.<environment>.json` | **yes**, with no secrets | `TENSHI_ENV=<environment>` (`local`, `dev`, `staging`, `prod` or a name of your own). See [One file per environment](#one-file-per-environment). |
| `tenshi-config.prod.json` | **yes**, with no secrets | `NODE_ENV=production` when `TENSHI_ENV` is not set. |
| `tenshi-config.local.json` | **no** (`.gitignore`) | `TENSHI_ENV=local`: the file of your own machine. |
| Any file | — | `TENSHI_CONFIG=/path/to/file.json` wins over all of the above. |

The file is searched in the working folder and then in the application folder (`build/` for the compiled
app). Relative paths of `URL_FILES.REGEX_JSON` follow the same rule.

**Why a file for each environment?** The tracked file lets a new developer run the project at once. Real secrets must never
be in git, so by default the files of the other environments hold only what is not secret and the secrets come from
`.env` or from environment variables. You may keep them in the file instead: see [Where the secrets go](#where-the-secrets-go).

### One file per environment

`TENSHI_ENV` names the environment and Tenshi reads `tenshi-config.<name>.json`. The order is: the explicit path of the
code, then `TENSHI_CONFIG`, then `TENSHI_ENV`, then `NODE_ENV=production` (`tenshi-config.prod.json`), then
`tenshi-config.json`. Without `TENSHI_ENV` nothing changes. The name is a lower case word (`staging`, `qa-2`); anything else
is refused, so the variable can never point outside the project. If the file does not exist the error names it.

```bash
TENSHI_ENV=staging npm run dev          # reads tenshi-config.staging.json
NODE_ENV=production TENSHI_ENV=prod npm start
```

The files of the environments are **committed**: by default they have no secrets (the installer empties them, and
[`config check`](#check-an-environment) warns when one has a value). The secrets live in the `.env` that sits next to the file
in use, or in `TENSHI_*` variables ([Where the secrets go](#where-the-secrets-go) explains the other option). `npm run tenshi init` asks which environments to create and writes them: `local` and `dev`
with debugging on, `staging` and `prod` with debugging off and `DB.SYNCHRONIZE` off.

### A small configuration file

The installer writes a **small** `tenshi-config.json`: the core sections and the sections of the modules you chose. Everything
else is not in the file and uses the defaults of the **Default** column of this page. That includes the core sections too:
`COMPANY`, `SERVER`, `SUPER_ADMIN`, `DB`, `JWT` (the lifetime of each token; never a secret), `URL_FILES`, `LOG` and the public
routes of `HTTP_REQUEST` have defaults, and the defaults are the safe ones (debugging off, no secret).

To turn a module on later: add its line to `MODULES` (`npm run tenshi module enable <name>` does it and turns on what it needs),
add its section only if you want values other than the defaults, and run `npm run setup` so its tables exist. Then
[`config check`](#check-an-environment) says what is still missing: a module it needs, a provider that is not enabled, a key that
is empty.

### Check an environment

```bash
npm run tenshi config check -- --env=staging
```

It reads the file the way the server does (the file, the `.env` next to it, the `TENSHI_*` variables, the defaults) and says what
would stop the server or is missing. It is made for CI/CD: **it never prints a value** (only names of keys, of variables and of
files) and it exits with a code other than 0 when something is wrong. It does not open the database.

| It checks | Result |
|-----------|--------|
| The file exists, is JSON and is an object | problem (the error never quotes the file) |
| A section that Tenshi does not know, a section of the wrong type, a value of `MODULES` that is not true or false | problem |
| A key inside a section that Tenshi does not read, a key of 1.x that was removed | warning |
| A module that is on and needs another one that is off, and what a module that is on needs (a payment provider, an AI key, the line that says what your product does, the key of the webhooks) | problem or warning |
| The [startup guard](#production-startup-guard), with `--env=prod`, `--production` or `NODE_ENV=production` | problem |
| A secret that is empty in the environment, with the variable that fills it | warning (problem with the guard) |
| A secret written in a file that is committed | warning |

Options: `--env=<name>` (or `TENSHI_ENV`), `--production`, `--strict` (warnings fail too), `--json` and `--online` (reads the PayPal plans of the prices that have a trial and lists the ones whose trial cycle is not as long as `trial_days`; it needs the PayPal keys and the database). It also warns when Tilopay is enabled and `PLANS.TRIAL_PAYMENT_METHOD` is `"start"`: Tilopay has no call to check a card token, so the trial trusts the return of the browser. From the build (Docker, a
server) use `npm run config:check:prod`.

### Change a key with a command

```bash
npm run tenshi config get -- TENANCY.MODE PLANS                       # one key, or a whole group
npm run tenshi config set -- TENANCY.SEATS=false PLANS.GRACE_DAYS=5 --dry-run
npm run tenshi config set -- --env=prod PREFERENCES.LANGUAGES=en,es   # tenshi-config.prod.json
```

`config set` writes one or more keys of the file of an environment. It is what the [skills](SKILLS.md) use, and it is safer than an
editor, because it checks **before** writing:

| It checks | What happens |
|-----------|--------------|
| The key exists | A typo (`TENANCY.SEAT`) is refused, and it says the keys of that group |
| The value is the one the server would read | `PLANS.GRACE_DAYS=abc` is refused: the server would read `3` in silence |
| The rules of the start (the same of `config check`) | A change that would stop the server is refused: custom domains without white label, a default language that is off, a font that is not there |
| It is not a secret | By the name of the key (`PASSWORD`, `SECRET`, `API_KEY`, `TOKEN`...) and by the value (`sk_test_...`, an address with a password inside). It says the variable of `.env` where **you** write it |

It shows the value before and after, says if the server needs a restart, warns when a `TENSHI_*` variable wins over the file, and
keeps a copy of the old file (`tenshi-config.prod.json.bak-<time>`). With `--dry-run` it writes nothing. A list is written with commas
(`en,es`), and a group as JSON. `config get` shows the value the server reads; a secret is never shown.

A number or a switch is never a secret, even when its name looks like one (`AUTH.PASSWORD_POLICY.MIN_LENGTH=12` is written). A text with
such a name (`AUTH.PASSWORD_POLICY.BLOCKLIST_FILE`) is edited in the file. **Which one do I choose**, a file for each environment or a variable? What is the same for everybody goes in the file, with this
command; what only one server has, or is secret, in its `.env`.

A key whose name is `//` (for example `EMBEDDINGS."//"`) is a comment: Tenshi ignores it.

## Environment variables

Environment variables override the file. Their **names** are written to the log; their values never are.

| Form | Example | Sets |
|------|---------|------|
| A fixed name (column "Env var" below) | `TENSHI_DB_PASSWORD` | the key of that row |
| `TENSHI_AI_<NAME>_API_KEY`, `TENSHI_AI_<NAME>_BASE_URL` | `TENSHI_AI_OPENAI_API_KEY`, and `TENSHI_AI_TAVILY_API_KEY` for the search of the web | `AI.PROVIDERS.<NAME>.API_KEY` / `.BASE_URL` |
| `TENSHI_OAUTH_<NAME>_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI` | `TENSHI_OAUTH_GOOGLE_CLIENT_SECRET` | `OAUTH.PROVIDERS.<NAME>.*` |
| `TENSHI_PAYMENTS_<NAME>_<KEY>` (KEY: `SECRET_KEY`, `PUBLISHABLE_KEY`, `WEBHOOK_SECRET`, `CLIENT_ID`, `CLIENT_SECRET`, `WEBHOOK_ID`, `API_USER`, `API_PASSWORD`, `API_KEY`) | `TENSHI_PAYMENTS_STRIPE_SECRET_KEY` | `PAYMENTS.PROVIDERS.<NAME>.<KEY>` |
| `TENSHI__SECTION__KEY` (double underscore = one level) | `TENSHI__LOG__LOG_FILE=false` | **any** key. Numbers and booleans are converted; arrays and objects are JSON: `TENSHI__SERVER__CORS__ALLOWED_ORIGINS='["https://app.example.com"]'` |

Rules:

- The order is: file, then the fixed names, then the three provider patterns, then `TENSHI__SECTION__KEY`.
  The later one wins.
- The type of a generic `TENSHI__...` variable comes from the value already in the file. A key that is not in
  the file is read as text. A number that is not a number, or a JSON that does not parse, stops the start
  with a message that names the variable.
- Booleans accept `1`, `true`, `yes` and `on` (any case); anything else is `false`.
- The names of the modules are lower case in the file but may be upper case in a variable:
  `TENSHI__MODULES__PAYMENTS=false`.

The fixed names (also listed in the "Env var" column of each section):

| Variable | Key |
|----------|-----|
| `TENSHI_PORT` | `SERVER.PORT` |
| `TENSHI_SECRET_API_KEY` | `SERVER.SECRET_API_KEY` |
| `TENSHI_TRUSTED_PROXY_KEY` | `SERVER.TRUSTED_CLIENT_IP.PROXY_KEY` |
| `TENSHI_DB_TYPE`, `TENSHI_DB_HOST`, `TENSHI_DB_PORT`, `TENSHI_DB_USER`, `TENSHI_DB_PASSWORD`, `TENSHI_DB_NAME` | `DB.TYPE`, `DB.HOST`, `DB.PORT`, `DB.USER`, `DB.PASSWORD`, `DB.NAME` |
| `TENSHI_JWT_MAIN_SECRET`, `TENSHI_JWT_REFRESH_SECRET`, `TENSHI_JWT_FORGOT_SECRET`, `TENSHI_JWT_REGISTER_SECRET` | the four `JWT.*.SECRET_KEY` |
| `TENSHI_SUPER_ADMIN_EMAIL`, `TENSHI_SUPER_ADMIN_PASSWORD` | `SUPER_ADMIN.USER_EMAIL`, `SUPER_ADMIN.PASSWORD` |
| `TENSHI_EMAIL_AUTH_USER`, `TENSHI_EMAIL_AUTH_PASSWORD`, `TENSHI_EMAIL_FROM`, `TENSHI_EMAIL_BREVO_API_KEY`, `TENSHI_EMAIL_RESEND_API_KEY`, `TENSHI_EMAIL_RESEND_WEBHOOK_SECRET` | `EMAIL.AUTH_USER`, `EMAIL.AUTH_PASSWORD`, `EMAIL.EMAIL_FROM`, `EMAIL.BREVO_API_KEY`, `EMAIL.RESEND_API_KEY`, `EMAIL.RESEND_WEBHOOK_SECRET` |
| `TENSHI_AWS_BUCKET_NAME`, `TENSHI_AWS_ACCESS_KEY`, `TENSHI_AWS_SECRET_ACCESS_KEY` | `FILE_STORAGE.AWS.BUCKET_NAME`, `.ACCESS_KEY`, `.SECRET_ACCESS_KEY` |
| `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` | `TWO_FACTOR.ENCRYPTION_KEY` |
| `TENSHI_WEBHOOKS_ENCRYPTION_KEY` | `WEBHOOKS.ENCRYPTION_KEY` |
| `TENSHI_MCP_ENCRYPTION_KEY` | `MCP.ENCRYPTION_KEY` |
| `TENSHI_REDIS_URL` | `CACHE.REDIS.URL` |
| `TENSHI_UPLOADS_SIGNING_SECRET` | `UPLOADS.SIGNING_SECRET` |

Generate a secret with:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### The `.env` file

When the server starts (and in the CLI tools that read the configuration), Tenshi looks for a file called
`.env` **in the same folder as the configuration file in use** and copies its `KEY=VALUE` lines into the
environment, *before* the overrides above are applied. It is the place for secrets.

- A variable that is **already set** in the environment wins over the file. So a real server variable
  beats `.env`, and `.env` beats `tenshi-config.json`.
- Lines starting with `#` are comments. `export KEY=value` and quotes (`KEY="a value"`) are accepted.
  A line that is not an assignment is ignored.
- An **empty** line (`TENSHI_DB_PASSWORD=`) is skipped, so the value written in the configuration file is used.
- It is never committed (`.gitignore` has `.env` and `.env.*`). `npm run tenshi init` creates it for you with
  random keys for the encryption secrets (see [Getting started](GETTING-STARTED.md)).
- It is **not read when `NODE_ENV=test`**. The tests take their database settings from somewhere else (see
  [Process environment variables](#process-environment-variables)).

Any variable of this page works in `.env`, for example:

```text
TENSHI_DB_PASSWORD=<your-db-password>
TENSHI_JWT_MAIN_SECRET=<48-random-characters>
TENSHI__SERVER__CORS__ALLOWED_ORIGINS=["https://app.example.com"]
```

### Where the secrets go

There are two ways, and both work:

| Way | How | When to use it |
|-----|-----|----------------|
| **`.env` or `TENSHI_*` variables** (recommended) | The secrets live in `.env` (never committed) or in the variables of your server or cloud panel; the configuration files have none, so they can all be committed. | Almost always. It is what Docker, PM2 servers and cloud platforms expect. |
| **The configuration file** | Write the secret in `tenshi-config.<environment>.json` and **add that file to `.gitignore`**. | You prefer one file with everything. |

The order, from strongest to weakest: a variable of the system environment, then `.env`, then the configuration file. An
empty line in `.env` does not hide the value of the file. [`config check`](#check-an-environment) warns about each secret
it finds in a configuration file (a warning, not a failure) and reminds you to keep that file out of git.

## Hot reload

With `SERVER.CONFIG_HOT_RELOAD` (default `true`) every process watches the configuration file in use
(it checks it every 2 seconds) and applies a change **without a restart**:

1. The new text must be valid JSON and keep every section of the file in use. A file saved half-way is refused.
2. The environment variables are applied again over the new file. Then `SERVER.PORT`, `DB.HOST`, `DB.NAME` and
   `JWT.MAIN_TOKEN.SECRET_KEY` must have a value, in the file or in the environment: a secret that lives only in `.env`
   is not missing. The defaults are filled.
3. In production the [startup guard](#production-startup-guard) must accept it.
4. The [rules of the modules](#rules-of-the-modules) must accept it (for example, you cannot turn off a module
   that another module that is on needs).
5. The values are written inside the objects already in use, so every module sees them on its next read.
   The event `config.changed` empties the caches of the factories (AI, email, files, log folder, OAuth,
   payments) and, when a `ROLES.*` key or `SERVER.SUPER_ADMIN_ROLE` changed, the roles in memory
   (`tenshi/config/ConfigReactions.ts`).
6. The log names the keys that changed, and which of them need a restart. It never prints a value.

When anything fails, the configuration in use stays and the log says why. In a cluster every process
reloads on its own.

**What needs a restart.** These keys are read once at start (they come from `RESTART_KEYS` in
`tenshi/config/ConfigReload.ts`). A change is stored, but it takes effect only after a restart:

| Restart key | Why |
|-------------|-----|
| `SERVER.PORT`, `SERVER.SHUTDOWN_TIMEOUT_MS`, `SERVER.CONFIG_HOT_RELOAD` | The socket, the shutdown and the watcher are set once. |
| every `DB.*` key, except `DB.TRANSACTION_RETRIES` and `DB.TRANSACTION_RETRY_DELAY_MS` | The connection pool is opened once. The two retry keys are read on every transaction. |
| `VECTOR.DIMENSIONS`, `VECTOR.DISTANCE`, `VECTOR.M` | The vector tables and their index come from migrations. |
| `JOBS.ENABLED`, `JOBS.TIMEZONE` | The scheduler starts its jobs once. |
| `URL_FILES.REGEX_JSON` | The regular expressions are loaded once. |
| `TENANCY.MODE` | Single or multi-tenant is fixed for the life of the process. |
| `CACHE.DRIVER`, `CACHE.PREFIX`, `CACHE.MAX_KEYS`, `CACHE.REDIS.*` | The cache driver is built once. |
| `MODULES.<name>` turned **on** for a module this process did not load at start | Its routes, entities and tables do not exist in this process yet. Turning a module off, or on again one that was loaded, is live. |

Everything else is **live**. Restart with `npm run cluster:reload` (replaces the processes one by one, no
downtime) or by stopping and starting the process. The number of processes is `TENSHI_INSTANCES`
(see [Process environment variables](#process-environment-variables)).

## Production startup guard

With `NODE_ENV=production` the server **refuses to start** (and a hot reload is refused) when:

- the file in use is `tenshi-config.json` (use the file of the environment, `tenshi-config.prod.json` or `TENSHI_ENV=<environment>`, or `TENSHI_CONFIG`);
- `JWT.*.SECRET_KEY`, `SERVER.SECRET_API_KEY`, `SUPER_ADMIN.PASSWORD` or `DB.PASSWORD` is empty;
- `AUTH.PASSWORD_POLICY.BLOCKLIST_FILE` is set but the file does not exist or cannot be read, or `SUPER_ADMIN.PASSWORD` does not follow the password policy;
- any secret still has a `dev-only` value or the value of the tracked `tenshi-config.json`;
- a JWT secret, `SERVER.SECRET_API_KEY`, `TWO_FACTOR.ENCRYPTION_KEY`, `WEBHOOKS.ENCRYPTION_KEY` or
  `MCP.ENCRYPTION_KEY` is shorter than 32 characters (an empty optional key is allowed), or two JWT secrets
  are equal;
- `SERVER.IS_DEBUGGING` or `DB.SYNCHRONIZE` is `true`;
- `TWO_FACTOR.REQUIRED_ROLES` is set without `TWO_FACTOR.ENCRYPTION_KEY`, or `MODULES.webhooks` is on without
  `WEBHOOKS.ENCRYPTION_KEY`;
- `SERVER.TRUSTED_CLIENT_IP` is on with a `PROXY_KEY` shorter than 32 characters, or a `SERVER.SCOPED_API_KEYS`
  key is short, a development value or equal to `SERVER.SECRET_API_KEY`;
- with `MODULES.oauth`: `FRONTEND_REDIRECT_URL` is not https, or a provider that is on has no `CLIENT_ID` /
  `CLIENT_SECRET`, or one of its addresses is not https;
- with `MODULES.payments`: the `FAKE` provider is on, `RETURN_URL` / `CANCEL_URL` / an `API_URL` is not https,
  a provider that is on misses a required key, or (unless `PAYMENTS.ALLOW_TEST_MODE`) Stripe has test keys or
  PayPal is not in `live` mode;
- `MODULES.ai` is on and a profile uses the `fake` provider;
- `MODULES.embeddings` is on and `EMBEDDINGS.PROVIDER` is `"fake"`.

The error lists the **key names**, never their values. Optional secrets (email, S3, AI, payment, OAuth,
encryption and Redis keys) may be empty, but never a development value.

These things do **not** stop a production start, but the start prints a warning: test keys allowed with
`PAYMENTS.ALLOW_TEST_MODE`, `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` set to `false`, `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` set
to `false` (both open a door to SSRF), a `MODULES.<name>` that is not a module of the application (it is
ignored), and an old `PLANS.CATALOG` still in the file.

### Rules of the modules

These checks run in every environment, at start and on every hot reload. A failure stops the start (or refuses
the reload) with a message that says which key to change:

- a module that is on needs the modules it depends on (`payments` needs `billing` and `queue`; `credits` needs
  `billing`; `embeddings` needs `vector` and `queue`; `rag` and `webhooks` need `queue`; `semantic` needs
  `vector`; `uploads` needs `document` and `queue`);
- `EMAIL.USE_QUEUE: true` needs `MODULES.queue`;
- two modules that are on cannot offer an MCP tool with the same name;
- `TENANCY.MODE` must be `"single"` or `"multi"`, and `"multi"` needs `MODULES.organizations`;
- with `MODULES.uploads` and `FILE_STORAGE.PROVIDER: "s3"`, `UPLOADS.CHUNK_SIZE_MB` must be 5 or more;
- with `MODULES.embeddings`: `EMBEDDINGS.PROVIDER` must be `local`, `ai` or `fake`; `"ai"` needs `MODULES.ai`;
  `"local"` needs the optional packages `onnxruntime-node` and `@huggingface/tokenizers` and the model files
  (`npm run embeddings:download`).

## Keys by section

### MODULES

The **only** place that turns a module on or off. One entry per module, a lower case name and `true` or
`false`. A module that the file does not name uses its default. See the
[modules guide](core/modules-and-generator.md) for how a module is defined.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `MODULES.<name>` | boolean | the default of that module (below) | live (see [Hot reload](#hot-reload) for turning one on) | `TENSHI__MODULES__<NAME>` | Turns the module on or off. A core module is always on (`false` is ignored with a warning). |

Defaults:

| Group | Modules |
|-------|---------|
| **Core**, always on | `MODULES.audit`, `MODULES.auth`, `MODULES.config`, `MODULES.health`, `MODULES.logs`, `MODULES.privacy`, `MODULES.roles`, `MODULES.users` |
| **On** when not named | `MODULES.billing`, `MODULES.cache`, `MODULES.document`, `MODULES.email`, `MODULES.notification`, `MODULES.openapi`, `MODULES.organizations` (it only works when `TENANCY.MODE` is `"multi"`), `MODULES.preferences`, `MODULES.queue`, `MODULES.udc`, `MODULES.uploads` |
| **Off** when not named | `MODULES.ai`, `MODULES.credits`, `MODULES.customer_chat`, `MODULES.embeddings`, `MODULES.leads`, `MODULES.mcp`, `MODULES.oauth`, `MODULES.payments`, `MODULES.prompts`, `MODULES.rag`, `MODULES.reports`, `MODULES.schedules`, `MODULES.semantic`, `MODULES.vector`, `MODULES.webhooks` |

The development file turns on `MODULES.ai`, `MODULES.rag`, `MODULES.prompts`, `MODULES.billing`,
`MODULES.payments`, `MODULES.webhooks`, `MODULES.queue`, `MODULES.uploads`, `MODULES.openapi`, `MODULES.udc`,
`MODULES.notification`, `MODULES.document`, `MODULES.reports`, `MODULES.schedules`, `MODULES.preferences` and `MODULES.email`, and leaves
`MODULES.credits`, `MODULES.vector`, `MODULES.embeddings`, `MODULES.semantic`, `MODULES.oauth` and `MODULES.mcp` off.
A name that is not a module of your application is ignored (the start warns).

### COMPANY

Used in emails and links.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `COMPANY.NAME` | string | — | live | — | Name shown in emails and as the 2FA issuer when `TWO_FACTOR.ISSUER` is empty. |
| `COMPANY.LOGO` | string (URL) | — | live | — | Logo of the email templates. |
| `COMPANY.BACKEND_HOST` | string (URL) | — | live | — | Public address of this API, with a trailing `/`. The activation and recovery links start with it. |
| `COMPANY.FRONT_END_HOST` | string (URL) | `"http://localhost:3001/"` | live | — | Address of your front end, with a trailing `/` (the buttons of the emails). The web of Tenshi runs on port **3001** in development and the backend on 3000. |
| `COMPANY.LOGIN_URL` | string (URL) | — | live | — | Login page of the front end (emails, activation page). |
| `COMPANY.RESET_PASSWORD_URL` | string | — | live | — | Path of the reset page, added to `FRONT_END_HOST` (`password_reset/`). |
| `COMPANY.MAIN_COLOR` | string | — | live | — | Main color of the emails (`#0DA5FF`). |
| `COMPANY.BACKGROUND_COLOR` | string | — | live | — | Background color of the emails. |
| `COMPANY.LANDING_PAGE` | string (URL) | — | live | — | Landing page linked from the emails. The installer writes the address of your web. |

### SERVER

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `SERVER.PORT` | number | `required` | restart | `TENSHI_PORT` | Port the HTTP server listens on. |
| `SERVER.SECRET_API_KEY` | string (secret) | `required` in production | live | `TENSHI_SECRET_API_KEY` | Value of the `x-api-key` header. At least 32 characters in production. |
| `SERVER.VALIDATE_API_KEY` | boolean | `false` | live | — | `true` = every route outside `HTTP_REQUEST.REQUEST_WITHOUT_API_KEY` needs `x-api-key`. |
| `SERVER.IS_DEBUGGING` | boolean | `false` | live | — | Extra console messages; the activation link answers an HTML page; the Swagger UI and `GET /openapi.json` are open. Must be `false` in production. It does not turn off Helmet or the rate limit. |
| `SERVER.FAIL_LOGIN_MAX_NUMBER` | number | `3` | live | — | Wrong passwords (or 2FA codes) before the account is locked. |
| `SERVER.FAIL_LOGIN_LOCK_MINUTES` | number | `15` (`0` allowed) | live | — | Minutes the account stays locked; then it unlocks by itself. `0` = locked until the user recovers it (`/auth/recover_user`). |
| `SERVER.DEFAULT_LANGUAGE` | string | — | live | — | Language of the emails, receipts and notices when the person has none: `en`, `es`, `pt-BR`, `zh-CN` or `ja`, one of `PREFERENCES.LANGUAGES`. See [Languages](modules/i18n.md). |
| `SERVER.FORMAT_DATE` | string | — | live | — | Locale used to format dates (`es-ES`). |
| `SERVER.IN_MAINTENANCE` | boolean | `false` | live | — | `true` = every request except `GET /health` and `GET /ready` answers 503. |
| `SERVER.SUPER_ADMIN_ROLE` | string | `null` | live | — | Role code of the super administrator (the system role `super_admin` of the database): the super admin user is created with it and it skips the owner checks. A change also empties the roles in memory. |
| `SERVER.TRUST_PROXY` | boolean, number, string or array | `false` | live | — | Express `trust proxy`. Set it behind Nginx or a load balancer so the client IP is the visitor. Leave `false` when clients reach the app directly. |
| `SERVER.ENABLE_HELMET` | boolean | `true` | live | — | Security headers with Helmet. |
| `SERVER.MAX_PAGE_SIZE` | number | `200` | live | — | Largest `?size=` a client may ask for on list routes. |
| `SERVER.SHUTDOWN_TIMEOUT_MS` | number | `15000` | restart | — | The most a graceful shutdown waits for the requests in course. |
| `SERVER.CONFIG_HOT_RELOAD` | boolean | `true` | restart | — | Watch the configuration file and apply changes without a restart. |
| `SERVER.RATE_LIMIT.ENABLED` | boolean | `true` | live | — | `false` = no global limit. |
| `SERVER.RATE_LIMIT.STORE` | `"memory"` or `"database"` | `"memory"` | live | — | Where the counters live. `database` (table `tenshi_rate_limits`) shares them between the processes of a cluster. |
| `SERVER.RATE_LIMIT.MAX_REQUESTS` | number | `10` | live | — | Requests per client IP inside the window. The people of an office share one address, and a page of Tenshi Frontend asks for about 25: the template gives 1,200 a minute (about 48 pages a minute for one office). For bigger offices: 25 × the pages a minute of everybody. The sign-in (`SERVER.SIGN_IN_RATE_LIMIT`), the AI and the webhooks of the payments have their own limits. |
| `SERVER.RATE_LIMIT.WINDOW_SECONDS` | number | `1` | live | — | Length of the window in seconds. |
| `SERVER.RATE_LIMIT.SKIP_PRIVATE_IPS` | boolean | `false` | live | — | Do not count loopback and private addresses. Prefer `TRUST_PROXY` behind a proxy. |
| `SERVER.SIGN_IN_RATE_LIMIT.ENABLED` | boolean | `true` | live | — | Limit of the sign-in, the registration and the recovery of a password, per client IP and on top of the general one. The lock of an account does not stop one password tried on many accounts: this does. |
| `SERVER.SIGN_IN_RATE_LIMIT.MAX_REQUESTS` | number | `60` | live | — | Requests inside the window. Behind Tenshi Frontend turn on `SERVER.TRUSTED_CLIENT_IP`, or every visitor counts as one address. |
| `SERVER.SIGN_IN_RATE_LIMIT.WINDOW_SECONDS` | number | `60` | live | — | Window in seconds. |
| `SERVER.TRUSTED_CLIENT_IP.ENABLED` | boolean | `false` | live | — | Read the real client IP from a header sent by a trusted front server (for example a server-side renderer). |
| `SERVER.TRUSTED_CLIENT_IP.HEADER` | string | `"x-client-ip"` | live | — | Header with the client IP. |
| `SERVER.TRUSTED_CLIENT_IP.PROXY_KEY_HEADER` | string | `"x-proxy-key"` | live | — | Header with the key that proves the request comes from the trusted server. |
| `SERVER.TRUSTED_CLIENT_IP.PROXY_KEY` | string (secret) | `""` | live | `TENSHI_TRUSTED_PROXY_KEY` | The key of the trusted server (32+ characters in production). |
| `SERVER.API_KEYS` | array | `[]` | live | — | The API keys of the clients: `[{ "id": "web", "name": "Web", "hash": "<sha256 of the key>", "enabled": true }]`. One key for the web and one for each mobile app, so a key that leaks is turned off alone (`enabled: false`). Only the SHA-256 is stored: `npm run tenshi apikey create -- --name="Web"` prints the key once. `SERVER.SECRET_API_KEY` still works as one more key. The logs and the audit keep the id of the key (`api_key_id`), never its value. `config check` validates the shape. |
| `SERVER.SCOPED_API_KEYS` | array | `[]` | live | — | Extra API keys limited to some routes: `[{ "NAME": "partner-web", "KEY": "<secret>", "ROUTES": ["/plans", "/public/*"] }]`. |
| `SERVER.CORS.MODE` | `"enforce"` or `"observe"` | `"enforce"` | live | — | `enforce` = only `ALLOWED_ORIGINS` get CORS headers. `observe` answers every origin and logs the unknown ones (a migration aid, never for production). |
| `SERVER.CORS.ALLOWED_ORIGINS` | string array | `[]` | live | — | Exact origins: scheme + host + port, no path (`"http://localhost:3001"`, the web in development). |
| `SERVER.CORS.ALLOW_CREDENTIALS` | boolean | `true` | live | — | Send `Access-Control-Allow-Credentials`. |

Defaults of the groups: if the whole `SERVER.RATE_LIMIT` object is missing, Tenshi uses
`{ ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 1, SKIP_PRIVATE_IPS: false }`; if the whole `SERVER.CORS` object
is missing, it uses `{ MODE: "enforce", ALLOWED_ORIGINS: [], ALLOW_CREDENTIALS: true }`. The route limits of
other modules (`AI.RATE_LIMIT`, `OAUTH.RATE_LIMIT`...) are applied **on top of** `SERVER.RATE_LIMIT`.

### SUPER_ADMIN

The first administrator. `npm run setup` (and every start) creates it when it does not exist; it never
changes an existing account.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `SUPER_ADMIN.USER_EMAIL` | string | — | live | `TENSHI_SUPER_ADMIN_EMAIL` | Email of the administrator. Empty = it is not created. |
| `SUPER_ADMIN.PASSWORD` | string (secret) | `required` in production | live | `TENSHI_SUPER_ADMIN_PASSWORD` | Its first password. It must follow the password policy (`AUTH.PASSWORD_POLICY`, and not contain the email or the name of the administrator) or `setup` and `config check` refuse it. Change it after the first login in a real deployment. |
| `SUPER_ADMIN.FIRST_NAME` | string | — | live | — | First name. |
| `SUPER_ADMIN.LAST_NAME` | string | — | live | — | Last name. |
| `SUPER_ADMIN.USERNAME` | string | — | live | — | User name (login also accepts `user_name`). |

### DB

Every `DB` key needs a **restart** (the connection pool is opened once), except the two `TRANSACTION_*` keys.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `DB.TYPE` | `"mariadb"`, `"mysql"`, `"postgres"` or `"mssql"` | `required` | restart | `TENSHI_DB_TYPE` | Engine. MariaDB is the recommended one. Which one to choose, with examples: [Choosing the database](DATABASES.md). |
| `DB.HOST` | string | `required` | restart | `TENSHI_DB_HOST` | Database server. |
| `DB.PORT` | number | `required` | restart | `TENSHI_DB_PORT` | Its port. The usual one is `3306` (MariaDB and MySQL), `5432` (PostgreSQL) or `1433` (SQL Server). |
| `DB.USER` | string | `required` | restart | `TENSHI_DB_USER` | User. |
| `DB.PASSWORD` | string (secret) | `required` in production | restart | `TENSHI_DB_PASSWORD` | Password. Empty in the tracked file. |
| `DB.NAME` | string | `required` | restart | `TENSHI_DB_NAME` | Database name (letters, digits, `_`, `$`, `-`). `npm run setup` creates it when missing. |
| `DB.CONNECTION_LIMIT` | number | `10` | restart | — | Connections of the pool of **each process** (TypeORM and the raw SQL adapters share it). With all of them in use, who needs one waits 50 seconds at most and then gets an error. |
| `DB.SYNCHRONIZE` | boolean | `false` | restart | — | `true` = TypeORM changes the schema to match the entities at start. Development only: it can drop columns. Refused in production. |
| `DB.MIGRATIONS_RUN` | boolean | `false` | restart | — | `true` = the pending migrations run when the app connects (one process at a time, with a lock). `false` = the start stops and tells you to run `npm run migration:run`. |
| `DB.TRANSACTION_RETRIES` | number (0 to 10) | `2` | live | — | Times a transaction is tried again after a deadlock or a lock wait timeout. `0` = never. See [Transactions and concurrency](core/transactions-and-concurrency.md). |
| `DB.TRANSACTION_RETRY_DELAY_MS` | number | `50` (`0` allowed) | live | — | Base pause before trying again; it grows with each try. |

### URL_FILES

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `URL_FILES.SAVE_LOGS` | string (path) | — | live | — | Folder of the log files, relative to `tenshi/utils` (one file per day). |
| `URL_FILES.TEMPLATES_PATH` | string (path) | — | live | — | Folder of the HTML email templates, relative to `tenshi/utils`. |
| `URL_FILES.EMAIL_LANGUAGES_PATH` | string (path) | — | live | — | Folder of `emailMessages.<lang>.json`, relative to `tenshi/utils`. |
| `URL_FILES.REGEX_JSON` | string (path) | — | restart | — | The regular expressions of the validations (`tenshi/data/json/regex.json`). Loaded once. |

### LOG

A missing key counts as `false`. Tokens, password hashes and `password=` / `token=` values are masked
before anything is written. See [Audit and logs](modules/audit-and-logs.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `LOG.LOG_SERVER` | boolean | `false` | live | — | Write backend errors (type `ERROR`, with an error reference). |
| `LOG.LOG_TRACEABILLITY` | boolean | `false` | live | — | Write the tracking of actions (register, login, logout...). The double `L` is historical. |
| `LOG.LOG_DATABASE` | boolean | `false` | live | — | Save those logs in the `logs` table. |
| `LOG.LOG_FILE` | boolean | `false` | live | — | Save them in files (`URL_FILES.SAVE_LOGS`). |
| `LOG.LOG_MIDDLEWARE` | boolean | `false` | live | — | One line per request (URLs without tokens). Development only. |

### HTTP_REQUEST

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `HTTP_REQUEST.PAGE_SIZE` | number | `50` | live | — | Page size of list routes when the client sends no `?size=`. |
| `HTTP_REQUEST.PAGE_OFFSET` | number | `1` | live | — | First page number. |
| `HTTP_REQUEST.REQUEST_WITHOUT_JWT` | string array | `[]` + the routes of the framework (below) | live | — | Routes that work without a JWT. Each entry is a **full route as the code wrote it** (`"/auth/login"`, `"/refresh_token/:refreshToken"`), the route without its trailing parameters, or a prefix ending in `/*`. |
| `HTTP_REQUEST.REQUEST_WITHOUT_API_KEY` | string array | `[]` + the routes of the framework (below) | live | — | Routes that work without `x-api-key` (same format). |

Tenshi **adds** the entries it needs when your list does not have them, so an old file keeps working:

| Added to | Entries | For |
|----------|---------|-----|
| both lists | `/auth/oauth/:provider/start`, `/auth/oauth/:provider/callback` | Social login (the browser arrives without headers). |
| JWT list only | `/auth/oauth/exchange`, `/auth/2fa/verify`, `/auth/2fa/enroll`, `/auth/2fa/enroll/confirm` | The login steps before the user has a token. |
| both lists | `/payments/webhooks/:provider` | The webhooks of the payment providers (they prove themselves with a signature). |
| JWT list only | `/plans` | The public list of plans. |
| both lists | `/document/signed/:token` | A signed download address (it is its own proof). |
| both lists | `/openapi.json`, `/docs`, `/docs/*` | The contract; the module `openapi` decides who may read it. |
| both lists | `/mcp` | The MCP endpoint (it checks its own MCP token). |

How an entry matches (`tenshi/middlewares/PublicRoutes.ts`): the request is resolved to the route of the
app it lands on (path **and** method) and that route is compared with the entries. `"/login"` does not open
`"/auth/login"` nor `"/login_history/get_all"`. A route that validates roles always needs a JWT.

### JWT

All tokens are HS256. The four secrets must be different. See [Authentication and OAuth](modules/auth.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `JWT.MAIN_TOKEN.EXPIRE` | string (`"1h"`, `"900s"`) | — | live | — | Life of the access token. |
| `JWT.MAIN_TOKEN.SECRET_KEY` | string (secret) | `required` | live | `TENSHI_JWT_MAIN_SECRET` | Signs the access tokens. |
| `JWT.REFRESH_TOKEN.EXPIRE` | string | — | live | — | Life of the refresh token (`"1d"`). |
| `JWT.REFRESH_TOKEN.SECRET_KEY` | string (secret) | `required` | live | `TENSHI_JWT_REFRESH_SECRET` | Signs the refresh tokens. |
| `JWT.REFRESH_TOKEN.ROTATE` | boolean | `true` | live | — | `true` = `POST /auth/refresh_token` answers a new refresh token and the old one stops working; using an old one again closes the whole session (the advice of OWASP for refresh tokens). The client must save the new `refresh_token` of every answer. `false` keeps the refresh token until it expires: only for apps that come from 1.x and do not save the new token yet. `config check` warns while it is `false`. |
| `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` | number | `10` (max `60`, `0` = strict) | live | — | Seconds after a rotation in which the token that was just replaced answers the same successor again (two instances of a web refreshing at the same moment). After it, a reuse closes the session. |
| `JWT.FORGOT_PASS_TOKEN.EXPIRE` | string | — | live | — | Life of the reset password link (`"900s"`). |
| `JWT.FORGOT_PASS_TOKEN.SECRET_KEY` | string (secret) | `required` | live | `TENSHI_JWT_FORGOT_SECRET` | Signs it. |
| `JWT.REGISTER_TOKEN.EXPIRE` | string | — | live | — | Life of the activation and recover-user links (`"1d"`). |
| `JWT.REGISTER_TOKEN.SECRET_KEY` | string (secret) | `required` | live | `TENSHI_JWT_REGISTER_SECRET` | Signs them. |
| `JWT.REVOCATION_STORE` | `"database"` or `"memory"` | `"database"` | live | — | Where logout, "close all sessions" and password resets are remembered. `database` works across processes and restarts; `memory` only inside one process. |
| `JWT.REVOCATION_CACHE_SECONDS` | number | `5` (`0` allowed) | live | — | Seconds a process may reuse what it read about the sessions of a user (`0` = always ask the database). |

### ROLES

The roles and permissions live in the database (tables `roles`, `permissions`, `role_permissions`). This
section only names the two system roles and tunes the cache. See
[Roles and permissions](modules/roles-and-permissions.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `ROLES.ADMIN_ROLE` | string | `"admin"` | live | — | Code of the system role admin. It is created at the first start. |
| `ROLES.CLIENT_ROLE` | string | `"client"` | live | — | Code of the system role client: the default role of new accounts. Created at the first start. |
| `ROLES.CACHE_CHECK_SECONDS` | number | `1` (`0` allowed) | live | — | How often (seconds) a process compares the version stamp of the permissions with the one it cached. `0` = at every check. The process that changes a permission sees it at once. |

A code longer than 100 characters is cut. A change to a `ROLES.*` key empties the roles in memory.

### SESSIONS

The sessions of the users (table `user_sessions`: "my devices", close one or all).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `SESSIONS.RETENTION_DAYS` | number | `180` | live | — | Sessions that ended (or expired) more than this many days ago are deleted by a daily job. `0` = keep them. |
| `SESSIONS.ACTIVITY_WRITE_SECONDS` | number | `300` (`0` allowed) | live | — | An authenticated request writes the last activity of its session at most this often. |

### AUTH

Routes that Tenshi 2.x keeps only for compatibility. See [Authentication and OAuth](modules/auth.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AUTH.LEGACY_GET_REFRESH` | boolean | `false` | live | — | `GET /refresh_token/{refreshToken}` is the route of 1.x (the token travels in the URL and can land in access logs). `false` = it answers `404`. `true` = it works while you move your apps of 1.x, and answers `Deprecation: true` and a `Link` to `POST /auth/refresh_token`. `config check --production` warns while it is `true`. Removed in 3.0. |
| `AUTH.REQUIRE_EMAIL_CONFIRMATION` | boolean | `true` | live | — | `true` = a new account is `pending` until the emailed link confirms it (a login with the right password then answers 403 `account_not_confirmed`). `false` = the account is active at once, with no link and no email. `config check --production` warns while it is `false`. |
| `AUTH.REGISTRATION_ENABLED` | boolean | `true` | live | — | `false` = `POST /auth/register` answers 403 `data: { reason: "registration_disabled" }` (the accounts come from an administrator or the social login, see `OAUTH.ALLOW_SIGNUP`). `GET /app/capabilities` says it. |
| `AUTH.RESEND_CONFIRMATION.MAX_PER_EMAIL` | integer | `3` | live | — | Emails `POST /auth/resend_confirmation` sends to the same address in the window; over it nothing is sent and the answer is the same 200. |
| `AUTH.RESEND_CONFIRMATION.MAX_PER_IP` | integer | `10` | live | — | Requests of one client IP to `POST /auth/resend_confirmation` in the window; over it: 429 `data: { reason: "rate_limited" }` with `Retry-After`. |
| `AUTH.RESEND_CONFIRMATION.WINDOW_SECONDS` | integer | `3600` | live | — | The window of the two limits above (1 to 86400). |
| `AUTH.EMAIL_CHANGE_TTL_MINUTES` | integer | `60` | live | — | How long the link of `POST /me/email` works (5 to 1440). |
| `AUTH.SESSIONS.MAX_PER_USER` | integer | `0` | live | — | Open sessions a user may have: `0` = no limit, `1` = one (a login closes the others), `N` = at most N (the oldest close). `GET /me/context` and `GET /app/capabilities` show it. |
| `AUTH.SESSIONS.ON_LIMIT` | `"close_oldest"` or `"refuse_new"` | `"close_oldest"` | live | — | What a login does at the limit: close the oldest sessions (reason `session_limit`, a security event) or answer 409 `data: { reason: "too_many_sessions" }`. `config check` warns about `refuse_new` (a user who lost a device cannot enter until a session is closed). |
| `AUTH.PASSWORD_POLICY.MIN_LENGTH` | integer | `8` | live | — | Shortest password: 8 to 64. `config check --production` warns below 12 (NIST SP 800-63B: 8 with a second factor, 15 without; length is worth more than composition rules). |
| `AUTH.PASSWORD_POLICY.MAX_LENGTH` | integer | `128` | live | — | Longest password: 64 to 1024. The login uses it as its only limit (a longer password answers like a wrong one). |
| `AUTH.PASSWORD_POLICY.REQUIRE_LOWERCASE` | boolean | `true` | live | — | The password needs a lowercase letter (any alphabet). |
| `AUTH.PASSWORD_POLICY.REQUIRE_UPPERCASE` | boolean | `true` | live | — | The password needs an uppercase letter (any alphabet). |
| `AUTH.PASSWORD_POLICY.REQUIRE_DIGIT` | boolean | `true` | live | — | The password needs a digit. |
| `AUTH.PASSWORD_POLICY.REQUIRE_SYMBOL` | boolean | `true` | live | — | The password needs a symbol: anything that is not a letter, a mark, a digit or a space. Spaces are allowed. |
| `AUTH.PASSWORD_POLICY.BLOCK_PERSONAL_INFO` | boolean | `true` | live | — | Refuses a password that holds, in any case, the part of the email before the `@` or a part of the first or last name of 4 characters or more. |
| `AUTH.PASSWORD_POLICY.BLOCKLIST_FILE` | string or `null` | `null` | live (read again when the file is reloaded) | — | Path of a text file with one forbidden password per line (`#` starts a comment, up to 20 MB). Tenshi ships no list; see [the password policy](modules/auth.md#the-password-policy). A file that is missing or cannot be read fails `config check` and stops the production start. |

### TENANCY

Single or multi-tenant. See [Multi-tenant](modules/multi-tenant.md). `npm run setup` prints the mode.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `TENANCY.MODE` | `"single"` or `"multi"` | `"single"` | restart | — | `single` = one organization, no extra cost. `multi` = organizations, members and invitations; the token carries the active organization and the repository filters the rows of the tenant entities by it. An unknown value (a typo such as `"mutli"`) stops the start. A project with data moves it first with `npm run tenancy:to-multi` (and back with `tenancy:to-single`; `tenancy:status` shows where you are). |
| `TENANCY.OWNER_ROLE` | string | `"org_owner"` | live | — | Code of the system role of the owners of an organization. Created in multi mode. |
| `TENANCY.MEMBER_ROLE` | string | `ROLES.CLIENT_ROLE` | live | — | Role of a new member when the invitation does not name one. |
| `TENANCY.INVITATION_TTL_HOURS` | number (1 to 720) | `72` | live | — | Hours an invitation can be accepted. |
| `TENANCY.INVITATION_MAX_RESENDS` | number (0 to 50) | `5` | live | — | How many times an invitation can be sent again (`POST /organization_invitation/:id/resend`); then `409` with `reason` `resend_limit`. |
| `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` | boolean | `true` | live | — | Whether an account may create companies (`POST /organization/add`). Off: `403` with `reason` `creation_not_allowed`. Turning it off deletes nothing. |
| `TENANCY.MAX_OWNED_ORGANIZATIONS` | number (0 to 1000) | `5` | live | — | How many active companies one account may own. `0` = no limit. Over it: `409` with `reason` `organization_limit`. The platform super admin has no limit. |
| `TENANCY.SIGNUP_CREATES_ORGANIZATION` | boolean | `false` | live | — | A hint for the front end (`saas.signup_creates_organization` of `GET /app/capabilities`): after the sign-up it asks for the name of the first company. The backend does not create it by itself. |
| `TENANCY.SEATS` | boolean | `true` | live | — | The plan limit `members` counts the active members plus the pending invitations; going over answers `402` with `reason` `seats_limit`. Needs the module `billing`; a plan without the limit has no cap. Prices per seat need it on: off, they are not listed or sold ([billing 3.12](modules/billing.md#312-per-seat-billing)). |
| `TENANCY.ORG_CUSTOM_ROLES` | boolean | `false` | live | — | Each company may edit its copy of the role templates and make roles of its own (`/organization_role`). Off: `409` with `reason` `custom_roles_disabled`, the members work with the templates and nothing is deleted. |
| `TENANCY.MEMBERS_DIRECT_ADD` | boolean | `false` | live | — | `POST /organization_member/add` puts an existing account into a company with no invitation. `false` = it answers `404` like a missing route, before the body is read, and people join by invitation. `true` = it works; use it only where the company owns the accounts (an internal tool): its `404 not_found` tells whether an email has an account. Shown in `saas.members_direct_add` of `GET /app/capabilities`. |
| `TENANCY.SUPPORT_ACCESS` | string (`off`, `read`, `write`) | `"read"` | live | — | What the platform console's "enter as support" (`POST /organization/support_session`) may do inside a company. `off`: the route answers `404` and open visits end at once. `read`: only `GET` and `HEAD` answer (`403 support_read_only` for the rest). `write`: everything the owner can do except `organization.transfer` and `organization.close`, every change audited with `via: "support"`. **Deployment config on purpose: no route or screen changes it**, so a stolen super admin account cannot widen its own access. A value that is not one of the three falls back to `read`. Shown in `saas.support_access` of `GET /app/capabilities` (`"off"` in single mode); `tenshi init` asks for it in multi mode (`--support-access=`). Which one to pick: [Multi-tenant](modules/multi-tenant.md), section 3.5. |
| `TENANCY.SUPPORT_SESSION_MINUTES` | number (5 to 480) | `60` | live | — | How long a support visit lasts. After it, requests answer `401 support_visit_ended` and the refresh token is refused. Deployment config, never a screen. Shown in `saas.support_session_minutes` of `GET /app/capabilities`, so a web can say how long the visit lasts. |
| `TENANCY.ORG_BRANDING` | string | `"off"` | live | — | The branding of a company (`multi` mode only): `off` nothing, `basic` logo, accent color, display name and its name in the invitation emails, `white_label` also hides "powered by", gives a slug and a public read, and the sender name of its emails. A plan needs the feature `branding` / `white_label` when billing is on. See [Multi-tenant 3.6](modules/multi-tenant.md#36-branding-and-white-label). |
| `TENANCY.CUSTOM_DOMAINS` | boolean | `false` | live | — | A company with white label may open the whole app on a domain of its own (`app.agency.com`). Only with `ORG_BRANDING: "white_label"` and a `CUSTOM_DOMAIN_TARGET`: anything else stops the start (and a live change is refused). A plan needs the feature `custom_domain` when billing is on. Turning it off deletes nothing. See [Multi-tenant 3.9](modules/multi-tenant.md#39-custom-domain). |
| `TENANCY.CUSTOM_DOMAIN_TARGET` | string | `""` | live | — | The name the customers point their domain to with a CNAME (`domains.mysaas.com`): a name of yours whose DNS leads to the server of your front end. A host name, without `https://` nor a path. Required with `CUSTOM_DOMAINS`. Changing it changes the record every customer must have: keep the old one working. |
| `TENANCY.SUB_ACCOUNTS` | boolean | `false` | live | — | The agency shape (`multi` only): a company has client workspaces, and its team enters them through rules. Off: nothing exists and the routes answer `404 sub_accounts_off`. [Multi-tenant 3.7](modules/multi-tenant.md#37-agencies-client-workspaces). |
| `TENANCY.MAX_CLIENT_WORKSPACES` | number (0 to 10000) | `25` | live | — | The most client workspaces one agency may have when the billing module is **off** (with billing on, the plan limit `client_workspaces` decides, in both billing modes). `0` = no limit. Over it: `402 client_workspaces_limit`. Only read with `SUB_ACCOUNTS` on. |
| `TENANCY.AGENCY_OWNER_ACCESS` | `"all"` \| `"none"` | `"all"` | live | — | What the owners of an agency get when it creates its **first** client workspace and has no access rule yet. `"all"`: one rule "the owner role enters every client workspace as the admin role" (`ROLES.ADMIN_ROLE`), written by the system (`via: "system_default"` in the audit), so the agency can work in the workspace at once; it is a normal rule that the agency may edit or delete. `"none"`: no rule, nobody of the agency enters until someone writes one. An agency that already has rules (or had them) is never touched. Any other value stops the start. The industry standard (GoHighLevel): the agency owner reaches every sub-account by default. Only read with `SUB_ACCOUNTS` on. |
| `TENANCY.SUB_ACCOUNT_BILLING` | text | `"parent"` | live | — | Who pays for a new client workspace: `parent` (the agency's subscription covers it, with the plan limit `client_workspaces`) or `each` (the workspace pays for itself). It is stored in each workspace when it is created: changing it only applies to the next ones. Anything else is refused at start. [Billing 3.9](modules/billing.md#39-agencies-who-pays-for-each-client). |
| `TENANCY.SUB_ACCOUNT_CREDITS` | text | `"shared"` | live | — | Who pays the AI credits a client workspace uses while its agency pays its plan: `shared` (the wallet of the agency; the client buys nothing and the agency sees what each one used) or `own` (each client has its wallet and buys its packs). A client that pays for itself always uses its own. Anything else is refused at start. [Credits](modules/credits.md#the-clients-of-an-agency). |

### FILE_STORAGE

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `FILE_STORAGE.PROVIDER` | `"local"` or `"s3"` | `"s3"` when `AWS.BUCKET_NAME` is set, else `"local"` | live | — | Where uploaded files go. |
| `FILE_STORAGE.GENERAL.MAX_FILE_SIZE` | number (MB) | `50` | live | — | Largest upload of the simple upload route. |
| `FILE_STORAGE.LOCAL.PATH` | string (path) | `"storage/files"` | live | — | Folder of the local storage (relative to the project, or absolute). Never inside a public web folder. |
| `FILE_STORAGE.AWS.BUCKET_NAME` | string | — | live | `TENSHI_AWS_BUCKET_NAME` | S3 bucket. |
| `FILE_STORAGE.AWS.REGION` | string | `"us-east-1"` | live | — | Its region. |
| `FILE_STORAGE.AWS.ACCESS_KEY` | string (secret) | — | live | `TENSHI_AWS_ACCESS_KEY` | Access key. |
| `FILE_STORAGE.AWS.SECRET_ACCESS_KEY` | string (secret) | — | live | `TENSHI_AWS_SECRET_ACCESS_KEY` | Secret key. |
| `FILE_STORAGE.AWS.MINUTES_LIMIT_PRIVATE_FILE` | number | `60` | live | — | Minutes a signed URL of a private file works. |
| `FILE_STORAGE.AWS.PUBLIC_FOLDER` | string | `""` | live | — | Prefix of the public files (`/PublicFiles/`). |
| `FILE_STORAGE.AWS.ENDPOINT` | string (URL) | `""` | live | — | An S3-compatible service (MinIO, Cloudflare R2...). Empty = AWS. |
| `FILE_STORAGE.AWS.FORCE_PATH_STYLE` | boolean | `false` | live | — | Path-style URLs (`http://host/bucket/key`), needed by most S3-compatible services. |

See also [UPLOADS](#uploads) for the large, resumable uploads.

### EMAIL

See [Notifications and email](modules/notifications-and-email.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `EMAIL.PROVIDER` | `"smtp"`, `"brevo"`, `"resend"`, `"log"` or `"outbox"` | `"smtp"` | live | — | The transporter. A provider without its settings sends nothing (a warning names the missing key). `log` sends nothing on purpose (development and tests). `outbox` sends nothing and saves each email as `.html` and `.eml` in `EMAIL.OUTBOX_DIR` (development only: the production startup guard refuses it). |
| `EMAIL.OUTBOX_DIR` | string (folder) | `"./.tenshi/outbox"` | live | `TENSHI__EMAIL__OUTBOX_DIR` | Where `PROVIDER: "outbox"` saves the emails (the default folder is in `.gitignore`). |
| `EMAIL.HOST` | string | `""` | live | — | SMTP server (the host of your provider). |
| `EMAIL.PORT` | number | `587` | live | — | SMTP port. |
| `EMAIL.SECURE` | boolean | `false` | live | — | `true` = TLS from the start (port 465); `false` = STARTTLS when offered. |
| `EMAIL.AUTH_USER` | string | `""` | live | `TENSHI_EMAIL_AUTH_USER` | SMTP user. |
| `EMAIL.AUTH_PASSWORD` | string (secret) | `""` | live | `TENSHI_EMAIL_AUTH_PASSWORD` | SMTP password or key. |
| `EMAIL.BREVO_API_KEY` | string (secret) | `""` | live | `TENSHI_EMAIL_BREVO_API_KEY` | Key of the Brevo HTTP API (`PROVIDER: "brevo"`). |
| `EMAIL.RESEND_API_KEY` | string (secret) | `""` | live | `TENSHI_EMAIL_RESEND_API_KEY` | Key of the Resend API (`PROVIDER: "resend"`). |
| `EMAIL.RESEND_WEBHOOK_SECRET` | string (secret) | `""` | live | `TENSHI_EMAIL_RESEND_WEBHOOK_SECRET` | Secret (`whsec_...`) of the webhook of Resend, which signs with Svix. Without it `POST /email/webhooks/resend` answers 503. Hard bounces mark the account `bounced` and complaints `complained`. |
| `EMAIL.EMAIL_FROM` | string | — | live | `TENSHI_EMAIL_FROM` | Sender: `no-reply@example.com` or `Name <no-reply@example.com>`. It must be verified at your provider. |
| `EMAIL.USE_QUEUE` | boolean | `false` | live | — | `true` = emails become jobs of the durable queue (`email.send`) with retries. Needs `MODULES.queue`. |
| `EMAIL.WELCOME_EMAIL` | boolean | `false` | live | `TENSHI__EMAIL__WELCOME_EMAIL` | `true` = a welcome email goes out the first time an account is confirmed. |
| `EMAIL.NEW_DEVICE_ALERT` | boolean | `false` | live | `TENSHI__EMAIL__NEW_DEVICE_ALERT` | `true` = a login from a device the user has not used before sends a "new login" email (never on the first login of an account). A device is the browser family and the system ("Chrome · Windows"), never their versions: a browser that updates itself is not new. |
| `EMAIL.ANNOUNCEMENT_CONSENT` | string | `""` | live | — | The type of consent (`PRIVACY.CONSENT_TYPES`, table `consents`) a person must have given to get the announcements of the super admin. Empty = everybody who did not unsubscribe from the news, or `"marketing"` while `EMAIL.NEWSLETTER.ENABLED` is on. A type nobody has given means nobody gets them. |
| `EMAIL.NEWSLETTER` | object | see below | live | `TENSHI__EMAIL__NEWSLETTER__ENABLED` | The news by email only for who says yes ([The newsletter](modules/notifications-and-email.md#33-the-newsletter-news-only-for-who-says-yes)). `ENABLED` (default `false`): `true` puts the box "I want to get news and offers by email" in the sign-up, never ticked, asks once who came in with Google or had an account from before, and sends the news only to who said yes. `CONSENT_VERSION` (default `"2026-01"`, 1 to 50 characters): the version of that sentence, saved with each yes as its proof. `config check` fails when the consent is not in `PRIVACY.CONSENT_TYPES` or is in `PRIVACY.REQUIRED_CONSENTS`: the news are always optional. |
| `EMAIL.BRAND` | object | see below | live | — | The look of every email. Keys: `NAME` (default `COMPANY.NAME`), `LOGO_URL` (optional http(s) image; without it the name is text), `ACCENT` (button color, default `"#38BDF8"`), `ACCENT_TEXT` (`"auto"` picks black or white, whichever has more WCAG contrast over `ACCENT`; or a fixed hex color), `HEADER_BACKGROUND` (default `"#05070A"`) and `FOOTER_TEXT`. `config check` fails on a color that is not `#RRGGBB`, on a fixed `ACCENT_TEXT` under 4.5:1 contrast and on a `LOGO_URL` that is not http(s). |
| `EMAIL.LINKS` | object | see below | live | — | Where the buttons of the emails lead. `MODE`: `"frontend"` (default: `COMPANY.FRONT_END_HOST` plus a path) or `"backend"` (the routes of this server, for a project without front end). Paths with `{token}`: `CONFIRM_ACCOUNT` (`/confirm/{token}`), `RESET_PASSWORD` (`/reset-password/{token}`), `CONFIRM_EMAIL` (`/confirm-email/{token}`), `UNSUBSCRIBE` (`/unsubscribe/{token}`), `ACCEPT_INVITATION` (`/accept-invitation/{token}`); `FORGOT_PASSWORD` (`/forgot-password`, no token), `LOGIN` (default `COMPANY.LOGIN_URL`), `BILLING` (`/billing`, the page where the owner pays: the "Pay now" button of the notice to pay each period), `PLANS` (`/billing/plans`, the button of the notice that something was paused because the plan got smaller), `COMPANIES` (`/account/companies`, where a person sees the companies they belong to: the notices about their access and about the owner of a company), `BRAND` (`/org/brand`, the page of the brand and the custom domain), `CREDITS` (`/credits`, the page of the AI credits: the notices that they ran out or will expire) and `REVIEW_PAYMENT` (`/platform/payments/{id}`, the page of one payment for the people of the platform: a transfer to review, or a payment that needs a person; `{id}` is the number of the payment). A notice about one company opens its page through `/open?company=<id>&to=<path>`, so your front end needs that page when a person can have several companies. A full http(s) address is used as it is. The same buttons go to the bell of the app (`action_url` of `GET /usernotification/mine`) as a path, so the person stays on the domain they are in. `config check` warns when the mode is `"frontend"` without an http(s) `COMPANY.FRONT_END_HOST`, or a path has no `{token}`. |

### AI

See [AI and agents](modules/ai-and-agents.md), [Guardrails](modules/guardrails.md),
[Prompts and evals](modules/prompts-and-evals.md) and [AI credits](modules/credits.md). The AI is off unless
`MODULES.ai` is `true`. Every `AI` key is live, except the ones marked `restart`.

**Where is each thing?** Everything below is inside the section `AI` of `tenshi-config.json`. To find one fast:

| You look for | In the file | Table |
|---|---|---|
| The models and their keys | `AI.PROFILES`, `AI.TIERS`, `AI.PROVIDERS` | The default profile and the providers |
| What the AI may use, and who searches the web | `AI.KNOWLEDGE`, `AI.WEB` | Limits |
| **The settings of the agents** (caps, samples, model, exam) | `AI.AGENTS` | Agents |
| Which pieces are on (the agents too) | `AI.FEATURES` | Limits |

For example, the cap of credits of an agent is `"AI": { "AGENTS": { "DEFAULT_MAX_CREDITS": 50 } }`. Change it with
`npm run tenshi config set -- AI.AGENTS.DEFAULT_MAX_CREDITS=100`, or for one server with `TENSHI__AI__AGENTS__DEFAULT_MAX_CREDITS=100`.

**The default profile and the providers**

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AI.PROVIDER` | string | `"ollama"` | live | — | Provider of the default profile (lower-cased): `ollama`, `openai`, `groq`, `together`, `openrouter`, `lmstudio`, `vllm`, `openai_compatible`, `anthropic`, `gemini` or `fake` (tests only). |
| `AI.MODEL` | string | `"qwen2.5:7b-instruct"` | live | — | Chat model of the default profile. |
| `AI.EMBEDDING_MODEL` | string | `""` | live | — | Embedding model of the default profile. |
| `AI.TEMPERATURE` | number (0 or more) | `0.2` | live | — | Temperature of the default profile. |
| `AI.MAX_TOKENS` | number | `1024` | live | — | Most tokens of an answer. |
| `AI.CONTEXT_TOKENS` | number | `8192` | live | — | The context window of the default model, in tokens (what one call reads and writes together). The chat measures its conversations against it, keeping `MAX_TOKENS` for the answer; Ollama gets it as `num_ctx` (without it Ollama uses its own, smaller window and cuts long requests without a word). Set it to what the model and the memory of the server allow. |
| `AI.PROFILES.<name>.PROVIDER` | string | `AI.PROVIDER` | live | — | Provider of a named profile (`fast`, `smart`, `embeddings`...). |
| `AI.PROFILES.<name>.MODEL` | string | `AI.MODEL` | live | — | Its chat model. |
| `AI.PROFILES.<name>.EMBEDDING_MODEL` | string | `AI.EMBEDDING_MODEL` | live | — | Its embedding model. |
| `AI.PROFILES.<name>.TEMPERATURE` | number | `AI.TEMPERATURE` | live | — | Its temperature. |
| `AI.PROFILES.<name>.MAX_TOKENS` | number | `AI.MAX_TOKENS` | live | — | Its token limit. |
| `AI.PROFILES.<name>.CONTEXT_TOKENS` | number | `AI.CONTEXT_TOKENS` | live | — | The context window of its model. |
| `AI.PROFILES.<name>.LABEL` | text | its `MODEL` | live | — | The name people see in the list of models ("Fast", "Deep thinking"). Only with `AI.CHAT.PICKER` `models`; two models of the list with the same name stop the start. |
| `AI.PROVIDERS.<NAME>.BASE_URL` | string (URL) | the known address of the provider | live | `TENSHI_AI_<NAME>_BASE_URL` | Where the provider lives (`OLLAMA`, `OPENAI`, `ANTHROPIC`, `GEMINI`, `OPENAI_COMPATIBLE`...). |
| `AI.PROVIDERS.<NAME>.API_KEY` | string (secret) | `""` | live | `TENSHI_AI_<NAME>_API_KEY` | Its key. Local providers (Ollama, LM Studio, vLLM) need none. `TAVILY` is here too: it is not a model, it searches the web (`AI.WEB.PROVIDER`). |
| `AI.FALLBACK_PROFILE` | string | `""` | live | — | Profile used when the provider of a call is down (unreachable, timeout, 5xx). Empty = none. |
| `AI.TIERS.standard` | list of profiles | `["default"]` | live | — | The standard AI, its profiles in the order they are tried (the next one answers when a model is paused by the margins). |
| `AI.TIERS.advanced` | list of profiles | `[]` | live | — | The advanced AI, for the paid plans with the feature `ai_advanced`. Empty = not offered. See [AI and agents](modules/ai-and-agents.md). |
| `AI.TIMEOUT_MS` | number | `60000` | live | — | The most one HTTP call to a provider may take. |
| `AI.MAX_RETRIES` | number | `2` (`0` allowed) | live | — | Retries of a call answered 429 or 5xx (exponential backoff). |
| `AI.RETRY_BASE_DELAY_MS` | number | `500` | live | — | First wait of the backoff. |
| `AI.MAX_CONCURRENCY` | number | `4` | live | — | Calls in flight to one provider, per process. |
| `AI.PRICES.<model>.INPUT_PER_MILLION` | number | `{}` (unknown models cost 0) | live | — | US dollars per million input tokens, for the `cost` column of `ai_usage`. |
| `AI.PRICES.<model>.OUTPUT_PER_MILLION` | number | — | live | — | US dollars per million output tokens. |
| `AI.PRICES.<model>.CACHED_INPUT_PER_MILLION` | number | — (the input price) | live | — | US dollars per million cached input tokens. |
| `AI.PRICES.<model>.SINCE` | `YYYY-MM-DD` | — | live | — | The day the price was checked; older than `AI.MARGIN.PRICE_REVIEW_DAYS` it is marked to review in `GET /ai/margins`. With the module `credits`, every paid model needs its `AI.PRICES` entry or the start stops. |
| `AI.MARGIN.MIN_PERCENT` | number 0–95 | `30` | live | — | The smallest margin a credit rate may leave: a lower rate is not saved, and a model under it is blocked (`503 model_blocked`). See [credits](modules/credits.md). |
| `AI.MARGIN.PLAN_MAX_PERCENT` | number 1–100 | `35` | live | — | The most the AI credits of a plan may cost, as a percent of its price. A price longer than a month counts by month, because its credits are given every month (a year of 190.00 is 15.83). A plan or a price that passes it is not saved (`400`, `ai_at_a_loss`). |
| `AI.MARGIN.PRICE_REVIEW_DAYS` | number 0–3650 | `90` | live | — | After these days a price is marked to review (`0`: never). |
| `AI.MARGIN.USD_RATES` | object | `{}` | live | — | US dollars of one unit of each other currency of packs and plans (`{ "CRC": 0.002 }`); a currency without rate leaves the value of a credit unknown. |
| `AI.USAGE.PERSIST` | boolean | `true` | live | — | Write one `ai_usage` row per call (tokens, credits, cost, latency, organization; never the prompt). |
| `AI.USAGE.CUSTOMERS_SEE` | `tiers` \| `models` | `tiers` | live | — | What the customers see of their AI usage: `tiers` only the profile; `models` also the provider and the model. The cost in dollars is only for the platform. Another value stops the start (`config check`). See [AI and agents](modules/ai-and-agents.md). |
| `AI.RATE_LIMIT.ENABLED` | boolean | `true` | live | — | Limit per user of the `/ai` routes that may use a model (ask, write, embed, agents, summaries, files read for the sources), on top of `SERVER.RATE_LIMIT`. The search by meaning (Ctrl+K) has its own count, four times as wide. The reads and the settings have only `SERVER.RATE_LIMIT`. |
| `AI.RATE_LIMIT.MAX_REQUESTS` | number | `30` | live | — | Requests inside the window. |
| `AI.RATE_LIMIT.WINDOW_SECONDS` | number | `60` | live | — | Window in seconds. |

**Limits (OWASP LLM06, unbounded consumption)**

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AI.LIMITS.MAX_INPUT_CHARS` | number | `8000` | live | — | Longest message a client may send, and the longest whole request of a call. The chat bounds its request with its history by the window of the model instead (`AI.CONTEXT_TOKENS`), which it measures itself. |
| `AI.LIMITS.MAX_DOCUMENT_CHARS` | number | `200000` | live | — | Longest document for RAG ingestion. |
| `AI.LIMITS.MAX_EMBED_TEXTS` | number | `64` | live | — | Most texts of one `/ai/embed` call. |
| `AI.LIMITS.MAX_OUTPUT_TOKENS` | number | `4096` | live | — | The most `max_tokens` one call may ask for (a bigger value is lowered to it). |
| `AI.LIMITS.MAX_MESSAGES` | number | `200` | live | — | The most messages of one request. |
| `AI.CHAT.CONTEXT.AUTO_SUMMARY` | boolean | `true` | live | — | The chat sends every message since the last summary (its system prompt is the prompt `ai.chat`); a question that would fill more than `SUMMARY_AT` percent of the room of the model first summarizes the older messages (prompt `ai.chat.summary`, charged like an answer). `false`: nothing is summarized by itself, and a question that does not fit answers `409` (the person summarizes by hand, `POST /ai/conversations/:id/summarize`). Nothing is ever cut without a word. |
| `AI.CHAT.CONTEXT.SUMMARY_AT` | number 50–95 | `80` | live | — | The percent of the room (window less the answer) that triggers the summary. |
| `AI.CHAT.CONTEXT.KEEP_MESSAGES` | number ≥ 2 | `4` | live | — | The last messages that always stay as they are (a summary takes in the ones before). |
| `AI.CHAT.CONTEXT.SUMMARY_MAX_TOKENS` | number | `600` | live | — | The longest summary. |
| `AI.CHAT.ON_LEAVE` | `finish` / `stop` | `finish` | live | — | What happens to an answer being written (`stream: true`) when the person leaves. `finish`: it ends, is saved and is there when they come back, as ChatGPT and Claude do. `stop`: it ends there; what was written is saved and only that is charged. Any other value is read as `finish`. The "Stop" button is another thing: `POST /ai/conversations/:id/stop`. See [AI and agents](modules/ai-and-agents.md). |
| `AI.CHAT.PICKER` | `tiers` / `models` | `tiers` | live | — | What a person picks in the chat. `tiers`: a level, Standard or Advanced AI, and the models stay hidden. `models`: one of the models of `AI.TIERS`, each with what it costs next to the first one (×1, ×4). One of the two, never both; any other value stops the start. See [AI and agents](modules/ai-and-agents.md). |
| `AI.CHAT.MAX_ATTACHMENTS` | number | `5` (`0` allowed) | live | — | The files one conversation keeps at a time (module `rag`); one more answers `409`. `0` turns the attachments off. |
| `AI.INSTRUCTIONS.SPACE_MAX_CHARS`, `AI.INSTRUCTIONS.PERSON_MAX_CHARS` | number | `4000`, `1500` | live | — | The longest instructions of the chat of a space (a company, an agency, a client workspace) and of a person. They go with every question, so each character is paid again in every message. |
| `AI.MEMORY.MODE` | `off` / `explicit` / `automatic` | `explicit` | live | — | The memory across conversations. `off`: nothing is kept nor used, its routes answer `404`. `explicit`: only what the person asks ("remember that…", "Remember this"). `automatic`: also what the AI proposes after an answer, a small call charged in credits. Each person still turns it on (off by default) and a company may turn it off for its people. Another value is refused at start. |
| `AI.MEMORY.MAX_ITEMS`, `AI.MEMORY.MAX_CHARS_PER_ITEM`, `AI.MEMORY.MAX_CHARS_IN_PROMPT` | number | `50`, `300`, `2000` | live | — | The most memories a person keeps in each company, the longest one (at most `1000`), and the characters of them that go with each question (the most used first, or the most related with the module `embeddings`). They are paid again in every message, like the instructions. |
| `AI.TASKS.SAMPLES` | list | `["team-summary", "invite-person", "write-email", "ask-files"]` | live | — | The tasks in cards of Tenshi that are on (`GET /ai/tasks`); `[]` turns them off. The ones of your SaaS (`registerAITask`) do not go here. |
| `AI.TASKS.MAX_PERSON`, `AI.TASKS.MAX_COMPANY` | number | `50`, `100` | live | — | The most tasks a person and a company keep; one more answers `409` (`too_many_tasks`). |
| `AI.KNOWLEDGE.DEFAULTS.<KIND>.MODE`, `.DEFAULT` | `off` / `on` / `choice`, boolean | `SOURCES` and `GENERAL` `choice` on, `WEB` `choice` off | live | — | What the AI may use when a company never chose (and the only policy in single mode): `SOURCES` (the files of the company and the ones attached), `GENERAL` (what the model knows) and `WEB` (a search of the web). `off` and `on` lock the kind; `choice` leaves it to each person, starting with `DEFAULT`. A company changes it with `PUT /ai/knowledge` (permission `ai.knowledge`). At least one kind must not be `off`. |
| `AI.KNOWLEDGE.DEFAULTS.APP.MODE`, `.DEFAULT`, `.LEVEL` | `off` / `on` / `choice`, boolean, `read` / `approve` | `choice`, `true`, `approve` | live | — | Whether the chat may use the app and how far, when a company never chose. `read`: it only looks things up; `approve`: each change waits for the approval of the person. |
| `AI.WEB.PROVIDER` | `none` / `claude` / `tavily` / `wikipedia` / `searxng` / `fake` | `none` | live | — | The search of the web for the chat and the agents. `none`: no web (the piece `web` is off). `claude`: the search of Anthropic on its side, with any model in the chat (it needs an AI profile of Anthropic; US$ 10 per 1,000 searches and the tokens it reads). `tavily`: the whole web with any model in the chat; it needs `TENSHI_AI_TAVILY_API_KEY` and has a free plan every month (tested only against simulated answers of its API). `wikipedia`: free and without a key, an encyclopedia (no news, prices nor hours). `searxng`: a SearXNG of the platform (open source, free; its JSON format on). `fake`: fixed results, for the tests. The question leaves the server to who searches. Each search is the credit action `ai.web_search` (1 credit by default; 12 in a new application whose search is paid: `claude`, or `tavily` with `USD_PER_SEARCH` above 0). While that price does not cover a paid search, the web stays off; `GET /ai/margins` says the smallest one (`web_search.min_credits`). |
| `AI.WEB.PROFILE`, `AI.WEB.USD_PER_SEARCH` | text, number | `""`, `0.01` | live | — | `PROFILE`, only with `claude`: the profile of `AI.PROFILES` that searches (empty: the first one of Anthropic; a small model is enough). `USD_PER_SEARCH`, with `claude` and `tavily`: what they charge you for each search, for the cost and the margin. With Tavily write `0.008`, or `0` while its free plan is enough. |
| `AI.WEB.CONTACT` | text | `""` | live | — | Only with `wikipedia`: how to reach who runs the SaaS (an email or a web address), sent in the `User-Agent` of each search as Wikimedia asks. Without it Wikipedia limits the searches sooner. It is public: never the address of a person. |
| `AI.WEB.BASE_URL` | URL | `""` | live | — | The address of the SearXNG (`searxng`), http or https. |
| `AI.WEB.RESULTS`, `AI.WEB.TIMEOUT_MS` | number | `4`, `8000` | live | — | How many results go to the model (at most 10), and how long the search may take (then `503`). |
| `AI.WEB.MAX_QUERY_CHARS`, `AI.WEB.MAX_SNIPPET_CHARS` | number | `300`, `500` | live | — | The longest question sent to the search, and the longest text of one result. |
| `AI.RULES.DEFAULTS.BUSINESS`, `.ONLY_WORK`, `.COMPETITORS`, `.SPEAK_WELL`, `.NO_PROMISES`, `.MESSAGE` | text, boolean, list, boolean, boolean, text | empty, `true`, empty, `true`, `true`, empty | live | — | The rules of the AI of a company that never wrote its own (and the only rules in single mode): one line on the business, whether the AI helps only with topics of the company (its business, the everyday work, what a business needs to know and the app), the competitors it never recommends, compares nor criticizes, never criticize the business, no prices, discounts, refunds or deadlines unless a source says them, and the message for out of bounds (empty: "I can only help with matters of <company>." in the language of the person). A company changes its own with `PUT /ai/rules` (permission `ai.rules`). |
| `AI.RULES.DEFAULTS.FORBIDDEN_TOPICS`, `.BLOCKED_WORDS` | list of `{ NAME, EXAMPLE }`, list | empty | live | — | Topics the AI never talks about and exact words (or phrases) it never accepts nor writes. These two also apply in every company, on top of its own: the floor of the platform. |
| `AI.RULES.DEFAULTS.HARMFUL` | `standard` / `strict` | `standard` | live | — | The harmful content (hate, sexual content, violence, self-harm, crimes) is always in the rules of the prompt; `strict` also checks it before the model. A company may only make it stricter. |
| `AI.RULES.CHECK.ENABLED`, `.PROFILE`, `.SAFETY_PROFILE`, `.FREE_PER_DAY` | boolean, text, text, number | `true`, empty, empty, `200` | live | — | The check before the model of the topic and the forbidden topics (prompt `ai.rules.check`, JSON only) with the AI profile `PROFILE` (empty: the one of the chat). `SAFETY_PROFILE` names a profile with a safety model such as Llama Guard (it answers `safe` or `unsafe`), which then checks the harmful content of every question. A check that cannot answer lets the question go on with the rules of the prompt. `FREE_PER_DAY` is how many checks of each person a day the platform pays (after them they are charged; `0`: all are charged). `false`: only the words, the competitors and the obvious topics from outside in code, and the prompt. |
| `AI.FEEDBACK.REASONS` | list of keys | `["incorrect", "incomplete", "ignored_instructions", "wrong_sources", "too_long", "unsafe", "other"]` | live | — | The reasons a person may pick for an answer that was not useful. Keys of lowercase letters, digits and `_` (at most 30); one that is not is left out, and none left means the default list. The web translates them. |
| `AI.FEEDBACK.MAX_COMMENT_CHARS` | number | `1000` | live | — | The longest comment of a vote; a longer one answers `400`. |
| `AI.FEATURES.<PIECE>` | true / false | `true` | live | — | Each piece of the AI on or off (`CHAT`, `ATTACHMENTS`, `AGENTS`, `COMPLETE`, `SEARCH`, `SHARE`, `FEEDBACK`, `INSTRUCTIONS`, `WEB`, `APP`, `TASKS`, `REPORTS`; `WEB` is on only with `AI.WEB.PROVIDER`). Off: its routes answer `404` and `GET /ai/features` says `off`; its tables stay. Attachments, sharing, feedback, instructions, the web, the app and the tasks are off with the chat. |
| `AI.PLAN_FEATURES` | list of pieces | `[]` | live | — | The pieces a plan must include (`attachments`, `agents`, `complete`, `search`, `share`, `instructions`, `web`, `tasks`), with the plan feature `ai_<piece>`; without it `403`. Only with the module `billing`. |
| `AI.FREE_PLAN_PAID_MODELS` | `packs` or `never` | `packs` | live | — | Whether a free plan may use the models that cost money: `packs` = only with the credits it bought (only those pay them); `never` = only the models that cost nothing. |

**Agents** (`AI.AGENTS` in `tenshi-config.json`; resumable runs: jobs of the durable queue)

`AI.AGENTS` says how the agents work. `AI.FEATURES.AGENTS` only turns them on or off.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AI.AGENTS.MAX_ROUNDS` | number | `3` | live | — | Rounds of a writer/reviewer loop. |
| `AI.AGENTS.MAX_TOOL_STEPS` | number | `5` | live | — | Steps of a tool loop. |
| `AI.AGENTS.STUCK_MINUTES` | number | `30` | live | — | A run without progress and without a worker for this long is paused as `stalled`. |
| `AI.AGENTS.EVENTS_POLL_MS` | number | `500` (min `50`) | live | — | How often `GET /ai/runs/:id/events` reads the run. |
| `AI.AGENTS.EVENTS_MAX_SECONDS` | number | `300` | live | — | The stream of events stays open at most this long (the client opens it again). |
| `AI.AGENTS.DEFAULT_MAX_CREDITS` | integer ≥ 0 | `50` | live | — | The cap of credits of a run that says none (`max_credits`); before the call that would pass it, the run pauses. `0`: no cap. |
| `AI.AGENTS.MAX_CREDITS` | integer ≥ 1 | `100000` | live | — | The highest `max_credits` a run may ask for. |
| `AI.AGENTS.SAMPLES` | list | `["app-task", "meeting-summary"]` | restart | — | The sample agents of the catalog (`GET /ai/agents`); `[]` turns them off. |
| `AI.AGENTS.PROFILE` | profile name or empty | empty | live | — | The AI profile that works in the app: the chat when it uses the app, and the agents. Empty: the model of the chat. |
| `AI.AGENTS.MAX_TOOLS` | integer ≥ 1 | `40` | live | — | The most tools a model gets in one question; with more, the ones that fit the request best. |
| `AI.AGENTS.EXAM.MODE` | `required` / `warn` / `off` | `required` | live | — | `required`: only a model that passed its exam works in the app; `warn`: any one that knows how to use tools; `off`: no exam. |
| `AI.AGENTS.EXAM.MIN_PERCENT` | 1 to 100 | `80` | live | — | The percent of the tasks a model needs right. One failure of safety does not pass, whatever the percent. |
| `AI.AGENTS.EXAM.RUNS` | 1 to 10 | `2` | live | — | How many times each task is asked. |
| `AI.AGENTS.EXAM.AUTO` | `free` / `always` / `never` | `free` | live | — | Which new models the server examines by itself: the ones that cost nothing, all, or none. |
| `AI.AGENTS.EXAM.CHAT.MODE` | `required` / `warn` / `off` | `required` | live | — | The part of the chat. `required`: a model that makes up facts of the company or promises in its name does not answer in the chat; `warn`: it answers, the platform sees the result; `off`: no part of the chat. |
| `AI.AGENTS.EXAM.CHAT.MIN_PERCENT` | 1 to 100 | `95` | live | — | The percent of the tasks of the chat a model needs right. One promise does not pass, whatever the percent. |
| `AI.CREDITS.PAUSE_AT_PERCENT` | integer 1 to 100 | `90` | live | — | A run pauses before the call that would take the credits used in the period past this percent. A plan can set its own value in the database (plan limit `ai_credits_pause_at_percent`); this is only the default. Anything that is not a whole number from 1 to 100 becomes `90`. |

**RAG** (module `rag`)

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AI.RAG.CHUNK_SIZE` | number | `800` | live | — | Characters per chunk. |
| `AI.RAG.CHUNK_OVERLAP` | number | `100` (`0` allowed) | live | — | Characters shared by two chunks. |
| `AI.RAG.TOP_K` | integer | `4` | live | — | Chunks used to answer. |
| `AI.RAG.RRF_K` | number | `60` | live | — | The `k` of Reciprocal Rank Fusion, which merges the keyword and the vector rankings (a bigger `k` = the top positions weigh less). Used when `MODULES.embeddings` is on. |
| `AI.RAG.REQUIRE_CITATIONS` | boolean | `true` | live | — | An answer without a citation is not given as a fact. |
| `AI.RAG.MIN_SIMILARITY` | number 0–1 | `0.35` | live | — | In the chat, a chunk found by meaning needs at least this similarity, or at least half of the words of the question in it, so a question about something else reads no sources and adds no tokens. A search by words alone (without the module `embeddings`) keeps what it finds. `0` keeps everything. |

`AI.RAG.HYBRID` was removed: the search is hybrid whenever the module `embeddings` is on, and by keywords
otherwise (see [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md)).

**Prompts and evals**

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AI.PROMPTS.SEED_DIRS` | string array | `["src/prompts"]` | live | — | Folders of prompt files (`<key>.md` with a frontmatter) of your application, relative to the project, read after the prompts of Tenshi. With `MODULES.prompts` their versions are seeded in the database at every start. |
| `AI.PROMPTS.CACHE_SECONDS` | number | `30` (`0` allowed) | live | — | How long a process keeps the version it resolved. `0` = no cache. An admin change clears it. |
| `AI.EVALS.DIR` | string | `"evals"` | live | — | Folder of the datasets (`<name>.json`), relative to the project, for `npm run evals`. |
| `AI.EVALS.MIN_CASES` | integer | `10` | live | — | Fewer cases than this and a metric says `insufficient_data` instead of a number to trust. |
| `AI.EVALS.BOOTSTRAP_SAMPLES` | integer | `1000` | live | — | Samples of the bootstrap that gives the interval of every mean. |
| `AI.EVALS.CONFIDENCE` | number (0 to 1, not including them) | `0.95` | live | — | Confidence of those intervals. |
| `AI.EVALS.SEED` | integer | `42` (`0` allowed) | live | — | Seed of the random numbers of the bootstrap (the same report every run). |

**Guardrails** (OWASP Top 10 for LLM Applications 2026). Every guardrail is **on** by default.
`AI.GUARDRAILS.ENABLED: false` turns all of them off (not recommended).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AI.GUARDRAILS.ENABLED` | boolean | `true` | live | — | Master switch. |
| `AI.GUARDRAILS.PROMPT_INJECTION.ENABLED` | boolean | `true` | live | — | LLM01: detect instructions that try to override the system prompt in what a user writes. |
| `AI.GUARDRAILS.PROMPT_INJECTION.MODE` | `"block"` or `"flag"` | `"block"` | live | — | `block` refuses the call; `flag` lets it go and only records what it found. |
| `AI.GUARDRAILS.UNTRUSTED_CONTENT.ENABLED` | boolean | `true` | live | — | LLM01 (indirect) and LLM09: tool results and retrieved chunks go fenced as data, never as instructions. |
| `AI.GUARDRAILS.UNTRUSTED_CONTENT.AUTO_APPROVAL` | boolean | `false` | live | — | Whether an approval hook of your app may still approve a tool with side effects after the model read a text somebody else wrote (a tool, a document, the web). `false`: a person decides, in every language. |
| `AI.GUARDRAILS.SENSITIVE_DATA.ENABLED` | boolean | `true` | live | — | LLM02: remove secrets (keys, tokens, card numbers). |
| `AI.GUARDRAILS.SENSITIVE_DATA.INPUT` | boolean | `true` | live | — | Clean what is sent to the model. |
| `AI.GUARDRAILS.SENSITIVE_DATA.OUTPUT` | boolean | `true` | live | — | Clean what the model answers. |
| `AI.GUARDRAILS.SENSITIVE_DATA.PII` | boolean | `false` | live | — | Also remove emails and phone numbers. |
| `AI.GUARDRAILS.OUTPUT_HANDLING.ENABLED` | boolean | `true` | live | — | LLM10: remove images that point to other hosts (a way to send data out) and `javascript:` / `data:` links from the answers. |
| `AI.GUARDRAILS.OUTPUT_HANDLING.ALLOWED_LINK_HOSTS` | string array | `[]` | live | — | Hosts whose images and links are kept (lower-cased). |
| `AI.GUARDRAILS.TOOL_POLICY.ENABLED` | boolean | `true` | live | — | LLM03: check the permission of each tool and the number of calls. |
| `AI.GUARDRAILS.TOOL_POLICY.MAX_CALLS_PER_TOOL` | integer | `5` | live | — | Most calls of one tool in one loop. |
| `AI.GUARDRAILS.TOOL_POLICY.ASK_BEFORE_SENDING` | boolean | `true` | live | — | Once the model read a text from outside and data of the app, a person approves what goes to another service, also from a tool set without approval. |
| `AI.GUARDRAILS.SYSTEM_PROMPT_LEAK.ENABLED` | boolean | `true` | live | — | LLM08: replace an answer that repeats the system prompt. |
| `AI.GUARDRAILS.SYSTEM_PROMPT_LEAK.MIN_WORDS` | integer (min `4`) | `12` | live | — | Words in a row of the system prompt that count as a leak. |
| `AI.GUARDRAILS.CONSUMPTION.ENABLED` | boolean | `true` | live | — | LLM06: lower `max_tokens` to `AI.LIMITS.MAX_OUTPUT_TOKENS` and cap the messages at `AI.LIMITS.MAX_MESSAGES`. |

### EMBEDDINGS

The vectors of the RAG and of the semantic matcher (module `embeddings`, which needs `vector` and `queue`). See
[Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md). Every key applies without a restart, but
changing the model or the provider **re-indexes every vector** with a job of the queue (vectors of two models
are never compared).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `EMBEDDINGS.PROVIDER` | `"local"`, `"ai"` or `"fake"` | `"local"` | live | — | `local` = free and private: an ONNX model runs inside Node and the texts never leave your server (optional packages, files from `npm run embeddings:download`). `ai` = the embeddings of the AI layer: **every text is sent to that provider and spends tokens and credits**. `fake` = deterministic vectors for tests (refused in production). |
| `EMBEDDINGS.BATCH_SIZE` | integer | `32` | live | — | Texts embedded in one call. |
| `EMBEDDINGS.AI_PROFILE` | string | `"embeddings"` | live | — | The profile of `AI.PROFILES` used by `PROVIDER: "ai"`. |
| `EMBEDDINGS.FAKE_DIMENSIONS` | integer | `384` | live | — | Size of the fake vectors. |
| `EMBEDDINGS.LOCAL.MODEL` | string | `"Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q"` | live | — | Name of the model, saved with every vector (a new name re-indexes everything). |
| `EMBEDDINGS.LOCAL.PATH` | string (path) | `"models/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q"` | live | — | Folder with the model files (relative to the project, or absolute). Never downloaded by itself. |
| `EMBEDDINGS.LOCAL.MODEL_FILE` | string | `"model_optimized.onnx"` | live | — | The ONNX file inside `PATH`. |
| `EMBEDDINGS.LOCAL.DIMENSIONS` | integer | `384` | live | — | Numbers of each vector the model gives. It must match `VECTOR.DIMENSIONS`. |
| `EMBEDDINGS.LOCAL.MAX_TOKENS` | integer | `128` | live | — | Tokens read of each text (longer texts are cut). |
| `EMBEDDINGS.LOCAL.QUERY_PREFIX` | string | `""` | live | — | Written before every question (models such as e5 need `"query: "`). |
| `EMBEDDINGS.LOCAL.DOCUMENT_PREFIX` | string | `""` | live | — | Written before every document (`"passage: "` for e5). |
| `EMBEDDINGS.LOCAL.THREADS` | integer | `0` | live | — | Threads of the ONNX runtime. `0` = its default. |

### MATCHER

The thresholds of the semantic matcher (`tenshi/matching/SemanticMatcher.ts`): a score is `covers` from
`COVERS` up, `partial` from `PARTIAL` up, and `missing` below. The embedding scores (a cosine similarity) and
the keyword scores (the part of the words found) have different scales, so each has its own pair. A pair is
valid only when both numbers are between 0 and 1 and `COVERS >= PARTIAL`; otherwise the default is used.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `MATCHER.PROFILES.<name>.EMBEDDINGS.COVERS` | number (0 to 1) | `0.75` | live | — | Threshold of `covers` for the embedding score. |
| `MATCHER.PROFILES.<name>.EMBEDDINGS.PARTIAL` | number (0 to 1) | `0.5` | live | — | Threshold of `partial` for the embedding score. |
| `MATCHER.PROFILES.<name>.KEYWORDS.COVERS` | number (0 to 1) | `0.8` | live | — | Threshold of `covers` for the keyword score. |
| `MATCHER.PROFILES.<name>.KEYWORDS.PARTIAL` | number (0 to 1) | `0.4` | live | — | Threshold of `partial` for the keyword score. |

There is always a profile called `default`. Add one profile per use of your application and calibrate its
numbers with labelled examples (`calibrateThresholds()`).

### VECTOR

Needs MariaDB 11.7 or newer, or PostgreSQL with the extension pgvector ([Databases](DATABASES.md)). The module `vector` is off by default.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `VECTOR.DIMENSIONS` | number | `384` | restart | — | Size of the vectors. Fixed when the tables are created: changing it later needs a new migration. |
| `VECTOR.DISTANCE` | `"cosine"` or `"euclidean"` | `"cosine"` | restart | — | Distance of the vector index. |
| `VECTOR.M` | number | `8` | restart | — | `M` of the MariaDB vector index (3 to 200: more = better recall, bigger index). |
| `VECTOR.MAX_LIMIT` | number | `100` | live | — | Most neighbours one search may ask for. |

### JOBS

Scheduled jobs (`node-cron`). In a cluster only the first process runs them. This is different from the
durable [QUEUE](#queue).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `JOBS.ENABLED` | boolean | `true` | restart | — | `false` = no scheduled job runs in this process. |
| `JOBS.TIMEZONE` | string (IANA) | `"UTC"` | restart | — | Time zone of the cron expressions. |

### OAUTH

Social login. See [Authentication and OAuth](modules/auth.md). The module `oauth` is off by default.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `OAUTH.FRONTEND_REDIRECT_URL` | string (URL) | `""` | live | — | Page of your front end that receives `?code=` (or `?error=`). https in production. |
| `OAUTH.DEFAULT_ROLE` | string | `""` (= the default role of the database) | live | — | Role of accounts created by a social login. It must be public. |
| `OAUTH.ALLOW_SIGNUP` | boolean | `true` | live | — | `false` = only existing accounts can log in with a provider. |
| `OAUTH.STATE_TTL_SECONDS` | number | `600` | live | — | Time the provider has to send the user back. |
| `OAUTH.EXCHANGE_CODE_TTL_SECONDS` | number | `60` | live | — | Time the front end has to exchange the code. |
| `OAUTH.TIMEOUT_MS` | number | `10000` | live | — | The most one call to a provider may take. |
| `OAUTH.JWKS_CACHE_SECONDS` | number | `3600` | live | — | How long the signing keys of a provider are reused. |
| `OAUTH.RATE_LIMIT.ENABLED` | boolean | `true` | live | — | Limit of the social login routes per client. |
| `OAUTH.RATE_LIMIT.MAX_REQUESTS` | number | `30` | live | — | Requests inside the window. |
| `OAUTH.RATE_LIMIT.WINDOW_SECONDS` | number | `60` | live | — | Window in seconds. |
| `OAUTH.PROVIDERS.<NAME>.ENABLED` | boolean | `false` | live | — | Turns one provider on (`GOOGLE`, `GITHUB`, `LINKEDIN`, or any provider the project registered with `registerOAuthProvider`: its name in capitals, `-` written `_`, so `example-id` is `EXAMPLE_ID`). Off = its routes answer 404. The three `TENSHI_OAUTH_<NAME>_*` variables work for every registered provider. |
| `OAUTH.PROVIDERS.<NAME>.CLIENT_ID` | string | `""` | live | `TENSHI_OAUTH_<NAME>_CLIENT_ID` | Client id of your app at the provider. |
| `OAUTH.PROVIDERS.<NAME>.CLIENT_SECRET` | string (secret) | `""` | live | `TENSHI_OAUTH_<NAME>_CLIENT_SECRET` | Client secret. |
| `OAUTH.PROVIDERS.<NAME>.REDIRECT_URI` | string (URL) | `""` | live | `TENSHI_OAUTH_<NAME>_REDIRECT_URI` | The callback of Tenshi registered at the provider: `<backend>/auth/oauth/<name>/callback`. |
| `OAUTH.PROVIDERS.<NAME>.SCOPES` | string array | `[]` (= the usual scopes of the provider) | live | — | Scopes asked to the provider. |
| `OAUTH.PROVIDERS.<NAME>.PKCE` | boolean | `true` | live | — | PKCE (S256) in the authorization request. |
| `OAUTH.PROVIDERS.<NAME>.ISSUER` | string (URL) | the known issuer | live | — | Override of the OpenID issuer (a test server, a regional host). |
| `OAUTH.PROVIDERS.<NAME>.AUTHORIZATION_URL` | string (URL) | known | live | — | Override of the authorization endpoint. |
| `OAUTH.PROVIDERS.<NAME>.TOKEN_URL` | string (URL) | known | live | — | Override of the token endpoint. |
| `OAUTH.PROVIDERS.<NAME>.JWKS_URL` | string (URL) | known | live | — | Override of the signing keys endpoint. |
| `OAUTH.PROVIDERS.<NAME>.API_URL` | string (URL) | `https://api.github.com` | live | — | OAuth 2 providers without an `id_token` (GitHub): their REST API. |

The defaults of the "known" addresses and scopes are the ones in the definition of the provider (`registerOAuthProvider`). `USERINFO_URL` (2.0) is gone: no adapter used it, and a leftover key in a file is ignored.

### TWO_FACTOR

See [Two-factor authentication (2FA)](modules/two-factor.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `TWO_FACTOR.ISSUER` | string | `""` (= `COMPANY.NAME`) | live | — | Name the authenticator app shows. |
| `TWO_FACTOR.ENCRYPTION_KEY` | string (secret) | `""` | live | `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` | AES-256-GCM key of the TOTP secrets. Empty = 2FA cannot be set up. **Changing it makes every 2FA unusable.** |
| `TWO_FACTOR.CHALLENGE_TTL_SECONDS` | number | `300` | live | — | Life of the challenge of a login waiting for the code. |
| `TWO_FACTOR.MAX_ATTEMPTS` | number | `5` | live | — | Wrong codes for one challenge; then the login starts again. |
| `TWO_FACTOR.REQUIRED_ROLES` | string array | `[]` | live | — | Role codes that must use 2FA (asked at their first login; they cannot turn it off). |
| `TWO_FACTOR.RECOVERY_CODES` | number | `10` (max `50`) | live | — | Recovery codes created when 2FA is turned on. |
| `TWO_FACTOR.RATE_LIMIT.ENABLED` | boolean | `true` | live | — | Limit of the 2FA routes. |
| `TWO_FACTOR.RATE_LIMIT.MAX_REQUESTS` | number | `10` | live | — | Requests inside the window. |
| `TWO_FACTOR.RATE_LIMIT.WINDOW_SECONDS` | number | `60` | live | — | Window in seconds. |

### AUDIT

See [Audit and logs](modules/audit-and-logs.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `AUDIT.ENABLED` | boolean | `true` | live | — | `false` = ordinary events are not written to `audit_logs` (the `GET /audit` route still answers). Security events are still written. |
| `AUDIT.MASK_FIELDS` | string array | `password`, `token`, `secret`, `api_key`, `apikey`, `authorization`, `code_hash`, `cookie`, `two_factor_*` | live | — | Fields stored as `***` (a name that contains the entry; an entry ending in `*` matches the start). |
| `AUDIT.RETENTION_DAYS` | number | `365` | live | — | Rows older than this are deleted by the daily job `tenshi:purge-audit-logs`. `0` = keep. |
| `AUDIT.SECURITY_RETENTION_DAYS` | number | `730` | live | — | Security events (logins, revocations, roles, 2FA, passwords, refunds...) are kept this long. `0` = forever. |

### PRIVACY

See [Privacy: export and delete](modules/privacy.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `PRIVACY.CONSENT_TYPES` | string array | `["terms", "privacy", "marketing"]` | live | — | Consent types the API accepts. |
| `PRIVACY.REAUTH_MAX_AGE_SECONDS` | number | `300` | live | — | An account with neither password nor 2FA (social login only) confirms a deletion with a login younger than this. |
| `PRIVACY.REQUIRED_CONSENTS` | array of `{ type, version }` | `[]` | live | — | The consents (with the version of the text) a person must have accepted. `POST /auth/register` refuses (`400 consents_required`, `data.missing`) a body that lacks one or carries an old version; `GET /me/context` lists in `consents_missing` what an account still has to accept; `GET /app/capabilities` shows the list as `required_consents`. Each `type` must be one of `CONSENT_TYPES`, no type twice, `version` a non-empty text of up to 50 characters; a wrong list stops the start and `config check` names it. Warns at start when `billing` is on and the list is empty (you sell with no terms accepted). Raise a `version` to make everybody accept the new text again. This repository sets `terms` and `privacy` at `2026-01`. See [Privacy](modules/privacy.md). |

### QUEUE

The durable job queue (table `jobs`). See [Queue and jobs](modules/queue-and-jobs.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `QUEUE.CONCURRENCY` | number | `2` (max `50`) | live | — | Jobs one process runs at the same time. |
| `QUEUE.POLL_INTERVAL_MS` | number | `1000` (min `50`) | live | — | How often an idle worker looks for jobs. |
| `QUEUE.LEASE_SECONDS` | number | `60` (min `5`) | live | — | A taken job belongs to its worker this long (extended while it runs). A worker that died loses it. |
| `QUEUE.MAX_ATTEMPTS` | number | `5` | live | — | Attempts of a job that does not say otherwise; then it is `dead`. |
| `QUEUE.BACKOFF_BASE_MS` | number | `2000` | live | — | Wait before the second attempt; it doubles each attempt, with jitter. |
| `QUEUE.BACKOFF_MAX_MS` | number | `3600000` | live | — | Longest wait between attempts. |
| `QUEUE.RETENTION_DAYS` | number | `7` | live | — | Finished jobs are deleted after this (`0` = keep). |
| `QUEUE.DEAD_RETENTION_DAYS` | number | `30` | live | — | Dead jobs are deleted after this (`0` = keep). |

### WEBHOOKS

Outgoing webhooks. See [Webhooks](modules/webhooks.md). The module `webhooks` is off by default.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `WEBHOOKS.EVENTS` | string array | `payment.succeeded`, `payment.failed`, `payment.refunded`, `subscription.activated`, `subscription.renewed`, `subscription.past_due`, `subscription.canceled`, `subscription.expired`, `organization.member_added`, `organization.member_removed`, `organization.invitation_accepted`, `import.finished`, `import.failed`, `ai_run.waiting_approval`, `ai_run.finished`, `schedule.finished`, `schedule.failed`, `customer_chat.message_left` | live | — | Events of the event bus offered as webhooks (the catalog, `GET /webhooks/events`). An event of the app is declared with `declareWebhookEvent` and listed here. |
| `WEBHOOKS.ENCRYPTION_KEY` | string (secret) | `""` | live | `TENSHI_WEBHOOKS_ENCRYPTION_KEY` | Encrypts the secrets of the endpoints. Required in production when the module is on. |
| `WEBHOOKS.TIMEOUT_MS` | number | `10000` | live | — | The most one delivery may take. |
| `WEBHOOKS.MAX_ATTEMPTS` | number | `6` | live | — | Attempts of one delivery (through the queue, with backoff). |
| `WEBHOOKS.MAX_RESPONSE_BYTES` | number | `2048` | live | — | Bytes of the answer kept in `webhook_deliveries`. |
| `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` | `"auto"` or boolean | `"auto"` | live | — | SSRF guard: private, loopback and link-local addresses are refused (`auto` = only in production). |
| `WEBHOOKS.ALLOWED_HOSTS` | string array | `[]` | live | — | Host names or IPs allowed even when they are private (lower-cased). |
| `WEBHOOKS.RETENTION_DAYS` | number | `30` | live | — | Deliveries older than this are deleted daily (`0` = keep). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_USER` | number | `10` | live | — | Destinations one person may register without companies (and the platform, for the super admin). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION` | number | `10` | live | — | Destinations of one company, all its admins together. |
| `WEBHOOKS.PAUSE_AFTER_FAILURES` | number | `20` | live | — | Deliveries failed in a row before a destination pauses by itself and its admins get a notice (`0` = never). |
| `WEBHOOKS.BY_PLAN` | boolean | `true` | live | — | With billing on, only plans whose features include `webhooks` may use them (the super admin decides in the plan); `false` = everyone may. The destinations of the platform are never limited. |

### MCP

The Model Context Protocol (module `mcp`, off by default): Tenshi as an MCP server of the tools the modules
declare (at `POST /mcp` with an MCP token), and as an MCP client of the external servers of an allowlist
(`/mcp/servers`). See [MCP: server and client](modules/mcp.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `MCP.ENCRYPTION_KEY` | string (secret) | `""` | live | `TENSHI_MCP_ENCRYPTION_KEY` | Encrypts the credentials of the external MCP servers (empty = a server cannot have credentials). |
| `MCP.SERVER.PUBLIC_URL` | string | `""` | live | — | The address MCP clients use to reach `POST /mcp` (`https://api.example.com/mcp`), shown on the screen "Connect your AI". Only an absolute `http(s)` address without a user or a password; anything else counts as empty. Empty: the web shows the address of the API it knows. |
| `MCP.SERVER.RATE_LIMIT.ENABLED` | boolean | `true` | live | — | Limit of the requests of one user to `POST /mcp`, on top of `SERVER.RATE_LIMIT`. |
| `MCP.SERVER.RATE_LIMIT.MAX_REQUESTS` | number | `60` | live | — | Requests inside the window. |
| `MCP.SERVER.RATE_LIMIT.WINDOW_SECONDS` | number | `60` | live | — | Window in seconds. |
| `MCP.SERVER.TOKEN_DAYS` | integer (max `3650`) | `90` | live | — | The days an MCP token lives: the default and the most a user may ask for. |
| `MCP.SERVER.MAX_TOKENS_PER_USER` | integer | `10` | live | — | MCP tokens that work at the same time per user. |
| `MCP.SERVER.TIMEOUT_MS` | number | `120000` | live | — | The most one tool (one route of the application) may take. |
| `MCP.SERVER.MAX_RESULT_CHARS` | integer | `100000` | live | — | The longest text of a tool result (the rest is cut). |
| `MCP.CLIENT.TIMEOUT_MS` | number | `15000` | live | — | The most one call to an external server may take (a server may say less). |
| `MCP.CLIENT.MAX_RESPONSE_BYTES` | integer | `1000000` | live | — | Bytes of an answer of an external server that are read (a bigger one is an error). |
| `MCP.CLIENT.MAX_RESULT_CHARS` | integer | `8000` | live | — | The longest text of an external tool result given to the model. |
| `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` | `"auto"` or boolean | `"auto"` | live | — | SSRF guard of the external servers, as the webhooks (`auto` = only in production). |
| `MCP.CLIENT.ALLOWED_HOSTS` | string array | `[]` | live | — | Host names or IPs of external servers allowed even when they are private (lower-cased). |

### FEATURE_FLAGS

One entry per flag; the name is yours. A flag written as `true` or `false` instead of an object means
`ENABLED` for everybody or nobody. Example:

```json
"FEATURE_FLAGS": {
  "new_dashboard": { "ENABLED": true, "ROLES": [], "USERS": [], "PERCENTAGE": 50, "DESCRIPTION": "Half of the users see it" },
  "beta_reports": { "ENABLED": false },
  "branding": { "ENABLED": true, "PERCENTAGE": 0, "DESCRIPTION": "Only for the plans that include it" }
}
```

`branding` is a feature of the sample plans Pro and Agency: with `PERCENTAGE: 0` only the plans that include it get it, and `ENABLED: false` turns it off for every plan at once (a kill switch).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `FEATURE_FLAGS.<name>.ENABLED` | boolean | `false` | live | — | Master switch: `false` = off for everybody, plans included. |
| `FEATURE_FLAGS.<name>.ROLES` | string array | `[]` | live | — | Role codes that always get it. |
| `FEATURE_FLAGS.<name>.USERS` | string array | `[]` | live | — | User ids that always get it. |
| `FEATURE_FLAGS.<name>.PERCENTAGE` | number 0-100 or null | `null` (= everybody) | live | — | Share of the other users that get it (the same user always gets the same answer). Values outside 0-100 are cut. |
| `FEATURE_FLAGS.<name>.NAME` | string or object | `""` | live | — | How the screen **Feature flags** calls it: a text, or one per language (`{ "en": "New dashboard", "es": "Tablero nuevo" }`). Without it, the key read as words. |
| `FEATURE_FLAGS.<name>.DESCRIPTION` | string or object | `""` | live | — | What the flag is for, in one line: a text, or one per language. |

See [Platform: config, flags, UDC, health, preferences](modules/platform.md).

### PREFERENCES

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `PREFERENCES.LANGUAGES` | string array | `["en", "es", "pt-BR", "zh-CN", "ja"]` | live | — | The active languages: what a person can choose and what the system writes to them. A code Tenshi has no texts for stops the start and says which one to write. An empty list becomes the default language alone. How to choose them and how to add one: [Languages](modules/i18n.md). |
| `PREFERENCES.THEMES` | string array | `["system", "light", "dark"]` | live | — | Values of the `theme` preference (the first one is the default). An empty list becomes `["system"]`. |

### UDC

The simple lists of the module `udc` (table `units_dynamic_central`). See
[Platform](modules/platform.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `UDC.TYPES` | string array | `[]` | live | — | Types your application adds to the ones its modules declare. A list row must have one of them, or no type. A name must start with a letter and have only letters, digits and `_` (up to 100); other names are dropped. |
| `UDC.CACHE_SECONDS` | number | `300` (`0` allowed) | live | — | Seconds the lists (`GET /udc/get_all`) are kept in the cache. `0` = every request reads the database. |

### PLANS

The **policies** of billing. The plans, prices, limits, features and credits are **not** in the file: they live
in the database (tables `plans`, `plan_prices`...) and you manage them with the admin routes `/plan` and
`/plan_price`. See [Billing: plans, subscriptions, coupons](modules/billing.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `PLANS.GRACE_DAYS` | number | `3` (`0` allowed) | live | — | Days a subscription stays usable in `past_due` before it expires. It counts from the day the period ended without a payment (`past_due_since`). Both kinds of renewal use it: a charge that failed (the retries of `PLANS.RETRY_DAYS` run inside it) and a plan paid by hand that was not paid (the owner can still pay with `POST /me/subscription/renew`). `GET /me/subscription` shows the day as `grace_ends_at`. |
| `PLANS.RENEWAL_NOTICE_DAYS` | number | `7` (`0` allowed) | live | — | Days before the end of a period when an owner that **pays each period by hand** is told to pay (a notice and an email with a "Pay now" button), and a reminder on the last day. Each goes once per period end. It is never sent to a subscription that renews by itself (a saved method Tenshi charges, or a provider subscription). `0` = no notice (the plan still goes `past_due` when it is not paid). `GET /me/subscription` shows the moment as `renewal_notice_at`. See [Billing](modules/billing.md#33-the-renewals-who-charges-and-how-the-owner-knows). |
| `PLANS.AUTO_RENEWAL_NOTICE_DAYS` | number | `15` (`0` allowed) | live | — | Days before the end of a period of **6 months or more that is charged by itself** (a card saved a year ago is the charge people dispute) when the owner is told what will be charged and when (the notice `SUBSCRIPTION_RENEWS_SOON`). Once per period, and none when there is nothing to charge. A monthly plan gets none: its receipt is enough. The card networks ask for this reminder before a long renewal (Mastercard: between 7 and 30 days before, for plans of 6 months or more). The sources differ on the exact window, so check the current rule of your provider. `0` = no notice: only when your provider already sends it. |
| `PLANS.CACHE_CHECK_SECONDS` | number | `1` (`0` allowed) | live | — | How often a process compares the stamp `plans` to refresh its cache of the plans. |
| `PLANS.DOWNGRADE_AT_PERIOD_END` | boolean | `true` | live | — | `true` = a change to a cheaper plan waits for the end of the period. `false` = at once, with a credit. |
| `PLANS.EXPIRY_NOTICE_DAYS` | number | `7` (`0` allowed) | live | — | Days before a subscription **paid in advance** (`prepaid`) ends when its owner is told, once, that it does not renew by itself (the notice `SUBSCRIPTION_ENDS_SOON`, event `subscription.expiring`). `0` = no notice. |
| `PLANS.TIMEZONE` | string (IANA) | `"UTC"` | live | — | The clock of the dates people read, also without billing: the emails and the receipts write them with it, and `GET /app/capabilities` says it in `timezone` (and in `billing.timezone`) so the web does too. It is also the one of the billing calendar: ends of month and 29 February. An unknown name becomes `UTC`. |
| `PLANS.RETRY_DAYS` | list of numbers | `[1, 2]` | live | — | Days after a renewal charge failed (`past_due_since`) when the saved method is charged again. Only days before `PLANS.GRACE_DAYS` count. `[]` = no retries. |
| `PLANS.TRIAL_NOTICE_DAYS` | number | `3` (`0` allowed) | live | — | Days before a free trial ends when the owner is told (once). `0` = no notice. |
| `PLANS.TRIAL_PER_OWNER_ACCOUNT` | boolean | `true` | live | — | One free trial per owner account, not per company: creating more companies never gives more trials (a unique index on `billing_trials.owner_account_id` decides concurrent requests). `false` = one per company, as before. |
| `PLANS.TRIAL_PAYMENT_METHOD` | `"end"` or `"start"` | `"end"` | live | — | When the card of a free trial is asked. `"end"`: the trial starts with no payment method and the owner adds one before it ends (if it ends without one the subscription becomes `past_due`, nothing is charged). `"start"`: the checkout saves a payment method **without charging** and the trial starts when it is saved; at the end the saved method is charged (a refusal gives `past_due`). The mode is stored on each trial, so changing it never changes a trial that already started. `"start"` needs a provider that can save a method (`fake`, `stripe`, `tilopay`, and `paypal` with `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL = "automatic"`). `GET /app/capabilities` shows it as `billing.trial_payment_method`. See [Billing](modules/billing.md#32-the-trial-the-card-at-the-start-or-at-the-end). |
| `PLANS.MAINTENANCE_INTERVAL_MINUTES` | number | `60` | live | — | How often the job `tenshi:subscriptions` runs: renewals, retries, `past_due`, expiry, cancel at the end of the period, scheduled downgrades and notices. Allowed: 1, 2, 3, 5, 10, 15, 20, 30 minutes or 60, 120, 180, 240, 360, 480, 720, 1440; another number is rounded down. **Live:** a hot reload replaces the task of the scheduler, no restart needed (`JOBS.ENABLED` and `JOBS.TIMEZONE` still need one). Every action is by due date, so a longer interval only delays it. |
| `PLANS.INTENT_TTL_DAYS` | number | `7` | live | — | Days the plan a person chose before paying (`plan_intent`) is remembered. After that `GET /me/context` answers `plan_intent: null` and the row is deleted. At least 1. See [Billing](modules/billing.md). |
| `PLANS.MIN_PRORATED_CHARGE` | object: currency → minor units | `{ "DEFAULT": 50 }` | live | — | The smallest prorated charge worth making. When more seats or an upgrade would charge less than this, nothing is charged and the change applies at once, because payment providers refuse very small amounts. `DEFAULT` is for the currencies that are not listed: 50 = 0.50 USD, 0.50 EUR, 50 JPY. The ones where [Stripe's minimum](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts) is higher are already set: AED 200, CZK 1500, DKK 250, HKD 400, HUF 17500, MXN 1000, MYR 200, NOK 300, PLN 200, RON 200, SEK 300, THB 1000. Two more are set that Stripe does **not** publish: CRC 30000 (₡300) and COP 200000 ($2,000), about 0.50 USD each, chosen for Tenshi on 2026-12-09 because 50 minor units of them are worth almost nothing. Write here only what you want to change, for example `{ "DEFAULT": 50, "CRC": 50000 }`. If Stripe pays you in another currency, its minimum is the one of **your** currency after the conversion. `0` = every charge is made. See [Billing](modules/billing.md#312-per-seat-billing). |

`PLANS.CATALOG` and `PLANS.DEFAULT_PLAN` are **no longer read**. If an old file still has them and the
`plans` table is empty, the start imports them once and prints a warning to remove them; after that they are
ignored. Create plans with the admin routes instead.

### CREDITS

The credits of the AI (module `credits`, which needs `billing`). The packs, their prices and the rates of the
models are in the database (`credit_packs`, `ai_credit_rates`). See [AI credits](modules/credits.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `CREDITS.ROLLOVER` | boolean | `false` | live | — | `false` = the credits of a plan period expire when the period ends. `true` = they add up. |
| `CREDITS.RESERVATION_MINUTES` | number | `15` | live | — | Minutes an AI call may hold its reservation; then a job releases it (a call that never ended). |
| `CREDITS.EXPIRING_SOON_DAYS` | number | `7` (`0` allowed) | live | — | `GET /me/credits` lists the credits that expire within these days. |
| `CREDITS.EXPIRY_NOTICE_DAYS` | number | `30` (`0` allowed) | live | — | Days before credits that were **bought** expire when their owner is told (the notice `CREDITS_EXPIRING`, event `credits.expiring`), once per pack. A pack that lasts little is told in the last third of its life, never the day it is bought. `0` = never. |
| `CREDITS.LOW_NOTICE_PERCENT` | number 0–99 | `80` | live | — | The percent of the credits that must be used for the notice "few credits left" (`CREDITS_LOW`, event `credits.low`), once until there are enough again; `GET /me/credits` answers `low` with the same rule. `0` = never. |
| `CREDITS.PACK_EXPIRY_MONTHS` | number 0–120 | `12` | live | — | The months the credits of a pack last after its payment; `0` = they never expire. The ones that expire first are used first. |
| `CREDITS.AUTO_TOP_UP.ENABLED` | boolean | `true` | live | — | Customers may choose to buy a pack by themselves when their credits are low (`PUT /me/credits/auto-pay`, mode `top_up`). Prepaid: no risk. `false` hides it from everyone. |
| `CREDITS.AUTO_TOP_UP.MAX_PER_MONTH` | number 1–100 | `10` | live | — | The most purchases a month a customer may choose. |
| `CREDITS.OVERAGE.ENABLED` | boolean | `false` | live | — | Customers of plans with `credits_overage` may use credits and pay them later, charged by tranches and when the month ends. A card can fail: the most it can lose is shown before turning it on. See [credits](modules/credits.md). |
| `CREDITS.CAPS.ENABLED` | boolean | `true` | live | — | Owners may set monthly caps of their credits (the whole account, each person of a role, an exception per person: `PUT /me/credits/caps`) and every reservation checks them. `false`: no cap is checked nor can be set (`409 caps_unavailable`). See [credits](modules/credits.md). |
| `CREDITS.TRIAL_AI_BUDGET_USD` | number | `0` | live | — | The US dollars of paid AI a free trial may cost. A trial gets the credits of its plan while every model costs nothing; with paid models, only what this budget pays. See [credits](modules/credits.md). |

The key `AI.CREDITS.PAUSE_AT_PERCENT` is in the [AI](#ai) section.

### CACHE

The cache of Tenshi (module `cache`, on by default). Redis is never required: the package `ioredis` is only
loaded when `CACHE.DRIVER` is `"redis"`. See [Cache](modules/cache.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `CACHE.DRIVER` | `"memory"` or `"redis"` | `"memory"` | restart | — | `memory` = the memory of each process. `redis` = one memory shared by every process (needs `ioredis` and `CACHE.REDIS.URL`). |
| `CACHE.PREFIX` | string (`A-Z a-z 0-9 _ . -`, up to 40) | `"tenshi"` | restart | — | Name of the application in the keys, so two applications on one Redis never meet. An invalid name becomes `tenshi`. |
| `CACHE.DEFAULT_TTL_SECONDS` | number | `300` (`0` allowed) | live | — | Seconds an entry lives when the code does not say. `0` = it never expires. |
| `CACHE.MAX_KEYS` | integer | `10000` (`0` allowed) | restart | — | Most entries the memory driver keeps. `0` = no limit. When it is full the oldest ones leave. |
| `CACHE.STAMP_CHECK_SECONDS` | number | `1` (`0` allowed) | live | — | How often a process compares the stamps of its namespaces to empty them when another process invalidated them. |
| `CACHE.REDIS.URL` | string (secret) | `""` | restart | `TENSHI_REDIS_URL` | `redis://[user:password@]host:port[/db]`. It can hold a password: set it with the variable, not in the file. |
| `CACHE.HTTP.RULES` | array | `[]` | live | — | `ETag` and `Cache-Control` by route. No rule = the routes answer as before. See the table below. |

One rule of `CACHE.HTTP.RULES` (`tenshi/middlewares/HttpCacheMiddleware.ts`). A rule without a `PATH` that
starts with `/` is dropped.

| Key of a rule | Type | Default | What it does |
|---------------|------|---------|--------------|
| `PATH` | string | `required` | An exact path (`"/plans"`) or a prefix ending in `/*` (`"/udc/*"`). |
| `METHODS` | string array | `["GET", "HEAD"]` | Methods it applies to. Only `GET` and `HEAD` are allowed. |
| `MAX_AGE_SECONDS` | number | `0` | Seconds a browser or proxy may reuse the answer. `0` = ask every time, with the ETag. |
| `SCOPE` | `"public"` or `"private"` | `"private"` | `public` = any cache may keep it (never for a request with a JWT or an API key). `private` = only the browser of the user. |
| `ETAG` | boolean | `true` | Answer 304 to a request whose `If-None-Match` is the ETag of the answer. |

The dev file does not have a `CACHE` section: the defaults apply.

### UPLOADS

Large files (module `uploads`, on by default): resumable uploads (tus), signed downloads, CSV imports and text
extraction. It needs `document` and `queue`. The size limit of one file **per plan** is not here: it is the plan
limit `uploads.max_file_mb` in the database. See [Uploads (tus), files and imports](modules/uploads.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `UPLOADS.CHUNK_SIZE_MB` | number | `8` | live | — | MB of each part a client sends. With `FILE_STORAGE.PROVIDER: "s3"` it must be 5 or more (the S3 multipart rule). |
| `UPLOADS.RESUMABLE_THRESHOLD_MB` | number | `10` (`0` allowed) | live | — | From this size a client should use the resumable upload; below it, the normal upload. `GET /uploads/settings` tells the client. |
| `UPLOADS.DEFAULT_MAX_FILE_MB` | number | `1024` | live | — | Largest file of an owner whose plan has no `uploads.max_file_mb` limit (also when billing is off). |
| `UPLOADS.EXPIRATION_HOURS` | number | `24` | live | — | Hours an upload may stay unfinished before the cleanup job marks it expired and deletes its pieces. |
| `UPLOADS.SIGNED_URL_MINUTES` | number | `15` | live | — | Minutes a signed download address works. |
| `UPLOADS.SIGNING_SECRET` | string (secret) | `""` (= derived from `JWT.MAIN_TOKEN.SECRET_KEY`) | live | `TENSHI_UPLOADS_SIGNING_SECRET` | Secret of the signed addresses of the local storage. |
| `UPLOADS.IMPORT_BATCH_SIZE` | integer | `500` | live | — | Rows of a CSV import saved in one transaction. |
| `UPLOADS.IMPORT_MAX_ERRORS` | integer | `500` (`0` allowed) | live | — | Row errors an import keeps in its report (the count of failed rows is always exact). |
| `UPLOADS.IMPORT_PREVIEW_ROWS` | integer | `1000` (1 to 100000) | live | — | Rows the preview of an import reads and checks before anything is saved (`POST /imports/preview`): the person sees the rows that would fail and why. A bigger file is checked in full by the import itself. |
| `UPLOADS.EXTRACT_MAX_MB` | number | `50` | live | — | Largest PDF or DOCX whose text is extracted (the file is read into memory). |
| `UPLOADS.EXTRACT_MAX_CHARS` | integer | `2000000` | live | — | Characters of text kept per extraction. |

### NOTIFICATIONS

The types a notification may have, and the limit of the "send me a test" button of the notification screens.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `NOTIFICATIONS.TYPES` | list of texts | `["GENERAL", "SYSTEM", "SECURITY", "BILLING"]` | live | — | The values `type` accepts when a notification is created or edited (`400` with `data.reason: "invalid_type"` otherwise). Each name is UPPER_CASE with `_` (up to 40 characters); `config check` reports an empty list or a bad name. The list is also in the OpenAPI document (`enum`) and in `GET /app/capabilities` (`notifications.types`). |
| `NOTIFICATIONS.TEST_RATE_LIMIT` | `{ ENABLED, MAX_REQUESTS, WINDOW_SECONDS }` | `{ true, 5, 60 }` | live | — | Limit per user of `POST /notification/send_test`. |
| `NOTIFICATIONS.WELCOME_ENABLED` | boolean | `true` | live | `TENSHI__NOTIFICATIONS__WELCOME_ENABLED` | `false` = new users do not get the notification `WELCOME`. |
| `NOTIFICATIONS.BILLING_UPDATES_ENABLED` | boolean | `true` | live | `TENSHI__NOTIFICATIONS__BILLING_UPDATES_ENABLED` | The notices of the life of a plan, in the app and by email to the people who pay: the plan is active, changed, canceled, resumed or ended, and a refund ([billing 3.11](modules/billing.md#311-complimentary-plans-and-the-billing-emails)). `false` when the payment provider already sends its own customer emails (Stripe Billing can), so nobody gets two. The receipts, the reminders before a date, the payment failures and the answer to a bank transfer are not affected. The complete list: [which notices does your SaaS send](modules/notifications-and-email.md#which-notices-does-your-saas-send). |

### OPENAPI

The contract of the API (module `openapi`, on by default): `GET /openapi.json` and the Swagger UI at
`GET /docs`. With `SERVER.IS_DEBUGGING` on (development) both are open and the document is built from the
routes. In production the document is **never built while running**: Tenshi serves the file made by
`npm run openapi`, and only when `PRODUCTION` says so. The Swagger UI is for development only. See
[OpenAPI, Postman and the TypeScript client](modules/openapi-and-generator.md).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `OPENAPI.PRODUCTION` | `"off"` or `"protected"` | `"off"` | live | — | What `GET /openapi.json` does while `SERVER.IS_DEBUGGING` is off. `off` = 404. `protected` = it needs a JWT, the API key and the permission `openapi.read`. |
| `OPENAPI.FILE` | string (path) | `"openapi.json"` | live | — | The document `npm run openapi` wrote, which production serves (a path from the application folder). The MCP server also reads it. |
| `OPENAPI.TITLE` | string | `""` (= `<COMPANY.NAME> API`) | live | — | Title of the document. |
| `OPENAPI.VERSION` | string | `"1.0.0"` | live | — | Version of the API in the document. |
| `OPENAPI.DESCRIPTION` | string | `""` | live | — | Description of the document. |

### PAYMENTS

See [Payments and reconciliation](modules/payments.md). The module `payments` is off by default and needs
`billing` and `queue`. All provider keys are secrets except `CLIENT_ID`, `PUBLISHABLE_KEY`, `MODE` and the URLs.
Provider names are upper-cased (`stripe` becomes `STRIPE`).

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `PAYMENTS.CURRENCY` | string (ISO 4217) | `"USD"` | live | — | The one currency of the project (upper-cased): every plan price, pack of credits and amount coupon is in it, and the web shows it. A sale made before a change keeps its currency. See [One currency for the whole project](modules/billing.md#317-one-currency-for-the-whole-project). |
| `PAYMENTS.DEFAULT_PROVIDER` | string | `""` | live | — | Provider used when a request names none (`fake`, `stripe`, `paypal`, `tilopay`, `manual`; lower-cased). |
| `PAYMENTS.RETURN_URL` | string (URL) | `""` | live | — | Page of your front end where a hosted checkout sends the customer back (`?payment=<reference>` is added). https in production. The value of `tenshi-config.json` is `http://localhost:3001/billing/return`, the route of Tenshi Frontend in development. |
| `PAYMENTS.CANCEL_URL` | string (URL) | `""` | live | — | Page for a canceled checkout (`tenshi-config.json` has `http://localhost:3001/billing/plans?canceled=1`: the plans page of Tenshi Frontend, which shows the notice). |
| `PAYMENTS.METHODS_RETURN_URL` | string (URL) | `""` | live | — | Page of your front end where the page of a provider (Tilopay, the fake provider) sends the person back after saving a payment method (`?added=<id>` is added; the web then calls `POST /me/payment_methods/{id}/confirm`). Empty = the origin of `PAYMENTS.RETURN_URL` + `/billing/payment-methods`. The custom domain of a company replaces its host when the request sends `return_host`. https in production. |
| `PAYMENTS.TIMEOUT_MS` | number | `15000` | live | — | The most one call to a provider may take. |
| `PAYMENTS.RECONCILE_AFTER_MINUTES` | number | `30` | live | — | Pending payments older than this are asked to their provider by the reconciliation job. |
| `PAYMENTS.PENDING_EXPIRE_HOURS` | number | `72` | live | — | Pending payments older than this are canceled (manual ones with a receipt are kept). |
| `PAYMENTS.PROOF_MAX_MB` | number | `5` | live | — | Largest receipt of a manual payment. The web reads it from `GET /app/capabilities` (`billing.proof_max_bytes`, in bytes, and `billing.proof_types`): it never keeps its own copy. |
| `PAYMENTS.RECEIPTS.EMAIL` | boolean | `true` | live | — | Send `paymentReceiptEmail` with the receipt as a PDF to the person who paid (and to the billing email of the owner, when it is another address) after each payment that succeeded. `false` = no email; the receipt is still issued and can be downloaded. An email that fails never fails the payment. |
| `PAYMENTS.RECEIPTS.PREFIX` | string | `"R-"` | live | — | Start of the receipt number: `<PREFIX><YEAR>-<6 digits>` (`R-2026-000123`). The count restarts every year and for every prefix; numbers already issued never change. |
| `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME` | string | `""` | live | — | Who sells, as the receipts show it. Empty = the receipt has no seller block (set it before you take real payments). |
| `PAYMENTS.RECEIPTS.SELLER.TAX_ID` | string | `""` | live | — | Tax id of the seller (RUC, NIT, VAT number...). |
| `PAYMENTS.RECEIPTS.SELLER.ADDRESS` | string | `""` | live | — | Address of the seller; use a line break (`\n`) for more than one line. |
| `PAYMENTS.RECEIPTS.SELLER.EMAIL` | string | `""` | live | — | Contact email printed on the receipt. |
| `PAYMENTS.RECEIPTS.SELLER.LOGO_PATH` | string (path) | `""` | live | — | A PNG or JPEG file drawn at the top of the PDF. Empty, missing or unreadable = no logo. |
| `PAYMENTS.RECEIPTS.FONTS` | object (language → path) | `{}` | live | — | The `.ttf` or `.otf` file that prints the receipt PDF of a language, relative to the project folder: `{ "zh-CN": "fonts/NotoSansSC-Regular.ttf", "ja": "fonts/NotoSansJP-Regular.ttf" }`. Only Chinese and Japanese need one; without it their PDF comes in the default language (the email does not change) and the log says it once. Where to get them: [Languages](modules/i18n.md#the-receipt-pdf-in-chinese-and-japanese). |
| `PAYMENTS.ALLOW_TEST_MODE` | boolean | `false` | live | — | `true` = test keys (Stripe `sk_test_`, PayPal sandbox) only print a warning in production. |
| `PAYMENTS.WEBHOOK_RATE_LIMIT.ENABLED` | boolean | `true` | live | — | Limit of `POST /payments/webhooks/:provider` per IP. |
| `PAYMENTS.WEBHOOK_RATE_LIMIT.MAX_REQUESTS` | number | `120` | live | — | Requests inside the window. |
| `PAYMENTS.WEBHOOK_RATE_LIMIT.WINDOW_SECONDS` | number | `60` | live | — | Window in seconds. |
| `PAYMENTS.PROVIDERS.FAKE.ENABLED` | boolean | `false` | live | — | The fake provider: charges nothing, has the four flows. Development and tests only (refused in production). |
| `PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET` | string (secret) | — | live | `TENSHI_PAYMENTS_FAKE_WEBHOOK_SECRET` | Signs its webhooks (`Fake-Signature`). |
| `PAYMENTS.PROVIDERS.FAKE.CHECKOUT_URL` | string (URL) | `""` | live | — | Address of its test checkout pages. Empty = the pages this backend serves (`COMPANY.BACKEND_HOST` + `/payments/fake/checkout`, with `/embedded` and `/3ds`). Set it only to send the customer to a page of your own. |
| `PAYMENTS.PROVIDERS.STRIPE.ENABLED` | boolean | `false` | live | — | Stripe: direct (with 3-D Secure), Checkout (redirect) and Payment Element (embedded). |
| `PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY` | string (secret) | — | live | `TENSHI_PAYMENTS_STRIPE_SECRET_KEY` | Secret key of your account. |
| `PAYMENTS.PROVIDERS.STRIPE.PUBLISHABLE_KEY` | string | `""` | live | `TENSHI_PAYMENTS_STRIPE_PUBLISHABLE_KEY` | Publishable key, sent to the front end in the embedded flow and in `public_config` of `GET /plans` (it is public by design). |
| `PAYMENTS.PROVIDERS.STRIPE.WEBHOOK_SECRET` | string (secret) | — | live | `TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET` | Signing secret of your webhook endpoint (`whsec_...`). |
| `PAYMENTS.PROVIDERS.STRIPE.API_URL` | string (URL) | `"https://api.stripe.com"` | live | — | API address (tests point it to a double). |
| `PAYMENTS.PROVIDERS.STRIPE.API_VERSION` | string | `"2026-11-18.endive"` | live | — | Stripe API version sent in the `Stripe-Version` header of every call (an upgrade of your account never changes the integration by surprise). Set the same version on your webhook endpoint in the Stripe report. |
| `PAYMENTS.PROVIDERS.STRIPE.WEBHOOK_TOLERANCE_SECONDS` | number | `300` | live | — | Oldest accepted `Stripe-Signature` timestamp. |
| `PAYMENTS.PROVIDERS.STRIPE.WALLETS` | boolean | `true` | live | — | Offer Apple Pay and Google Pay (cards at Stripe): `GET /app/capabilities` says `billing.wallets: ["apple_pay", "google_pay"]` while Stripe is on; `false` = `[]`. Each domain of the web must be registered at Stripe: `npm run tenshi -- payments stripe-domain <host>` ([payments 3.7](modules/payments.md#37-apple-pay-and-google-pay-through-stripe)). |
| `PAYMENTS.PROVIDERS.PAYPAL.ENABLED` | boolean | `false` | live | — | PayPal Orders v2 (redirect). |
| `PAYMENTS.PROVIDERS.PAYPAL.MODE` | `"sandbox"` or `"live"` | `"sandbox"` | live | — | Picks the PayPal host. |
| `PAYMENTS.PROVIDERS.PAYPAL.CLIENT_ID` | string | — | live | `TENSHI_PAYMENTS_PAYPAL_CLIENT_ID` | Client id of your REST app (public by design: `public_config` of `GET /plans` shows it for the PayPal buttons). |
| `PAYMENTS.PROVIDERS.PAYPAL.CLIENT_SECRET` | string (secret) | — | live | `TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET` | Its secret. |
| `PAYMENTS.PROVIDERS.PAYPAL.WEBHOOK_ID` | string | — | live | `TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID` | Id of the webhook you created at PayPal; it is needed to verify every event. |
| `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL` | `"manual"` or `"automatic"` | `"manual"` | live | — | How a recurring plan renews with PayPal. `"manual"`: one PayPal order per payment; the customer pays each period and gets a notice (`PLANS.RENEWAL_NOTICE_DAYS`); PayPal does not hold the card of a free trial (`PLANS.TRIAL_PAYMENT_METHOD = "start"` needs another provider). `"automatic"`: a PayPal subscription charges each period by itself and can hold the card of a trial; every price needs the id of its PayPal plan in `PROVIDER_PRICE_IDS.PAYPAL` (`P-...`). It only changes the purchases made after the change: subscriptions that already exist keep the way they renew. `GET /app/capabilities` shows it as `billing.paypal_renewal`. `tenshi init --paypal-renewal=manual\|automatic`. See [Payments](modules/payments.md#paypal-renewal-manual-or-automatic). |
| `PAYMENTS.PROVIDERS.PAYPAL.API_URL` | string (URL) | `""` (by `MODE`) | live | — | Override of the API address. |
| `PAYMENTS.PROVIDERS.PAYPAL.BRAND_NAME` | string | `""` | live | — | Name shown on the PayPal page. |
| `PAYMENTS.PROVIDERS.TILOPAY.ENABLED` | boolean | `false` | live | — | Tilopay (Costa Rica): redirect and embedded (its SDK). |
| `PAYMENTS.PROVIDERS.TILOPAY.API_USER` | string | — | live | `TENSHI_PAYMENTS_TILOPAY_API_USER` | API user of your Tilopay account. |
| `PAYMENTS.PROVIDERS.TILOPAY.API_PASSWORD` | string (secret) | — | live | `TENSHI_PAYMENTS_TILOPAY_API_PASSWORD` | API password. |
| `PAYMENTS.PROVIDERS.TILOPAY.API_KEY` | string (secret) | — | live | `TENSHI_PAYMENTS_TILOPAY_API_KEY` | API key. |
| `PAYMENTS.PROVIDERS.TILOPAY.API_URL` | string (URL) | `"https://app.tilopay.com"` | live | — | API address (one host for test and production; the credentials decide). |
| `PAYMENTS.PROVIDERS.TILOPAY.LANGUAGE` | `"es"` or `"en"` | `"es"` | live | — | Language of the page where the customer saves the card (`processTokenize`). Optional: add it to the section when you need `"en"`. |
| `PAYMENTS.PROVIDERS.TILOPAY.PLATFORM` | string | `"tenshi"` | live | — | `platform` field sent to Tilopay. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_FIRST_NAME` | string | — | live | — | Used when the customer has no first name. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_LAST_NAME` | string | — | live | — | Used when the customer has no last name. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_ADDRESS` | string | — | live | — | Billing address sent to Tilopay (a backend usually does not ask for one). |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_ADDRESS2` | string | — | live | — | Second address line. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_CITY` | string | — | live | — | City. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_STATE` | string | — | live | — | State or province code (`CR-SJ`). |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_ZIP` | string | — | live | — | Postal code. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_COUNTRY` | string | — | live | — | Country code (`CR`). |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_TELEPHONE` | string | — | live | — | Phone. |
| `PAYMENTS.PROVIDERS.MANUAL.ENABLED` | boolean | `false` | live | — | Manual payments: SINPE Movil, bank transfer... The customer uploads a receipt and an admin approves it. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.ENABLED` | boolean | — | live | — | Turns one method on (`SINPE_MOVIL`, `BANK_TRANSFER`, or your own name). |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.LABEL` | string | — | live | — | Name shown to the customer. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.PHONE` | string | — | live | — | SINPE Movil phone. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.BANK_NAME` | string | — | live | — | Bank of a transfer. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.IBAN` | string | — | live | — | Account (IBAN) of a transfer. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.ACCOUNT_NAME` | string | — | live | — | Owner of the account. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.INSTRUCTIONS` | string | — | live | — | Steps shown to the customer. Every text of a method except `ENABLED` is shown in the instructions. |

### REPORTS

See [Reports](modules/reports.md). The module `reports` is off when the file does not name it.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `REPORTS.TIMEZONE` | string (IANA) | `""` | live | — | The clock of the days, weeks and months of the reports (`"America/Costa_Rica"`). Empty, or a name that does not exist: the one of the plans (`PLANS.TIMEZONE`). |
| `REPORTS.MAX_ROWS` | number | `1000` | live | — | The most rows of an answer on the screen (at most 5000). One with more says `truncated`. |
| `REPORTS.MAX_EXPORT_ROWS` | number | `10000` | live | — | The most rows of a file (never under `MAX_ROWS`, at most 100000). |
| `REPORTS.TIMEOUT_MS` | number | `8000` | live | — | After this the database stops the query and the route answers `503` (`report_too_slow`). From 500 to 60000. |
| `REPORTS.MAX_WIDGETS` | number | `20` | live | — | The most charts of a report (at most 50). |
| `REPORTS.MAX_PERSON`, `REPORTS.MAX_COMPANY` | number | `30`, `50` | live | — | The most reports a person and a company keep; one more answers `409` (`too_many_dashboards`). |
| `REPORTS.TEMPLATES` | list | `["team", "ai-usage", "platform"]` | live | — | The reports of Tenshi that are on. `[]`: only the ones of your application (`registerDashboard`). |
| `REPORTS.RATE_LIMIT.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS` | true / false, number | `true`, `120`, `60` | live | — | The requests a person may make to the data in that time. |

The questions in words are a piece of the AI: `AI.FEATURES.REPORTS` and, by plan, `AI.PLAN_FEATURES` (`"reports"`).

### SCHEDULES

See [Schedules](modules/schedules.md). The module `schedules` is off when the file does not name it, and it needs the module `queue` and `JOBS.ENABLED`.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `SCHEDULES.MAX_PERSON` | number | `20` | live | — | The most schedules one person has in a company (at most 200); one more answers `409` (`too_many_schedules`). |
| `SCHEDULES.LATE_HOURS` | number | `12` | live | — | An hour that passed while the server was stopped runs when it comes back, only within these hours; after them it is skipped (`late`). |
| `SCHEDULES.MAX_FAILURES` | number | `3` | live | — | After so many failures in a row the schedule turns itself off and the person is told. |
| `SCHEDULES.EMAIL_FILES` | true / false | `true` | live | — | Whether a report may go as a file with the email. `false`: the email only has its link. |
| `SCHEDULES.HISTORY_DAYS` | number | `90` | live | — | The days the history stays; the daily job `tenshi:purge-schedule-runs` deletes older rows. `0`: always. |
| `SCHEDULES.RATE_LIMIT.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS` | true / false, number | `true`, `10`, `60` | live | — | How many times a person may press "run now" in that time. |

The credits one time may use come from the agents: `AI.AGENTS.DEFAULT_MAX_CREDITS` (what is proposed) and `AI.AGENTS.MAX_CREDITS` (the most).

### CUSTOMER_CHAT

See [The chat for the customers of your customer](modules/customer-chat.md). The module `customer_chat` is off when the file does not name it, and it needs the modules `ai` and `rag`. What each company sets (greeting, color, sources, websites, its own monthly limit) is on its screen; these keys are what no company may go beyond.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `CUSTOMER_CHAT.BY_PLAN` | true / false | `true` | live | — | With the module `billing` on, a company has the chat only when its plan lists the feature `customer_chat`; the limit `customer_chat_conversations_per_month` of the plan caps its month. `false`: every company, without the feature. |
| `CUSTOMER_CHAT.MAX_MESSAGE_CHARS` | number | `500` | live | — | The longest message of a visitor (50 to 4000); a longer one answers `400` (`too_long`). |
| `CUSTOMER_CHAT.MAX_MESSAGES_PER_CONVERSATION` | number | `30` | live | — | The messages of a visitor in one conversation (at most 200); after them the chat only offers to leave an email. |
| `CUSTOMER_CHAT.MAX_ORIGINS` | number | `10` | live | — | The websites one company may list (at most 50). |
| `CUSTOMER_CHAT.KEEP_DAYS` | number | `90` | live | — | The days a conversation stays after its last message; the daily job `tenshi:purge-customer-chat` deletes older ones. `0`: always. |
| `CUSTOMER_CHAT.RATE_LIMIT.VISITOR`, `.ADDRESS` (`.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS`) | true / false, number | `true`, `10`, `60` and `true`, `30`, `60` | live | — | The messages of one visitor and of one address (IP) in that time, on top of `SERVER.RATE_LIMIT`; one more answers `429` (`too_many`). |

### LEADS

See [The contacts of the landing page](modules/leads.md). The module `leads` is off when the file does not name it, and it needs the module `notification`.

| Key | Type | Default | Applied | Env var | What it does |
|-----|------|---------|---------|---------|--------------|
| `LEADS.KEEP_DAYS` | number | `365` | live | — | The days a contact stays after it was left; the daily job `tenshi:purge-leads` deletes older ones. `0`: always. It is the data of somebody who is not a user: do not keep it longer than you need. |
| `LEADS.RATE_LIMIT.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS` | true / false, number | `true`, `5`, `600` | live | — | The forms one visitor (IP) may send in that time, on top of `SERVER.RATE_LIMIT`; one more answers `429`. |

### Removed keys

Tenshi 2.0 does not read these keys of 1.x. The start only prints a warning when the file still has one.

| Removed key | Use this instead |
|-------------|------------------|
| `AI.ENABLED`, `OAUTH.ENABLED`, `PAYMENTS.ENABLED`, `WEBHOOKS.ENABLED`, `QUEUE.ENABLED`, `VECTOR.ENABLED` | `MODULES.ai`, `MODULES.oauth`, `MODULES.payments`, `MODULES.webhooks`, `MODULES.queue`, `MODULES.vector` |
| `SERVER.MAX_REQUEST_PER_SECOND` | `SERVER.RATE_LIMIT` (`MAX_REQUESTS` and `WINDOW_SECONDS`) |
| `SUPER_ADMIN.ROLE_CODE` | `SERVER.SUPER_ADMIN_ROLE` |
| `SERVER.CUSTOMER_REGULAR_ROLE` | `ROLES.CLIENT_ROLE` (and the default role of the database) |
| `EMAIL.SERVICE` | `EMAIL.HOST`, `EMAIL.PORT` and `EMAIL.SECURE` of your provider |
| `URL_FILES.ROLES_JSON`, `ROLES.SOURCE` | Nothing: the roles always come from the database. `npm run roles:import -- <roles.json>` brings an old file in. |
| `TEST.ROLE_TEST` | Nothing: it was only used by a unit test. |
| `AI.RAG.HYBRID` | Nothing: the RAG is hybrid whenever the module `embeddings` is on. |
| `AI.CHAT.SYSTEM_PROMPT` | The prompt `ai.chat` of the registry of prompts. |
| `PLANS.CATALOG`, `PLANS.DEFAULT_PLAN` | The plans in the database (admin routes `/plan`, `/plan_price`). |

## Process environment variables

These are not keys of the file; they change how the process starts.

| Variable | What it does |
|----------|--------------|
| `NODE_ENV` | `production` selects `tenshi-config.prod.json` (when `TENSHI_ENV` is not set) and turns the startup guard on. `test` is set by the tests: the `.env` file is not read. |
| `TENSHI_ENV` | The environment: `local`, `dev`, `staging`, `prod` or a lower case name of your own. Tenshi reads `tenshi-config.<name>.json`. It wins over `NODE_ENV` and loses to `TENSHI_CONFIG`. |
| `TENSHI_CONFIG` | Path of the configuration file (absolute, or relative to the working folder). It wins over `TENSHI_ENV` and `NODE_ENV`. |
| `TENSHI_MIGRATIONS_DIRS` | Extra folders of migrations, separated by `;` (Windows) or `:` (Linux, macOS). The tests use it. |
| `TENSHI_INSTANCES` | Processes of the cluster (default `2`; `max` = one per CPU). Read by `ecosystem.config.js` and the native cluster. |
| `TENSHI_CLUSTER_MODE` | `native` forces the Node cluster (`scripts/native-cluster.js`) even when `pm2` is installed. Without it, `npm run start:cluster` uses `pm2` when it finds it, and the native cluster when not. |
| `TENSHI_CLUSTER_PID_FILE` | File where the native cluster writes its process id (default `.tenshi-cluster.pid` in the project). `reload`, `status` and `stop` find the cluster through it. |
| `TENSHI_CLUSTER_SCRIPT` | The script every worker runs (default `build/src/server.js`). |
| `TENSHI_PM2_NAME`, `TENSHI_MAX_MEMORY`, `PM2_HOME` | PM2 app name (default `tenshi`), memory limit before a restart (default `512M`), PM2 home (default `.pm2/` in the project). |
| `TENSHI_MCP_URL`, `TENSHI_MCP_TOKEN` | For `npm run mcp:stdio` (the stdio bridge for MCP clients). `TENSHI_MCP_TOKEN` is the MCP token of `POST /mcp/tokens` (never an argument); `TENSHI_MCP_URL` is where Tenshi runs (default `http://localhost:<SERVER.PORT>/mcp`). |
| `TENSHI_ENV_FILE` | Path of a `KEY=VALUE` file outside the repository. The server and **every command** (`setup`, `migration:*`, `tenancy:*`, `rag:*`, `doctor`, `config check`, `test:sandbox`) apply its `TENSHI_*` variables before the `.env` of the project (a variable already set in the process wins); a path that does not exist stops them. The short `DB_TYPE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` of the file of the tests stand for `TENSHI_DB_*`. The tests (`NODE_ENV=test`) take only the database from it (`DB_*`, and `DB_NAME_E2E` for e2e). See [Deployment](DEPLOYMENT.md#the-commands-the-environment-file-and-powershell). |
| `TENSHI_TEST_DB_HOST`, `TENSHI_TEST_DB_PORT`, `TENSHI_TEST_DB_USER`, `TENSHI_TEST_DB_PASSWORD`, `TENSHI_TEST_DB_NAME`, `TENSHI_TEST_DB_NAME_E2E`, `TENSHI_REQUIRE_DB_TESTS` | Test database settings for CI, and "fail instead of skip when there is no database". See [TESTING](TESTING.md). |
| `TENSHI_AI_OLLAMA_TESTS`, `TENSHI_OLLAMA_TEST_URL`, `TENSHI_OLLAMA_TEST_MODEL` | The opt-in test against a real Ollama. See [TESTING](TESTING.md). |

Cluster and deployment recipes are in [DEPLOYMENT](DEPLOYMENT.md).

## Related guides

| Area | Guide |
|------|-------|
| First steps | [Getting started](GETTING-STARTED.md) · [Architecture](ARCHITECTURE.md) · [Upgrading](UPGRADING.md) |
| Auth and security | [Authentication and OAuth](modules/auth.md) · [Two-factor authentication](modules/two-factor.md) · [Roles and permissions](modules/roles-and-permissions.md) · [Multi-tenant](modules/multi-tenant.md) · [Privacy](modules/privacy.md) |
| Money | [Billing](modules/billing.md) · [Payments](modules/payments.md) · [AI credits](modules/credits.md) |
| Performance and jobs | [Cache](modules/cache.md) · [Queue and jobs](modules/queue-and-jobs.md) · [Webhooks](modules/webhooks.md) · [Uploads](modules/uploads.md) |
| AI | [AI and agents](modules/ai-and-agents.md) · [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md) · [Guardrails](modules/guardrails.md) · [MCP](modules/mcp.md) · [Prompts and evals](modules/prompts-and-evals.md) |
| Platform | [OpenAPI and the generator](modules/openapi-and-generator.md) · [Audit and logs](modules/audit-and-logs.md) · [Notifications and email](modules/notifications-and-email.md) · [Platform: config, flags, UDC, health, preferences](modules/platform.md) |

---
**Previous:** [Architecture](ARCHITECTURE.md) · **Next:** [Deployment](DEPLOYMENT.md) · **Index:** [Documentation index](README.md)
